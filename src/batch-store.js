import {check,day,id,now,json,parse,integer,choice,str} from './lib.js';
import {usd} from './money.js';

export const batchSchema=`
CREATE TABLE IF NOT EXISTS batch_files(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES keys(id), project TEXT NOT NULL,
  role TEXT NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0, visible INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS batch_chunks(
  file TEXT NOT NULL REFERENCES batch_files(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, content TEXT NOT NULL, PRIMARY KEY(file,seq)
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS batches(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES keys(id), project TEXT NOT NULL,
  created INTEGER NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL,
  started INTEGER, ended INTEGER, cancelling INTEGER, due INTEGER NOT NULL,
  source TEXT NOT NULL UNIQUE, endpoint TEXT NOT NULL, model TEXT NOT NULL, price INTEGER NOT NULL,
  version INTEGER NOT NULL, total INTEGER NOT NULL, reserve INTEGER NOT NULL, allocated INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
  running TEXT, sent TEXT NOT NULL DEFAULT '[]', wait TEXT, metadata TEXT,
  ttl INTEGER NOT NULL, grant TEXT, output TEXT, errors TEXT,
  idem TEXT, fingerprint TEXT, purge INTEGER, restored INTEGER NOT NULL DEFAULT 0, UNIQUE(owner,idem)
) STRICT;
CREATE INDEX IF NOT EXISTS batch_file_owner ON batch_files(owner,created);
CREATE INDEX IF NOT EXISTS batch_file_expiry ON batch_files(expires);
CREATE INDEX IF NOT EXISTS batch_due ON batches(due) WHERE ended IS NULL;
CREATE INDEX IF NOT EXISTS batch_owner ON batches(owner,created);
CREATE INDEX IF NOT EXISTS batch_expiry ON batches(purge) WHERE purge IS NOT NULL;
`;

const sec=ts=>ts==null?null:Math.floor(ts/1000);
const input='batch',output='batch_output';
export const fileLimit=2*1024*1024;
export const maxLines=100;
export const resultLimit=16*1024*1024;
export const missing=value=>{check(value,'文件或批次不存在或已过期','not_found',404);return value;};
export function allowBatch(key){
  const p=key.rules?.protection;
  check(p?.batches&&!p.stateless,'当前项目未开放批处理，请在项目的数据保护设置中启用','batch_disabled',403);
  check(!key.grace,'批处理必须使用当前密钥','batch_key_retired',403);
}
export function expiry(rule) {
  if(rule==null)return day;
  check(rule.anchor==='created_at','过期时间请以 created_at 为基准');
  return integer(rule.seconds,'文件保留秒数',3600,86400)*1000;
}
export function newFile(db,key,role,name,ttl){
  const fid=id('file'),t=now();
  const filename=db.vault.seal(name,'name:'+fid);
  db.run('INSERT INTO batch_files(id,owner,project,role,name,created,expires,visible) VALUES(?,?,?,?,?,?,?,?)',
    fid,key.id,key.project,role,filename,t,t+ttl,+(role==='input'));
  return fid;
}
export function appendLine(db,fid,seq,line){
  const text=json(line)+'\n',bytes=Buffer.byteLength(text);
  db.run('INSERT INTO batch_chunks VALUES(?,?,?)',fid,seq,db.vault.seal(text,fid+':'+seq));
  db.run('UPDATE batch_files SET bytes=bytes+? WHERE id=?',bytes,fid);
}
export function openLine(db,fid,seq){
  const row=missing(db.get('SELECT content FROM batch_chunks WHERE file=? AND seq=?',fid,seq));
  return parse(db.vault.open(row.content,fid+':'+seq));
}
export function lines(db,fid){
  return db.all('SELECT seq FROM batch_chunks WHERE file=? ORDER BY seq',fid).map(r=>openLine(db,fid,r.seq));
}
export function fileFor(db,key,fid){
  return missing(db.get('SELECT * FROM batch_files WHERE id=? AND owner=? AND project=? AND visible=1 AND expires>?',fid,key.id,key.project,now()));
}
export function fileInfo(db,f) {
  return {object:'file',id:f.id,bytes:f.bytes,created_at:sec(f.created),expires_at:sec(f.expires),
    filename:db.vault.open(f.name,'name:'+f.id),purpose:f.role==='input'?input:output,status:'processed'};
}
export function deleteFile(db,key,fid) {
  const f=fileFor(db,key,fid);
  check(!db.get('SELECT 1 FROM batches WHERE source=? AND ended IS NULL',fid),'任务仍使用这个输入文件，请先取消并等待结束','file_in_use',409);
  db.run('DELETE FROM batch_files WHERE id=?',f.id);
  db.log('key:'+key.id,'batch.file.deleted',fid,{role:f.role});
  return {id:fid,object:'file',deleted:true};
}
export function batchFor(db,key,bid){
  return missing(db.get('SELECT * FROM batches WHERE id=? AND owner=? AND project=? AND (purge IS NULL OR purge>?)',bid,key.id,key.project,now()));
}
export function batchInfo(db,b) {
  const file=id=>b.ended&&id&&db.get('SELECT 1 FROM batch_files WHERE id=? AND visible=1 AND expires>?',id,now())?id:null;
  const sent=parse(b.sent).length;
  return {id:b.id,object:'batch',endpoint:b.endpoint,errors:null,input_file_id:b.source,completion_window:'24h',
    status:b.status,output_file_id:file(b.output),error_file_id:file(b.errors),
    created_at:sec(b.created),in_progress_at:sec(b.started),expires_at:sec(b.expires),
    finalizing_at:b.status==='completed'?sec(b.ended):null,completed_at:b.status==='completed'?sec(b.ended):null,
    failed_at:b.status==='failed'?sec(b.ended):null,expired_at:b.status==='expired'?sec(b.ended):null,
    cancelling_at:sec(b.cancelling),cancelled_at:b.status==='cancelled'?sec(b.ended):null,
    request_counts:{total:b.total,completed:b.completed,failed:b.failed},
    metadata:b.metadata?parse(db.vault.open(b.metadata,'meta:'+b.id)):null,
    niceapi:{model:b.model,price_version:b.price,reserve_usd:usd(b.reserve),admitted_reserve_usd:usd(b.allocated),waiting_for:b.wait,
      restored:!!b.restored,processing:!!b.running,admitted:sent,unsubmitted:b.total-sent,remaining_file_available:!!(!b.restored&&b.ended&&b.total>sent&&file(b.source))}};
}
function list(db,key,q,files){
  const limit=integer(Number(q.get('limit')||20),'每页条数',1,100);
  const order=choice(q.get('order')||'desc',['desc','asc'],'排序');
  const after=q.get('after'),purpose=q.get('purpose');
  const table=files?'batch_files':'batches';
  let where='owner=? AND project=? AND '+(files?'visible=1 AND expires>?':'(purge IS NULL OR purge>?)');
  const args=[key.id,key.project,now()];
  if(files&&purpose){
    choice(purpose,[input,output],'用途');
    where+=purpose===input?" AND role='input'":" AND role!='input'";
  }
  if(after){
    const cursor=missing(db.get('SELECT rowid AS n,created FROM '+table+' WHERE '+where+' AND id=?',...args,str(after,'分页标识')));
    where+=' AND (created,rowid)'+(order==='desc'?'<':'>')+'(?,?)';
    args.push(cursor.created,cursor.n);
  }
  const rows=db.all('SELECT * FROM '+table+' WHERE '+where+' ORDER BY created '+order+', rowid '+order+' LIMIT ?',...args,limit+1);
  const data=rows.slice(0,limit).map(r=>files?fileInfo(db,r):batchInfo(db,r));
  return {object:'list',data,first_id:data[0]?.id??null,last_id:data.at(-1)?.id??null,has_more:rows.length>limit};
}
export const listFiles=(db,key,q)=>list(db,key,q,true);
export const listBatches=(db,key,q)=>list(db,key,q,false);

