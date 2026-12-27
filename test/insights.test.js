import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {lab,admin,chat,price} from './helper.js';
import {refund} from '../src/ledger.js';
import {verifyRefunds,refundIndex} from '../src/refunds.js';
import {verify} from '../scripts/backup.js';
import {day,dateKey,dateStart,now} from '../src/lib.js';
import {windowFor} from '../src/reports.js';
import {priorPeriod} from '../src/insights.js';
const issue=(s,request,note='internal accounting')=>refund(s.db,admin.name,request,
  {expected:s.read(request).charged,note,amount:'0.000000001'}).refundId;
async function send(s,headers={},body=chat){
  const res=await s.call(body,undefined,headers);
  await res.text();
  assert.equal(res.status,200);
  return res.headers.get('x-request-id');
}
test('每笔退款只冲减一次，按退款到账与原请求日期分别对账，收据索引可升级和核验',async t=>{
  const s=await lab(t),a=s.browser(),db=s.db;
  await a.setup();
  const ch=s.channel();
  s.model([ch],{lanes:[{channel:ch,upstream:'private',cost:price}]});
  const today=dateKey(now(),db.zone),yesterday=dateKey(dateStart(today,db.zone)-1,db.zone);
  const start=dateStart(yesterday,db.zone)+day/2;
  t.mock.timers.enable({apis:['Date'],now:start});
  const id=await send(s);
  const original=s.read(id).charged;
  t.mock.timers.reset();
  const ids=[issue(s,id),issue(s,id)];
  const d=await a.ok('insights?range=today');
  assert.equal(d.summary.requests,0);assert.equal(d.summary.charged,0);
  assert.equal(d.posted.amount,2);assert.equal(d.posted.requests,1);assert.equal(d.posted.n,2);
  const period='range=custom&from='+yesterday+'&to='+yesterday;
  const e=await a.ok('insights?group=channel&'+period);
  const bill=e.summary;
  assert.equal(bill.charged,original-2);assert.equal(bill.gross,original);assert.equal(bill.refunded,2);
  assert.equal(bill.cost,original);assert.equal(bill.margin,-2);assert.equal(bill.costSamples,1);
  assert.equal(e.groups[0].id,ch);assert.equal(e.posted.n,0);
  assert.equal(e.traffic.reduce((a,b)=>a+b),1);
  const byOrigin=await a.ok('refunds?basis=original&'+period);
  assert.deepEqual(byOrigin.rows.map(r=>r.id).sort(),ids.sort());
  assert.equal((await a.ok('refunds?'+period)).n,0);
  const logs=await a.ok('logs?charge=refunded&'+period);
  assert.equal(logs.rows[0].refunded,2);assert.equal(logs.totals.refunded,2);
  assert.equal(logs.totals.charged,bill.charged);
  const csv=await a.ok('export.csv?'+period);
  assert.ok(csv.includes('grossUSD,refundedUSD,chargedUSD')&&csv.includes('0.000000002'));
  assert.equal(verify(db.db).charged,original-2);
  db.run('DELETE FROM refunds WHERE request=?',id);
  assert.throws(()=>verify(db.db),/退款/);
  refundIndex(db.db,12);
  assert.ok(verifyRefunds(db.db));
  assert.equal((await a.ok('refunds?range=all')).n,2);
  db.run('UPDATE refunds SET amount=amount+1');
  assert.equal(verifyRefunds(db.db),false);
});

test('按密钥隔离退款流水和总额，同毫秒游标可连续翻页，筛选只接受有效日期',async t=>{
  const s=await lab(t);
  s.model([s.channel()]);
  const other=s.key({name:'unrelated'}),h={authorization:'Bearer '+other.token};
  const id=await send(s);
  const ids=[issue(s,id),issue(s,id),issue(s,id)];
  const oid=await send(s,h),external=issue(s,oid);
  s.db.run('UPDATE refunds SET at=1290300');
  const seen=[];
  const query='?from_ms=1290300&to_ms=1290301&limit=1&model=nice&request_id='+id;
  let cursor='';
  do{
    const r=await s.call(null,'/v1/refunds'+query+cursor);
    assert.equal(r.status,200);
    const body=await r.json();
    assert.equal(body.total_count,3);assert.equal(body.total_amount,'0.000000003');
    assert.equal(body.data[0].request_id,id);
    assert.equal(body.data[0].amount,'0.000000001');
    assert.equal(body.data[0].at_ms,1290300);
    const raw=JSON.stringify(body);
    for(const value of [external,oid,'internal accounting','provider','private',s.k1.id])assert.ok(!raw.includes(value));
    seen.push(body.data[0].id);
    cursor=body.next_before?'&before='+body.next_before:'';
  }while(cursor&&seen.length<5);
  assert.deepEqual(seen.sort(),ids.sort());
  for(const path of ['?from_ms=1290301','?to_ms=1290300','?model=unknown','?request_id='+oid]){
    const page=await (await s.call(null,'/v1/refunds'+path)).json();
    assert.equal(page.total_count,0);
  }
  for(const query of ['to_ms=NaN','from_ms=-1','to_ms=12.5','from_ms=30&to_ms=30','limit=0'])
    assert.equal((await s.call(null,'/v1/refunds?'+query)).status,400);
  assert.equal((await s.call(null,'/v1/refunds?before='+external)).status,404);
  assert.equal((await s.call(null,'/v1/refunds?before='+ids[0],h)).status,404);
});

