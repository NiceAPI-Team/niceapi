import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab,admin,chat} from './helper.js';
import {saveProject,projects} from '../src/access.js';
import {compileNetworks,clientAddress} from '../src/policy.js';

function set(s,protection){
  const version=s.db.get("SELECT version FROM projects WHERE id='default'").version;
  saveProject(s.db,admin,{name:'restricted',version,protection},'default');
}
test('第一条线路在途时收紧项目规则，不把按旧规则准备的内容切换到下一账号',async t=>{
  const s=await lab(t,{fixture:{override:call=>{
    if(call.scenario==='fail')set(s,{contact:'mask'});
  }}});
  s.model([s.channel('fail'),s.channel('ok')]);
  const r=await s.call({...chat,messages:[{role:'user',content:'owner@example.com'}]});
  assert.equal(r.status,409);
  assert.equal((await r.json()).error.code,'configuration_changed');
  assert.equal(s.fake.count,1);
  const row=s.read(r);
  assert.equal(row.error,'configuration_changed');
  assert.equal(JSON.parse(row.trail).length,1);
  assert.equal(row.charged+row.hold,0);
});
test('上游明确拒绝后复查访问密钥，已撤销就不再向其他渠道发送',async t=>{
  const s=await lab(t,{fixture:{override:call=>{
    if(call.scenario==='fail')s.db.run('UPDATE keys SET enabled=0');
  }}});
  s.model([s.channel('fail'),s.channel('ok')]);
  const r=await s.call();
  assert.equal(r.status,401);
  assert.equal(s.fake.count,1);
  assert.equal(s.read(r).hold,0);
});
test('受限项目只看到可用别名，跨厂商自动切换和预检遵守渠道范围',async t=>{
  const s=await lab(t);
  const a=s.channel('fail'),b=s.channel('ok'),g=s.channel('gemini','gemini');
  s.model([a,b,g]);
  s.model([g],{name:'other'});
  set(s,{channels:[a]});
  const listed=await (await s.call(null,'/v1/models')).json();
  assert.deepEqual(listed.data.map(m=>m.id),['nice']);
  assert.deepEqual((await (await s.call(null,'/v1beta/models')).json()).models,[]);
  const blocked={...chat,model:'other'};
  assert.equal((await s.call(blocked)).status,404);
  assert.equal((await s.call({request:blocked},'/v1/estimate')).status,404);
  assert.equal((await s.call()).status,502);
  assert.equal(s.fake.count,1);assert.equal(s.fake.calls[0].scenario,'fail');
  set(s,{channels:[b]});
  const r=await s.call();assert.equal(r.status,200);assert.equal(s.fake.calls[1].scenario,'ok');
  const member={role:'member',project:'default'};
  assert.equal(projects(s.db,member)[0].protection.channels,undefined);
  assert.throws(()=>set(s,{channels:['nonexistent']}),{status:400});
});
test('CIDR 对密钥的发现、用量、预检与推理统一生效，未授权的转发头无效',async t=>{
  const s=await lab(t);
  s.model([s.channel()]);
  set(s,{networks:['192.0.2.0/24']});
  for(const [body,path] of [[null,'/v1/models'],[null,'/v1/usage'],[{request:chat},'/v1/estimate'],[chat,'/v1/chat/completions']]){
    const r=await s.call(body,path,{'x-forwarded-for':'192.0.2.1','x-real-ip':'192.0.2.1'});
    assert.equal(r.status,403);
    assert.equal((await r.json()).error.code,'source_denied');
  }
  assert.equal(s.fake.count,0);
  set(s,{networks:['127.0.0.1']});assert.equal((await s.call()).status,200);
  const ipv6=compileNetworks(['2001:db8:1::/48','192.0.2.1']);
  assert.ok(ipv6.has('2001:db8:1::11'));assert.ok(!ipv6.has('2001:db8:2::1'));
  assert.ok(ipv6.has('::ffff:192.0.2.1'));
  for(const invalid of [['127.0.0.1/33'],['localhost'],['1.2.3.4/0/0'],['2001:db8::1/129'],['::1%eth0']])
    assert.throws(()=>set(s,{networks:invalid}),{status:400});
});
test('仅由可信反向代理给出的从右向左第一个非代理地址用于访问检查',async t=>{
  const s=await lab(t,{app:{trusted:['127.0.0.1','10.0.0.0/8']}});
  s.model([s.channel()]);
  set(s,{networks:['192.0.2.0/24']});
  const call=x=>s.call(chat,undefined,{'x-forwarded-for':x});
  assert.equal((await s.call()).status,403);
  assert.equal((await call('192.0.2.1, 198.51.100.4, 10.1.2.3')).status,403);
  assert.equal((await call('192.0.2.8, 10.1.2.3')).status,200);
  assert.equal((await call('192.0.2.8, invalid')).status,403);
  assert.equal(clientAddress({socket:{remoteAddress:'127.0.0.1'},headers:{'x-forwarded-for':'10.1.1.1'}},s.ctx.trusted),null);
});
test('项目敏感信息检查先于估算，输入被替换且原值不进入账本或错误，工具参数不被改写',async t=>{
  const s=await lab(t);
  s.model([s.channel()],{tuning:{allowCount:true,continuationHours:24}});
  const ask=content=>({...chat,messages:[{role:'user',content}]});
  const email='demo@example.com',phone='13800001234',secret='sk-'+'x'.repeat(32);
  const input=ask([{type:'text',text:[email,phone,secret].join(' ')}]);
  set(s,{contact:'mask',secrets:'mask'});
  const q=await (await s.call({request:input},'/v1/estimate')).json();
  assert.deepEqual(q.redactions,{key:1,email:1,phone:1});assert.equal(s.fake.count,0);
  const r=await s.call(input);
  assert.equal(r.status,200);assert.equal(r.headers.get('x-niceapi-redactions'),'3');
  assert.equal(s.fake.calls[0].body.messages[0].content[0].text,'[EMAIL] [PHONE] [KEY]');
  assert.doesNotMatch(JSON.stringify(s.read(r)),/example\.com|13800001234|sk-xx/);
  assert.deepEqual(JSON.parse(s.read(r).trail)[0].redactions,q.redactions);
  assert.equal((await s.call({...chat,tools:[{type:'function',function:{name:'test',description:email}}]})).status,403);
  assert.equal((await s.call(ask([{type:'image_url',image_url:{url:'https://example.com/test'}}]))).status,403);
  assert.equal((await s.call({model:'nice',input:email},'/v1/responses/input_tokens')).status,200);
  assert.equal(s.fake.calls.at(-1).body.input,'[EMAIL]');
  set(s,{secrets:'block',stateless:true});
  const denied=await s.call(input);assert.equal(denied.status,403);
  assert.doesNotMatch(await denied.text(),/example\.com|13800001234|sk-xx/);
  assert.equal((await s.call({model:'nice',input:'x',store:true},'/v1/responses')).status,403);
  assert.equal(s.fake.count,2);
});
