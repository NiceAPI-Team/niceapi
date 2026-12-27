import {check,integer,modelName,str} from './lib.js';
import {usd} from './money.js';

// The original receipt remains the source of truth. This compact index is
// written in the very same transaction and supports the posting date view.
export function refundIndex(db,version) {
  db.exec(`CREATE TABLE IF NOT EXISTS refunds (
    id TEXT PRIMARY KEY, request TEXT NOT NULL REFERENCES requests(id),
    seq INTEGER NOT NULL CHECK(seq>=0), at INTEGER NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
    UNIQUE(request,seq)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS refunds_by_time ON refunds(at DESC,id DESC);`);
  // Earliest databases can contain a known debit with no itemized lines.
  // Carry its amount forward explicitly, without inventing tokens or rates.
  if(version<13)db.exec(`UPDATE requests SET receipt=json_object(
    'legacy',json('true'),'amount',charged,'lines',json('[]'),'reserved',reserved,'uncovered',0)
    WHERE charged>0 AND receipt IS NULL;
    INSERT INTO refunds
    SELECT 'rf_'||lower(hex(randomblob(12))),r.id,j.key,j.value->>'at',j.value->>'amount'
    FROM requests r,json_each(r.receipt,'$.credits') j WHERE r.receipt IS NOT NULL
    ON CONFLICT(request,seq) DO NOTHING`);
}
export function verifyRefunds(db) {
  return !db.prepare(`SELECT 1 FROM (
    SELECT r.id request,j.key seq,j.value->>'at' AS at,j.value->>'amount' amount,1 sign
    FROM requests r,json_each(r.receipt,'$.credits') j WHERE r.receipt IS NOT NULL
    UNION ALL SELECT request,seq,at,amount,-1 FROM refunds
  ) GROUP BY request,seq,at,amount HAVING sum(sign)!=0 LIMIT 1`).get() &&
    !db.prepare(`SELECT 1 FROM requests r WHERE r.charged + coalesce((
      SELECT sum(f.amount) FROM refunds f WHERE f.request=r.id),0) != coalesce(r.receipt->>'amount',0) LIMIT 1`).get();
}

function timestamp(q,name,fallback){
  if(!q.has(name))return fallback;
  const value=q.get(name);
  check(/^\d{1,16}$/.test(value),'时间需使用非负 Unix 毫秒');
  return integer(Number(value),name,0,Number.MAX_SAFE_INTEGER);
}
export function listRefunds(db,key,q){
  const limit=integer(Number(q.get('limit')??20),'每页条数',1,100);
  const from=timestamp(q,'from_ms',0),to=timestamp(q,'to_ms',Number.MAX_SAFE_INTEGER);
  check(from<to,'开始时间应早于结束时间');
  let sql=` FROM refunds f JOIN requests r ON r.id=f.request
    WHERE r.key=? AND r.project=? AND f.at>=? AND f.at<?`;
  const args=[key.id,key.project,from,to];
  if(q.has('model')){sql+=' AND r.model=?';args.push(modelName(q.get('model')));}
  if(q.has('request_id')){sql+=' AND r.id=?';args.push(str(q.get('request_id'),'请求编号'));}
  const all=db.get('SELECT count(*) n,cast(coalesce(sum(f.amount),0) AS TEXT) amount'+sql,...args);
  if(q.has('before')){
    const pivot=db.get('SELECT f.at,f.id'+sql+' AND f.id=?',...args,q.get('before'));
    check(pivot,'找不到该退款记录','refund_not_found',404);
    sql+=' AND (f.at,f.id)<(?,?)';args.push(pivot.at,pivot.id);
  }
  const data=db.all(`SELECT f.id,f.request request_id,f.at at_ms,f.amount,r.started started_ms,r.model,r.endpoint
    ${sql} ORDER BY f.at DESC,f.id DESC LIMIT ?`,...args,limit+1);
  const more=data.length>limit;
  if(more)data.pop();
  return {object:'list',data:data.map(row=>({...row,object:'refund',amount:usd(row.amount),currency:'USD'})),
    total_count:all.n,total_amount:usd(all.amount),currency:'USD',has_more:more,next_before:more?data.at(-1).id:null};
}
