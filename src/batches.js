import {check,Fault,parse} from './lib.js';
import {authorise} from './ledger.js';
import {sendJSON} from './relay.js';
import {unpack,putFile,createBatch} from './batch-input.js';
import {allowBatch,fileFor,fileInfo,fileLimit,deleteFile,batchFor,batchInfo,cancel,listFiles,listBatches} from './batch-store.js';
export {BatchQueue} from './batch-worker.js';

export const isBatchPath=path=>/^\/v1\/(?:files|batches)(?:\/|$)/.test(path);

function drain(res){
  return new Promise(resolve=>{
    function done(){
      res.off('close',done);
      res.off('drain',done);
      resolve();
    }
    res.once('close',done);
    res.once('drain',done);
    if(res.destroyed)done();
  });
}
async function download(db,res,file,skip=null){
  const index=db.all('SELECT seq FROM batch_chunks WHERE file=? ORDER BY seq',file.id);
  const headers={'content-type':'application/jsonl; charset=utf-8','content-disposition':'attachment; filename="'+(skip?'unsent':file.id)+'.jsonl"'};
  if(!skip)headers['content-length']=file.bytes;
  res.writeHead(200,headers);
  try{
    for(const {seq} of index){
      if(res.destroyed)return;
      if(skip?.has(seq))continue;
      const row=db.get('SELECT content FROM batch_chunks WHERE file=? AND seq=?',file.id,seq);
      if(!row)return res.destroy();
      if(!res.write(db.vault.open(row.content,file.id+':'+seq)))await drain(res);
    }
    res.end();
  }catch{res.destroy();}
}

export async function batchRoute(ctx,req,res,url,key,token,read,estimate){
  const {db}=ctx;
  const path=url.pathname;
  const match=/^\/v1\/(files|batches)(?:\/([\w-]+)(?:\/(cancel|content|remaining))?)?$/.exec(path);
  check(match,'未找到批处理接口','not_found',404);
  const [,resource,item,action]=match;
  const files=resource==='files',q=url.searchParams,method=req.method;
  const send=value=>sendJSON(res,200,value);
  if(method==='DELETE'&&files&&item&&!action){
    check(!key.grace,'请使用当前密钥','batch_key_retired',403);
    return send(db.tx(()=>deleteFile(db,key,item)));
  }
  allowBatch(key);
  if(method==='GET'){
    if(!item)return send(files?listFiles(db,key,q):listBatches(db,key,q));
    if(files){
      const file=fileFor(db,key,item);
      if(action==='content')return download(db,res,file);
      if(!action)return send(fileInfo(db,file));
    }else{
      const b=batchFor(db,key,item);
      if(action==='remaining'){
        check(b.ended,'批次还未结束','batch_running',409);
        check(!b.restored,'该批次来自旧备份，无法保证未重复发送，请先核对原系统','snapshot_unknown',409);
        return download(db,res,fileFor(db,key,b.source),new Set(parse(b.sent)));
      }
      if(!action)return send(batchInfo(db,b));
    }
  }
  if(method==='POST'){
    const identity=()=>{
      const current=authorise(db,token,req.nicePeer);
      allowBatch(current);
      return current;
    };
    if(files&&!item){
      const input=await unpack(await read(ctx,req,Math.min(ctx.maxBody,fileLimit+16384),'batchFile'));
      return send(db.tx(()=>putFile(db,identity(),input)));
    }
    if(!files&&!action&&(!item||item==='preview')){
      const body=await read(ctx,req,65536);
      const preview=item==='preview';
      const result=db.tx(()=>createBatch(ctx,identity(),body,req,estimate,preview));
      if(!preview)ctx.batches.schedule();
      return send(result);
    }
    if(!files&&action==='cancel'){
      if(req.headers['content-length']>0||req.headers['transfer-encoding'])await read(ctx,req,4096);
      return send(db.tx(()=>cancel(db,identity(),item)));
    }
  }
  throw new Fault(405,'method_not_allowed','批处理路径或请求方法不支持');
}
