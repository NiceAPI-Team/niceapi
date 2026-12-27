import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab} from './helper.js';
import {verify} from '../scripts/backup.js';
import {vectorReply} from '../src/vectors.js';
import {setRules} from '../src/teams.js';

const kind='embedding',native='/v1beta/models/nice:',open='/v1/embeddings';
const text=s=>({content:{parts:[{text:s}]}});
const multi={requests:[{model:'models/nice',...text('A')},{model:'models/nice',...text('B')}]};
test('Google native embedding aliases, directory, typed media, per-model size lock and preflight',async t=>{
  const x=await lab(t);
  x.model([x.channel('ok','gemini')],{kind,tuning:{vectorSize:4}});
  const catalog=await (await x.call(null,'/v1beta/models')).json();
  assert.deepEqual(catalog.models[0].supportedGenerationMethods,['embedContent','batchEmbedContents']);
  const media={content:{parts:[{inlineData:{mimeType:'image/png',data:'eA=='}}]}};
  const preview=await (await x.call({model:'nice',endpoint:'batchEmbedContents',request:{requests:[media]}},'/v1/estimate')).json();
  assert.deepEqual(preview.required,['vision']);
  assert.ok(preview.route_available);
  assert.equal(x.fake.count,0);
  const single=await x.call(media,native+'embedContent');
  assert.equal(single.status,200);
  assert.equal((await single.json()).embedding.values.length,4);
  const batch=await x.call(multi,native+'batchEmbedContents');
  assert.equal(batch.status,200);
  const last=x.fake.calls.at(-1);
  assert.equal(last.path,'/ok/v1beta/models/up-0:batchEmbedContents');
  assert.ok(last.body.requests.every(r=>r.model==='models/up-0'&&r.outputDimensionality===4));
  assert.ok(last.headers['x-goog-api-key']);
  assert.equal(last.headers.authorization,undefined);
  assert.equal(x.read(batch).input,32);
  assert.equal(x.read(batch).charged,32000);
  for(const body of [{requests:[]},{requests:[{...text('x'),model:'models/other'}]},{requests:Array(101).fill(text('too many'))}, {...multi,stream:true}]){
    const bad=await x.call(body,native+'batchEmbedContents');
    assert.equal(bad.status,400);
    assert.equal((await bad.json()).error.code,400);
  }
  assert.equal((await x.call({...text('x'),outputDimensionality:8},native+'embedContent')).status,400);
  assert.equal((await x.call({model:'nice',input:'hi',dimensions:8},open)).status,400);
  setRules(x.db,'default',{protection:{secrets:'mask'}});
  assert.equal((await x.call(media,native+'embedContent')).status,403);
  assert.equal(x.fake.count,2);
  verify(x.db.db);
});

test('OpenAI to Gemini vector conversion preserves order and encodes little-endian floats',async t=>{
  const x=await lab(t);
  x.model([x.channel('ok','gemini')],{kind});
  const response=await x.call({model:'nice',input:['cat','dog'],dimensions:5,encoding_format:'base64'},open);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.model,'nice');
  assert.deepEqual(result.data.map(r=>r.index),[0,1]);
  assert.equal(Buffer.from(result.data[0].embedding,'base64').byteLength,20);
  assert.equal(Buffer.from(result.data[1].embedding,'base64').readFloatLE(0),1);
  assert.equal(result.usage.total_tokens,32);
  assert.equal(x.fake.calls[0].body.requests[1].content.parts[0].text,'dog');
  const res=await x.call({model:'nice',input:'single'},open);
  assert.equal((await res.json()).data[0].embedding[0],0.5);
  assert.match(x.fake.calls.at(-1).path,/:embedContent$/);
  for(const input of [[123,456],[],['text',17]])assert.equal((await x.call({model:'nice',input},open)).status,400);
  assert.equal((await x.call({model:'nice',input:'text',custom:true},open)).status,400);
  assert.equal(x.fake.count,2);
  const y=await lab(t);
  y.model([y.channel('ok','gemini'),y.channel()],{kind});
  const ids=await y.call({model:'nice',input:[1,2]},open);
  assert.equal(ids.status,200);
  assert.equal(y.fake.count,1);
  assert.match(y.fake.calls[0].path,/\/embeddings$/);
});

test('partial or missing vector usage leaves a visible hold, malformed batches cannot be returned',async t=>{
  const x=await lab(t);
  x.model([x.channel('missing','gemini')],{kind});
  const r=await x.call(multi,native+'batchEmbedContents');
  assert.equal(r.status,200);
  assert.equal(x.read(r).status,'review');
  assert.equal(x.read(r).charged,0);
  assert.ok(x.read(r).hold>0);
  const req={endpoint:'embedding',alias:'nice',body:{input:['cat','dog']}};
  const a={values:[0,1],statistics:{token_count:5}},b={values:[1,0],statistics:{token_count:7}};
  assert.equal(vectorReply(req,'gemini',{embeddings:[a,b]}).usage.input,12);
  assert.equal(vectorReply(req,'gemini',{embeddings:[a,b],usageMetadata:{promptTokenCount:13}}).usage.input,13);
  assert.equal(vectorReply(req,'gemini',{embeddings:[a,{values:b.values}]}).usage,null);
  for(const embeddings of [[a],[a,{values:[]}],[a,{values:[1]}],[a,{values:[0,NaN]}],[a,{...b,index:0}]]){
    assert.throws(()=>vectorReply(req,'gemini',{embeddings}),{code:'invalid_vector'});
  }
  const item=i=>({index:i,embedding:[i,1]});
  assert.deepEqual(vectorReply(req,'openai',{data:[item(1),item(0)]}).payload.data.map(r=>r.index),[0,1]);
  assert.throws(()=>vectorReply(req,'openai',{data:[item(1),item(1)]}),{code:'invalid_vector'});
  verify(x.db.db);
});
