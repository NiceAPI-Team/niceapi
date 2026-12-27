import test from 'node:test';
import assert from 'node:assert/strict';
import {lab} from './helper.js';
import {profile} from '../src/portal.js';

async function context(t){
  const x=await lab(t);
  const owner=x.browser(),session=await owner.setup();
  const lane=x.channel();
  x.model([lane]);
  x.model([lane],{name:'private-team-model'});
  const {id}=await owner.ok('projects',{name:'other',models:['nice']});
  const member=x.browser();
  const invite=await owner.ok('invitations',{project:id,role:'viewer',hours:1});
  const joined=await member.ok('join',{token:invite.token,name:'viewonly',password:'member-testing-only'});
  return {...x,owner,member,session,joined,id,lane};
}

test('public site is opt-in, projects only explicitly selected prices, and follows a disabled model',async t=>{
  const x=await context(t),guest=x.browser();
  const empty={name:'',intro:'',notice:'',models:[]};
  assert.deepEqual(await guest.ok('site'),empty);
  for(const page of ['homepage','profile','desk']){
    assert.equal((await guest.visit(page)).status,401);
    assert.equal((await guest.visit(page,{})).status,401);
  }
  const config={version:0,published:true,name:'Example',notice:'Hello <strong>world</strong>',models:['nice']};
  assert.equal((await x.member.visit('homepage')).status,403);
  assert.equal((await x.member.visit('homepage',config)).status,403);
  assert.equal((await x.owner.visit('homepage',config,{'x-csrf-token':'invalid'})).status,403);
  for(const patch of [{models:['missing']},{models:['nice','nice']},{published:'yes'},{notice:'x'.repeat(141)},{intro:'\u202e'},{name:'a\nb'}])
    assert.equal((await x.owner.visit('homepage',{...config,...patch})).status,400);
  const saved=await x.owner.ok('homepage',config);
  assert.equal(saved.version,1);
  assert.equal((await x.owner.visit('homepage',config)).status,409);
  const visible=await guest.ok('site');
  assert.deepEqual(visible,{name:'Example',intro:'',notice:config.notice,models:[{name:'nice',kind:'chat',
    price:{mode:'tokens',input:'1',output:'4',tiered:false}}]});
  for(const part of ['private-team-model',x.k1.id,x.k1.token,x.lane,x.fake.url,x.session.user.id,x.id,'up-0','wholesale','project'])
    assert.ok(!JSON.stringify(visible).includes(part));
  x.db.run('UPDATE models SET enabled=0 WHERE name=?','nice');
  assert.deepEqual((await guest.ok('site')).models,[]);
  // A stale model selection must never prevent taking a public page down.
  await x.owner.ok('homepage',{...saved,published:false});
  assert.equal((await x.owner.visit('homepage',{...saved,version:2,published:true})).status,400);
  assert.deepEqual(await guest.ok('site'),empty);
});

test('profile preferences are per-account with optimistic locking, safe defaults and role boundaries',async t=>{
  const x=await context(t);
  const a=await x.owner.ok('profile'),b=await x.member.ok('profile');
  assert.equal(a.start,'desk');assert.equal(a.version,0);assert.equal(b.project,x.id);
  const prefs={version:0,displayName:'小明',avatar:'sea',start:'keys',shortcuts:['play','keys'],favorites:['nice'],
    range:'month',theme:'dark',compact:true,motion:false,budgetAlert:90,expiryDays:3,review:false,planDays:14,balanceAlert:'4.25',hiddenNav:['wallet','settings']};
  assert.equal((await x.member.visit('profile',prefs,{'x-csrf-token':'stale'})).status,403);
  const saved=await x.member.ok('profile',prefs);
  assert.deepEqual(saved,{...b,...prefs,version:1});
  assert.deepEqual((await x.member.ok('state')).profile,saved);
  assert.equal((await x.member.ok('session')).user.name,'viewonly');
  assert.equal((await x.member.ok('session')).look.motion,false);
  assert.deepEqual(await x.owner.ok('profile'),a);
  assert.equal((await x.member.visit('profile',prefs)).status,409);
  assert.equal((await x.member.visit('profile',{version:1,project:'default'})).status,403);
  for(const patch of [{shortcuts:['channels']},{shortcuts:['keys','keys']},{shortcuts:[]},{start:'audit'},{favorites:['private-team-model']},
    {favorites:['nice','nice']},{displayName:'x'.repeat(33)},{budgetAlert:-1},{theme:'pink'},{expiryDays:-1},{balanceAlert:'-2'},{hiddenNav:['audit']},{hiddenNav:['desk']},{planDays:99},{compact:'no'},{id:x.session.user.id},{role:'admin'}])
    assert.equal((await x.member.visit('profile',{version:1,...patch})).status,400);
  assert.deepEqual(await x.member.ok('profile'),saved);
  const newer=await x.member.ok('profile',{version:1,theme:'light'});
  assert.deepEqual(newer,{...saved,theme:'light',version:2});
  await x.member.ok('logout',{});
  await x.member.ok('login',{name:'viewonly',password:'member-testing-only'});
  assert.deepEqual(await x.member.ok('profile'),newer);
  const fields=x.db.all("SELECT detail FROM audit WHERE action='profile.update'");
  assert.equal(fields.length,2);assert.ok(!JSON.stringify(fields).includes('小明'));
});

