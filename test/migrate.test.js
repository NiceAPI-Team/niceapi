import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {convert} from '../scripts/migrate.js';
import {lab} from './helper.js';

const secret='secret-token-only-for-legacy-fixture';
function dir(t) {
  const root=resolve(tmpdir());
  const target=mkdtempSync(join(root,'niceapi-migration-test-'));
  t.after(()=>{if(dirname(target)===root&&basename(target).startsWith('niceapi-migration-test-'))rmSync(target,{recursive:true,force:true});});
  return target;
}
function sample(t) {
  const file=join(dir(t),'legacy.db');
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE channels(id INTEGER,type INTEGER,status INTEGER,name TEXT,models TEXT,"group" TEXT,weight INTEGER,priority INTEGER,model_mapping TEXT,channel_info TEXT,key TEXT,base_url TEXT);'+
    'CREATE TABLE options(key TEXT,value TEXT); CREATE TABLE tokens(key TEXT);');
  const insert=db.prepare('INSERT INTO channels VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  insert.run(2,1,1,'Primary','a,b,c,d,loop','default,qa',80,5,'{"a":"mid","mid":"alpha","loop":"r","r":"loop"}','{"is_multi_key":true}',secret,'https://example.com');
  insert.run(3,14,2,'Secondary','a','default',20,-10,null,null,secret,'');
  insert.run(4,24,1,'Not this group','a','test',0,1,null,null,secret,'');
  insert.run(5,888,1,'Other provider','e','default',100,0,null,null,secret,'');
  insert.run(6,1,1,'Private URL','f','default',100,0,null,null,secret,'https://user:'+secret+'@example.com/v1');
  const options={GroupRatio:{default:2},QuotaPerUnit:500000,ModelPrice:{b:0.01},ModelRatio:{a:0.75,c:1,d:10},CompletionRatio:{a:4,d:10},
    CacheRatio:{a:0.1},CreateCacheRatio:{a:1.25},'billing_setting.billing_mode':{d:'tiered_expr'},UnknownKey:secret};
  for(const [k,v] of Object.entries(options))db.prepare('INSERT INTO options VALUES(?,?)').run(k,JSON.stringify(v));
  db.prepare('INSERT INTO tokens VALUES(?)').run(secret);
  db.close();
  return file;
}

test('read-only SQLite conversion filters groups, rejects cycles and excludes sensitive fields',t=>{
  const file=sample(t);
  const before=readFileSync(file);
  const draft=convert(file);
  assert.deepEqual(readFileSync(file),before);
  assert.ok(!JSON.stringify(draft).includes(secret));
  assert.equal(draft.channels.length,2);
  assert.equal(draft.channels[0].multi,true);
  assert.equal(draft.filtered,1);assert.equal(draft.skipped,2);
  const [a,b,c,d]=draft.models;
  assert.equal(draft.models.length,4);
  assert.equal(a.lanes[0].upstream,'alpha');
  assert.equal(a.lanes[0].priority,2);
  assert.equal(a.lanes[1].weight,0);
  assert.equal(a.rate.input,'3');assert.equal(a.rate.output,'12');
  assert.equal(a.rate.read,'0.3');assert.equal(a.rate.write1h,'6');
  assert.deepEqual(b.rate,{mode:'request',each:'0.02'});
  assert.ok(!c.rate&&!d.rate);
  assert.equal(convert(file,'test').channels[0].provider,'gemini');
});

test('JSON export is reduced to the same configuration-only format',t=>{
  const file=join(dir(t),'export.json');
  writeFileSync(file,JSON.stringify({data:{items:[{id:10,type:1,name:'Public',status:1,key:secret,models:'unpriced',setting:secret,base_url:'https://example.org/v1'}]},
    options:{unknown:secret},tokens:[secret]}));
  const draft=convert(file);
  assert.ok(!JSON.stringify(draft).includes(secret));
  assert.equal(draft.channels[0].url,'https://example.org/v1');
  assert.equal(draft.models[0].rate,undefined);
  assert.equal(draft.models[0].lanes[0].weight,0);
});

test('staging is admin-only, never activates a credential, never overwrites a model and supports review before publishing',async t=>{
  const x=await lab(t),a=x.browser(),b=x.browser();
  await a.setup();
  const v={role:'viewer',project:'default',name:'viewer',password:'sample-password-123'};
  await a.ok('users',v);await b.ok('login',v);
  const draft=convert(sample(t));
  const payload={draft,prefix:'old-'};
  const preview=await a.ok('imports/preview',payload);
  assert.equal(preview.proposed,2);
  assert.equal(preview.blocked.length,0);
  assert.equal((await a.ok('imports')).length,0);
  assert.equal((await b.visit('imports/stage',payload)).status,403);
  assert.equal((await b.visit('imports')).status,403);
  const outcome=await a.ok('imports/stage',payload);
  assert.deepEqual(outcome,{channels:2,drafts:4});
  assert.equal((await a.visit('imports/stage',payload)).status,409);
  const state=await a.ok('state');
  const ch=state.channels.find(c=>c.name==='old-Primary');
  assert.ok(!ch.enabled&&ch.missing);
  assert.equal(state.models.length,0);
  assert.equal((await (await x.call(null,'/v1/models')).json()).data.length,0);
  assert.equal((await a.visit('channels/'+ch.id,{...ch,enabled:true})).data.error.code,'credential_required');
  assert.equal((await a.visit('channels/'+ch.id+'/discover',ch)).data.error.code,'credential_required');
  await a.ok('channels/'+ch.id,{...ch,enabled:true,apiKey:'test-only-new-credential'});
  const specs=await a.ok('imports');
  const model=specs.find(r=>r.name==='old-a').spec;
  await a.ok('models/preview',{models:[model]});
  assert.equal((await a.ok('imports')).length,4);
  await a.ok('models/publish',{models:[{...model,enabled:true}]});
  assert.equal((await a.ok('imports')).length,3);
  assert.equal((await (await x.call(null,'/v1/models')).json()).data[0].id,'old-a');
  await a.ok('imports/discard',{names:['old-b','old-c','old-d']});
  assert.equal((await a.ok('state')).draftCount,0);
  assert.equal(x.fake.count,0);
});

test('unsafe origins and extra credential fields prevent the entire staging transaction',async t=>{
  const x=await lab(t),a=x.browser();await a.setup();
  const draft=convert(sample(t));
  draft.channels[1].url='http://127.0.0.1:3333';
  assert.equal((await a.ok('imports/preview',{draft})).blocked.length,1);
  assert.equal((await a.visit('imports/stage',{draft})).status,400);
  draft.channels[1].key=secret;
  const bad=await a.visit('imports/preview',{draft});
  assert.equal(bad.status,400);
  assert.ok(!JSON.stringify(bad.data).includes(secret));
  assert.equal((await a.ok('state')).channels.length,0);
});
