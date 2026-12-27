import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab,chat} from './helper.js';
import {subscription,assign,termEnd,cycleWindow,timeline} from '../src/subscriptions.js';
import {admin} from './helper.js';
import {wallet} from '../src/teams.js';
import {verify} from '../scripts/backup.js';
import {refund,reconcile} from '../src/ledger.js';

const project='default',note='test agreement';
async function setup(t,{quota='0.01',scenario,delay=0,overage='stop',prepaid=false}={}) {
  const x=await lab(t,{fixture:{delay}}),a=x.browser();
  await a.setup();
  x.model([x.channel(scenario)],{rate:{mode:'request',each:'0.01'}});
  const template={name:'Team',unit:'months',length:1,quota,cycle:'hours',hours:5,overage};
  const p=await a.ok('plans',template);
  const data={plan:p.id,planVersion:p.version,project,fallback:'pause',note,version:0};
  if(prepaid) {
    await a.ok('projects/default',{version:1,name:'Test',prepaid:true});
    await a.ok('adjust',{project,version:1,amount:'0.02',direction:'credit',note});
  }
  return {...x,a,data,template};
}

test('calendar terms keep the anchor across short months, cycles follow civil day at DST changes',()=>{
  const start=Date.parse('2028-01-31T02:00:00.123Z'),terms={unit:'months',length:1};
  const end=termEnd(start,terms,'Asia/Shanghai');
  assert.equal(end,Date.parse('2028-02-29T02:00:00.123Z'));
  assert.equal(termEnd(end,terms,'Asia/Shanghai',31),Date.parse('2028-03-31T02:00:00.123Z'));
  const at=Date.parse('2026-03-08T16:00:00Z');
  const sub={starts:at-70*86400000,ends:at+70*86400000,terms:{cycle:'day'}};
  const cycle=cycleWindow(sub,at,'America/New_York');
  assert.equal(cycle.end-cycle.start,23*3600000);
  sub.terms.cycle='month';
  assert.equal(cycleWindow(sub,at,'America/New_York').end,Date.parse('2026-04-01T04:00:00Z'));
});

test('preview has no side effects, queued renewals preserve snapshots, pause at expiry and resume project rules',async t=>{
  const {db,a,data,template}=await setup(t);
  const start=Date.parse('2028-01-31T02:00:00Z');
  const preview=assign(db,'owner',data,true,start);
  assert.equal(preview.ends,Date.parse('2028-02-29T02:00:00Z'));
  assert.equal(subscription(db,project,start),null);
  const first=assign(db,'owner',data,false,start);
  assert.throws(()=>assign(db,'owner',data,false,start),{code:'conflict'});
  await a.ok('plans/'+data.plan,{...template,version:1,quota:'0.05'});
  assert.throws(()=>assign(db,'owner',{...data,version:1},false,start),{code:'conflict'});
  const next=assign(db,'owner',{...data,version:1,planVersion:2},false,start+1);
  assert.equal(next.starts,first.ends);
  assert.equal(next.ends,Date.parse('2028-03-31T02:00:00Z'));
  assert.equal(subscription(db,project,first.ends-1).terms.quota,10000000);
  assert.equal(subscription(db,project,first.ends).terms.quota,50000000);
  assert.ok(subscription(db,project,next.ends).paused);
  assert.equal((await a.ok('subscriptions/stop',{project,version:2,note,fallback:'base'})).count,2);
  assert.ok(!subscription(db,project,next.ends).paused);
  assert.equal(timeline(db,admin,project).terms.length,2);
});

