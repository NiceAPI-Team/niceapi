import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';
import {lab,admin} from './helper.js';
import {createApp} from '../src/app.js';
import {Store} from '../src/store.js';
import {batch,saveChannel} from '../src/catalog.js';
import {saveProject} from '../src/access.js';
import {adjust,wallet} from '../src/teams.js';
import {reconcile} from '../src/ledger.js';
import {invoice,price,selection} from '../src/money.js';

const api='/v1/video/tasks',ark='/api/v3/contents/generations/tasks';
const video={model:'nice',content:[{type:'text',text:'private synthetic video prompt'}],duration:5,resolution:'720p',generate_audio:false};
const rate={mode:'variants',unit:'second',values:{'720p:silent':'0.045','720p:audio':'0.07','1080p:audio':'0.110001'}};
const cost={mode:'variants',unit:'second',values:{'720p:silent':'0.02','720p:audio':'0.04','1080p:audio':'0.06'}};
const image={mode:'variants',unit:'image',values:{'1024x1024:high':'0.065','1024x1024:low':'0.015'}};
const auth=k=>({authorization:'Bearer '+k.token});
const kind='video';
function define(s,scenario='west',extra={}){
  const channel=s.channel(scenario);
  s.model([],{kind,rate,lanes:[{channel,upstream:'private-upstream',cost}],...extra});
  return channel;
}
async function make(t,scenario='west',opts={}){
  const s=await lab(t,{app:{jobWorker:false,...opts}});
  s.cid=define(s,scenario);
  return s;
}
test('规格价表校验、选择与预检均精确到输入参数，未标价组合不调用上游',async t=>{
  assert.equal(invoice(selection(price(rate),'1080p:audio',30),{}).amount,3300030000);
  assert.throws(()=>price({...rate,values:{'720p':'0.1'}}));
  assert.throws(()=>selection(price(rate),'720p:silent',-1));
  assert.throws(()=>selection(price(image),'1024x1024:high',2));
  const s=await make(t);
  const preview=await s.call({endpoint:'video',request:video},'/v1/estimate');
  assert.equal(preview.status,200);
  const data=await preview.json();assert.equal(data.reserve,'0.225');assert.equal(data.selection.quantity,5);
  const admin=s.browser();await admin.setup();
  const health=await admin.ok('health');
  assert.equal(health.lines[0].example.quantity,5);
  assert.ok(health.lines[0].estimate>0);
  assert.equal((await s.call(video,api,{'x-niceapi-max-usd':'0.224999999'})).status,402);
  for(const extra of [{duration:-1},{duration:31},{resolution:'480p'},{generate_audio:'false'},{generate_audio:null},
    {content:[{type:'text',text:'bad --dur 12'}]},{callback_url:'https://example.com'},{stream:true},{draft:true}]){
    assert.equal((await s.call({...video,...extra},api)).status,400);
  }
  assert.equal(s.fake.count,0);
  assert.throws(()=>s.model([],{kind,rate,version:1,lanes:[{channel:s.cid,upstream:'eg',cost:{...cost,values:{'720p:silent':'0.01'}}}]}));
});
test('图片生成与编辑选择规格，试算和历史重放只对比匹配的规格',async t=>{
  const s=await lab(t);
  const c=s.channel();
  s.model([c],{kind:'image',rate:image});
  s.model([c],{name:'edit',kind:'imageEdit',rate:image});
  const request={model:'nice',prompt:'test',size:'1024x1024',quality:'high'};
  const r=await s.call(request,'/v1/images/generations');
  assert.equal(r.status,200);assert.equal(s.read(r).charged,65000000);
  assert.equal(JSON.parse(s.read(r).receipt).lines[0].spec,'1024x1024:high');
  assert.equal((await s.call({...request,quality:'medium'},'/v1/images/generations')).status,400);
  const form=new FormData();
  for(const [k,v] of Object.entries({...request,model:'edit',quality:'low'}))form.set(k,v);
  form.set('image',new Blob(['test']),'photo.png');
  const edit=await fetch(s.url+'/v1/images/edits',{method:'POST',headers:auth(s.k1),body:form});
  assert.equal(edit.status,200);assert.equal(s.read(edit).charged,15000000);
  const a=s.browser();await a.setup();
  const quote=await a.ok('quote',{name:'nice',sample:{spec:'1024x1024:low'}});
  assert.equal(quote.amount,15000000);
  const rows=await a.ok('compare',{kind:'image',sample:{spec:'auto:low'}});
  assert.equal(rows[0].amount,null);
  const updates={models:[{name:'nice',version:1,kind:'image',lanes:[{channel:c,upstream:'a'}],rate:{...image,values:{'1024x1024:high':'0.07'}}}]};
  const preview=batch(s.db,'owner',updates,true).changes[0];
  assert.equal(preview.history.matched,1);assert.equal(preview.history.after,70000000);
  assert.ok(preview.warnings.some(v=>v.includes('移除')));
});
test('提交使用原账号，轮询合并，保留原价、预付预算与幂等，一次成功只结算一笔',async t=>{
  const s=await make(t);
  saveProject(s.db,admin,{name:'default',version:1,prepaid:true},'default');
  adjust(s.db,admin.name,{project:'default',version:1,direction:'credit',amount:'1',note:'video fixture'});
  const r=await s.call(video,ark,{'idempotency-key':'one'});
  assert.equal(r.status,200);
  const {id,request_id:rid}=await r.json();
  assert.match(id,/^job_/);assert.equal(rid,r.headers.get('x-request-id'));
  assert.equal(s.read(r).status,'pending');assert.equal(s.read(r).charged,0);
  assert.equal(wallet(s.db,'default').held,225000000);
  const stored=s.db.get('SELECT * FROM video_tasks');
  assert.doesNotMatch(JSON.stringify(stored),/cgt-|private synthetic|private-url/);
  assert.equal((await s.call(video,api,{'idempotency-key':'one'})).status,409);
  const other=auth(s.key());
  assert.equal((await s.call(null,api+'/'+id,other)).status,404);
  assert.equal((await (await s.call(null,ark,other)).json()).total,0);
  const j=s.ctx.jobs;
  await Promise.all(Array.from({length:8},()=>j.poll(id)));
  assert.equal(s.fake.count,2);
  assert.equal((await (await s.call(null,ark+'/'+id)).json()).status,'running');
  const extra=s.channel('east');
  s.model([extra],{kind,version:1,rate:{mode:'request',each:'0.49'}});
  await Promise.all([j.poll(id),j.poll(id)]);
  assert.equal(s.fake.count,3);
  assert.equal(s.fake.calls.at(-1).scenario,'west');
  assert.equal(s.fake.calls.at(-1).headers.authorization,s.fake.calls[0].headers.authorization);
  const result=await (await s.call(null,api+'/'+id)).json();
  assert.equal(result.status,'succeeded');assert.equal(result.model,'nice');
  assert.ok(result.content.video_url.startsWith('https://'));
  assert.equal(result.billing.charged,'0.225');assert.equal(s.read(r).charged,225000000);
  assert.equal(s.read(r).cost,100000000);
  assert.equal(wallet(s.db,'default').held,0);assert.equal(wallet(s.db,'default').balance,775000000);
  assert.equal(s.db.get('SELECT count(*) n FROM requests').n,1);
  assert.doesNotMatch(JSON.stringify(s.db.get('SELECT * FROM video_tasks')),/private-url/);
  assert.doesNotMatch(JSON.stringify(s.read(r)),/private synthetic|private-url|cgt-/);
  const list=await (await s.call(null,api+'?filter.status=succeeded')).json();
  assert.equal(list.total,1);assert.equal(list.items[0].content,undefined);
  await j.poll(id);assert.equal(s.fake.count,3);
  s.db.run('UPDATE video_tasks SET expires=0');
  const expired=await (await s.call(null,api+'/'+id)).json();assert.equal(expired.content,undefined);
});
test('上游失败或取消释放额度，规格不一致或多次查询异常冻结，不发生自动重复扣款',async t=>{
  for(const scenario of ['rejected','cancelled','expired','mismatch','poll-error']){
    const s=await make(t,scenario);
    const r=await s.call(video,api);const {id}=await r.json();
    if(scenario==='poll-error')s.db.run('UPDATE video_tasks SET failures=9');
    await s.ctx.jobs.poll(id);await s.ctx.jobs.poll(id);
    const row=s.read(r);
    assert.equal(row.charged,0);
    if(['mismatch','poll-error'].includes(scenario)){
      assert.equal(row.status,'review');assert.equal(row.hold,225000000);
      reconcile(s.db,'owner',row.id,{action:'release',note:'manual verification'});
      await s.ctx.jobs.poll(id);assert.equal(s.read(r).hold,0);
    }else{
      assert.equal(row.status,scenario==='cancelled'?'cancelled':'failed');assert.equal(row.hold,0);
    }
  }
});
test('提交结果不明不跨渠道重试，明确限流可切换，密钥更换后不跨账号查询',async t=>{
  for(const scenario of ['no-id','fail','rate']){
    const s=await lab(t,{app:{jobWorker:false}});
    const c=s.channel('west');
    s.model([s.channel(scenario),c],{kind,rate});
    const r=await s.call(video,api);
    if(scenario!=='rate'){
      assert.equal(r.status,502);assert.equal(s.fake.count,1);assert.equal(s.read(r).status,'review');continue;
    }
    assert.equal(r.status,200);
    const {id}=await r.json();
    const row=s.db.get('SELECT * FROM channels WHERE id=?',c);
    saveChannel(s.ctx,'owner',{...row,limits:{},enabled:true,apiKey:'new-test-key'},c);
    await s.ctx.jobs.poll(id);assert.equal(s.fake.count,2);assert.equal(s.read(r).status,'review');
  }
});
test('服务恢复后继续轮询已受理的任务，不重发原始请求',async t=>{
  const db=new Store({memory:true});t.after(()=>db.close());
  const s=await make(t,'west',{db});
  const r=await s.call(video,api);await r.json();
  s.app.server.closeAllConnections();await s.app.close();
  db.run('UPDATE video_tasks SET next=0');
  const next=createApp({db,allow:[s.fake.url],jobDelay:30});
  try{
    await next.listen();
    for(let i=0;i<150&&s.read(r).status==='pending';i++)await pause(40);
    assert.equal(s.read(r).status,'ok');
    assert.deepEqual(s.fake.calls.map(c=>c.method),['POST','GET','GET']);
    assert.equal(s.read(r).charged,225000000);
  }finally{await next.close();}
});
