import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Router} from '../src/router.js';
import {speed} from '../src/performance.js';

const route=(channel,weight=100,priority=1)=>({channel,upstream:'chat',weight,priority,
  target:{id:channel,parallel:8,enabled:true,limits:{}}});
const lanes=[route('a'),route('b')];
const adaptive={policy:'adaptive',tuning:{minSamples:3,explore:0,maxLatency:1200,minSpeed:15}};
function samples(r,name,latency,tps,kind='ok',n=5) {
  for(let i=0;i<n;i++) r.observed.add(name,'chat',{kind,stream:true,latency,tps,elapsed:latency+500});
}
test('weighted route share, zero weight, distinct fallback and sticky stability',()=>{
  let i=19;
  const r=new Router(()=>((i=i*16807%2147483647)/2147483647));
  const rows=[route('a',80),route('b',20),route('c',0),route('d',200,0)];
  let a=0;
  for(let j=0;j<4000;j++) {
    const plan=r.plan({policy:'weighted'},rows);
    a+=+(plan[0].channel==='a');
    assert.equal(plan.find(x=>x.channel==='a').share,.8);
    assert.equal(plan.at(-1).reason,'zero_weight');
    assert.equal(new Set(plan.map(x=>x.channel)).size,4);
  }
  assert.ok(Math.abs(a/4000-.8)<.03);
  const pick=()=>r.plan({policy:'sticky'},rows,{seed:'key:conversation'})[0];
  const first=pick();
  for(let j=0;j<20;j++) assert.deepEqual(pick(),first);
  assert.equal(first.share,1);
});
test('policy responds differently to first-token delay and sustained throughput',()=>{
  const r=new Router();
  samples(r,'a',110,22);
  samples(r,'b',660,95);
  const pick=(policy,output)=>r.plan({...adaptive,policy},lanes,{preview:true,sample:{input:50,output}})[0].channel;
  assert.equal(pick('latency',400),'a');
  assert.equal(pick('throughput',400),'b');
  assert.equal(pick('adaptive',4096),'b');
  assert.equal(pick('adaptive',5),'b');
  assert.equal(speed({usage:{output:51},finalUsage:true,ttft:200,lastOutput:1200,fragments:12}),50);
  assert.equal(speed({usage:{output:51},finalUsage:true,ttft:200,lastOutput:200,fragments:1}),null);
});
test('slow, faulty or saturated priority tier falls back and later recovers, without cross-model contamination',()=>{
  let at=0;
  const r=new Router(()=>0.5,()=>at);
  const pair=[route('a',100,10),route('b',100,2)];
  const pick=()=>r.plan(adaptive,pair,{preview:true});
  samples(r,'a',2100,5); samples(r,'b',600,52);
  assert.equal(pick()[0].channel,'b');
  assert.deepEqual(pick()[1].flags,['slow_first','low_speed']);
  assert.equal(r.observed.window('a','other').count,0);
  samples(r,'a',100,65,'ok',40);
  assert.equal(pick()[0].channel,'a');
  samples(r,'a',0,null,'failed',10);
  assert.equal(pick()[0].channel,'b');
  assert.ok(pick()[1].flags.includes('error_rate'));
  at+=901000;
  assert.equal(pick()[0].channel,'a');
  assert.equal(pick()[0].cold,true);
  assert.ok(r.acquire(pair[0].target));
  r.finish('a','failed',42,2000);
  assert.equal(pick()[1].reason,'cooling');
  at+=2001;
  assert.ok(r.acquire(pair[0].target));
  assert.ok(!r.acquire(pair[0].target));
  r.finish('a','ok',60);
  assert.equal(pick()[0].channel,'a');
});
test('strict thresholds block measured breaches, fallback mode keeps the best remaining option',()=>{
  const r=new Router();
  samples(r,'a',2300,44);samples(r,'b',3100,38);
  assert.ok(r.plan({...adaptive,tuning:{...adaptive.tuning,fallback:'strict'}},lanes).every(x=>x.reason==='threshold'));
  const a=r.plan(adaptive,lanes)[0];
  assert.equal(a.channel,'a');assert.equal(a.breach,true);
});
test('exploration probabilities sum to one, and exploration never includes a blocked route',()=>{
  const r=new Router(()=>.001);
  samples(r,'a',200,120);
  const plan=r.plan({...adaptive,tuning:{...adaptive.tuning,explore:10}},[...lanes,route('c',0)]);
  assert.ok(plan[0].exploring);
  assert.equal(plan.find(x=>x.channel==='b').share,.05);
  assert.equal(plan.find(x=>x.channel==='c').share,0);
  assert.equal(plan.reduce((n,x)=>n+x.share,0),1);
});
test('channel limits reserve on admission, release to actual usage and expire at sixty seconds',()=>{
  let at=100;
  const r=new Router(()=>.5,()=>at);
  const row=route('c');row.target.limits={rpm:2,tpm:1000};
  const slot={tokens:800};
  const why=()=>r.plan(adaptive,[row],{sample:{input:100,output:300}})[0].reason;
  assert.ok(r.acquire(row.target,slot));
  assert.equal(why(),'tpm');
  r.finish('c','ok',15,0,{slot,actual:100});
  assert.equal(why(),'');
  assert.ok(r.acquire(row.target,{tokens:30}));r.finish('c','ok',12);
  assert.equal(why(),'rpm');
  at+=60000;assert.equal(why(),'');
});