test('concurrent key calls share a single cycle and cannot spend its last unit twice',async t=>{
  const x=await setup(t,{delay:30,prepaid:true});
  await x.a.ok('subscriptions/assign',x.data);
  const calls=await Promise.all([x.call(),x.call(chat,undefined,{authorization:'Bearer '+x.key().token})]);
  assert.deepEqual(calls.map(r=>r.status).sort(),[200,402]);
  assert.equal((await calls.find(r=>r.status===402).json()).error.code,'subscription_limit');
  assert.equal(x.fake.count,1);
  assert.equal(wallet(x.db,project).balance,20000000);
  const u=await (await x.call(null,'/v1/usage')).json();
  assert.equal(u.subscription.available,'0');
  const cycle=subscription(x.db,project);
  assert.equal(cycle.charged,10000000);
  assert.equal(subscription(x.db,project,cycle.end).available,10000000);
  verify(x.db.db);
  await x.a.ok('subscriptions/stop',{project,version:1,note,fallback:'pause'});
  assert.equal((await x.call()).status,403);
  await x.a.ok('subscriptions/stop',{project,version:2,note,fallback:'base'});
  assert.equal((await x.call()).status,200);
  assert.equal(wallet(x.db,project).balance,10000000);
});

test('a split debit and partial refunds restore the original wallet before the original allowance',async t=>{
  const x=await setup(t,{quota:'0.004',prepaid:true,overage:'wallet'});
  const before=await x.a.ok('subscriptions/preview',x.data);
  assert.equal(before.queued,false);
  assert.equal(subscription(x.db,project),null);
  await x.a.ok('subscriptions/assign',x.data);
  const preview=await (await x.call({request:chat},'/v1/estimate')).json();
  assert.equal(preview.subscription_reserve,'0.004');
  assert.equal(preview.wallet_reserve,'0.006');
  const r=await x.call(),row=x.read(r);
  const receipt=await x.a.ok('logs/'+row.id);
  assert.equal(receipt.funding.covered,4000000);
  assert.equal(receipt.funding.wallet,6000000);
  assert.equal(wallet(x.db,project).balance,14000000);
  refund(x.db,'owner',row.id,{expected:10000000,amount:'0.005',note});
  assert.equal(wallet(x.db,project).balance,19000000);
  assert.equal(subscription(x.db,project).available,0);
  await x.a.ok('subscriptions/stop',{project,version:1,note,fallback:'base'});
  await x.a.ok('subscriptions/assign',{...x.data,version:2});
  refund(x.db,'owner',row.id,{expected:5000000,amount:'0.003',note});
  assert.equal(wallet(x.db,project).balance,20000000);
  const cycles=timeline(x.db,admin,project);
  assert.equal(cycles.cycles[0].charged,2000000);
  assert.equal(cycles.current.available,4000000);
  assert.equal(cycles.current.charged,0);
  verify(x.db.db);
});

test('review holds survive term changes and are released only to their original sources',async t=>{
  const x=await setup(t,{quota:'0.005',scenario:'broken',overage:'wallet',prepaid:true});
  await x.a.ok('subscriptions/assign',x.data);
  const r=await x.call(),row=x.read(r);
  assert.equal(row.status,'review');
  assert.equal(wallet(x.db,project).held,5000000);
  assert.equal(subscription(x.db,project).held,5000000);
  verify(x.db.db);
  await x.a.ok('subscriptions/stop',{project,version:1,note,fallback:'base'});
  reconcile(x.db,'owner',row.id,{action:'release',note});
  assert.equal(wallet(x.db,project).held,0);
  assert.equal(x.db.get('SELECT held FROM cycles').held,0);
  verify(x.db.db);
});

test('members can inspect their plan, never private notes, other projects, or plan administration',async t=>{
  const x=await setup(t),b=x.browser();
  await x.a.ok('subscriptions/assign',x.data);
  const info={name:'visible',role:'member',project,password:'example-password-here'};
  await x.a.ok('users',info);
  await b.ok('login',info);
  const state=await b.ok('subscriptions?project=default');
  assert.equal(state.terms[0].note,undefined);
  assert.equal(state.terms[0].actor,undefined);
  assert.equal((await b.visit('subscriptions?project=elsewhere')).status,403);
  assert.equal((await b.visit('subscriptions/assign',x.data)).status,403);
  assert.equal((await b.visit('plans')).status,403);
});
