import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {lab,chat} from './helper.js';
import {Store} from '../src/store.js';
import {exclusive} from '../src/runtime.js';
import {baseURL,publicAddress} from '../src/transport.js';
import {windowFor} from '../src/reports.js';

test('setup token, session, same-origin enforcement, sign-out and password rotation',async t=>{
  const x=await lab(t);
  const a=x.browser(), b=x.browser();
  assert.equal((await a.ok('session')).setup,true);
  assert.equal((await a.visit('state')).status,401);
  assert.equal((await a.visit('setup',{token:'wrong'})).status,403);
  assert.equal((await a.visit('setup',{token:x.ctx.setup},{origin:'https://others.invalid'})).status,403);
  const result=await a.setup();
  assert.equal(result.user.role,'admin');assert.equal(result.setup,false);
  assert.equal((await a.visit('projects',{name:'bad'},{'x-csrf-token':'wrong'})).status,403);
  assert.equal((await b.visit('setup',{name:'other'})).status,403);
  await b.ok('login',{name:'owner',password:'testing-only-account'});
  await a.ok('password',{current:'testing-only-account',password:'replacement-test-password'});
  assert.equal((await b.visit('state')).status,401);
  assert.equal((await b.visit('login',{name:'owner',password:'testing-only-account'})).status,401);
  assert.ok((await a.ok('state')).users.length);
  await a.ok('logout',{});
  assert.equal((await a.visit('state')).status,401);
});
test('project isolation applies to search, CSV, key edits, pricing and receipts',async t=>{
  const x=await lab(t), a=x.browser(), b=x.browser();
  await a.setup();
  const project=(await a.ok('projects',{name:'Private'})).id;
  x.model([x.channel()]);
  const hidden=await x.call();
  const visible=await a.ok('keys',{name:'=unsafe CSV',project,budget:'1'});
  const own=await x.call(chat,undefined,{authorization:'Bearer '+visible.token});
  const h=hidden.headers.get('x-request-id'),o=own.headers.get('x-request-id');
  const data={name:'reader',password:'sample-reader-password',role:'viewer',project};
  const u=await a.ok('users',data);
  await b.ok('login',data);
  const state=await b.ok('state');
  const text=JSON.stringify(state);
  for(const value of [x.k1.id,visible.token,x.fake.url,'fixture-test-only','channels','lanes','password']) assert.ok(!text.includes(value),value);
  assert.equal(state.keys.length,1);assert.equal(state.projects.length,1);
  assert.equal((await b.ok('overview')).summary.requests,1);
  assert.equal((await b.ok('logs?project=default')).count,0);
  assert.equal((await b.visit('logs/'+h)).status,403);
  const receipt=await b.ok('logs/'+o);
  assert.equal(receipt.charged,292000);
  assert.equal(receipt.trail,undefined);assert.equal(receipt.upstream,undefined);
  const csv=await b.ok('export.csv');
  assert.ok(csv.includes(o)&&!csv.includes(h)&&csv.includes("'=unsafe CSV"));
  for(const [path,body] of [['keys',{}],['models/preview',{}],['users',{}],['audit'],['logs?channel=bogus'],['logs/'+o+'/refund',{}]]) {
    assert.equal((await b.visit(path,body)).status,403,path);
  }
  await a.ok('users/'+u.id,{...data,password:'',role:'member'});
  assert.equal((await b.visit('state')).status,401);
  await b.ok('login',data);
  assert.equal((await b.visit('keys',{project:'default',name:'forbidden'})).status,403);
  assert.ok((await b.ok('keys',{project,name:'another'})).token);
  assert.ok(!JSON.stringify(await a.ok('audit')).includes(visible.token));
});
test('channel credential encryption, no re-targeting, discovery and simulation do not relay a paid request',async t=>{
  const x=await lab(t), a=x.browser();await a.setup();
  const ch=x.channel();
  const row=x.db.get('SELECT * FROM channels WHERE id=?',ch);
  assert.ok(!row.secret.includes('fixture-test-only'));
  assert.throws(()=>x.db.vault.open(row.secret,'different-id'));
  assert.equal((await a.visit('channels/'+ch,{...row,url:x.fake.url+'/new'})).status,400);
  const d=await a.ok('channels/'+ch+'/discover',{version:1});
  assert.ok(d.models.includes('nova'));assert.equal(x.fake.count,1);
  x.model([ch]);
  const plan=await a.ok('models/simulate',{name:'nice',sample:{input:100}});
  assert.equal(plan.receipt.amount,100000);assert.equal(plan.plan[0].share,1);
  assert.ok(!JSON.stringify(plan).includes(row.secret));
  assert.equal((await a.ok('models/simulate',{name:'nice',exclude:[ch]})).plan[0].reason,'simulated');
  assert.equal(x.fake.count,1);
  assert.equal((await a.visit('channels/'+ch+'/archive',{version:1})).status,400);
  const output=await a.ok('state');
  assert.ok(!JSON.stringify(output).includes(row.secret));
});
test('reconciliation, credit, immutable outcome and calendar filters',async t=>{
  const x=await lab(t), a=x.browser();await a.setup();
  x.model([x.channel('missing')]);
  const r=await x.call();
  const id=r.headers.get('x-request-id');
  assert.equal((await a.ok('overview')).totalReview,1);
  await a.ok('logs/'+id+'/review',{action:'confirm',note:'核对供应商账单',usage:{input:120,output:5}});
  const rec=await a.ok('logs/'+id);
  assert.equal(rec.status,'confirmed');assert.equal(rec.outcome,'ok');
  assert.equal(rec.charged,140000);
  const data={expected:rec.charged,note:'客服核实差额',amount:'0.00012'};
  await a.ok('logs/'+id+'/refund',data);
  assert.equal((await a.visit('logs/'+id+'/refund',data)).status,409);
  const stats=await a.ok('overview?group=key&range=7d');
  assert.equal(stats.summary.success,1);
  assert.equal(stats.summary.charged,20000);assert.equal(stats.totalReview,0);
  assert.equal((await a.ok('logs?range=custom&from=2000-01-01&to=2000-01-01')).count,0);
  assert.equal((await a.visit('logs?range=custom&from=2025-02-29&to=2025-03-01')).status,400);
});
test('calendar days follow the configured time zone, including DST transitions',()=>{
  for(const [date,hours] of [['2025-03-09',23],['2025-11-02',25]]) {
    const [a,b]=windowFor(new URLSearchParams({range:'custom',from:date,to:date}),'America/New_York');
    assert.equal((b-a)/3600000,hours);
  }
});
test('address rules reject local, link-local, reserved and credential-bearing URLs by default',()=>{
  for(const v of ['127.0.0.1','::1','::ffff:127.0.0.1','169.254.169.254','10.0.1.1','fe80::1','2001:db8::1','fc00::1','0.0.0.0','192.168.1.12']) assert.equal(publicAddress(v),false,v);
  for(const v of ['https://127.1/v1','https://[::1]','https://a:b@example.org','http://example.org','https://example.org/?key=x']) assert.throws(()=>baseURL(v),v);
  assert.equal(baseURL('http://127.0.0.1:9000/v1/',new Set(['http://127.0.0.1:9000'])),'http://127.0.0.1:9000/v1');
});
test('exclusive instance, restart, persistent zone and wrong encryption key protection',t=>{
  const dir=mkdtempSync(join(tmpdir(),'niceapi-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let unlock=exclusive(dir);
  assert.throws(()=>exclusive(dir));
  const db=new Store({dir,zone:'UTC'});
  db.close();unlock();
  unlock=exclusive(dir);
  try {
    const restored=new Store({dir,zone:'America/New_York'});assert.equal(restored.zone,'UTC');restored.close();
    assert.equal(readFileSync(join(dir,'master.key')).length,32);
    assert.throws(()=>new Store({dir,master:'a'.repeat(43)}),/主密钥与数据不匹配/);
  } finally { unlock(); }
});