test('磁盘报表线程读取一致快照，项目成员可导出自己的退款，无法推断采购、渠道或其他项目',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'niceapi-reports-'));
  const s=await lab(t,{app:{memory:false,dir}});
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const a=s.browser(),b=s.browser();await a.setup();
  const project=(await a.ok('projects',{name:'Budget'})).id;
  const ch=s.channel();
  s.model([ch],{lanes:[{channel:ch,upstream:'secret-operator',cost:price}]});
  const key=await a.ok('keys',{name:'=CSV',project});
  const other=await send(s),own=await send(s,{authorization:'Bearer '+key.token});
  issue(s,other);issue(s,own);
  const user={name:'invoice',password:'invoice-only-project',project,role:'viewer'};
  await a.ok('users',user);await b.ok('login',user);
  const [all,one,empty]=await Promise.all([a.ok('insights?range=all'),b.ok('insights?range=all&group=key'),b.ok('logs?range=all&project=default')]);
  assert.ok(s.ctx.reports.worker);assert.equal(all.posted.amount,2);assert.equal(one.posted.amount,1);
  assert.equal(one.summary.credits,1);assert.equal(empty.totals.refunded,0);
  assert.equal(all.summary.costSamples,2);
  assert.equal(one.summary.cost,undefined);assert.equal(one.groups[0].id,key.id);
  const csv=await b.ok('refunds.csv?range=all');
  assert.ok(csv.includes("'=CSV")&&csv.includes(own));
  const visible=JSON.stringify([csv,one,await b.ok('refunds?range=all')]);
  for(const value of [other,ch,'secret-operator','costSamples','internal accounting','channelName',s.k1.id])assert.ok(!visible.includes(value),value);
  assert.equal((await b.visit('insights?group=channel')).status,400);
  for(const path of ['insights','refunds','refunds.csv'])assert.equal((await b.visit(path+'?channel='+ch)).status,403);
  assert.equal((await b.visit('insights?range=custom&from=bad')).status,400);
  assert.equal((await b.ok('overview?range=all')).summary.requests,1);
});
test('跨夏令时对比自然日，有成功样本才列分位值，缓存读写和失败都可复核',async t=>{
  const zone='America/New_York';
  for(const [date,hours] of [['2025-03-10',23],['2025-11-03',25]]){
    const range=windowFor(new URLSearchParams({range:'custom',from:date,to:date}),zone);
    const [a,b]=priorPeriod('custom',zone,...range);
    assert.equal(b,range[0]);assert.equal((b-a)/3600000,hours);
  }
  const s=await lab(t),a=s.browser();
  await a.setup();s.model([s.channel()]);
  const ids=[];
  for(const ms of [10,50,70,110]){
    const request=await send(s);
    ids.push(request);
    s.db.run(`UPDATE requests SET stream=1,elapsed=?,ttft=?,input=100,cached=50,
      trail=?,usage=? WHERE id=?`,ms+100,ms,JSON.stringify([{tps:200-ms}]),JSON.stringify({read:50,input:20,write:20,write1h:10,output:48}),request);
  }
  const fail=await send(s);
  s.db.run("UPDATE requests SET status='failed',outcome='failed',error='upstream_503',http=503,ttft=999 WHERE id=?",fail);
  const q='?range=all&stream=1&endpoint=chat';
  const d=await a.ok('insights'+q),e=await a.ok('insights?range=all');
  assert.equal(e.summary.failed,1);assert.equal(e.errorCount,1);assert.equal(e.errors[0].code,'upstream_503');
  assert.equal((await a.ok('logs?range=all&error=upstream_503')).count,1);
  assert.equal(d.summary.requests,4);assert.equal(d.summary.writes,80);assert.equal(d.summary.write1h,40);
  assert.equal(d.summary.cacheRatio,0.5);assert.equal(d.summary.cacheHits,4);
  assert.equal(d.quality.tps.p10,90);assert.equal(d.quality.elapsed.p95,210);
  assert.deepEqual(e.quality.ttft,{n:4,p10:10,p50:50,p90:110,p95:110,p99:110});
  assert.equal(d.points.reduce((n,r)=>r.requests+n,0),4);
  assert.equal(d.previous,null);
  assert.equal((await a.ok('insights'+q+'&status=review')).quality.ttft.p50,null);
  assert.equal((await a.visit('insights?sort=bad')).status,400);
});
