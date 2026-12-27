import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,admin,price,chat} from './helper.js';
import {refund,reconcile} from '../src/ledger.js';
import {changeSecret} from '../src/access.js';
import {budget,usd} from '../src/money.js';
const idem={'Idempotency-Key':'request-secret-tag'};
const byId='/v1/requests/';
const byTag=byId+'by-idempotency-key';
async function json(r,code=200){assert.equal(r.status,code);return r.json();}
test('断线前可按幂等标识找到在途预留，结束后读取同一编号并检查明细，不返回上游和内部备注',async t=>{
  let release,accepted;
  const ready=new Promise(resolve=>accepted=resolve);
  const pause=new Promise(resolve=>release=resolve);
  const s=await lab(t,{fixture:{override:async()=>{accepted();await pause;}}});
  const channel=s.channel('ok');
  s.model([channel],{lanes:[{channel,upstream:'private-alias',cost:price}]});
  const pending=s.call(chat,undefined,idem);
  await ready;
  const first=await json(await s.call(null,byTag,idem)).finally(release);
  assert.equal(first.status,'pending');assert.equal(first.outcome,null);
  assert.notEqual(first.billing.held,'0');assert.equal(first.billing.held,first.billing.reserved);
  const done=await pending;
  await done.text();
  assert.equal(first.id,done.headers.get('x-request-id'));
  const row=s.read(done);
  const rec=await json(await s.call(null,byId+first.id));
  assert.equal(rec.status,'ok');assert.equal(rec.outcome,'ok');
  assert.equal(rec.billing.held,'0');assert.equal(rec.billing.charged,usd(row.charged));
  assert.equal(rec.billing.funding.standard,usd(row.charged));
  assert.equal(rec.billing.lines.reduce((total,line)=>total+budget(line.amount),0),row.charged+(JSON.parse(row.receipt).uncovered||0));
  refund(s.db,admin.name,row.id,{expected:row.charged,amount:'0.000000001',note:'private-credit-note'});
  const adjusted=await json(await s.call(null,byTag,idem));
  assert.equal(adjusted.billing.before_credits,usd(row.charged));
  assert.equal(adjusted.billing.charged,usd(row.charged-1));
  assert.equal(adjusted.billing.credits[0].amount,'0.000000001');
  assert.equal((await s.call(chat,undefined,idem)).status,409);
  assert.equal(s.fake.count,1);
  for(const value of [channel,'private-alias','request-secret-tag','private-credit-note',s.k1.id,'fixture-test-only','你好','wholesale','provider','dedup','trail'])
    assert.ok(!JSON.stringify([rec,adjusted,first]).includes(value),value);
});
test('按逻辑密钥与项目隔离，换密钥后能查询轮换前的请求，游标不能指向其他密钥',async t=>{
  const s=await lab(t);s.model([s.channel()]);
  const other=s.key({name:'secondary'});
  const headers={authorization:'Bearer '+other.token,...idem};
  const response=await s.call(chat,undefined,idem),id=response.headers.get('x-request-id');
  const unknown=await json(await s.call(null,byId+'req_unknown'),404);
  for(const path of [byId+id,byTag,'/v1/requests?before='+id]){
    const absent=await json(await s.call(null,path,headers),404);
    assert.equal(absent.error.code,unknown.error.code);
  }
  assert.equal((await json(await s.call(null,'/v1/requests',headers))).data.length,0);
  assert.equal((await s.call(null,byTag)).status,400);
  const rotated=changeSecret(s.db,admin,s.k1.id,{version:1},true);
  assert.equal((await s.call(null,byId+id)).status,401);
  const found=await json(await s.call(null,byId+id,{authorization:'Bearer '+rotated.token}));
  assert.equal(found.id,id);
});
test('同毫秒分页无重复和遗漏，查询支持状态与模型过滤，人工核对保留原执行结果',async t=>{
  const s=await lab(t);s.model([s.channel('missing')]);
  const ids=[],start=Date.now();
  const fixed=t.mock.method(Date,'now',()=>start);
  for(let n=0;n<4;n++)ids.push((await s.call()).headers.get('x-request-id'));
  fixed.mock.restore();
  assert.equal(s.db.get('SELECT count(DISTINCT started) n FROM requests').n,1);
  const pages='/v1/requests?limit=2&status=review&model=nice';
  const a=await json(await s.call(null,pages));
  assert.equal(a.has_more,true);assert.equal(a.next_before,a.data[1].id);
  const b=await json(await s.call(null,pages+'&before='+a.next_before));
  assert.equal(b.has_more,false);assert.equal(b.next_before,null);
  assert.deepEqual([...a.data,...b.data].map(r=>r.id).sort(),ids.sort());
  reconcile(s.db,admin.name,ids[0],{action:'release',note:'private-release'});
  const one=await json(await s.call(null,byId+ids[0]));
  assert.equal(one.status,'released');assert.equal(one.outcome,'ok');
  assert.equal(one.billing.held,'0');assert.equal(one.billing.charged,'0');
  assert.equal(JSON.stringify(one).includes('private-release'),false);
  for(const bad of ['limit=0','limit=1000','limit=x','status=arbitrary'])assert.equal((await s.call(null,'/v1/requests?'+bad)).status,400);
});
