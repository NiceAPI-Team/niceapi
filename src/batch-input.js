import {check,choice,Fault,id,now,sha,json,parse,modelName,str,record,integer,day} from './lib.js';
import {budget,usd,nanodollars} from './money.js';
import {getModel} from './catalog.js';
import {endpoints} from './protocol.js';
import {protect} from './policy.js';
import {appendLine,expiry,fileFor,fileInfo,fileLimit,lines,maxLines,newFile,batchInfo} from './batch-store.js';

export const batchEndpoints=[...endpoints].filter(([,endpoint])=>['chat','embedding','moderation','responses','completion','messages','rerank'].includes(endpoint)).map(([url])=>url);
const fields=new Set(['file','purpose','expires_after[anchor]','expires_after[seconds]']);
export async function unpack(form) {
  for(const name of form.keys())check(fields.has(name)&&form.getAll(name).length===1,'表单包含未知或重复项');
  check(form.get('purpose')==='batch','仅支持 purpose=batch 的 JSONL 文件');
  const file=form.get('file');
  check(file instanceof File&&file.size>0&&file.size<=fileLimit,'需要非空、最多 2 MiB 的 JSONL 文件','file_size',400);
  const filename=str(file.name,'文件名',180).split(/[\\/]/).at(-1);
  check(/\.jsonl$/i.test(filename),'请上传扩展名为 .jsonl 的文件');
  const anchor=form.get('expires_after[anchor]'),seconds=form.get('expires_after[seconds]');
  const ttl=expiry(anchor==null&&seconds==null?null:{anchor,seconds:Number(seconds)});
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());}
  catch{throw new Fault(400,'invalid_file','文件必须为 UTF-8 编码');}
  const source=text.trimEnd().split(/\r?\n/);
  check(source.length<=maxLines,'一个文件最多 100 条请求');
  return {source,filename,ttl};
}
function lineError(index,error){
  if(error instanceof Fault)throw new Fault(error.status,error.code,'第 '+(index+1)+' 行 · '+error.message);
  if(error instanceof SyntaxError||error instanceof RangeError)throw new Fault(400,'invalid_jsonl','第 '+(index+1)+' 行 JSON 无效或嵌套太深');
  throw error;
}
function storage(db,key){
  const global=db.get('SELECT count(*) n,coalesce(sum(bytes),0) size FROM batch_files');
  const owned=db.get('SELECT count(*) n,coalesce(sum(bytes),0) size FROM batch_files WHERE owner=?',key.id);
  check(global.n<2048&&global.size<256*1024*1024,'批处理空间已达上限，请清理文件','batch_storage_full',503);
  check(owned.n<60&&owned.size<64*1024*1024,'请清理不用的批处理文件','batch_file_limit',429);
}
export function putFile(db,key,{source,filename,ttl}){
  storage(db,key);
  const seen=new Set(),data=[];
  let model,url,redactions=0;
  protect(key,'batch',{filename});
  for(const [i,text] of source.entries()){
    try{
      check(Buffer.byteLength(text)<=256*1024,'单行不得超过 256 KiB');
      const row=record(parse(text));
      check(Object.keys(row).every(k=>['method','url','body','custom_id'].includes(k)),'每行只接受 custom_id、method、url 和 body');
      const custom=str(row.custom_id,'custom_id',128);
      check(row.custom_id===custom&&!seen.has(custom),'custom_id 必须唯一，前后不能有空白');
      seen.add(custom);
      check(row.method==='POST','仅支持 POST 请求');
      choice(row.url,batchEndpoints,'批处理接口');
      const body=record(row.body);
      const name=modelName(body.model);
      check(body.model===name,'模型名不能包含前后空白');
      check(!model||model===name&&url===row.url,'同一文件必须使用同一个模型和接口');
      model=name;url=row.url;
      check(body.stream==null||body.stream===false,'批处理不支持流式输出');
      check(!body.store&&!body.background&&body.previous_response_id==null&&body.conversation==null,'批处理需要独立、完整的输入');
      protect(key,'batch',{custom_id:custom});
      const findings=protect(key,endpoints.get(url),body);
      if(findings)redactions+=Object.values(findings).reduce((a,b)=>a+b,0);
      // Reject excessive nesting before any line of the file can be committed.
      json(row);
      data.push(row);
    }catch(e){lineError(i,e);}
  }
  const fid=newFile(db,key,'input',filename,ttl);
  data.forEach((row,i)=>appendLine(db,fid,i,row));
  const f=fileFor(db,key,fid);
  check(f.bytes<=fileLimit,'规范化后的文件超过 2 MiB','file_size',400);
  db.log('key:'+key.id,'batch.file',fid,{count:data.length,redactions,bytes:f.bytes});
  return {...fileInfo(db,f),niceapi:{count:data.length,model,endpoint:url,redactions}};
}
function metadata(key,value){
  if(value==null)return null;
  const entries=Object.entries(record(value));
  check(entries.length<=16,'metadata 最多包含 16 项');
  for(const [k,v] of entries)check(k.length&&k.length<=64&&typeof v==='string'&&v.length<=512,'metadata 的键最多 64 字符，值最多 512 字符');
  protect(key,'batch',{metadata:value});
  return value;
}
function quote(ctx,key,file,endpoint,estimate){
  let reserve=0n,ready=0,available=null,constraint=null,ok=true,model,version;
  const rows=lines(ctx.db,file.id);
  for(const [i,line] of rows.entries()){
    try{
      check(line.url===endpoint,'endpoint 与文件不匹配');
      const item=estimate(ctx,key,{endpoint:endpoints.get(line.url),request:line.body},{});
      model=item.model;
      version=item.price_version;
      reserve+=BigInt(budget(item.reserve));
      check(reserve<=1000000000000000n,'整批预留估算超过 100 万美元');
      if(item.route_available)ready++;
      if(!item.budget_ok)ok=false;
      available=item.available;constraint=item.constraint;
    }catch(e){lineError(i,e);}
  }
  const availableTotal=available==null||reserve<=nanodollars(available);
  return {object:'batch.preview',input_file_id:file.id,endpoint,model,price_version:version,
    total:rows.length,route_ready:ready,reserve_usd:usd(reserve),available_usd:available,constraint,budget_ok:ok&&availableTotal,
    expires_at:Math.floor(file.expires/1000)};
}

