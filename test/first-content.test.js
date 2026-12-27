import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {lab,chat} from './helper.js';
import {verify} from '../scripts/backup.js';

const request={...chat,stream:true,stream_options:{include_usage:true}};
const estimate=async(x,request)=>(await (await x.call({request},'/v1/estimate')).json());
async function setup(t,mode,n=2,ms=250){
  let interrupted=false;
  const x=await lab(t,{fixture:{override:async({scenario},res)=>{
    if(scenario!=='slow-first')return false;
    res.writeHead(200,{'content-type':'text/event-stream'});
    const emit=chunk=>res.write('data: '+JSON.stringify(chunk)+'\n\n');
    const piece=(delta,finish_reason=null)=>emit({id:'original',model:'slow',choices:[{index:0,delta,finish_reason}]});
    piece({role:'assistant',content:''});
    res.once('close',()=>{interrupted=!res.writableEnded;});
    if(mode==='visible')piece({content:'start'});
    if(['delayed','visible'].includes(mode))await delay(ms+180);
    if(res.destroyed)return true;
    if(!['empty','filter','length'].includes(mode))piece({content:'late answer'});
    piece({},mode==='filter'?'content_filter':mode==='length'?'length':'stop');
    emit({choices:[],usage:{prompt_tokens:12,completion_tokens:4}});
    res.end('data: [DONE]\n\n');return true;
  }}});
  const channels=[x.channel('slow-first'),x.channel('ok')];
  const cost={mode:'request',each:'0.0001'};
  x.model([],{tuning:{firstContentMs:ms},attempts:2,lanes:channels.slice(0,n).map((channel,index)=>({channel,cost,priority:3-index,upstream:'plain'}))});
  return {...x,interrupted:()=>interrupted};
}
for(const mode of ['delayed','empty']){
  test('first-content failover for '+mode+' stream hides the abandoned preamble and keeps a single debit',async t=>{
    const x=await setup(t,mode);
    const q=await estimate(x,request);
    assert.equal(q.first_content_limit_ms,250);
    const r=await x.call(request);
    const answer=await r.text();
    assert.equal(r.status,200);
    assert.doesNotMatch(answer,/original|late answer/);
    assert.match(answer,/你好/);
    assert.equal((answer.match(/\[DONE\]/g)||[]).length,1);
    assert.equal(x.fake.count,2);
    const row=x.read(r);
    const trail=JSON.parse(row.trail);
    assert.equal(trail[0].error,mode==='empty'?'empty_response':'first_content_timeout');
    assert.equal(trail[0].uncertainCost,true);
    assert.equal(trail[0].outcome,'retry');
    assert.equal(trail[1].outcome,'ok');
    assert.equal(row.status,'ok');assert.equal(row.charged,292000);
    assert.equal(row.cost,null);
    assert.equal(x.db.get('SELECT count(*) n FROM requests').n,1);
    const receipt=await (await x.call(null,'/v1/requests/'+row.id)).json();
    assert.equal(receipt.first_content_switched,true);
    if(mode==='delayed')assert.equal(x.interrupted(),true);
    verify(x.db.db);
  });
}

test('first content disarms the cutover while the rest of the answer remains slow',async t=>{
  const x=await setup(t,'visible');
  const r=await x.call(request),s=await r.text();
  assert.match(s,/start/);assert.match(s,/late answer/);
  assert.equal(x.fake.count,1);assert.equal(x.read(r).status,'ok');
  assert.equal(x.read(r).cost,100000);
});
test('no early reissue for explicit refusals, length caps, tool or multimodal requests, disabled and single routes',async t=>{
  for(const mode of ['filter','length']){
    const x=await setup(t,mode);
    const r=await x.call(request);
    assert.match(await r.text(),mode==='filter'?/content_filter/:/length/);
    assert.equal(x.fake.count,1);
  }
  const x=await setup(t,'delayed');
  for(const extra of [{tools:[{type:'function',function:{name:'example'}}]},
    {messages:[{role:'user',content:[{type:'text',text:'image'}]}]},{stream:false},{custom_extension:1}])
    assert.equal((await estimate(x,{...request,...extra})).first_content_limit_ms,null);
  const tr=await x.call({...request,tools:[{type:'function',function:{name:'clock'}}]});
  assert.match(await tr.text(),/late answer/);assert.equal(x.fake.count,1);
  for(const [n,ms] of [[1,250],[2,0]]){
    const y=await setup(t,'delayed',n,ms);
    assert.equal((await estimate(y,request)).first_content_limit_ms,null);
    const s=await (await y.call(request)).text();
    assert.match(s,/late answer/);assert.equal(y.fake.count,1);
  }
});
test('client cancellation before first content never issues the fallback',async t=>{
  const x=await setup(t,'delayed',2,1000);
  const controller=new AbortController();
  const running=x.call(request,undefined,{},controller.signal);
  for(let i=0;i<100&&!x.fake.count;i++)await delay(5);
  assert.equal(x.fake.count,1);
  controller.abort();
  await assert.rejects(running);
  for(let i=0;i<100&&x.db.get("SELECT 1 FROM requests WHERE status='pending'");i++)await delay(5);
  assert.equal(x.fake.count,1);
  assert.equal(x.db.get('SELECT outcome FROM requests').outcome,'cancelled');
});
test('a role-only stream is never a success and does not retry without opt-in',async t=>{
  const x=await setup(t,'empty',2,0);
  const r=await x.call(request);
  assert.equal(r.status,502);
  assert.equal((await r.json()).error.code,'empty_response');
  assert.equal(x.fake.count,1);
  const row=x.read(r);
  assert.equal(row.charged,0);
  assert.equal(row.outcome,'failed');
});
test('a Gemini prompt block with no candidates must not be retried as stalled output',async t=>{
  const x=await lab(t,{fixture:{override:async(info,res)=>{
    if(!info.path.includes(':streamGenerateContent'))return false;
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: {"promptFeedback":{"blockReason":"SAFETY"},"usageMetadata":{"promptTokenCount":3}}\n\n');
    return true;
  }}});
  x.model([x.channel('blocked','gemini'),x.channel()],{tuning:{firstContentMs:500}});
  const r=await x.call(request);
  assert.equal(r.status,200);
  assert.match(await r.text(),/content_filter/);
  assert.equal(x.fake.count,1);
});
