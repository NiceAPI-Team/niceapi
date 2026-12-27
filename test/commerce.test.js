import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab,chat} from './helper.js';
import {wallet} from '../src/teams.js';
import {verify} from '../scripts/backup.js';
import {refund} from '../src/ledger.js';
import {subscription} from '../src/subscriptions.js';
import {dateKey,periodStart} from '../src/lib.js';

const project='default',intent='qa-one-purchase-00001',note='billing approval';
const fields={project,requests:true,billing:'auto',version:0,plans:true};
async function setup(t,{quota='0.02',price='2',overage='wallet',enabled=true}={}){
  const x=await lab(t);
  const admin=x.browser();await admin.setup();
  x.model([x.channel()],{rate:{mode:'request',each:'0.01'}});
  await admin.ok('projects/default',{version:1,name:'Studio',prepaid:true});
  const key=await admin.ok('plans',{name:'Dev',quota,price,cycle:'day',length:1,unit:'months',overage});
  const offer={project,plan:key.id,planVersion:key.version};
  const credit=amount=>admin.ok('adjust',{project,amount,direction:'credit',version:wallet(x.db,project).version,note});
  if(enabled)await admin.ok('commerce',fields);
  const join=async role=>{
    const client=x.browser(),invite=await admin.ok('invitations',{project,role,hours:1});
    await client.ok('join',{name:role,password:'qa-users-only-001',token:invite.token});
    return client;
  };
  const preview=async(user=admin)=>{
    const p=await user.ok('purchase/preview',offer);
    return {...p,queued:p.terms.queued,confirmed:true,intent};
  };
  const buy=async(user=admin)=>user.ok('purchase/confirm',await preview(user));
  return {...x,admin,credit,offer,buy,preview,join};
}
test('manual top-ups bind the requesting user and project, duplicate approval credits only once',async t=>{
  const x=await setup(t),member=await x.join('member'),viewer=await x.join('viewer');
  const data={project,note,amount:'2.55',intent};
  assert.equal((await viewer.visit('deposits',data)).status,403);
  assert.equal((await member.visit('deposits',{...data,amount:'1.003'})).status,400);
  const first=await member.ok('deposits',data);
  assert.deepEqual(await member.ok('deposits',data),first);
  assert.equal((await member.visit('deposits',{...data,amount:'15'})).status,409);
  assert.equal(wallet(x.db,project).balance,0);
  assert.equal((await x.admin.ok('state')).depositQueue,1);
  assert.equal((await viewer.ok('deposits?project=default')).rows.length,0);
  assert.equal((await member.visit('deposits?queue=1')).status,403);
  const orders=await x.admin.ok('deposits?queue=1');
  assert.equal(orders.rows[0].applicant,'member');
  const approval={id:first.id,status:'settled',decision:'approved by QA',expected:255e7,project};
  assert.equal((await member.visit('deposits/decide',approval)).status,403);
  assert.equal((await x.admin.visit('deposits/decide',{...approval,expected:50})).status,409);
  const r=await Promise.all([1,2].map(()=>x.admin.visit('deposits/decide',approval)));
  assert.deepEqual(r.map(x=>x.status).sort(),[200,409]);
  assert.equal(wallet(x.db,project).balance,255e7);
  assert.equal((await x.admin.ok('state')).depositQueue,0);
  const history=await member.ok('deposits?project=default');
  assert.equal(history.rows[0].status,'settled');
  assert.ok(!Object.hasOwn(history.rows[0],'applicant'));
  assert.equal((await viewer.ok('movements?project=default&kind=deposit&range=month')).rows.length,1);
  assert.equal((await x.admin.ok('commerce?project=default')).tally.incoming,255e7);
  verify(x.db.db);
  x.db.run('UPDATE deposits SET amount=1000000000');
  assert.throws(()=>verify(x.db.db),/订单与项目钱包流水/);
});
test('wallet CSV matches the billing calendar and active filters, excluding private notes and unrelated projects',async t=>{
  const x=await setup(t),viewer=await x.join('viewer');
  await x.credit('11.25');
  const month=periodStart(Date.now(),x.db.zone);
  x.db.run('UPDATE movements SET at=? WHERE kind=?',month-1,'credit');
  await x.admin.ok('adjust',{project,amount:'0.000000001',direction:'debit',version:wallet(x.db,project).version,note:'=private text'});
  assert.equal((await x.admin.ok('commerce?project=default')).tally.deductions,1);
  const date=dateKey(Date.now(),x.db.zone);
  const selected='?project=default&kind=debit&range=custom&from='+date+'&to='+date;
  const rows=(await viewer.ok('movements'+selected)).rows;
  assert.equal(rows.length,1);assert.equal(rows[0].balance,11249999999);assert.ok(!('note' in rows[0]));
  const csv=await viewer.ok('movements.csv'+selected);
  assert.equal(csv.trim().split('\r\n').length,2);
  assert.ok(csv.includes('"debit",-0.000000001,11.249999999,'));
  assert.ok(csv.includes(rows[0].ref));
  assert.doesNotMatch(csv,/owner|private|actor|note/);
  const previous=await viewer.ok('movements.csv?project=default&range=previous');
  assert.ok(previous.includes('"credit",11.25,11.25,'));assert.ok(!previous.includes('debit'));
  const other=await x.admin.ok('projects',{name:'Unrelated',prepaid:true});
  assert.equal((await viewer.visit('movements.csv?project='+other.id)).status,403);
  assert.equal((await viewer.visit('movements.csv?project=default&range=custom&from=2025-01-01&to=2026-10-01')).status,400);
  assert.equal((await viewer.visit('movements.csv?project=default&kind=other')).status,400);
  const all=await viewer.ok('movements.csv?project=default');
  assert.ok(all.indexOf('"credit"')<all.indexOf('"debit"'));
  verify(x.db.db);
});
test('oversized CSV is rejected instead of silently truncating a wallet statement',async t=>{
  const x=await setup(t);
  x.db.run(`WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<10001)
    INSERT INTO movements(project,at,actor,kind,amount,balance,ref,note)
    SELECT 'default',?,'owner','credit',1,n,'top-'||n,'internal' FROM nums`,Date.now());
  const page=await x.admin.ok('movements?project=default');
  assert.equal(page.rows.length,50);assert.equal(page.more,true);
  assert.equal((await x.admin.visit('movements.csv?project=default')).status,400);
});
test('cancellation and rejection are terminal, a request alone cannot add funds',async t=>{
  const x=await setup(t),member=await x.join('member');
  for(const status of ['cancelled','declined']){
    const order=await member.ok('deposits',{project,amount:'50',note,intent:intent+status});
    const decide={id:order.id,status,decision:'rejected'};
    await (status==='cancelled'?member:x.admin).ok('deposits/decide',decide);
    assert.equal((await x.admin.visit('deposits/decide',{...decide,status:'settled',expected:50e9,project})).status,409);
  }
  assert.equal(wallet(x.db,project).balance,0);
  verify(x.db.db);
});
test('self-service and requests default to off, scoped purchasing previews the queue and accepts a retry',async t=>{
  const x=await setup(t,{enabled:false}),member=await x.join('member'),viewer=await x.join('viewer');
  const get=()=>member.ok('commerce?project=default');
  assert.deepEqual((await get()).offers,[]);
  assert.equal((await member.visit('purchase/preview',x.offer)).status,403);
  assert.equal((await member.visit('deposits',{project,amount:'1',note,intent})).status,403);
  assert.equal((await member.visit('commerce',fields)).status,403);
  const other=await x.admin.ok('projects',{name:'Other',prepaid:true});
  assert.equal((await member.visit('commerce?project='+other.id)).status,403);
  await x.admin.ok('commerce',fields);
  assert.equal((await x.admin.visit('commerce',fields)).status,409);
  assert.equal((await viewer.visit('purchase/preview',x.offer)).status,403);
  assert.equal((await get()).offers[0].terms.price,2e9);
  assert.equal((await member.visit('purchase/confirm',await x.preview(member))).status,402);
  assert.equal(subscription(x.db,project),null);
  await x.credit('5');
  const order=await x.preview(member);
  assert.equal((await member.visit('purchase/confirm',{...order,amount:1})).status,409);
  assert.equal((await member.visit('purchase/confirm',{...order,confirmed:false})).status,400);
  const [r,s]=await Promise.all([1,2].map(()=>member.ok('purchase/confirm',order)));
  assert.equal(r.id,s.id);assert.ok(r.repeated||s.repeated);
  assert.equal(wallet(x.db,project).balance,3e9);
  const next=await x.preview(member);
  assert.ok(next.queued);
  const queued=await member.ok('purchase/confirm',{...next,intent:intent+'2'});
  assert.equal(queued.starts,subscription(x.db,project).ends);
  assert.equal(wallet(x.db,project).available,1e9);
  assert.equal((await member.ok('movements?project=default&kind=purchase')).rows.length,2);
  assert.equal((await get()).tally.purchases,4e9);
  verify(x.db.db);
});
test('a price change, project reconfiguration or balance update invalidates an unconfirmed order',async t=>{
  const x=await setup(t);await x.credit('10');
  const failed=async(p)=>assert.equal((await x.admin.visit('purchase/confirm',p)).status,409);
  const old=await x.preview();await x.credit('1');await failed(old);
  const current=await x.preview();await x.admin.ok('commerce',{...fields,version:1,plans:false});await failed(current);
  const fresh=await x.preview();
  await x.admin.ok('plans/'+x.offer.plan,{version:1,name:'Dev',quota:'15',price:'3'});
  await failed(fresh);
  assert.equal(wallet(x.db,project).balance,11e9);
  assert.equal(subscription(x.db,project),null);
  verify(x.db.db);
});
test('a wallet-only policy blocks unusable purchases, including a stale confirmation',async t=>{
  const x=await setup(t);await x.credit('10');
  const draft=await x.preview();
  await x.admin.ok('commerce',{...fields,version:1,billing:'wallet'});
  assert.equal((await x.admin.visit('purchase/preview',x.offer)).status,409);
  assert.equal((await x.admin.visit('purchase/confirm',draft)).status,409);
  assert.equal(wallet(x.db,project).balance,10e9);
  assert.equal(subscription(x.db,project),null);
});
test('all four billing choices keep quotes, debit, plan limits and reversals consistent',async t=>{
  const x=await setup(t,{quota:'0.006'});await x.credit('3');await x.buy();
  const change=(billing,version)=>x.admin.ok('commerce',{...fields,billing,version});
  async function run(plan,prepaid) {
    const quote=await (await x.call({request:chat},'/v1/estimate')).json();
    assert.equal(quote.subscription_reserve,plan);
    assert.equal(quote.wallet_reserve,prepaid);
    const res=await x.call();assert.equal(res.status,200);
    const row=x.read(res);
    const {funding}=await x.admin.ok('logs/'+row.id);
    assert.equal(funding.covered,Number(plan)*1e9);
    assert.equal(funding.wallet,Number(prepaid)*1e9);
    refund(x.db,'owner',row.id,{expected:row.charged,amount:'0.01',note});
    assert.equal(wallet(x.db,project).balance,1e9);
    assert.equal(subscription(x.db,project).available,6e6);
    verify(x.db.db);
  }
  await run('0.006','0.004');
  await change('prefer_wallet',1);await run('0','0.01');
  await change('wallet',2);await run('0','0.01');
  await change('plan',3);assert.equal((await x.call()).status,402);
  assert.equal(wallet(x.db,project).balance,1e9);
});
test('wallet priority cannot defeat a subscription that forbids fallback, nor an expiration pause',async t=>{
  const x=await setup(t,{quota:'0.003',overage:'stop'});await x.credit('5');await x.buy();
  await x.admin.ok('commerce',{...fields,billing:'prefer_wallet',version:1});
  assert.equal((await x.call()).status,402);
  await x.admin.ok('commerce',{...fields,billing:'wallet',version:2});
  assert.equal((await x.call()).status,403);
  await x.admin.ok('subscriptions/stop',{project,version:1,note,fallback:'pause'});
  assert.equal((await x.call()).status,403);
  assert.equal(wallet(x.db,project).balance,3e9);
});
