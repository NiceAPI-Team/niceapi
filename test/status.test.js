import test from 'node:test';
import assert from 'node:assert/strict';
import {lab,chat} from './helper.js';
import {statusSettings,publicStatus} from '../src/status.js';
import {serviceDates} from '../src/service-health.js';
import {now,day} from '../src/lib.js';

const settings={action:'settings',enabled:true,timing:true,title:'Example & Team',intro:'公开 <仅显示> 页面',
  support:'https://example.org/contact',services:[{model:'nice',label:'对话服务'}]};
async function setup(t){
  const s=await lab(t);
  const a=s.browser();await a.setup();
  s.model([s.channel()]);
  const access=(path,method='GET')=>fetch(s.url+path,{method});
  const inspect=()=>a.ok('status-page');
  const draft=async change=>{
    const version=(await inspect()).version;
    return {version,change,...await a.ok('status-page/preview',{version,change})};
  };
  const publish=async change=>{
    const {version,revision}=await draft(change);
    return a.ok('status-page/publish',{change,version,revision,confirmed:true});
  };
  return {...s,a,access,inspect,draft,publish};
}
test('访客状态页默认隐藏，显式确认变更后公开，HTML、JSON、Atom 都不携带渠道、项目和用户数据',async t=>{
  const s=await setup(t);
  for(const path of ['/status','/status.json','/status.atom'])assert.equal((await s.access(path)).status,404);
  const {version,revision,snapshot}=await s.draft(settings);
  assert.equal(snapshot.status,'unknown');
  assert.equal((await s.a.visit('status-page/publish',{version,change:settings,revision})).status,400);
  const spoof={...settings,title:'other'};
  assert.equal((await s.a.visit('status-page/publish',{version,change:spoof,revision,confirmed:true})).status,409);
  const change=await s.publish(settings);
  assert.equal(change.version,1);
  assert.equal((await s.a.visit('status-page/preview',{version,change:settings})).status,409);
  for(const support of ['http://example.org','https://user:secret@example.com','https://example.org/?key=secret']){
    const r=await s.a.visit('status-page/preview',{version:1,change:{...settings,support}});
    assert.equal(r.status,400);
  }
  for(const c of [{...settings,services:[]},{...settings,services:[...settings.services,...settings.services]}]){
    assert.equal((await s.a.visit('status-page/preview',{version:1,change:c})).status,400);
  }
  await s.publish({action:'post',kind:'notice',title:'<升级 & 公告>',message:'更新后 <strong> 示例 & 测试'});
  const a=await s.access('/status');
  const html=await a.text();
  assert.equal(a.status,200);
  assert.match(html,/&lt;升级 &amp; 公告&gt;/);
  assert.ok(!html.includes('<strong> 示例'));
  assert.match(html,/对话服务/);
  assert.equal((await s.access('/status','HEAD')).headers.get('content-length'),String(Buffer.byteLength(html)));
  const data=await (await s.access('/status.json')).json();
  assert.equal(data.services[0].history.length,30);
  assert.equal(data.services[0].ttft_p90_ms,null);
  assert.ok(data.services[0].history.every(x=>x===null));
  const feed=await (await s.access('/status.atom')).text();
  assert.match(feed,/application|http:\/\/www.w3.org\/2005\/Atom/);
  assert.match(feed,/&lt;strong&gt; 示例 &amp; 测试/);
  for(const v of ['"nice"','"model"','fixture-test-only','up-0','ok1','owner',s.k1.token,s.k1.id,'默认项目']){
    assert.ok(!(html+feed+JSON.stringify(data)).includes(v),'leaked '+v.slice(0,5));
  }
  assert.equal((await s.browser().visit('status-page')).status,401);
  assert.ok((await s.browser().ok('session')).statusPage);
  await s.publish({...settings,enabled:false});
  for(const path of ['/status','/status.json','/status.atom'])assert.equal((await s.access(path)).status,404);
});
test('当前样本与 30 天聚合只采用有效结局，排除取消、调用方错误和计数，重试成功只记一次',async t=>{
  const s=await setup(t);
  await s.publish(settings);
  for(let i=0;i<12;i++)await (await s.call({...chat,stream:true})).text();
  const state=()=>publicStatus(s.ctx).services[0];
  assert.equal(state().status,'operational');
  assert.equal(state().success,100);
  assert.equal(state().history.at(-1),100);
  assert.ok(Number.isFinite(state().ttft_p90_ms));
  const keys=s.db.all('SELECT id FROM requests').map(r=>r.id);
  const set=(i,outcome,http)=>s.db.run('UPDATE requests SET outcome=?,http=? WHERE id=?',outcome,http,keys[i]);
  set(0,'cancelled',499);set(1,'failed',400);
  assert.equal(state().recent,100);
  set(2,'partial',502);
  assert.equal(state().status,'degraded');
  assert.equal(state().success,90);
  assert.equal(state().recent,90);
  assert.equal(state().ttft_p90_ms,null);
  set(1,'failed',429);
  assert.equal(state().success,81.81);
  set(1,'failed',429);
  assert.equal(state().success,81.81);
  for(let i=3;i<9;i++)set(i,'failed',502);
  assert.equal(state().status,'unavailable');
  s.db.run("UPDATE requests SET status='confirmed' WHERE outcome='ok'");
  assert.equal(s.db.get('SELECT sum(n) n FROM service_daily').n,11);
  // 23-hour and 25-hour days must not duplicate or omit a slot.
  for(const iso of ['2026-03-14','2026-11-09']){
    const dates=serviceDates(Date.parse(iso+'T18:00:00Z'),'America/New_York');
    assert.equal(new Set(dates.map(x=>x.date)).size,30);
    assert.ok(dates.some((d,i)=>i&&d.stamp-dates[i-1].stamp!==day));
  }
});

test('公告按对外展示范围过滤，故障有可跟踪的修复过程，维护窗口自动开始和结束',async t=>{
  const s=await setup(t);
  await s.publish(settings);
  const start=now()+3600000,end=start+3600000;
  const view=at=>publicStatus(s.ctx,statusSettings(s.db),at);
  const targets=['nice'];
  await s.publish({action:'post',kind:'maintenance',start,end,title:'例行维护',targets,message:'将短暂中断'});
  assert.equal(view(start-1).notices[0].stage,'scheduled');
  assert.equal(view(start).status,'maintenance');
  assert.equal(view(end).notices[0].stage,'resolved');
  assert.equal(view(end).status,'unknown');
  await s.publish({action:'post',kind:'incident',severity:'degraded',title:'上游响应变慢',targets,message:'正在切换'});
  assert.equal(view(start).status,'degraded');
  const {id}=view(start).notices[0];
  await s.publish({action:'update',id,stage:'monitoring',message:'已经切换'});
  await s.publish({action:'update',id,stage:'resolved',message:'恢复正常'});
  const snapshot=view(end);
  assert.equal(snapshot.status,'unknown');
  assert.deepEqual(snapshot.notices[0].labels,['对话服务']);
  assert.equal(snapshot.notices[0].updates.length,3);
  await s.publish({action:'remove',id});
  assert.equal(view(start).notices.length,1);
  s.model([s.channel()],{name:'other'});
  await s.publish({...settings,services:[{model:'other',label:'其他服务'}]});
  assert.equal(view(start).notices.length,0);
  assert.equal(view(start).status,'unknown');
  const c={action:'post',kind:'notice',title:'勿发布',message:'Bearer '+s.k1.token};
  assert.equal((await s.a.visit('status-page/preview',{version:(await s.inspect()).version,change:c})).status,403);
});
