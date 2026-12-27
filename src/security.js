import {createHmac,randomBytes} from 'node:crypto';
import {check,now,sha,same,str,matchesPassword} from './lib.js';

export const securitySchema=`
CREATE TABLE IF NOT EXISTS authenticators (
  user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret TEXT NOT NULL, counter INTEGER NOT NULL, created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS recovery_codes (
  user TEXT NOT NULL REFERENCES authenticators(user) ON DELETE CASCADE,
  digest TEXT NOT NULL, PRIMARY KEY (user,digest)
) STRICT;
CREATE TABLE IF NOT EXISTS enrollments (
  session TEXT PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
  secret TEXT NOT NULL, expires INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS session_devices (
  session TEXT PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,
  device TEXT NOT NULL, started INTEGER NOT NULL
) STRICT;`;

export function deviceName(req) {
  const s=req?.headers?.['user-agent']||'';
  const browser=/Edg(A|iOS)?\//.test(s)?'Edge':/Firefox|FxiOS/.test(s)?'Firefox':/Chrome|CriOS/.test(s)?'Chrome':/Safari/.test(s)?'Safari':'其他客户端';
  const os=/Android/.test(s)?'Android':/iPhone|iPad/.test(s)?'iOS':/Windows/.test(s)?'Windows':/Macintosh/.test(s)?'macOS':/Linux/.test(s)?'Linux':'';
  return [browser,os].filter(Boolean).join(' · ');
}

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(bytes) {
  let result='',carry=0,bits=0;
  for (const n of bytes) {
    carry=(carry<<8)|n;
    bits+=8;
    while(bits>=5) {
      bits-=5;
      result+=alphabet[(carry>>>bits)&31];
    }
  }
  return result+(bits?alphabet[(carry<<(5-bits))&31]:'');
}

// RFC 6238 with the six-digit, 30-second authenticator profile. We delegate
// HMAC and constant-time digest comparison to the Node cryptography library.
export function totp(key,counter,digits=6) {
  const data=Buffer.alloc(8);
  data.writeBigUInt64BE(BigInt(counter));
  const mac=createHmac('sha1',key).update(data).digest();
  const number=mac.readUInt32BE(mac[mac.length-1]&15)&0x7fffffff;
  return String(number%(10**digits)).padStart(digits,'0');
}
function validate(secret,value,previous) {
  const raw=Buffer.from(secret,'base64url');
  const tick=Math.floor(now()/30000);
  let match=-1;
  for (const t of [tick-1,tick,tick+1]) {
    if (same(totp(raw,t),value)) match=t;
  }
  check(match>previous,'动态码无效或已使用，请等下一组动态码，或使用恢复码','invalid_factor',401);
  return match;
}
export function hasFactor(db,user) {
  return !!db.get('SELECT 1 FROM authenticators WHERE user=?',user);
}
export function verifyFactor(db,user,data) {
  const auth=db.get('SELECT * FROM authenticators WHERE user=?',user.id);
  if (!auth) return;
  check(typeof data.code==='string' && data.code.trim(),'请输入验证器动态码或一次性恢复码','factor_required',401);
  const code=data.code.trim().replace(/[\s-]/g,'').toUpperCase();
  if (/^[A-F0-9]{24}$/.test(code)) {
    const used=db.run('DELETE FROM recovery_codes WHERE user=? AND digest=?',user.id,sha(user.id+':'+code));
    check(used.changes===1,'恢复码无效或已经使用','invalid_factor',401);
    db.log(user.name,'security.recovery',user.id);
    return 'recovery';
  }
  const secret=db.vault.open(auth.secret,'auth:'+user.id);
  const next=validate(secret,code,auth.counter);
  db.run('UPDATE authenticators SET counter=? WHERE user=?',next,user.id);
  return 'totp';
}
function newCodes(db,user) {
  db.run('DELETE FROM recovery_codes WHERE user=?',user.id);
  return Array.from({length:8},()=>{
    const code=randomBytes(12).toString('hex').toUpperCase();
    db.run('INSERT INTO recovery_codes VALUES(?,?)',user.id,sha(user.id+':'+code));
    return code.match(/.{6}/g).join('-');
  });
}
const publicId=hash=>sha('device:'+hash).slice(0,30);
export function securityInfo(db,s) {
  const sessions=db.all('SELECT s.hash,s.expires,d.device,d.started FROM sessions s LEFT JOIN session_devices d ON d.session=s.hash WHERE s.user=? AND s.expires>? ORDER BY s.expires DESC',s.user.id,now());
  return {
    enabled:hasFactor(db,s.user.id),remaining:db.get('SELECT count(*) n FROM recovery_codes WHERE user=?',s.user.id).n,
    devices:sessions.map(({hash,device,started,expires})=>({id:publicId(hash),device:device||'其他客户端',started,expires,current:s.hash===hash}))
  };
}
export function revokeDevice(db,s,data) {
  const id=str(data.id,'设备编号',40);
  return db.tx(()=>{
    const devices=db.all('SELECT hash FROM sessions WHERE user=? AND hash!=?',s.user.id,s.hash);
    const targets=devices.filter(d=>id==='others'||publicId(d.hash)===id);
    check(id==='others'||targets.length,'该会话已退出或不可用','not_found',404);
    for (const d of targets) db.run('DELETE FROM sessions WHERE hash=?',d.hash);
    db.log(s.user.name,'security.logout',s.user.id,{count:targets.length});
    return {count:targets.length};
  });
}

