import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHmac} from 'node:crypto';
import {lab} from './helper.js';
import {checkoutProvider} from '../src/checkout.js';
import {wallet} from '../src/teams.js';
import {verify} from '../scripts/backup.js';
import {options} from '../src/runtime.js';

const host='https://niceapi.example.invalid';
const env=mode=>({NICEAPI_STRIPE_KEY:'sk_'+mode+'_'+'fixture'.repeat(6),NICEAPI_STRIPE_WEBHOOK_SECRET:'whsec_'+'fixture'.repeat(6),NICEAPI_STRIPE_MODE:mode});
const make=mode=>options(env(mode));
const order={project:'default',provider:'live',amount:'6.25',intent:'test-order-identity-01'};
async function shop(t,mode='live'){
  const x=await lab(t),a=x.browser();await a.setup();
  await a.ok('projects/default',{version:1,name:'Hosted test',prepaid:true});
  const config=make(mode),calls=[];
  let session,fail=false;
  // No connection to Stripe. Simulate the hosted API in memory.
  x.ctx.checkout=checkoutProvider(config,host,async (url,opts)=>{
    calls.push({url,...opts});
    if(fail)throw new Error(config.stripeKey);
    const ref=opts.body?.get('client_reference_id');
    if(!session)session={object:'checkout.session',mode:'payment',id:'cs_'+mode+'_abcde123456',livemode:mode==='live',
      status:'open',payment_status:'unpaid',currency:'usd',amount_total:625,client_reference_id:ref,
      metadata:{niceapi_order:ref},url:'https://checkout.stripe.com/c/pay/fixture'};
    return Response.json(session);
  });
  await a.ok('commerce',{version:0,project:'default',billing:'auto',checkout:true,provider:mode});
  const get=()=>session;
  const done=()=>Object.assign(session,{status:'complete',payment_status:'paid',url:null});
  const sign=(body,stamp)=>createHmac('sha256',config.stripeSecret).update(stamp+'.'+body).digest('hex');
  const notify=async (data,{age=0,change=false,bad=false,type='checkout.session.completed'}={})=>{
    const body=JSON.stringify({type,data:{object:data}}),stamp=Math.floor(Date.now()/1000)-age;
    const signature=sign(body,stamp);
    const h='t='+stamp+',v1='+'a'.repeat(64)+(bad?'':',v1='+signature);
    return fetch(x.url+'/webhooks/stripe',{method:'POST',headers:{'content-type':'application/json','stripe-signature':h},body:body+(change?' ':'')});
  };
  return {...x,a,calls,get,done,notify,fail:v=>{fail=v;}};
}
test('checkout is opt-in, requires a matching HTTPS host, explicit environment and independent signing secret',async t=>{
  assert.equal(checkoutProvider({},host),null);
  assert.throws(()=>checkoutProvider(make('live'),null),/HTTPS/);
  assert.throws(()=>checkoutProvider({...make('live'),stripeMode:'test'},host),/环境/);
  assert.throws(()=>checkoutProvider({...make('test'),stripeSecret:null},host),/Webhook/);
  const x=await lab(t),admin=x.browser();await admin.setup();
  assert.equal((await admin.visit('checkout/start',order)).status,404);
  assert.equal((await fetch(x.url+'/webhooks/stripe',{method:'POST'})).status,404);
  await admin.ok('projects/default',{version:1,name:'No provider',prepaid:true});
  assert.equal((await admin.visit('commerce',{version:0,project:'default',billing:'auto',checkout:true,provider:'test'})).status,409);
});
test('hosted checkout binds the project and integer cents, accepts only matching paid signed events and credits once',async t=>{
  const x=await shop(t);
  const start=await x.a.ok('checkout/start',order);
  assert.equal(start.url,x.get().url);
  const {body,headers,url,redirect}=x.calls[0];
  assert.equal(url,'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(redirect,'error');assert.ok(headers['idempotency-key'].endsWith(x.get().client_reference_id));
  assert.equal(body.get('line_items[0][price_data][unit_amount]'),'625');
  assert.equal(body.get('success_url'),host+'/#wallet/return/default');
  await x.a.ok('checkout/start',order);
  assert.equal(x.calls[1].method,'GET');assert.ok(x.calls[1].url.endsWith(x.get().id));
  assert.equal((await x.notify(x.get())).status,200);
  assert.equal(wallet(x.db,'default').balance,0);
  x.done();
  for(const opt of [{bad:true},{change:true},{age:301},{age:-400}])assert.equal((await x.notify(x.get(),opt)).status,400);
  for(const patch of [{amount_total:624},{id:'cs_live_morethan8'},{currency:'eur'},{livemode:false},{client_reference_id:'other'}]){
    assert.equal((await x.notify({...x.get(),...patch})).status,409);
  }
  assert.equal(wallet(x.db,'default').balance,0);
  const id=x.get().client_reference_id;
  const [r1,r2,r3]=await Promise.all([x.notify(x.get()),x.notify(x.get()),x.a.ok('checkout/sync',{id})]);
  assert.equal(r1.status,200);assert.equal(r2.status,200);assert.equal(r3.status,'settled');
  assert.equal(wallet(x.db,'default').balance,6250000000);
  assert.equal(x.db.get("SELECT count(*) n FROM movements WHERE kind='deposit'").n,1);
  assert.equal((await x.a.ok('deposits?project=default')).rows[0].status,'settled');
  verify(x.db.db);
});
test('test-mode checkout never grants credits and failed creates resume against the same idempotency key',async t=>{
  const x=await shop(t,'test');x.fail(true);
  const failure=await x.a.visit('checkout/start',{...order,provider:'test'});
  assert.equal(failure.status,502);assert.ok(!JSON.stringify(failure).includes(make('test').stripeKey));
  const row=(await x.a.ok('deposits?project=default')).rows[0];
  x.fail(false);
  const next=await x.a.ok('checkout/sync',{id:row.id});
  assert.ok(next.url);
  assert.equal(x.calls[0].headers['idempotency-key'],x.calls[1].headers['idempotency-key']);
  x.done();
  assert.equal((await x.notify(x.get())).status,200);
  assert.equal((await x.a.ok('checkout/sync',{id:row.id})).status,'test');
  assert.equal(wallet(x.db,'default').balance,0);
  verify(x.db.db);
});
test('a project cannot silently switch from test authorisation to accepting real payments',async t=>{
  const x=await shop(t,'test');
  const view=()=>x.a.ok('commerce?project=default');
  assert.equal((await view()).checkout,true);
  assert.equal((await x.a.visit('checkout/start',order)).status,409);
  x.ctx.checkout={mode:'live',create:()=>assert.fail('unapproved charge')};
  const next=await view();
  assert.equal(next.checkout,false);assert.equal(next.policy.checkout,false);
  assert.equal((await x.a.visit('checkout/start',order)).status,403);
  assert.equal((await x.a.visit('commerce',{project:'default',version:1,checkout:true,billing:'auto',provider:'test'})).status,409);
  assert.equal(x.db.get('SELECT count(*) n FROM deposits').n,0);
  await x.a.ok('commerce',{project:'default',version:1,checkout:true,billing:'auto',provider:'live'});
  assert.equal((await view()).checkout,true);
});
test('an unknown checkout cannot be recreated after pause or outside the retry window',async t=>{
  const x=await shop(t);x.fail(true);
  for(let i=0;i<5;i++)assert.equal((await x.a.visit('checkout/start',{...order,intent:order.intent+i})).status,502);
  assert.equal((await x.a.visit('checkout/start',order)).status,429);
  const {id}=x.db.get('SELECT id FROM deposits LIMIT 1');
  await x.a.ok('commerce',{project:'default',version:1,billing:'auto',checkout:false});
  assert.equal((await x.a.visit('checkout/sync',{id})).status,409);
  await x.a.ok('commerce',{project:'default',version:2,billing:'auto',checkout:true,provider:'live'});
  x.db.run('UPDATE deposits SET created=created-?',25*3600000);
  assert.equal((await x.a.visit('checkout/sync',{id})).status,409);
  assert.equal(x.calls.length,5);
  x.fail(false);
  assert.ok((await x.a.ok('checkout/start',order)).url);
  assert.equal(wallet(x.db,'default').balance,0);
});
test('a paid order waits for review if the project closes and can be reconciled after reactivation',async t=>{
  const x=await shop(t);
  await x.a.ok('checkout/start',order);x.done();
  const id=x.get().client_reference_id;
  await x.a.ok('projects/default',{version:2,name:'Held',prepaid:false});
  assert.equal((await x.notify(x.get())).status,200);
  assert.equal((await x.a.ok('deposits?queue=1')).rows[0].status,'review');
  assert.equal(wallet(x.db,'default').balance,0);
  assert.equal((await x.a.visit('deposits/decide',{id,status:'settled',project:'default',expected:625e7,decision:'force'})).status,409);
  await x.a.ok('projects/default',{version:3,name:'Active',prepaid:true});
  assert.equal((await x.a.ok('checkout/sync',{id})).status,'settled');
  assert.equal(wallet(x.db,'default').balance,625e7);
  verify(x.db.db);
});
