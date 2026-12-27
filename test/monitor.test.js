import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab,admin,price,chat} from './helper.js';
import {getModel,saveChannel,batch} from '../src/catalog.js';
import {simulate} from '../src/simulation.js';
import {prompt} from '../src/check-plans.js';
import {LaneMonitor} from '../src/live-checks.js';
import {now,json} from '../src/lib.js';
const plan=(channel,extra={})=>({model:'nice',channel,dailyBudget:'0.1',...extra});
function ready(s,c,extra={}){
  const monitor=s.ctx.monitor;
  const input=plan(c,extra),review=monitor.configure(admin.name,input,true);
  assert.ok(review.planned>0);
  return {...monitor.configure(admin.name,{...input,revision:review.revision,confirmed:true}),confirmed:true};
}
const probe=(s,cfg)=>{
  const m=s.ctx.monitor;
  const latest=m.status(cfg.id).plans[0].history[0]?.id;
  return m.run('owner',{...cfg,latest});
};
function due(s,id){
  s.db.run('UPDATE monitors SET due=? WHERE id=?',now()-10,id);
  return s.ctx.monitor.tick();
}
function assign(s,ids,extra={}){
  s.model(ids,{lanes:ids.map(channel=>({channel,upstream:'test-chat',cost:price})),...extra});
}
test('受限的线路实测需要管理员预览授权，仅用固定消息，不入用户账单和公开状态',async t=>{
  const s=await lab(t,{fixture:{delay:3}}),a=s.browser(),b=s.browser();
  await a.setup();const c=s.channel(),m=s.ctx.monitor;
  assign(s,[c]);
  const input=plan(c);
  const config=await a.ok('monitor/preview',input);
  assert.equal(s.fake.count,0);assert.equal(config.prompt,prompt);
  const save={...input,revision:config.revision,confirmed:true};
  assert.equal((await a.visit('monitor/configure',{...save,dailyRuns:9})).status,409);
  const u={name:'reader',role:'viewer',project:'default',password:'example-test-user'};
  await a.ok('users',u);await b.ok('login',u);
  for(const [path,body] of [['monitor'],['monitor/preview',input],['monitor/configure',save],['monitor/run',{}]])assert.equal((await b.visit(path,body)).status,403);
  const {id,version}=await a.ok('monitor/configure',save);
  assert.equal((await a.visit('monitor/run',{id,version})).status,400);
  assert.equal(s.fake.count,0);assert.equal(m.status().plans[0].due,null);
  const ok=await a.ok('monitor/run',{id,version,confirmed:true});
  assert.equal(ok.status,'ok');assert.equal(ok.applied,false);assert.equal(ok.cost,292000);
  assert.ok(ok.ttft>=0&&ok.tps>0);
  assert.equal(s.fake.count,1);const call=s.fake.calls[0];
  assert.deepEqual(call.body.messages,[{role:'user',content:prompt}]);assert.equal(call.body.max_tokens,64);
  assert.equal(call.body.stream_options.include_usage,true);
  assert.equal((await a.visit('monitor/run',{id,version,confirmed:true})).status,409);
  const row=(await a.ok('monitor?id='+id)).plans[0];
  const text=JSON.stringify(row);
  for(const absent of ['fixture-test-only','Bearer ',s.fake.url,prompt,s.k1.token])assert.ok(!text.includes(absent));
  assert.equal(row.stats.runs,1);assert.equal(row.stats.accounted,ok.cost);
  for(const table of ['requests','service_daily','usage_daily'])assert.equal(s.db.get('SELECT count(*) n FROM '+table).n,0);
  assert.equal(s.ctx.router.observed.window(c,'test-chat').count,0);
  const item=simulate(s.ctx,{name:'nice'}).plan[0];assert.equal(item.metrics.count,0);
  assert.equal(item.rpm,1);assert.equal(item.tpm,171);
  assert.equal((await a.ok('health')).summary.requests,0);
});
test('失败样本促使自动切换，真实样本取代实测，仅补本模型和同一输出模式，重启与暂停可验证',async t=>{
  const s=await lab(t,{fixture:{delay:2}}),first=s.channel('fail'),second=s.channel();
  const tuning={minSamples:1,explore:0,minSpeed:0,maxError:2,maxLatency:30000};
  assign(s,[first,second],{tuning});
  assign(s,[first,second],{name:'alias',tuning});
  const a=ready(s,first,{participate:true}),b=ready(s,second,{participate:true});
  assert.equal((await probe(s,a)).error,'upstream_503');
  assert.equal((await probe(s,b)).status,'ok');
  const inspect=(name='nice',stream=true)=>simulate(s.ctx,{name,stream}).plan;
  const routes=inspect();
  assert.equal(routes[0].channel,second);assert.equal(routes[0].share,1);
  assert.equal(routes[0].metrics.synthetic,1);assert.ok(routes[1].flags.includes('error_rate'));
  assert.ok(inspect('alias').every(p=>!p.metrics.count));assert.ok(inspect('nice',false).every(p=>!p.metrics.count));
  s.ctx.router.observed.forgetCheck('nice',first);
  const restored=new LaneMonitor(s.ctx);await restored.close();
  assert.equal(inspect().find(p=>p.channel===first).metrics.synthetic,1);
  const res=await s.call({...chat,stream:true});await res.text();
  assert.equal(res.status,200);assert.equal(s.fake.count,3);
  assert.equal(s.read(res).channel,second);
  assert.equal(inspect()[0].metrics.synthetic,undefined);
  s.ctx.monitor.pause('owner',a);
  assert.equal(inspect().find(p=>p.channel===first).metrics.count,0);
  assert.throws(()=>probe(s,a),{code:'conflict'});
});

