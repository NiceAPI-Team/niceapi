import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {lab,chat,price} from './helper.js';
import {authorise} from '../src/ledger.js';
import {saveChannel, getModel, batch} from '../src/catalog.js';
import {changeSecret} from '../src/access.js';

for (const provider of ['openai','anthropic','gemini']) {
  test(provider+' via Chat, fragmented SSE, cost receipt and native protocol',async t=>{
    const x=await lab(t);
    const ch=x.channel('split',provider);
    x.model([ch]);
    const m=await x.call(null,'/v1/models');
    assert.equal((await m.json()).data[0].id,'nice');
    const payload={...chat,messages:[{role:'system',content:'test-only system'},...chat.messages]};
    const r=await x.call(payload);
    assert.equal(r.status,200);
    const result=await r.json();
    assert.equal(result.model,'nice');
    assert.match(result.choices[0].message.content,/你好/);
    assert.equal(result.usage.prompt_tokens,120);
    const row=x.read(r);
    assert.equal(row.upstream,'up-0');
    assert.equal(row.status,'ok');
    assert.equal(row.cached,40);
    assert.equal(row.charged,provider==='anthropic'?299000:292000);
    assert.ok(!JSON.stringify(row).includes('test-only'));
    assert.notEqual(x.fake.calls[0].headers.authorization,'Bearer '+x.k1.token);
    const raw=x.fake.calls[0];
    if (provider==='openai') assert.equal(raw.headers.authorization,'Bearer fixture-test-only');
    if (provider==='anthropic') {
      assert.equal(raw.body.system[0].text,'test-only system');
      assert.equal(raw.headers['x-api-key'],'fixture-test-only');
    }
    if (provider==='gemini') {
      assert.equal(raw.body.systemInstruction.parts[0].text,'test-only system');
      assert.equal(raw.headers['x-goog-api-key'],'fixture-test-only');
    }
    const s=await x.call({...payload,stream:true,stream_options:{include_usage:true}});
    const text=await s.text();
    assert.equal(s.status,200,text);
    assert.match(text,/你好/);assert.doesNotMatch(text,/�/);
    assert.equal(text.match(/\[DONE\]/g)?.length,1);
    assert.match(text,/"prompt_tokens":120/);
    assert.equal(x.read(s).charged,row.charged);
    if (provider==='anthropic') {
      const a=await x.call({...chat,stream:true},'/v1/messages');
      assert.match(await a.text(),/event: message_stop/);
      assert.equal(x.read(a).charged,row.charged);
    }
    if (provider==='gemini') {
      const a=await x.call({contents:[{role:'user',parts:[{text:'hi'}]}]},'/v1beta/models/nice:streamGenerateContent?alt=sse');
      assert.match(await a.text(),/finishReason/);
      assert.equal(x.read(a).charged,row.charged);
    }
    const usage=await (await x.call(null,'/v1/usage')).json();
    assert.equal(usage.currency,'USD');
    assert.equal(usage.held,'0');
  });
}
test('retries only explicit pre-output failures and bills exactly once',async t=>{
  const x=await lab(t);
  x.model([x.channel('rate'),x.channel('pre-error'),x.channel('ok')]);
  const res=await x.call({...chat,stream:true});
  const text=await res.text();
  assert.match(text,/你好/);assert.ok(!text.includes('private'));
  assert.equal(x.fake.count,3);
  const row=x.read(res);
  const trail=JSON.parse(row.trail);
  assert.deepEqual(trail.map(a=>a.outcome),['retry','retry','ok']);
  assert.equal(new Set(trail.map(a=>a.id)).size,3);
  assert.equal(row.charged,292000);
  assert.equal(x.ctx.router.health(trail[0].id).state,'cooling');
});
test('a partial output never splices another answer or leaks upstream details',async t=>{
  const x=await lab(t);
  x.model([x.channel('partial'),x.channel('ok')]);
  const r=await x.call({...chat,stream:true});
  const text=await r.text();
  assert.match(text,/stream_error/);assert.ok(!text.includes('private'));
  const log=x.read(r);
  assert.equal(log.outcome,'partial');
  assert.equal(log.status,'review');
  assert.ok(log.hold>0);assert.equal(log.charged,0);
  assert.equal(x.fake.count,1);
});
test('missing usage, incomplete Claude metadata and broken success responses do not debit estimates',async t=>{
  const x=await lab(t);
  for (const scenario of ['missing','start-only','broken','truncate']) {
    x.model([x.channel(scenario,scenario==='start-only'?'anthropic':'openai')],{name:scenario});
    const r=await x.call({...chat,model:scenario,stream:['start-only','truncate'].includes(scenario)});
    await r.text();
    const log=x.read(r);
    assert.equal(log.status,'review',scenario);assert.equal(log.charged,0);assert.ok(log.hold>0);
  }
});
test('rejects redirects and bad inputs, with no forward to a second channel',async t=>{
  const x=await lab(t);
  for (const scenario of ['redirect','invalid']) {
    x.model([x.channel(scenario),x.channel()],{name:scenario});
    const a=await x.call({...chat,model:scenario});
    assert.equal(a.status,scenario==='redirect'?502:400);
    assert.equal(x.read(a).hold,0);
    assert.equal(x.read(a).status,'failed');
  }
  assert.equal(x.fake.count,2);
  assert.equal((await x.call({...chat,model:'invalid',max_tokens:1001})).status,400);
  assert.equal(x.fake.count,2);
});
test('idempotency collision and simultaneous request cannot overdraw a budget',async t=>{
  const x=await lab(t,{fixture:{delay:35},key:{budget:'0.01'}});
  x.model([x.channel()],{rate:{mode:'request',each:'0.01'}});
  const requests=await Promise.all([1,2,3].map(()=>x.call(chat,undefined,{'Idempotency-Key':'same'})));
  assert.deepEqual(requests.map(r=>r.status).sort(),[200,409,409]);
  const denied=await x.call();
  assert.equal(denied.status,402);
  const err=(await denied.json()).error;
  assert.equal(err.available,'0');assert.equal(err.required,'0.01');assert.equal(x.fake.count,1);
});
test('parallel requests across keys compete for one project reservation',async t=>{
  const x=await lab(t,{fixture:{delay:50}});
  x.db.run('UPDATE projects SET budget=10000000');
  const other=x.key();
  x.model([x.channel()],{rate:{mode:'request',each:'0.008'}});
  const answers=await Promise.all([x.call(),x.call(chat,undefined,{authorization:'Bearer '+other.token})]);
  assert.deepEqual(answers.map(r=>r.status).sort(),[200,402]);
  assert.equal(x.fake.count,1);
});
test('revoking a key mid-request blocks future calls, preserves the old receipt and has no effect on pending prices',async t=>{
  const x=await lab(t,{fixture:{delay:45}});
  x.model([x.channel()]);
  const response=x.call();
  for(let i=0;i<100 && !x.fake.count;i++) await wait(5);
  const model=getModel(x.db,'nice');
  batch(x.db,'owner',{models:[{...model,rate:{mode:'free'}}]});
  changeSecret(x.db,{name:'owner',role:'admin'},x.k1.id,{version:1},false);
  assert.throws(()=>authorise(x.db,x.k1.token));
  assert.equal((await x.call()).status,401);
  const r=await response;
  assert.equal(x.read(r).charged,292000);
});
test('client disconnect cancels the provider, records uncertainty and does not trip the breaker',async t=>{
  const x=await lab(t);
  const ch=x.channel('cancel');
  x.model([ch,x.channel('ok')]);
  const signal=new AbortController();
  const r=await x.call({...chat,stream:true},undefined,{},signal.signal);
  await r.body.getReader().read();signal.abort();
  for(let i=0;i<100 && !x.read(r).ended;i++) await wait(10);
  assert.equal(x.read(r).outcome,'cancelled');
  assert.equal(x.read(r).status,'review');assert.equal(x.fake.count,1);
  assert.equal(x.ctx.router.health(ch).failures,0);
});
test('responses, embeddings, reranking, images and speech have working distinct contracts',async t=>{
  const x=await lab(t);
  const ch=x.channel();
  for(const [kind,endpoint,data] of [
    ['responses','responses',{input:'a',stream:true}],['embedding','embeddings',{input:'a'}],
    ['rerank','rerank',{query:'a',documents:['a']}],['image','images/generations',{prompt:'a'}],
    ['speech','audio/speech',{input:'a',voice:'test'}]
  ]) {
    const rate=['responses','embedding'].includes(kind)?price:{mode:'request',each:'0.1'};
    x.model([ch],{name:kind,kind,rate});
    const r=await x.call({model:kind,...data},'/v1/'+endpoint);
    const text=await r.text();
    assert.equal(r.status,200,text);
    if(kind==='speech') assert.match(text,/RIFF/);
    if(kind==='responses') assert.match(text,/response.completed/);
    assert.equal(x.read(r).status,'ok');
    assert.ok(x.read(r).charged>0);
  }
});
