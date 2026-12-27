import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab,chat,admin} from './helper.js';
import {saveChannel} from '../src/catalog.js';
import {changeSecret} from '../src/access.js';

const request={model:'nice',input:'test',store:true};
const path='/v1/responses';
const tuning={allowCount:true,continuationHours:24};
const start=async s=>(await (await s.call(request,path)).json()).id;
const headers=token=>({authorization:'Bearer '+token});

test('Responses 默认不存储且未授权的跨会话资源不会发送给共享账号',async t=>{
  const s=await lab(t);
  s.model([s.channel()]);
  const r=await s.call({model:'nice',input:'fresh'},path);
  assert.equal(r.status,200);
  assert.equal(s.fake.calls[0].body.store,false);
  assert.equal(s.db.get('SELECT count(*) n FROM response_links').n,0);
  assert.equal((await s.call(request,path)).status,403);
  assert.equal((await s.call({...request,store:false,previous_response_id:'resp_fixture'},path)).status,403);
  for(const extra of [{background:true},{conversation:'conv_123'},{prompt:{id:'pmpt_123'}},{input:[{type:'item_reference',id:'msg_1'}]},
    {input:[{role:'user',content:[{type:'input_file',file_id:'file_sample'}]}]},{tools:[{type:'file_search',vector_store_ids:['vs_test']}]}]){
    assert.equal((await s.call({model:'nice',input:'a',...extra},path)).status,400);
  }
  assert.equal((await s.call({...chat,store:true})).status,400);
  assert.equal(s.fake.count,1);
});

test('续接只允许原密钥、项目、别名和上游账号，预检和计数都考虑历史上下文',async t=>{
  const s=await lab(t);
  const a=s.channel('east'),b=s.channel('west');
  s.model([a,b],{tuning});
  s.model([a,b],{name:'other',tuning});
  const handle=await start(s);
  assert.match(handle,/^resp_nice_/);
  const row=s.db.get('SELECT * FROM response_links');
  assert.equal(row.context,171);
  assert.doesNotMatch(JSON.stringify(row),/resp_fixture|resp_nice_|"test"/);
  const follow={...request,previous_response_id:handle};
  assert.equal((await s.call(follow,path,headers(s.key().token))).status,404);
  assert.equal((await s.call({...follow,model:'other'},path)).status,404);
  assert.equal((await s.call({...follow,previous_response_id:'resp_fixture'},path)).status,404);
  assert.equal(s.fake.count,1);
  const quote=await (await s.call({endpoint:'responses',request:follow},'/v1/estimate')).json();
  assert.equal(quote.history_estimate,171);
  const count=await s.call({...follow,store:false},path+'/input_tokens');
  assert.equal(count.status,200);
  assert.equal(s.fake.calls.at(-1).body.previous_response_id,'resp_fixture');
  s.model([a,b],{version:1,tuning,lanes:[{channel:a,priority:1,upstream:'up-0'},{channel:b,priority:20,upstream:'up-1'}]});
  const next=await s.call(follow,path);
  assert.equal(next.status,200);assert.notEqual((await next.json()).id,handle);
  assert.equal(s.fake.calls.at(-1).scenario,'east');
  assert.equal(s.fake.calls.at(-1).body.previous_response_id,'resp_fixture');
  assert.equal(s.read(next).reserved,Math.round(Number(quote.reserve)*1e9));
  s.ctx.router.state(a).until=Date.now()+60000;
  assert.equal((await s.call(follow,path)).status,503);
  assert.equal(s.fake.count,3);
  s.ctx.router.clear(a);
  const x=s.db.get('SELECT * FROM channels WHERE id=?',a);
  saveChannel(s.ctx,'owner',{...x,enabled:true,limits:{},apiKey:'replacement-only'},a);
  assert.equal((await s.call(follow,path)).status,404);
  assert.equal(s.fake.count,3);
});

test('流式终帧返回前已完成映射，主动遗忘只移除本地关联',async t=>{
  const s=await lab(t);
  s.model([s.channel('split')],{tuning});
  const r=await s.call({...request,stream:true},path);
  const stream=await r.text();
  assert.doesNotMatch(stream,/resp_fixture/);
  const ids=stream.match(/resp_nice_[\w-]+/g);
  assert.equal(ids.length,2);
  const [handle,end]=ids;
  assert.equal(handle,end);
  const follow={...request,store:false,previous_response_id:end};
  assert.equal((await s.call(follow,path)).status,200);
  assert.equal((await s.call({id:handle},path+'/forget',headers(s.key().token))).status,404);
  const forgotten=await s.call({id:handle},path+'/forget');
  assert.equal((await forgotten.json()).deleted_upstream,false);
  assert.equal((await s.call(follow,path)).status,404);
  assert.equal(s.fake.count,2);
});
test('会话超过有效期、管理员关闭续接、吊销密钥后不可继续',async t=>{
  const s=await lab(t);
  const c=s.channel();
  s.model([c],{tuning});
  const first=await start(s);
  s.db.run('UPDATE response_links SET expires=0');
  assert.equal((await s.call({...request,previous_response_id:first},path)).status,404);
  await start(s);
  s.model([c],{version:1,tuning:{}});
  assert.equal(s.db.get('SELECT count(*) n FROM response_links').n,0);
  s.model([c],{version:2,tuning});
  await start(s);
  changeSecret(s.db,admin,s.k1.id,{version:1},false);
  assert.equal(s.db.get('SELECT count(*) n FROM response_links').n,0);
});