export function purge(db,t=now()){
  db.run('DELETE FROM batch_files WHERE expires<=? AND NOT EXISTS (SELECT 1 FROM batches b WHERE b.ended IS NULL AND b.source=batch_files.id) AND visible=1',t);
  db.run('DELETE FROM batches WHERE purge IS NOT NULL AND purge<=?',t);
}
// Execution, cancellation and crash recovery all take this path. Empty
// output files never become visible. Do not keep a grant after completion.
export function finalize(db,b,status,t=now()){
  check(!b.ended&&!b.running,'任务状态已更新','batch_changed',409);
  for(const fid of [b.output,b.errors]){
    db.run('DELETE FROM batch_files WHERE id=? AND bytes=0',fid);
    db.run('UPDATE batch_files SET visible=1,created=?,expires=? WHERE id=?',t,t+b.ttl,fid);
  }
  db.run('UPDATE batches SET status=?,ended=?,wait=NULL,grant=NULL,purge=? WHERE id=?',status,t,t+day,b.id);
  db.log('key:'+b.owner,'batch.'+status,b.id,{count:b.total,completed:b.completed,failed:b.failed,admitted:parse(b.sent).length});
}
export function cancel(db,key,bid){
  const b=batchFor(db,key,bid);
  if(b.status==='cancelled'||b.status==='cancelling')return batchInfo(db,b);
  check(!b.ended,'任务已结束','batch_finished',409);
  db.run("UPDATE batches SET status='cancelling',cancelling=?,wait=NULL WHERE id=?",now(),bid);
  if(!b.running)finalize(db,b,'cancelled');
  return batchInfo(db,batchFor(db,key,bid));
}
export function settleLine(db,b,line,ok){
  const seq=b.completed+b.failed;
  appendLine(db,ok?b.output:b.errors,seq,line);
  db.run('UPDATE batches SET running=NULL,completed=completed+?,failed=failed+?,wait=NULL,due=? WHERE id=?',+ok,+!ok,now()+40,b.id);
  const updated=db.get('SELECT * FROM batches WHERE id=?',b.id);
  if(updated.status==='cancelling')finalize(db,updated,'cancelled');
  else if(updated.completed+updated.failed===b.total)finalize(db,updated,'completed');
  else if(now()>=b.expires)finalize(db,updated,'expired');
}
export function errorLine(b,customId,code,status,rid=null,receipt=null){
  const issue={code,message:'该项未成功，请按错误码及请求编号核对。'};
  const response=rid?{request_id:rid,status_code:status,body:{error:issue}}:null;
  return {id:id('batch_req'),custom_id:customId,response,error:rid?null:issue,
    niceapi:{batch_id:b.id,admitted:!!rid,billing:receipt?.status??null,charged_usd:usd(receipt?.charged)}};
}
export function recoverBatches(db){
  for(const b of db.all('SELECT * FROM batches WHERE running IS NOT NULL AND ended IS NULL')){
    const row=openLine(db,b.source,b.completed+b.failed);
    const receipt=db.get('SELECT status,charged FROM requests WHERE id=?',b.running);
    settleLine(db,b,errorLine(b,row.custom_id,'restart_unknown',503,b.running,receipt),false);
  }
  for(const b of db.all("SELECT * FROM batches WHERE status='cancelling' AND ended IS NULL AND running IS NULL"))finalize(db,b,'cancelled');
}