test('saved project, shortcuts and favorite models are rechecked after a change of role',async t=>{
  const x=await context(t);
  await x.owner.ok('profile',{version:0,start:'models',project:'default',shortcuts:['models','audit'],favorites:['nice','private-team-model']});
  const narrowed=profile(x.db,{...x.session.user,role:'viewer',project:x.id});
  assert.equal(narrowed.start,'desk');assert.equal(narrowed.project,x.id);assert.deepEqual(narrowed.favorites,['nice']);
  assert.ok(!narrowed.shortcuts.includes('models')&&!narrowed.shortcuts.includes('audit'));
});

test('desk activity never merges a reader’s team with a different project',async t=>{
  const x=await context(t);
  const r=await x.call();await r.text();
  assert.equal(r.status,200);
  const id=r.headers.get('x-request-id');
  const own=await x.owner.ok('desk');
  assert.equal(own.recent[0].id,id);
  assert.deepEqual((await x.owner.ok('desk?project='+x.id)).recent,[]);
  assert.deepEqual((await x.member.ok('desk')).recent,[]);
  assert.equal((await x.member.visit('desk?project=default')).status,403);
  const key=x.key({project:x.id});
  for(let i=0;i<6;i++){
    const reply=await x.call(undefined,undefined,{authorization:'Bearer '+key.token});
    await reply.text();assert.equal(reply.status,200);
  }
  const recent=(await x.member.ok('desk')).recent;
  assert.equal(recent.length,5);
  assert.deepEqual(Object.keys(recent[0]).sort(),['charged','id','model','project','started','status','ttft']);
  assert.ok(recent.every(row=>row.project===x.id&&row.id!==id));
});

test('static bundle supports negotiated gzip, HEAD and weak revalidation without caching API responses',async t=>{
  const x=await lab(t);
  const target=x.url+'/landing.js';
  async function load(encoding,more={},method='GET'){
    return fetch(target,{method,headers:{'accept-encoding':encoding,...more}});
  }
  const plain=await load('gzip;q=0, identity');
  assert.equal(plain.headers.get('content-encoding'),null);
  assert.equal(plain.headers.get('vary'),'Accept-Encoding');
  const tag=plain.headers.get('etag');assert.match(tag,/^W\/"/);
  const compressed=await load('br, gzip;q=0.9');
  assert.equal(compressed.headers.get('content-encoding'),'gzip');
  assert.ok(+compressed.headers.get('content-length')<+plain.headers.get('content-length'));
  assert.equal(await compressed.text(),await plain.text());
  const stale=await load('gzip',{'if-none-match':'"old", '+tag});
  assert.equal(stale.status,304);assert.equal(await stale.text(),'');
  const head=await load('gzip',{},'HEAD');
  assert.equal(head.status,200);assert.equal(await head.text(),'');
  const me=await fetch(x.url+'/api/session',{headers:{'if-none-match':tag}});
  assert.equal(me.status,200);assert.equal(me.headers.get('cache-control'),'no-store');
  assert.equal(me.headers.get('etag'),null);assert.equal(me.headers.get('content-encoding'),null);
});