export async function securityChange(ctx,s,action,data,refresh) {
  const {db}=ctx;
  check(!ctx.demo,'演示环境不保存验证器','demo_only',403);
  check(['enroll','confirm','regenerate','disable'].includes(action),'安全操作无效');
  const {user}=s;
  const old=db.get('SELECT password FROM users WHERE id=?',user.id);
  if (action!=='confirm') check(await matchesPassword(data.current,old.password),'当前密码不正确','invalid_credentials',401);
  return db.tx(()=>{
    check(db.get('SELECT 1 FROM sessions s JOIN users u ON u.id=s.user WHERE s.hash=? AND s.expires>? AND u.enabled=1 AND u.password=?',s.hash,now(),old.password),
      '会话已过期','unauthorized',401);
    const active=hasFactor(db,user.id);
    if (action==='enroll' || action==='confirm') {
      check(!active,'验证器已经启用','conflict',409);
      if (action==='enroll') {
        const raw=randomBytes(20);
        const secret=db.vault.seal(raw.toString('base64url'),'enroll:'+s.hash);
        const expires=now()+5*60000;
        db.run('DELETE FROM enrollments WHERE expires<=?',now());
        db.run('INSERT OR REPLACE INTO enrollments VALUES(?,?,?)',s.hash,secret,expires);
        return {key:base32(raw),expires};
      }
      const pending=db.get('SELECT * FROM enrollments WHERE session=? AND expires>?',s.hash,now());
      check(pending,'验证已过期，请重新开始','enrollment_expired',409);
      const secret=db.vault.open(pending.secret,'enroll:'+s.hash);
      const counter=validate(secret,str(data.code,'动态码',6,6),-1);
      db.run('INSERT INTO authenticators VALUES(?,?,?,?)',user.id,db.vault.seal(secret,'auth:'+user.id),counter,now());
    } else {
      check(active,'尚未启用验证器','conflict',409);
      verifyFactor(db,user,data);
      if (action==='disable') db.run('DELETE FROM authenticators WHERE user=?',user.id);
    }
    const codes=action==='disable'?[]:newCodes(db,user);
    db.run('DELETE FROM sessions WHERE user=?',user.id);
    db.log(user.name,'security.'+action,user.id);
    return {session:refresh(),codes};
  });
}
