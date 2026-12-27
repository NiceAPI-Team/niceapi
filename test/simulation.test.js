import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,admin,price,chat} from './helper.js';
import {getModel} from '../src/catalog.js';
import {saveProject} from '../src/access.js';

function prepare(s){
  const a=s.channel('swift'),b=s.channel('rapid');
  const lanes=[{channel:a,upstream:'spark',cost:price},{channel:b,upstream:'spark',cost:{...price,input:'0.8',output:'2'}}];
  s.model([a,b],{lanes,policy:'adaptive',tuning:{minSamples:3,minSpeed:10,explore:0,allowPreference:true}});
  for(let i=0;i<5;i++){
    for(const [channel,latency,tps] of [[a,100,30],[b,600,120]])
      s.ctx.router.observed.add(channel,'spark',{kind:'ok',stream:true,latency,tps,elapsed:1000});
  }
  return {a,b,lanes};
}
test('同一实测快照对比八个策略，调整目标和模拟故障不会发布版本、访问上游或消耗随机流量',async t=>{
  const s=await lab(t),web=s.browser();await web.setup();
  const {a,b}=prepare(s);
  const before=getModel(s.db,'nice');
  const sim=over=>web.ok('models/simulate',{name:'nice',version:before.version,sample:{input:1000,output:300},...over});
  s.ctx.router.random=()=>{throw new Error('unexpected sampling');};
  const result=await sim({});
  const first=Object.fromEntries(result.compare.map(e=>[e.policy,e.first]));
  assert.equal(Object.keys(first).length,8);
  assert.equal(first.latency,a);assert.equal(first.throughput,b);assert.equal(first.economy,b);assert.equal(first.adaptive,b);
  assert.equal((await sim({policy:'latency'})).plan[0].channel,a);
  assert.equal((await sim({policy:'latency',exclude:[a]})).plan[0].channel,b);
  assert.equal((await sim({sample:{input:1000,output:16}})).plan[0].channel,a);
  const strict=await sim({policy:'adaptive',tuning:{maxLatency:200,minSpeed:55,fallback:'strict'}});
  assert.deepEqual(strict.plan.map(p=>p.reason),['threshold','threshold']);
  assert.equal(strict.compare.find(e=>e.policy==='adaptive').count,0);
  assert.deepEqual(before,getModel(s.db,'nice'));
  assert.equal(s.fake.count,0);assert.equal(s.db.get('SELECT count(*) n FROM requests').n,0);
  assert.equal(s.ctx.router.health(a).rpm,0);
  assert.equal((await web.visit('models/simulate',{name:'nice',version:2})).status,409);
});
test('模拟密钥继承项目渠道范围、有效期与模型权限，缺成本时不开放成本策略',async t=>{
  const s=await lab(t),web=s.browser();await web.setup();
  const a=s.channel('a'),b=s.channel('b');s.model([a,b]);
  const project=data=>saveProject(s.db,admin,{name:'limited',version:s.db.get("SELECT version FROM projects WHERE id='default'").version,...data},'default');
  project({protection:{channels:[b],networks:['127.0.0.1']}});
  const request={name:'nice',key:s.k1.id};
  const plan=await web.ok('models/simulate',request);
  assert.equal(plan.plan[0].channel,b);assert.equal(plan.plan[1].reason,'forbidden_channel');
  assert.equal(plan.network,true);
  assert.equal(plan.compare.filter(p=>p.disabled==='missing_cost').length,2);
  assert.equal((await web.visit('models/simulate',{...request,policy:'economy'})).status,400);
  assert.equal((await web.visit('models/simulate',{...request,project:'other'})).status,400);
  assert.equal((await web.visit('models/simulate',{...request,key:'unknown'})).status,404);
  s.db.run('UPDATE keys SET enabled=0');
  assert.ok((await web.ok('models/simulate',request)).plan.every(r=>r.reason==='inactive_key'));
  project({expires:Date.now()-1});
  assert.ok((await web.ok('models/simulate',{name:'nice',project:'default'})).plan.every(r=>r.reason==='inactive_project'));
});
test('按次偏好同时影响预检与实际首选，保留模型权限和价表，偏好未传给上游',async t=>{
  const s=await lab(t);
  const {a,b}=prepare(s);
  const model=getModel(s.db,'nice');
  const info=await (await s.call(null,'/v1/models')).json();
  assert.deepEqual(info.data[0].routing_preferences,['adaptive','latency','throughput','economy']);
  for(const [policy,channel] of [['latency',a],['throughput',b]]){
    const headers={'X-NiceAPI-Preference':policy};
    const body={...chat,stream:true};
    const quote=await (await s.call({request:body},'/v1/estimate',headers)).json();
    assert.equal(quote.preference,policy);assert.equal(quote.price_version,model.priceId);
    const res=await s.call(body,undefined,headers);
    assert.equal(res.status,200);assert.equal(res.headers.get('x-niceapi-preference'),policy);
    await res.text();
    assert.equal(s.read(res).channel,channel);
    assert.equal(JSON.parse(s.read(res).trail)[0].preference,policy);
  }
  assert.equal(s.fake.calls[0].headers['x-niceapi-preference'],undefined);
  assert.deepEqual(model,getModel(s.db,'nice'));
  assert.equal((await s.call(chat,undefined,{'X-NiceAPI-Preference':'weighted'})).status,400);
  assert.equal(s.fake.count,2);
});
test('未显式开放、缺少采购价或仅支持固定策略时拒绝不适用的调用偏好',async t=>{
  const s=await lab(t);
  const c=s.channel();
  const opts=p=>({'X-NiceAPI-Preference':p});
  s.model([c]);assert.equal((await s.call(chat,undefined,opts('latency'))).status,400);
  s.model([c],{version:1,tuning:{allowPreference:true}});
  assert.equal((await s.call({request:chat},'/v1/estimate',opts('economy'))).status,400);
  s.model([c],{version:2,policy:'sticky',tuning:{allowPreference:true}});
  assert.equal((await s.call(chat,undefined,opts('throughput'))).status,400);
  assert.equal(s.fake.count,0);
});
