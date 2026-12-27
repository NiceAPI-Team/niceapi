import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chat,lab} from './helper.js';
import {getModel,batch} from '../src/catalog.js';
import {requirements} from '../src/capabilities.js';

test('capability match avoids unsupported conversions before reservation and charges a single attempt',async t=>{
  const x=await lab(t);
  const primary=x.channel('primary','anthropic'),backup=x.channel();
  x.model([primary,backup],{attempts:1});
  const message={...chat,response_format:{type:'json_schema',json_schema:{name:'test',schema:{type:'object'}}}};
  const quote=await (await x.call({request:message},'/v1/estimate')).json();
  assert.ok(quote.route_available);
  assert.deepEqual(quote.required,['structured']);
  assert.equal(x.fake.count,0);
  const answer=await x.call(message);
  assert.equal(answer.status,200);
  assert.equal(x.read(answer).channel,backup);
  assert.equal(x.fake.count,1);
  assert.deepEqual(x.fake.calls[0].body.response_format,message.response_format);
  x.model([primary],{name:'limited'});
  const request={...message,model:'limited'};
  assert.equal((await (await x.call({request},'/v1/estimate')).json()).route_available,false);
  assert.equal((await x.call(request)).status,400);
  assert.equal(x.db.get("SELECT count(*) n FROM requests").n,1);
});

test('model-specific constraints steer real traffic, estimator and simulator agree',async t=>{
  const x=await lab(t);
  const a=x.channel(),b=x.channel();
  const lanes=[{channel:a,priority:10,upstream:'fast',constraints:{exclude:['tools','stream','vision'],output:200,context:600}},
    {channel:b,priority:1,upstream:'full',constraints:{exclude:['vision']}}];
  x.model([a,b],{lanes,attempts:1});
  assert.equal(x.read(await x.call()).channel,a);
  for (const request of [{...chat,tools:[{type:'function',function:{name:'check'}}]},{...chat,max_tokens:300},{...chat,messages:[{role:'user',content:'x'.repeat(600)}]}]) {
    assert.equal(x.read(await x.call(request)).channel,b);
  }
  const r=await x.call({...chat,stream:true});await r.text();
  assert.equal(x.read(r).channel,b);
  const forbidden={...chat,messages:[{role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]}]};
  const count=x.fake.count;
  assert.equal((await (await x.call({request:forbidden},'/v1/estimate')).json()).route_available,false);
  const denial=await x.call(forbidden);
  assert.equal(denial.status,400);
  assert.equal((await denial.json()).error.code,'capability_unavailable');
  assert.equal(x.fake.count,count);
  const admin=x.browser();
  await admin.setup();
  const plan=await admin.ok('models/simulate',{name:'nice',sample:{input:100,output:100},stream:false,required:['tools']});
  assert.equal(plan.plan[0].channel,b);
  assert.equal(plan.plan[1].reason,'no_tools');
  assert.deepEqual(requirements({body:{contents:[{parts:[{inlineData:{mimeType:'image/png'}},{functionCall:{name:'abc'}}]}]}}),['vision','tools']);
});

test('price pins and per-call caps reject before dispatch even if account budget is unlimited',async t=>{
  const x=await lab(t);
  x.model([x.channel()],{rate:{mode:'request',each:'0.01'}});
  const max={'X-NiceAPI-Max-USD':'0.009'};
  const estimate=await (await x.call({request:chat},'/v1/estimate',max)).json();
  assert.equal(estimate.reserve,'0.01');
  assert.equal(estimate.limit_ok,false);
  assert.equal((await x.call(chat,undefined,max)).status,402);
  assert.equal((await x.call(chat,undefined,{'X-NiceAPI-Max-USD':'-1'})).status,400);
  const m=getModel(x.db,'nice');
  batch(x.db,'owner',{models:[{...m,rate:{mode:'request',each:'0.02'}}]});
  const pin={'X-NiceAPI-Price-Version':String(estimate.price_version)};
  assert.equal((await x.call(chat,undefined,pin)).status,409);
  const next=await (await x.call({request:chat},'/v1/estimate',pin)).json();
  assert.equal(next.price_ok,false);
  assert.equal(x.fake.count,0);
  assert.equal(x.db.get('SELECT count(*) n FROM requests').n,0);
  const ok=await x.call(chat,undefined,{'X-NiceAPI-Max-USD':next.reserve,'X-NiceAPI-Price-Version':String(next.price_version)});
  assert.equal(ok.status,200);
  assert.equal(ok.headers.get('x-niceapi-price-version'),String(next.price_version));
  assert.equal(x.read(ok).charged,20000000);
});

test('economy policy chooses the cheapest measured lane meeting quality thresholds',async t=>{
  const x=await lab(t);
  const lanes=['0.01','0.002','0.004'].map((each,i)=>({channel:x.channel(),upstream:'up'+i,cost:{mode:'request',each}}));
  x.model([],{lanes,policy:'economy',tuning:{minSpeed:30,explore:0}});
  lanes.forEach((lane,i)=>{
    for (let j=0;j<4;j++) x.ctx.router.observed.add(lane.channel,lane.upstream,{kind:'ok',stream:true,latency:100,tps:i===1?5:60});
  });
  const r=await x.call({...chat,stream:true});await r.text();
  assert.equal(x.read(r).channel,lanes[2].channel);
  assert.equal(x.read(r).cost,4000000);
});