export function createBatch(ctx,key,body,req,estimate,preview=false){
  const {db}=ctx;
  const supported=['input_file_id','endpoint','completion_window','metadata','output_expires_after','price_version','max_total_usd'];
  check(Object.keys(body).every(k=>supported.includes(k)),'批次包含不支持的字段');
  const endpoint=choice(body.endpoint,batchEndpoints,'批处理接口');
  check(body.completion_window==='24h'||preview&&body.completion_window==null,'completion_window 应为 24h');
  const ttl=expiry(body.output_expires_after);
  const meta=metadata(key,body.metadata);
  const fid=str(body.input_file_id,'输入文件');
  const idem=req.headers['idempotency-key']==null?null:sha(str(req.headers['idempotency-key'],'Idempotency-Key',160));
  const fingerprint=sha(json([fid,endpoint,ttl,meta,body.price_version,body.max_total_usd]));
  const old=idem&&!preview?db.get('SELECT * FROM batches WHERE owner=? AND idem=?',key.id,idem):null;
  if(old){
    check(old.fingerprint===fingerprint&&(!old.purge||old.purge>now()),'该幂等标识已用于其他提交或已过期','duplicate_request',409);
    return batchInfo(db,old);
  }
  const file=fileFor(db,key,fid);
  check(file.role==='input','只能用输入文件创建批次');
  const prior=db.get('SELECT id FROM batches WHERE source=?',file.id);
  if(prior)throw new Fault(409,'file_consumed','输入文件已经建批，请按原批次查询进度',{original:prior.id});
  const q=quote(ctx,key,file,endpoint,estimate);
  if(preview)return q;
  if(body.price_version!=null)check(integer(body.price_version,'价格版本',1,Number.MAX_SAFE_INTEGER)===q.price_version,'价格已变化，请重新预览','price_changed',409);
  const reserve=budget(q.reserve_usd);
  if(body.max_total_usd!=null){
    const limit=budget(body.max_total_usd);
    check(limit!=null&&reserve<=limit,'整批预留估算超过提交上限','batch_limit_exceeded',402);
  }
  storage(db,key);
  const live=db.get('SELECT count(*) n,coalesce(sum(owner=?),0) owned FROM batches WHERE ended IS NULL',key.id);
  check(live.n<32&&live.owned<4,'批量任务队列已满，请稍后重试','batch_queue_full',429);
  check(db.get('SELECT count(*) n FROM batches WHERE owner=?',key.id).n<120,'已达近期批次数量上限','batch_limit',429);
  const bid=id('batch'),t=now(),name=bid+'.jsonl';
  const output=newFile(db,key,'output','results-'+name,day+ttl);
  const errors=newFile(db,key,'error','errors-'+name,day+ttl);
  const grant=db.vault.seal(json({digest:key.hash,peer:req.nicePeer}),'grant:'+bid);
  const sealed=meta?db.vault.seal(json(meta),'meta:'+bid):null;
  const version=getModel(db,q.model).version;
  db.run(`INSERT INTO batches(id,owner,project,created,expires,status,due,source,endpoint,model,price,version,total,reserve,
    metadata,ttl,grant,output,errors,idem,fingerprint) VALUES(?,?,?,?,?,'in_progress',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    bid,key.id,key.project,t,Math.min(t+day,file.expires),t,fid,endpoint,q.model,q.price_version,version,q.total,reserve,
    sealed,ttl,grant,output,errors,idem,fingerprint);
  db.log('key:'+key.id,'batch.created',bid,{total:q.total,price:q.price_version,reserve});
  return batchInfo(db,db.get('SELECT * FROM batches WHERE id=?',bid));
}
