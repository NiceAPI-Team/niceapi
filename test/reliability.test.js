import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve,basename} from 'node:path';
import {Store} from '../src/store.js';
import {lab,chat,price} from './helper.js';
import {batch,getModel} from '../src/catalog.js';
import {admit,authorise,complete,refund,spent} from '../src/ledger.js';
import {snapshot,inspect,restore,verify} from '../scripts/backup.js';
import {setRules} from '../src/teams.js';
import {batchInfo} from '../src/batch-store.js';
import {now,rand} from '../src/lib.js';

function temp(t) {
  const base=resolve(tmpdir());
  const dir=mkdtempSync(join(base,'niceapi-store-'));
  t.after(()=>cleanup(dir));
  return dir;
}
function cleanup(dir) {
  if(dirname(dir)===resolve(tmpdir())&&basename(dir).startsWith('niceapi-store-'))rmSync(dir,{recursive:true,force:true,maxRetries:3});
}
test('coalesced writes preserve ordering and roll back only the failed subtransaction',async t=>{
  const db=new Store({memory:true});t.after(()=>db.close());
  const tasks=Array.from({length:160},(_,i)=>db.write(()=>{
    db.log('test','write',String(i));
    if(i%9===0)throw new Error('intentional');
    return i;
  }));
  const results=await Promise.allSettled(tasks);
  assert.equal(results.filter(x=>x.status==='rejected').length,18);
  assert.deepEqual(db.all('SELECT subject FROM audit ORDER BY id').map(x=>+x.subject),results.filter(x=>x.status==='fulfilled').map(x=>x.value));
  assert.equal(db.db.isTransaction,false);
});
test('online backup, verification, wrong-key refusal, restore to a new directory and in-flight recovery',async t=>{
  const root=mkdtempSync(join(resolve(tmpdir()),'niceapi-store-')),dir=join(root,'source');
  const x=await lab(t,{app:{memory:false,dir,batchAuto:false}});
  t.after(()=>cleanup(root));
  const a=x.browser();await a.setup();
  const c=x.channel();x.model([c],{lanes:[{channel:c,upstream:'up-0',cost:price}]});
  const monitor={model:'nice',channel:c,minutes:5,dailyBudget:'0.25'};
  const view=await a.ok('monitor/preview',monitor);
  await a.ok('monitor/configure',{...monitor,confirmed:true,revision:view.revision});
  const r=await x.call();
  const req=x.read(r);
  const ticket=admit(x.db,{model:getModel(x.db,'nice'),key:authorise(x.db,x.k1.token),endpoint:'chat',input:100,output:100,stream:true});
  setRules(x.db,'default',{protection:{batches:true}});
  const endpoint='/v1/chat/completions';
  const form=new FormData();
  form.append('purpose','batch');
  form.append('file',new Blob([JSON.stringify({custom_id:'before',method:'POST',url:endpoint,body:{model:'nice',messages:[{role:'user',content:'hello'}]}})]),'in.jsonl');
  const uploaded=await fetch(x.url+'/v1/files',{method:'POST',body:form,headers:{authorization:'Bearer '+x.k1.token}});
  assert.equal(uploaded.status,200);
  const launch=await x.call({input_file_id:(await uploaded.json()).id,endpoint,completion_window:'24h'},'/v1/batches');
  assert.equal(launch.status,200);
  const pricePlan={entries:[{name:'nice',version:1,rate:{...getModel(x.db,'nice').rate,input:'2'}}],scheduled:Date.now()+600000,reason:'later'};
  const preview=await a.ok('pricing/preview',pricePlan);
  await a.ok('pricing/submit',{...pricePlan,revision:preview.revision,confirmed:true});
  x.db.set('statusPage',{enabled:true,version:5,notices:[],services:[]});
  x.db.set('landingPage',{published:true,name:'Lab',models:[],version:2});
  x.db.set('rewardRules',{daily:50,referrals:true,version:2});
  x.db.set('commerce:default',{billing:'plan',checkout:true,provider:'live',version:3});
  const {dest,meta}=await snapshot(dir,join(root,'backups'));
  assert.equal(meta.pending,1);
  assert.equal(meta.requests,2);
  assert.ok(!existsSync(join(dest,'master.key')));
  complete(x.db,ticket,{status:'failed',code:400});
  refund(x.db,'owner',req.id,{amount:'0.0001',expected:req.charged,note:'test refund'});
  assert.equal(verify(x.db.db).charged,req.charged-100000);
  assert.equal((await inspect(dest)).charged,req.charged);
  await assert.rejects(restore(dest,dir,join(dir,'master.key')),/覆盖/);
  const target=join(root,'restored');
  await assert.rejects(restore(dest,target,undefined,rand(32)),/不匹配/);
  assert.ok(!existsSync(target));
  const info=await restore(dest,target,join(dir,'master.key'),'');
  assert.equal(info.pending,0);assert.equal(info.held,ticket.amount);
  const restored=new Store({dir:target});
  try {
    assert.equal(restored.get('SELECT count(*) n FROM sessions').n,0);
    const job=batchInfo(restored,restored.get('SELECT * FROM batches'));
    assert.equal(job.status,'cancelled');
    assert.equal(job.niceapi.restored,true);
    assert.equal(job.niceapi.remaining_file_available,false);
    assert.equal(restored.get('SELECT status FROM price_releases').status,'conflict');
    assert.equal(restored.setting('statusPage').enabled,false);
    assert.equal(restored.setting('landingPage').published,false);
    assert.equal(restored.setting('landingPage').name,'Lab');
    assert.deepEqual(restored.setting('rewardRules'),{daily:0,referrals:false,version:3});
    assert.deepEqual(restored.setting('commerce:default'),{billing:'plan',checkout:false,provider:null,version:4});
    assert.equal(x.db.setting('commerce:default').checkout,true);
    assert.equal(restored.get('SELECT reason FROM monitors').reason,'backup');
    assert.equal(restored.get('SELECT due FROM monitors').due,null);
    assert.equal(x.db.get('SELECT enabled FROM monitors').enabled,1);
    assert.equal(x.db.setting('statusPage').enabled,true);
    assert.equal(x.db.setting('landingPage').published,true);
    assert.equal(x.db.get('SELECT status FROM price_releases').status,'scheduled');
    assert.equal(x.db.get('SELECT status FROM batches').status,'in_progress');
    assert.equal(restored.get('SELECT status FROM requests WHERE id=?',ticket.requestId).status,'review');
    assert.equal(restored.vault.open(restored.get('SELECT secret FROM channels WHERE id=?',c).secret,c),'fixture-test-only');
    const s=spent(restored,'key=?',[x.k1.id]);
    assert.deepEqual(s,{spent:req.charged,held:ticket.amount});
    restored.run('UPDATE usage_daily SET charged=charged+1');
    assert.throws(()=>verify(restored.db),/不一致/);
  } finally {restored.close();}
});
test('estimator does not send or reserve, and benchmark metrics require a dedicated credential',async t=>{
  const metricsToken=rand();
  const x=await lab(t,{app:{metricsToken},key:{budget:'0.0001'}});
  x.model([x.channel()]);
  const r=await x.call({request:chat},'/v1/estimate');
  assert.equal(r.status,200);const estimate=await r.json();
  assert.equal(estimate.budget_ok,false);assert.equal(estimate.route_available,true);
  assert.equal(x.fake.count,0);
  assert.equal(x.db.get('SELECT count(*) n FROM requests').n,0);
  assert.equal((await fetch(x.url+'/metrics')).status,401);
  const resp=await fetch(x.url+'/metrics',{headers:{authorization:'Bearer '+metricsToken}});
  const text=await resp.text();
  assert.match(text,/niceapi_resident_memory_bytes/);
  for (const v of [metricsToken,x.k1.id,x.k1.token,x.fake.url])assert.ok(!text.includes(v));
});
test('repricing replays actual usage, no mutation before publish, rollup stays equal through reversal',async t=>{
  const x=await lab(t);x.model([x.channel()]);
  const r=await x.call();
  const m=getModel(x.db,'nice');
  const next={...m,rate:{...price,input:'2'}};
  const payload={models:[next]};
  const preview=batch(x.db,'owner',payload,true).changes[0].history;
  assert.equal(preview.matched,1);assert.equal(preview.after-preview.before,80000);
  assert.equal(getModel(x.db,'nice').version,m.version);
  batch(x.db,'owner',payload);
  assert.equal(x.read(r).charged,preview.before);assert.equal(verify(x.db.db).charged,preview.before);
  const log=x.read(r);
  refund(x.db,'owner',log.id,{expected:log.charged,amount:'0.000292',note:'test'});
  assert.equal(verify(x.db.db).charged,0);
});
test('schema migration reconstructs historical balances in the installation calendar',async t=>{
  const dir=temp(t);
  const db=new Store({dir});
  const data=db.db;
  data.exec("DROP TRIGGER subscription_day_insert; DROP TRIGGER subscription_day_update; DROP TABLE subscription_daily; DROP TRIGGER service_insert; DROP TRIGGER service_add; DROP TRIGGER service_revert; DROP TABLE service_daily; DROP TRIGGER daily_insert; DROP TRIGGER daily_update; DROP TRIGGER request_identity; DROP TABLE usage_daily; ALTER TABLE requests DROP COLUMN accountDay; PRAGMA user_version=3;");
  data.exec("INSERT INTO keys(id,name,project,hash,prefix,models,period,modelCaps,rpm,parallel,enabled,version,created) VALUES('k','key','default','test','test','[]','day','{}',1,1,1,1,0);"+
    "INSERT INTO models(name,kind,policy,attempts,maxOutput,lanes,enabled,version,created) VALUES('m','chat','weighted',1,10,'[]',0,1,0);"+
    "INSERT INTO prices(model,rate,at,actor,reason) VALUES('m','{}',0,'test','test');"+
    "INSERT INTO requests(id,started,key,project,model,endpoint,stream,status,hold,reserved,charged,price,rate) VALUES('r',1735689600000,'k','default','m','chat',1,'ok',0,93,87,1,'{}')");
  db.close();
  const migrated=new Store({dir});
  try {
    assert.equal(verify(migrated.db).charged,87);
    const receipt=JSON.parse(migrated.get("SELECT receipt FROM requests WHERE id='r'").receipt);
    assert.equal(receipt.amount,87);assert.equal(receipt.legacy,true);
    assert.deepEqual(receipt.lines,[]);
    assert.equal(migrated.get('SELECT accountDay FROM usage_daily').accountDay,Date.parse('2024-12-31T16:00:00Z'));
  } finally {migrated.close();}
});
