import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,price,admin} from './helper.js';
import {getModel,saveChannel} from '../src/catalog.js';
import {saveProject} from '../src/access.js';
import {sendJSON} from '../src/relay.js';

const spec=source=>({source,amount:2,label:'edge',mode:'split',enabled:true,models:['nice'],version:1});
const keys=['credential-only-two','credential-only-three'];
test('拆分权重守恒，账号隔离并沿用同一价表和采购单价，项目不会获得隐含渠道授权',async t=>{
  const s=await lab(t),a=s.browser();
  await a.setup();
  const c=s.channel('ok','openai',{limits:{rpm:77,tpm:40000}});
  s.model([c],{lanes:[{channel:c,weight:100,upstream:'chat-03',cost:price}]});
  saveProject(s.db,admin,{name:'limited',version:1,protection:{channels:[c]}},'default');
  const before=getModel(s.db,'nice');
  const data=spec(c),plan=await a.ok('pools/preview',data);
  assert.equal(plan.exclusions,1);
  assert.deepEqual(plan.changes[0].weights,[34,33,33]);
  assert.equal(s.db.get('SELECT count(*) n FROM channels').n,1);
  const result=await a.ok('pools/provision',{...data,revision:plan.revision,credentials:keys});
  const after=getModel(s.db,'nice');
  assert.equal(before.priceId,after.priceId);
  assert.equal(before.version+1,after.version);
  assert.deepEqual(after.lanes.map(l=>l.weight),[34,33,33]);
  for(const [i,id] of result.channels.entries()){
    const row=s.db.get('SELECT * FROM channels WHERE id=?',id);
    assert.equal(s.db.vault.open(row.secret,row.id),keys[i]);
    assert.notEqual(row.secret,keys[i]);
    assert.equal(JSON.parse(row.limits).rpm,77);
    assert.deepEqual(after.lanes[i+1].cost,before.lanes[0].cost);
    assert.equal(after.lanes[i+1].upstream,'chat-03');
    assert.equal(after.lanes[i+1].priority,before.lanes[0].priority);
  }
  const state=await a.ok('state');
  assert.equal(state.channels.filter(x=>x.pool===c).length,3);
  const output=JSON.stringify([state,plan,result,s.db.all('SELECT * FROM audit')]);
  assert.ok(![...keys,'fixture-test-only'].some(k=>output.includes(k)));
  assert.equal((await s.call()).status,200);
  assert.equal(s.fake.calls[0].headers.authorization,'Bearer fixture-test-only');
});
test('批量添加拒绝重复凭据、部分无效、过期预览，失败时不遗留渠道或审计记录',async t=>{
  const s=await lab(t),a=s.browser();await a.setup();
  const c=s.channel();s.model([c]);
  const data=spec(c),plan=await a.ok('pools/preview',data);
  const before=s.db.get('SELECT count(*) n FROM audit').n;
  for(const credentials of [['fixture-test-only',keys[1]],[keys[0],keys[0]],[keys[0]],[keys[0],'invalid secret']]){
    const res=await a.visit('pools/provision',{...data,revision:plan.revision,credentials});
    assert.ok([400,409].includes(res.status));
    assert.equal(s.db.get('SELECT count(*) n FROM channels').n,1);
    assert.equal(s.db.get('SELECT count(*) n FROM audit').n,before);
  }
  s.model([c],{version:1,policy:'sticky'});
  assert.equal((await a.visit('pools/provision',{...data,revision:plan.revision,credentials:keys})).status,409);
  assert.equal(s.db.get('SELECT count(*) n FROM channels').n,1);
});
test('备用账号最后参与，原优先顺序不变，未启用的账号不接收请求',async t=>{
  const s=await lab(t),a=s.browser();await a.setup();
  const c=s.channel('ok'),d=s.channel('back');s.model([c,d]);
  const data={...spec(c),mode:'standby',enabled:false};
  const {revision}=await a.ok('pools/preview',data);
  await a.ok('pools/provision',{...data,revision,credentials:keys});
  assert.deepEqual(getModel(s.db,'nice').lanes.map(l=>l.priority),[3,2,1,1]);
  assert.equal(s.db.get('SELECT count(*) n FROM channels WHERE enabled=0').n,2);
});
test('目录差异与人工确认基线比较，失败不抹去目录，定时检测跳过停用渠道',async t=>{
  let names=['up-0','old'],bad=false;
  const s=await lab(t,{fixture:{override:(call,res)=>{
    if(!call.path.endsWith('/models'))return;
    sendJSON(res,200,bad?{unusable:'ignored'}:{data:names.map(id=>({id,private:'irrelevant'}))});
    return true;
  }}}),a=s.browser();
  await a.setup();
  const c=s.channel();s.model([c]);
  const get=()=>a.ok('inventory?channel='+c);
  const check=async()=>{await a.ok('inventory/check',{channels:[{id:c,version:1}]});return get();};
  const first=await check();
  assert.deepEqual(first.added,[]);
  assert.deepEqual(first.models,['old','up-0']);
  names=['new','new','sk-'+'r'.repeat(30),'fixture-test-only','..'];
  const second=await check();
  assert.deepEqual(second.added,['new']);assert.deepEqual(second.removed,['old','up-0']);
  assert.deepEqual(second.missing,['up-0']);
  assert.deepEqual(second.models,['new']);
  const update={channel:c,version:1,minutes:60,ack:true};
  assert.equal((await a.visit('inventory/configure',{...update,revision:first.revision})).status,409);
  const acked=await a.ok('inventory/configure',{...update,revision:second.revision});
  assert.deepEqual(acked.added,[]);assert.deepEqual(acked.removed,[]);
  bad=true;
  const failed=await check();
  assert.ok(failed.error);
  assert.equal(failed.failures,1);
  assert.deepEqual(failed.models,['new']);
  assert.equal(failed.history.length,3);
  assert.equal((await a.visit('inventory/configure',{...update,revision:failed.revision})).status,400);
  bad=false;names=['up-0','new'];
  s.db.run('UPDATE inventory SET due=0');
  await s.ctx.checks.tick();
  assert.deepEqual((await get()).added,['up-0']);
  s.db.run('UPDATE channels SET enabled=0');s.db.run('UPDATE inventory SET due=0');
  await s.ctx.checks.tick();assert.equal(s.fake.count,4);
  assert.equal(getModel(s.db,'nice').version,1);
  assert.equal(s.db.get('SELECT count(*) n FROM requests').n,0);
});
test('在检测期间修改配置，过期结果被丢弃',async t=>{
  const s=await lab(t,{fixture:{override:call=>{
    if(!call.path.endsWith('/models'))return;
    saveChannel(s.ctx,admin.name,{name:'renamed',url:s.fake.url+'/ok/v1',provider:'openai',version:1},c);
  }}}),a=s.browser();
  await a.setup();
  const c=s.channel();
  const r=await a.ok('inventory/check',{channels:[{id:c,version:1}]});
  assert.equal(r.items[0].error,'conflict');
  assert.equal(s.db.get('SELECT count(*) n FROM inventory').n,0);
});