test('多协议按计划执行，流式无用量按预估占用，当日次数和经费不会被编辑重置',async t=>{
  const s=await lab(t);
  const claude=s.channel('ok','anthropic'),gemini=s.channel('ok','gemini'),missing=s.channel('missing');
  assign(s,[claude,gemini,missing]);
  const a=ready(s,claude,{minutes:5,dailyRuns:1});
  const once=await due(s,a.id);
  assert.equal(once.status,'ok');assert.equal(once.input,120);
  assert.equal((await due(s,a.id)).skipped,'check_budget');
  assert.throws(()=>probe(s,a),{code:'check_budget'});
  const b=ready(s,gemini,{minutes:5,stream:false,when:'always'});
  const jsonOnly=await due(s,b.id);assert.equal(jsonOnly.status,'ok');assert.equal(jsonOnly.ttft,null);
  const c=ready(s,missing,{minutes:2});
  const unknown=await due(s,c.id);
  assert.equal(unknown.cost,null);
  const row=s.ctx.monitor.status(c.id).plans[0];
  assert.ok(row.stats.accounted>0);
  assert.equal(row.stats.accounted,row.options.planned);
  const updated=ready(s,missing,{minutes:2,version:c.version,dailyRuns:1});
  assert.equal((await due(s,updated.id)).skipped,'check_budget');assert.equal(s.fake.count,3);
  assert.equal(s.db.get('SELECT count(*) n FROM requests').n,0);
});
test('空闲才测，遵守容量和冷却，人工停用和版本变化永不自动放开',async t=>{
  const s=await lab(t),c=s.channel(),{monitor,router}=s.ctx;
  assign(s,[c]);
  const cfg=ready(s,c,{minutes:4,participate:true});
  const real={kind:'ok',stream:true,latency:90,tps:120,elapsed:1200};
  router.observed.add(c,'test-chat',real);
  assert.equal((await due(s,cfg.id)).skipped,'recent');
  router.clear(c);
  const slot={};
  assert.ok(router.acquire({id:c,parallel:5},slot));
  assert.equal((await due(s,cfg.id)).skipped,'occupied');
  router.finish(c,'failed',12,1000,{slot});
  assert.equal((await due(s,cfg.id)).skipped,'occupied');
  assert.equal(s.fake.count,0);
  router.state(c).until=now()-1;
  assert.equal((await due(s,cfg.id)).status,'ok');
  assert.equal(router.health(c).state,'healthy');
  const m=getModel(s.db,'nice');
  batch(s.db,'owner',{models:[{...m,maxOutput:256}]});
  let p=monitor.status().plans[0];
  assert.equal(p.enabled,false);assert.equal(p.reason,'model_changed');
  const second=ready(s,c,{version:p.version,minutes:1,participate:true});
  saveChannel(s.ctx,'owner',{name:'paused',url:s.fake.url+'/ok/v1',provider:'openai',version:1,enabled:false},c);
  p=monitor.status().plans[0];
  assert.equal(p.enabled,false);assert.equal(p.reason,'channel_changed');assert.equal(p.due,null);
  assert.throws(()=>probe(s,second),{code:'conflict'});
  await monitor.tick();assert.equal(s.fake.count,1);
});
test('进行中的实测独占名额，暂停不写入路由，重启时不重发未决测试',async t=>{
  let release,enter;
  const upstream=new Promise(resolve=>{release=resolve;});
  const active=new Promise(resolve=>{enter=resolve;});
  const s=await lab(t,{fixture:{override:async()=>{enter();await upstream;}}}),c=s.channel();
  assign(s,[c]);const cfg=ready(s,c,{participate:true,minutes:3}),m=s.ctx.monitor;
  const pending=probe(s,cfg);await active;
  try{
    assert.throws(()=>probe(s,cfg),{code:'monitor_busy'});
    m.pause('owner',cfg);
  }finally{release();}
  const done=await pending;
  assert.equal(done.status,'cancelled');assert.equal(done.applied,false);
  assert.equal(s.ctx.router.health(c).inFlight,0);
  assert.equal(simulate(s.ctx,{name:'nice'}).plan[0].metrics.count,0);
  const changed=ready(s,c,{minutes:10,version:2});
  s.db.run("UPDATE measurements SET status='running',version=?,ended=NULL WHERE id=?",changed.version,done.id);
  const restart=new LaneMonitor(s.ctx);
  const check=restart.status().plans[0];
  assert.equal(check.reason,'interrupted');assert.equal(check.enabled,false);
  assert.equal(check.history[0].status,'interrupted');assert.equal(check.stats.unknown,1);
  await restart.tick();await restart.close();
  assert.equal(s.fake.count,1);
});
test('预估采购额不足时禁止启用，上游报告超额则暂停，缺少采购价拒绝实测',async t=>{
  const s=await lab(t,{fixture:{override:async(call,res)=>{
    res.writeHead(200,{'content-type':'application/json'});
    res.end(json({choices:[{message:{content:'OK'}}],usage:{prompt_tokens:100000,completion_tokens:20}}));return true;
  }}});
  const c=s.channel();assign(s,[c]);const m=s.ctx.monitor;
  assert.throws(()=>m.configure('owner',plan(c,{dailyBudget:'0'}),true),{code:'low_check_budget'});
  const cfg=ready(s,c,{stream:false,participate:true});
  const r=await probe(s,cfg);
  assert.ok(r.over);assert.equal(r.applied,false);
  assert.equal(m.status().plans[0].reason,'overrun');
  const paused=m.status().plans[0];
  m.keepPaused('owner',paused);
  assert.equal(m.status().plans[0].reason,'manual');
  assert.equal(m.status().plans[0].enabled,false);
  assert.throws(()=>m.keepPaused('owner',paused),{code:'conflict'});
  const other=s.channel();s.model([other],{name:'unpriced'});
  assert.throws(()=>m.configure('owner',plan(other,{model:'unpriced'}),true),{code:'cost_required'});
  assert.equal(s.fake.count,1);
});
