import {version} from './version.js';
import { check, choice, flag, now, passwordHash, matchesPassword, rand, sha, same, str } from './lib.js';
import { admin } from './access.js';
import { exists } from './catalog.js';
import { invitation, accept } from './teams.js';
import {deviceName,hasFactor,verifyFactor,securityChange} from './security.js';
import {lookup,enroll} from './rewards.js';

const ttl = 12 * 3600000;
const view = 'u.id,u.name,u.role,u.project,u.enabled,u.created';
const clean = u => ({ id:u.id,name:u.name,role:u.role,project:u.project,created:u.created });
function nickname(name) {
  const s = str(name,'用户名',48,2);
  check(/^[\p{L}\p{N}@_+.-]+$/u.test(s),'用户名可以包含中英文、数字和 @_+.-');
  return s;
}

function setCookie(ctx,res,token = '') {
  const age = token ? ttl / 1000 : 0;
  res.setHeader('Set-Cookie','nice_session=' + token + '; Max-Age=' + age + '; Path=/api; HttpOnly; SameSite=Strict' + (ctx.secure ? '; Secure' : ''));
}
export function session(ctx, req) {
  const value = /(?:^|;\s*)nice_session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  if (!value) return null;
  const hash = sha(value);
  const u = ctx.db.get('SELECT ' + view + ',s.csrf,s.expires FROM sessions s JOIN users u ON s.user=u.id WHERE s.hash=? AND s.expires>? AND u.enabled=1',hash,now());
  return u && { user:clean(u),csrf:u.csrf,expires:u.expires,hash };
}
export function who(ctx,s) {
  const look=s?.user?ctx.db.setting('profile:'+s.user.id):null;
  return { look:look?{theme:look.theme,motion:look.motion,compact:look.compact,version:look.version}:undefined,
    version,statusPage:!!ctx.db.setting('statusPage')?.enabled,setup:!ctx.db.userCount(),demo:ctx.demo,zone:ctx.db.zone,csrf:s?.csrf,user:s?.user || null,expires:s?.expires,
    twoFactor:s?.user?hasFactor(ctx.db,s.user.id):undefined };
}
function issue(ctx,res,user,req) {
  const { db } = ctx;
  const token = rand(32), csrf = rand(), expires = now()+ttl;
  db.run('DELETE FROM sessions WHERE expires<=?',now());
  db.run('INSERT INTO sessions VALUES(?,?,?,?)',sha(token),user.id,csrf,expires);
  db.run('INSERT INTO session_devices VALUES(?,?,?)',sha(token),deviceName(req),now());
  db.run('DELETE FROM sessions WHERE hash IN (SELECT hash FROM sessions WHERE user=? ORDER BY expires DESC LIMIT -1 OFFSET 10)',user.id);
  db.log(user.name,'session.login',user.id);
  setCookie(ctx,res,token);
  return who(ctx,{user:clean(user),csrf,expires});
}
function attempt(ctx,ip) {
  const t = now();
  const entry = ctx.signins.get(ip);
  if (entry && entry.until>t) {
    check(++entry.count<=12,'尝试次数过多，请稍后重试','rate_limit',429);
  } else {
    if (ctx.signins.size>2048) {
      for (const [key,e] of ctx.signins) if (e.until<=t) ctx.signins.delete(key);
      check(ctx.signins.size<=2048,'请稍后重试','busy',429);
    }
    ctx.signins.set(ip,{count:1,until:t+60000});
  }
}
export async function signIn(ctx,req,res,path,data) {
  const { db } = ctx;
  const ip = req.socket.remoteAddress;
  attempt(ctx,ip);
  let u;
  if (path === 'demo') {
    check(ctx.demo,'演示环境未开启','not_found',404);
    u = db.get("SELECT * FROM users WHERE role='admin' AND enabled=1 ORDER BY created LIMIT 1");
  } else if(path==='enroll'){
    check(!session(ctx,req),'推荐注册只适用于新用户，请勿用当前账号领取','already_signed_in',409);
    attempt(ctx,'referral:'+ip);
    lookup(db,data.token);
    const name=nickname(data.name);
    const hash=await passwordHash(data.password);
    u=enroll(db,data,name,hash);
  } else if (path==='join') {
    invitation(db,data.token);
    const name=nickname(data.name);
    const password=await passwordHash(data.password);
    u=db.tx(()=>accept(db,data.token,name,password));
  } else if (path === 'setup') {
    check(!db.userCount() && ctx.setup && same(data.token,ctx.setup),'初始化口令无效或设置已完成','invalid_setup',403);
    const name = nickname(data.name);
    const hash = await passwordHash(data.password);
    db.tx(()=>{
      check(!db.userCount(),'已完成初始化','conflict',409);
      const uid = db.newUser(name,hash);
      db.log(name,'setup',uid,{zone:db.zone});
      u = db.get('SELECT * FROM users WHERE id=?',uid);
    });
    ctx.setup = null;
  } else {
    const name = nickname(data.name);
    const first = db.get('SELECT * FROM users WHERE name=?',name);
    const valid = await matchesPassword(data.password,first?.password);
    // Re-check enabled state and password in case of concurrent password reset.
    if (valid) u = db.get('SELECT * FROM users WHERE id=? AND password=? AND enabled=1',first.id,first.password);
  }
  check(u,'用户名或密码错误','invalid_credentials',401);
  if (path==='login' && hasFactor(db,u.id)) attempt(ctx,'factor:'+u.id);
  const result=db.tx(()=>{
    if (path==='login' && verifyFactor(db,u,data)==='recovery') {
      db.run('DELETE FROM sessions WHERE user=?',u.id);
    }
    return issue(ctx,res,u,req);
  });
  ctx.signins.delete(ip);
  ctx.signins.delete('factor:'+u.id);
  return result;
}
export async function updateSecurity(ctx,req,res,s,action,data) {
  const id='factor:'+s.user.id;
  attempt(ctx,id);
  const result=await securityChange(ctx,s,action,data,()=>issue(ctx,res,s.user,req));
  if (result.session) ctx.signins.delete(id);
  return result;
}
export function logout(ctx,res,s) {
  ctx.db.run('DELETE FROM sessions WHERE hash=?',s.hash);
  setCookie(ctx,res);
}
export function users(db,user) {
  admin(user);
  return db.all('SELECT ' + view + ' FROM users u ORDER BY u.created').map(u=>({...u,enabled:!!u.enabled}));
}
export async function account(ctx,res,s,data,uid,req) {
  const { db } = ctx;
  const self = uid === s.user.id;
  if (self) {
    check(!ctx.demo,'演示账号无法修改密码');
    attempt(ctx,'factor:'+uid);
    const old = exists(db.get('SELECT password FROM users WHERE id=?',uid));
    check(await matchesPassword(data.current,old.password),'当前密码不正确','invalid_credentials',401);
    const password = await passwordHash(data.password);
    return db.tx(()=>{
      check(db.get('SELECT hash FROM sessions WHERE hash=? AND expires>?',s.hash,now()),'会话已过期','unauthorized',401);
      verifyFactor(db,s.user,data);
      const n = db.run('UPDATE users SET password=? WHERE id=? AND password=? AND enabled=1',password,uid,old.password).changes;
      check(n===1,'账号已变动，请重新登录','conflict',409);
      db.run('DELETE FROM sessions WHERE user=?',uid);
      db.log(s.user.name,'user.password',uid);
      ctx.signins.delete('factor:'+uid);
      return issue(ctx,res,s.user,req);
    });
  }
  admin(s.user);
  const previous = uid && exists(db.get('SELECT * FROM users WHERE id=?',uid),'用户');
  const name = previous?.name || nickname(data.name);
  const role = choice(data.role,['admin','member','viewer'],'角色');
  const project = role==='admin' ? null : str(data.project,'项目');
  if (project) exists(db.get('SELECT id FROM projects WHERE id=?',project),'项目');
  const password = (!uid || data.password) ? await passwordHash(data.password) : previous.password;
  const enabled = +flag(data.enabled);
  return db.tx(()=>{
    check(db.get('SELECT hash FROM sessions WHERE hash=? AND expires>?',s.hash,now()),'会话已过期','unauthorized',401);
    if (uid) {
      const row = db.get('SELECT * FROM users WHERE id=?',uid);
      check(row && row.role===previous.role && row.project===previous.project && row.enabled===previous.enabled && row.password===previous.password,'账号已变动，请刷新后重试','conflict',409);
      db.run('UPDATE users SET password=?,role=?,project=?,enabled=? WHERE id=?',password,role,project,enabled,uid);
      db.run('DELETE FROM sessions WHERE user=?',uid);
    } else {
      uid = db.newUser(name,password,role,project);
      if (!enabled) db.run('UPDATE users SET enabled=0 WHERE id=?',uid);
    }
    db.log(s.user.name,previous?'user.update':'user.create',uid,{name,role,project,enabled:!!enabled,passwordChanged:!!data.password});
    return {id:uid};
  });
}
