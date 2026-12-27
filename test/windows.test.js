import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab,chat} from './helper.js';
import {authorise,refund,budgetForecast} from '../src/ledger.js';
import {calendar,parseWindows,installWindows,verifyWindows} from '../src/windows.js';
import {subscription,cycleWindow} from '../src/subscriptions.js';
import {verify} from '../scripts/backup.js';

const project='default',note='test window',unit=1e7;
async function setup(t,key={},scenario='ok'){
  const x=await lab(t,{key,fixture:{delay:30}}),a=x.browser();
  await a.setup();
  x.model([x.channel(scenario)],{rate:{mode:'request',each:'0.01'}});
  const quote=async(headers={})=>(await x.call({request:chat},'/v1/estimate',headers)).json();
  const plan=async(windows,quota='1')=>{
    const template={name:'Team',unit:'months',length:3,quota,cycle:'week',overage:'wallet',windows};
    const p=await a.ok('plans',template);
    const data={plan:p.id,planVersion:p.version,project,fallback:'pause',note,version:0};
    await a.ok('subscriptions/assign',data);
    return {template,p,data};
  };
  return {...x,a,quote,plan};
}

test('weekly budgets use Monday site midnight even through DST, leap months and year boundaries',()=>{
  const at=Date.parse('2026-03-08T16:00:00Z');
  const week=calendar(at,'America/New_York','week');
  assert.deepEqual(week,{since:Date.parse('2026-03-02T05:00:00Z'),until:Date.parse('2026-03-09T04:00:00Z')});
  assert.equal(calendar(week.until,'America/New_York','week').since,week.until);
  const start=Date.parse('2028-02-01T00:00:00+08:00');
  assert.equal(calendar(start,'Asia/Shanghai','month').until,start+29*86400000);
  assert.equal(calendar(Date.parse('2027-01-01T00:00:00Z'),'UTC','week').since,Date.parse('2026-12-28T00:00:00Z'));
  assert.deepEqual(cycleWindow({starts:at,ends:at+120*3600000,terms:{cycle:'week'}},at,'America/New_York'),{start:at,end:week.until});
  assert.throws(()=>parseWindows({quarter:'0.1'}));
  assert.throws(()=>parseWindows({week:'-1'}));
  assert.deepEqual(parseWindows({month:'',day:'0'}),{day:0});
});

test('project and per-key limits cover old keys and new keys, estimate and denial identify the same constraint',async t=>{
  const x=await setup(t,{budget:'5',windows:{day:'1',lifetime:'30'}});
  await x.a.ok('projects/default',{version:1,name:'Test',budget:'10',windows:{week:'0.02'},perKey:{day:'0.01',month:'2'}});
  const q=await x.quote();
  assert.equal(q.constraint.scope,'project_key');
  assert.equal(q.constraint.period,'day');
  assert.equal(q.available,'0.01');
  const states=await Promise.all([x.call(),x.call()]);
  assert.deepEqual(states.map(s=>s.status).sort(),[200,402]);
  const denial=(await states.find(s=>s.status===402).json()).error;
  assert.equal(denial.code,'budget_exceeded');
  assert.deepEqual(denial.constraint,q.constraint);
  assert.equal(denial.available,'0');
  assert.equal((await x.quote()).budget_ok,false);
  const u=await (await x.call(null,'/v1/usage')).json();
  assert.equal(u.windows.length,3);
  assert.deepEqual(u.windows.map(w=>w.limit),['0.01','2','30']);
  assert.equal(u.windows[0].remaining,'0');
  assert.equal(u.windows[2].reset_ms,null);
  const h={authorization:'Bearer '+x.key().token};
  assert.equal((await x.call(chat,undefined,h)).status,200);
  const h2={authorization:'Bearer '+x.key().token};
  const denied=await x.quote(h2);
  assert.equal(denied.constraint.scope,'project');
  assert.equal(denied.constraint.period,'week');
  assert.equal(denied.available,'0');
  assert.equal((await x.call(chat,undefined,h2)).status,402);
  assert.equal(x.fake.count,2);
  verify(x.db.db);
});

test('the tightest of four key windows and the model allowance is checked including open holds',async t=>{
  const x=await setup(t,{},'broken');
  const key=x.key({period:'week',budget:'1',windows:{day:'0.03',month:'1',lifetime:'2'},modelCaps:{nice:'0.01'}});
  const h={authorization:'Bearer '+key.token};
  const row=x.read(await x.call(chat,undefined,h));
  assert.equal(row.status,'review');
  const q=await x.quote(h);
  assert.equal(q.available,'0');
  assert.equal(q.constraint.scope,'model');
  assert.equal(q.constraint.period,'week');
  const u=await (await x.call(null,'/v1/usage',h)).json();
  assert.ok(u.windows.length===4&&u.windows.every(w=>w.held==='0.01'));
  assert.throws(()=>x.key({period:'week',windows:{week:'1'}}));
  assert.equal((await x.a.visit('projects/default',{version:1,name:'Test',windows:{month:'1'}})).status,400);
  const info=budgetForecast(x.db,authorise(x.db,key.token),'nice',q.constraint.reset_ms);
  assert.equal(info.available,unit);
  assert.equal(info.hard.held,0);
  verify(x.db.db);
});

test('subscription windows include wallet supplementation and stay frozen across plan changes and refunds',async t=>{
  const x=await setup(t);
  await x.a.ok('projects/default',{version:1,name:'Test',prepaid:true});
  await x.a.ok('adjust',{project,version:1,amount:'5',direction:'credit',note});
  const {template,p,data}=await x.plan({day:'0.01',week:'0.03',month:'0.1',lifetime:'0.5'},'0.004');
  await x.a.ok('plans/'+p.id,{...template,version:1,windows:{week:'1'}});
  await x.a.ok('subscriptions/assign',{...data,version:1,planVersion:2});
  const calls=await Promise.all([x.call(),x.call(chat,undefined,{authorization:'Bearer '+x.key().token})]);
  assert.deepEqual(calls.map(r=>r.status).sort(),[200,402]);
  const row=x.read(calls.find(r=>r.status===200));
  const s=subscription(x.db,project);
  assert.equal(s.charged,4e6);
  assert.equal(s.windows.length,4);
  assert.ok(s.windows.every(w=>w.spent===unit&&w.held===0));
  assert.equal((await x.quote()).constraint.scope,'subscription');
  assert.equal((await x.quote()).available,'0');
  const next=subscription(x.db,project,s.ends);
  assert.deepEqual(next.terms.windows,{week:1e9});
  assert.equal(next.windows[0].spent,0);
  const nextDay=subscription(x.db,project,s.windows[0].until);
  assert.equal(nextDay.windows[0].remaining,unit);
  assert.equal(nextDay.windows[3].spent,unit);
  refund(x.db,'owner',row.id,{expected:unit,amount:'0.006',note});
  assert.equal((await x.quote()).available,'0.006');
  const u=await (await x.call(null,'/v1/usage')).json();
  assert.equal(u.subscription.windows[3].spent,'0.004');
  assert.equal(u.subscription.windows[3].reset_ms,s.ends);
  assert.equal(verifyWindows(x.db.db),true);
  x.db.run('UPDATE subscription_daily SET held=1');
  assert.equal(verifyWindows(x.db.db),false);
  assert.throws(()=>verify(x.db.db));
  x.db.run('DELETE FROM subscription_daily');
  installWindows(x.db.db,14);
  assert.equal((await x.quote()).available,'0.006');
  verify(x.db.db);
});
