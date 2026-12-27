import {test} from 'node:test';
import assert from 'node:assert/strict';
import {base32,totp,deviceName} from '../src/security.js';
import {lab} from './helper.js';

const current='testing-only-account';
const auth={name:'owner',password:current};
const code=(raw,offset=0)=>totp(raw,Math.floor(Date.now()/30000)+offset);
const decode=text=>{
  const bits=Array.from(text,c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map(v=>parseInt(v,2)));
};

test('authenticator interoperates with RFC 6238 Appendix B and Base32 test vectors',()=>{
  const key=Buffer.from('12345678901234567890');
  assert.equal(totp(key,Math.floor(59/30),8),'94287082');
  assert.equal(totp(key,Math.floor(1111111109/30),8),'07081804');
  assert.equal(totp(key,Math.floor(20000000000/30),8),'65353130');
  assert.equal(base32(Buffer.from('foobar')),'MZXW6YTBOI');
  assert.deepEqual(decode(base32(key)),key);
  assert.equal(deviceName({headers:{'user-agent':'Chrome/1.0 Edg/1.0 (Windows)'}}),'Edge · Windows');
});

test('second-factor setup is session-bound, encrypted and rekeys all active sessions',async t=>{
  const x=await lab(t),a=x.browser(),b=x.browser();
  await a.setup();await b.ok('login',auth);
  assert.equal((await a.visit('security/enroll',{current:'incorrect-check-value'})).status,401);
  const initial=await a.ok('security/enroll',{current});
  const raw=decode(initial.key);
  const c=code(raw);
  assert.equal((await b.visit('security/confirm',{code:c})).status,409);
  assert.equal((await a.visit('security/confirm',{code:'abcdef'})).status,401);
  const result=await a.ok('security/confirm',{code:c});
  assert.equal(result.session.twoFactor,true);
  assert.equal(result.codes.length,8);
  assert.equal(new Set(result.codes).size,8);
  assert.equal((await b.visit('state')).status,401);
  assert.equal((await b.visit('login',auth)).data.error.code,'factor_required');
  assert.equal((await b.visit('login',{...auth,code:c})).data.error.code,'invalid_factor');
  assert.equal(x.db.get('SELECT count(*) n FROM enrollments').n,0);
  const report=JSON.stringify([await a.ok('security'),await a.ok('state'),await a.ok('audit'),x.db.all('SELECT * FROM recovery_codes'),x.db.all('SELECT * FROM authenticators')]);
  for(const secret of [initial.key,raw.toString('base64url'),result.codes[0],result.codes[0].replaceAll('-','')]) assert.ok(!report.includes(secret));
  assert.equal((await b.ok('login',{...auth,code:code(raw,1)})).twoFactor,true);
  assert.equal((await b.ok('security')).devices.length,2);
});

test('recovery is one-shot across simultaneous logins, invalidates other sessions and rotates codes',async t=>{
  const x=await lab(t),a=x.browser(),b=x.browser(),c=x.browser();
  await a.setup();
  const setup=await a.ok('security/enroll',{current});
  const result=await a.ok('security/confirm',{code:code(decode(setup.key))});
  const one={...auth,code:result.codes[0]};
  const statuses=await Promise.all([b,c].map(async u=>(await u.visit('login',one)).status));
  assert.deepEqual([...statuses].sort(),[200,401]);
  const session=statuses[0]===200?b:c;
  assert.equal((await a.visit('state')).status,401);
  assert.equal((await session.ok('security')).remaining,7);
  const fresh=await session.ok('security/regenerate',{current,code:result.codes[1]});
  assert.equal(fresh.codes.length,8);
  assert.equal((await a.visit('login',{...auth,code:result.codes[2]})).status,401);
  const after=await session.ok('security/disable',{current,code:fresh.codes[1]});
  assert.equal(after.session.twoFactor,false);
  assert.equal((await session.ok('security')).remaining,0);
  assert.equal((await a.ok('login',auth)).user.name,'owner');
});

test('device inventory is private, current session cannot be revoked via another-session operation',async t=>{
  const x=await lab(t),a=x.browser(),b=x.browser(),c=x.browser();
  await a.setup();await b.ok('login',auth,{'user-agent':'Firefox/1 (Linux)'});
  const devices=(await a.ok('security')).devices;
  assert.equal(devices.length,2);
  const me=devices.find(d=>d.current),other=devices.find(d=>!d.current);
  assert.equal(other.device,'Firefox · Linux');
  assert.equal((await a.visit('security/logout',{id:me.id})).status,404);
  await a.ok('users',{name:'reader',password:current,project:'default',role:'viewer'});
  await c.ok('login',{name:'reader',password:current});
  assert.equal((await c.visit('security/logout',{id:other.id})).status,404);
  assert.equal((await c.ok('security')).devices.length,1);
  assert.equal((await a.ok('security/logout',{id:other.id})).count,1);
  assert.equal((await b.visit('state')).status,401);
  assert.ok((await a.ok('session')).user);
  assert.equal(x.db.get('SELECT count(*) n FROM session_devices').n,2);
});

test('enrollment expires, protected passwords require the second factor and old sessions stay invalid',async t=>{
  const x=await lab(t),a=x.browser();
  await a.setup();
  const first=await a.ok('security/enroll',{current});
  x.db.run('UPDATE enrollments SET expires=0');
  assert.equal((await a.visit('security/confirm',{code:code(decode(first.key))})).status,409);
  const next=await a.ok('security/enroll',{current});
  const {codes}=await a.ok('security/confirm',{code:code(decode(next.key))});
  const changes={current,password:'another-long-password'};
  assert.equal((await a.visit('password',changes)).data.error.code,'factor_required');
  await a.ok('password',{...changes,code:codes[0]});
  assert.equal((await a.ok('security')).remaining,7);
  assert.equal((await a.ok('session')).twoFactor,true);
});
