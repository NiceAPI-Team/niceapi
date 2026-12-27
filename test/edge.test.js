import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {Router} from '../src/router.js';
import {ceiling,price} from '../src/money.js';
import {saveChannel} from '../src/catalog.js';
import {lab,chat} from './helper.js';

test('late success cannot remove a 429 cooldown, only one half-open call is admitted',()=>{
  let time=5;
  const r=new Router(()=>.2,()=>time);
  const channel={id:'x',parallel:10};
  const one={tokens:5},two={tokens:25},probe={tokens:1};
  r.acquire(channel,one);r.acquire(channel,two);
  r.finish('x','failed',33,2000,{slot:one,actual:0});
  r.finish('x','ok',80,0,{slot:two,actual:10});
  assert.equal(r.health('x').tpm,10);
  assert.equal(r.health('x').state,'cooling');
  assert.equal(r.acquire(channel),false);
  time+=2001;
  assert.ok(r.acquire(channel,probe));
  assert.equal(r.acquire(channel),false);
  r.finish('x','ok',53,0,{slot:probe});
  assert.equal(r.health('x').state,'healthy');
  assert.equal(r.health('x').inFlight,0);
});

test('rotation rejects stale telemetry while an old request and restored history remain readable',async t=>{
  const x=await lab(t);
  const id=x.channel(),r=x.ctx.router,slot={tokens:80};
  x.model([id]);
  await (await x.call()).text();
  const old=x.db.get('SELECT * FROM channels WHERE id=?',id);
  assert.equal(r.observed.window(id,'up-0').count,1);
  r.acquire(old,slot);
  saveChannel(x.ctx,'owner',{...old,enabled:true,limits:{},apiKey:'replacement'},id);
  r.finish(id,'failed',500,4500,{upstream:'up-0',slot,actual:10});
  assert.equal(r.health(id).tpm,0);
  assert.equal(r.health(id).inFlight,0);
  assert.equal(r.health(id).state,'unknown');
  const restart=new Router();
  restart.observed.restore(x.db);
  assert.equal(restart.observed.window(id,'up-0').count,0);
  await (await x.call()).text();
  restart.observed.restore(x.db);
  assert.equal(restart.observed.window(id,'up-0').count,1);
  assert.equal(x.db.get('select count(*) n from requests').n,2);
});

test('bounded reserve considers only reachable pricing tiers',()=>{
  const rate=price({mode:'tokens',input:'2',output:'10',tier:{above:100,input:'12',output:'30'}});
  assert.equal(ceiling(rate,100,10),300000);
  assert.equal(ceiling(rate,101,10),1512000);
  const discount=price({mode:'tokens',input:'10',output:'10',tier:{above:100,input:'1',output:'2'}});
  assert.equal(ceiling(discount,110,10),1100000);
});

test('extreme vendor totals produce a review without blocking the key',async t=>{
  const x=await lab(t,{key:{parallel:1},fixture:{override(call,res) {
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({model:call.model,choices:[{message:{content:'ok'}}],usage:{prompt_tokens:100000000,completion_tokens:5}}));
    return true;
  }}});
  x.model([x.channel()],{rate:{mode:'tokens',input:'50000',output:'10'}});
  const result=await x.call();
  assert.equal(result.status,200);
  const row=x.read(result);
  assert.equal(row.status,'review');
  assert.equal(row.error,'amount_out_of_range');
  assert.equal(row.charged,0);
  assert.equal(row.hold,row.reserved);
  assert.equal((await x.call()).status,200);
});

test('usage-only final Gemini frame settles once, hides upstream name and ignores empty fragments',async t=>{
  const x=await lab(t,{fixture:{async override(call,res) {
    res.writeHead(200,{'content-type':'text/event-stream'});
    const send=data=>res.write('data: '+JSON.stringify({modelVersion:call.model,...data})+'\n\n');
    send({candidates:[{content:{parts:[{text:''}]}}]});
    await sleep(50);
    send({candidates:[{content:{parts:[{text:'hello'}]},finishReason:'STOP'}]});
    send({usageMetadata:{promptTokenCount:23,candidatesTokenCount:3}});
    res.end();
    return true;
  }}});
  x.model([x.channel('native','gemini')]);
  const result=await x.call({contents:[{parts:[{text:'Hello'}]}]},'/v1beta/models/nice:streamGenerateContent?alt=sse');
  const text=await result.text();
  assert.ok(text.includes('"modelVersion":"nice"')&&!text.includes('up-0'));
  const row=x.read(result);
  assert.ok(row.ttft>=40);
  assert.equal(row.returned,'up-0');
  assert.equal(row.charged,35000);
  assert.equal(row.output,3);
});

test('in-progress usage is not a final Chat receipt and first real content flushes without another frame',async t=>{
  let resolve;
  const release=new Promise(r=>{resolve=r;});
  const x=await lab(t,{fixture:{async override(call,res){
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: {"choices":[{"delta":{"content":"first"}}],"usage":{"prompt_tokens":10,"completion_tokens":1}}\n\n');
    await release;
    res.end('data: {"choices":[{"delta":{"content":"second"}}]}\n\ndata: [DONE]\n\n');
    return true;
  }}});
  x.model([x.channel()]);
  const rescue=setTimeout(resolve,3000);
  try {
    const result=await x.call({...chat,stream:true});
    const reader=result.body.getReader();
    const {value}=await reader.read();
    const text=new TextDecoder().decode(value);
    assert.ok(text.includes('first')&&!text.includes('second'));
    resolve();
    while(!(await reader.read()).done) {}
    assert.equal(x.read(result).status,'review');
  } finally {clearTimeout(rescue);resolve();}
});
