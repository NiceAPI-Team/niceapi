import {check, choice, integer, flag, modelName, now, day, str, rand, id, json, parse, sha, list, uniq} from './lib.js';
import {budget,usd} from './money.js';
import {validatePolicy} from './policy.js';
import {parseWindows} from './windows.js';

export const teamsSchema=[
  "CREATE TABLE IF NOT EXISTS project_rules (project TEXT PRIMARY KEY REFERENCES projects(id), models TEXT NOT NULL, rpm INTEGER NOT NULL, parallel INTEGER NOT NULL, expires INTEGER, prepaid INTEGER NOT NULL) STRICT;",
  "CREATE TABLE IF NOT EXISTS invitations (id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), role TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER, member TEXT REFERENCES users(id), revoked INTEGER) STRICT;",
  "CREATE TABLE IF NOT EXISTS wallets (project TEXT PRIMARY KEY REFERENCES projects(id), balance INTEGER NOT NULL DEFAULT 0, held INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, CHECK(balance>=held AND held>=0 AND balance<=1000000000000000)) STRICT;",
  "CREATE TABLE IF NOT EXISTS movements (id INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), at INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL, balance INTEGER NOT NULL, ref TEXT NOT NULL, note TEXT NOT NULL) STRICT;",
  "CREATE INDEX IF NOT EXISTS movements_project ON movements(project,id DESC);",
  "CREATE TABLE IF NOT EXISTS reservations (request TEXT PRIMARY KEY REFERENCES requests(id), project TEXT NOT NULL REFERENCES wallets(project)) STRICT;",
  "CREATE TABLE IF NOT EXISTS vouchers (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL, amount INTEGER NOT NULL, project TEXT REFERENCES projects(id), created INTEGER NOT NULL, expires INTEGER NOT NULL, claimed INTEGER, claimant TEXT REFERENCES users(id), target TEXT REFERENCES projects(id), revoked INTEGER) STRICT;",
  "CREATE INDEX IF NOT EXISTS vouchers_issued ON vouchers(created DESC);",
  "CREATE INDEX IF NOT EXISTS request_project_pending ON requests(project) WHERE status='pending';"
].join('\n');

export function projectRules(db,pid) {
  const row=db.get('SELECT models,rpm,parallel,expires,prepaid,windows,perKey FROM project_rules WHERE project=?',pid);
  return row?{...row,windows:parse(row.windows),perKey:parse(row.perKey),models:parse(row.models),prepaid:!!row.prepaid,protection:db.setting('policy:'+pid)}:{models:[],rpm:0,parallel:0,expires:null,prepaid:false};
}
export function setRules(db,pid,data) {
  const merged={...projectRules(db,pid),...data};
  const windows=data.windows===undefined?merged.windows||{}:parseWindows(data.windows,['day','week','lifetime']);
  const perKey=data.perKey===undefined?merged.perKey||{}:parseWindows(data.perKey);
  const names=uniq(list(merged.models,500,'项目允许模型').map(modelName),'模型');
  for(const name of names) check(db.get('SELECT 1 FROM models WHERE name=? AND archived=0',name),'未知模型 '+name);
  const rpm=integer(merged.rpm,'项目每分钟请求数',0,1000000);
  const parallel=integer(merged.parallel,'项目并发',0,5000);
  const expires=merged.expires==null?null:integer(merged.expires,'服务到期时间',1,8640000000000000);
  const prepaid=flag(merged.prepaid,false);
  const protection=validatePolicy(db,merged.protection??{});
  db.set('policy:'+pid,protection);
  if(protection.stateless)db.run('DELETE FROM response_links WHERE project=?',pid);
  if(!protection.batches)db.run("UPDATE batches SET status='cancelling',cancelling=?,due=? WHERE project=? AND status='in_progress'",now(),now(),pid);
  db.run(`INSERT INTO project_rules(project,models,rpm,parallel,expires,prepaid,windows,perKey) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(project) DO UPDATE SET models=excluded.models,rpm=excluded.rpm,parallel=excluded.parallel,expires=excluded.expires,
      prepaid=excluded.prepaid,windows=excluded.windows,perKey=excluded.perKey`,pid,json(names),rpm,parallel,expires,+prepaid,json(windows),json(perKey));
  if(prepaid) db.run('INSERT OR IGNORE INTO wallets(project) VALUES(?)',pid);
  return {models:names,rpm,parallel,expires,prepaid,protection,windows,perKey};
}
export function permitted(key,name) {
  return (!key.models?.length||key.models.includes(name))&&(!key.projectModels?.length||key.projectModels.includes(name));
}
export function projectKey(db,user) {
  if(user.role==='admin')return {models:[]};
  const rules=projectRules(db,user.project);
  return {models:[],projectModels:rules.models,rules};
}
export function wallet(db,pid) {
  const row=db.get('SELECT * FROM wallets WHERE project=?',pid);
  return row?{...row,available:row.balance-row.held}:null;
}
export function reserveFunds(db,pid,requestId,amount) {
  const row=wallet(db,pid);
  check(row && row.available>=amount,'项目可用余额不足','insufficient_balance',402);
  db.run('INSERT INTO reservations VALUES(?,?)',requestId,pid);
  db.run('UPDATE wallets SET held=held+?,version=version+1 WHERE project=?',amount,pid);
}
export function movements(db,user,pid,before) {
  check(user.role==='admin'||user.project===pid,'项目权限不足','forbidden',403);
  const cursor=integer(Number(before||Number.MAX_SAFE_INTEGER),'翻页',1,Number.MAX_SAFE_INTEGER);
  const rows=db.all("SELECT id,at,kind,amount,balance,ref"+(user.role==='admin'?',actor,note':'')+" FROM movements WHERE project=? AND id<? ORDER BY id DESC LIMIT 51",pid,cursor);
  return {wallet:wallet(db,pid),rows:rows.slice(0,50),more:rows.length>50};
}
function post(db,actor,pid,kind,amount,ref,note) {
  const w=wallet(db,pid);
  check(w && projectRules(db,pid).prepaid,'请先为该项目启用预付余额');
  const balance=w.balance+amount;
  check(balance>=w.held,'余额调整不能动用已预留部分');
  check(balance<=1e15,'调整后超出余额上限');
  db.run('UPDATE wallets SET balance=?,version=version+1 WHERE project=?',balance,pid);
  db.run('INSERT INTO movements(project,at,actor,kind,amount,balance,ref,note) VALUES(?,?,?,?,?,?,?,?)',pid,now(),actor,kind,amount,balance,ref,note);
  db.log(actor,'wallet.'+kind,pid,{amount:usd(amount),balance:usd(balance),ref,note});
  return wallet(db,pid);
}
export function adjust(db,actor,data) {
  const pid=str(data.project,'项目');
  const amount=budget(data.amount);
  const direction=choice(data.direction,['credit','debit'],'调整方式');
  check(amount>0,'调整金额需大于零');
  const note=str(data.note,'调整依据',240,2);
  return db.tx(()=>{
    check(wallet(db,pid)?.version===data.version,'余额发生变化，请刷新后重试','conflict',409);
    return post(db,actor,pid,direction,direction==='debit'?-amount:amount,id('adj'),note);
  });
}
export function vouchers(db) {
  return db.all('SELECT id,prefix,amount,project,created,expires,claimed,target,revoked FROM vouchers ORDER BY created DESC,id DESC LIMIT 500');
}
export function issueCodes(db,actor,data) {
  const value=budget(data.amount);
  const count=integer(data.count??1,'发放数量',1,100);
  const expires=now()+integer(data.days??30,'有效天数',1,365)*day;
  const pid=data.project?str(data.project,'项目'):null;
  if(pid) check(projectRules(db,pid).prepaid,'请先启用项目预付余额');
  check(value>0 && value*count<=1e15,'发放总额需大于零且不超过 100 万美元');
  return db.tx(()=>{
    const codes=Array.from({length:count},()=>{
      const plain='nc_'+rand(24),cid=id('v');
      db.run('INSERT INTO vouchers(id,hash,prefix,amount,project,created,expires) VALUES(?,?,?,?,?,?,?)',cid,sha(plain),plain.slice(0,9),value,pid,now(),expires);
      return {id:cid,token:plain};
    });
    db.log(actor,'voucher.issue',pid||'any',{amount:usd(value),count,expires});
    return {codes,expires};
  });
}
export function redeem(db,user,data) {
  const pid=str(data.project,'项目');
  check(user.role==='admin'||user.role==='member'&&user.project===pid,'没有兑换权限','forbidden',403);
  const code=str(data.token,'兑换码',90);
  return db.tx(()=>{
    const v=db.get('SELECT * FROM vouchers WHERE hash=? AND revoked IS NULL AND claimed IS NULL AND expires>?',sha(code),now());
    check(v&&(!v.project||v.project===pid),'兑换码无效、已使用、过期或项目不符','invalid_voucher',400);
    check(db.get('SELECT 1 FROM projects WHERE id=? AND enabled=1',pid),'请先启用项目');
    db.run('UPDATE vouchers SET claimed=?,claimant=?,target=? WHERE id=?',now(),user.id,pid,v.id);
    return post(db,user.name,pid,'voucher',v.amount,v.id,'兑换入账');
  });
}
export function revokeVoucher(db,actor,code) {
  return db.tx(()=>{
    const changed=db.run('UPDATE vouchers SET revoked=? WHERE id=? AND claimed IS NULL AND revoked IS NULL',now(),code).changes;
    check(changed===1,'兑换码已被处理','conflict',409);
    db.log(actor,'voucher.revoke',code);
    return {ok:true};
  });
}

export function invitations(db) {
  return db.all('SELECT id,project,role,created,expires,used,member,revoked FROM invitations ORDER BY created DESC LIMIT 200');
}
export function invite(db,actor,input) {
  const role=choice(input.role,['member','viewer'],'邀请权限');
  const project=str(input.project,'项目');
  check(db.get('SELECT 1 FROM projects WHERE id=? AND enabled=1',project),'项目不存在或已停用');
  const expires=now()+integer(input.hours??48,'邀请有效小时',1,168)*3600000;
  const token='ni_'+rand(32),iid=id('invite');
  return db.tx(()=>{
    db.run('INSERT INTO invitations(id,project,role,hash,created,expires) VALUES(?,?,?,?,?,?)',iid,project,role,sha(token),now(),expires);
    db.log(actor,'invite.create',iid,{project,role,expires});
    return {id:iid,token,expires};
  });
}
export function invitation(db,token) {
  const row=typeof token==='string'&&db.get('SELECT i.* FROM invitations i JOIN projects p ON i.project=p.id WHERE i.hash=? AND i.revoked IS NULL AND i.used IS NULL AND i.expires>? AND p.enabled=1',sha(token),now());
  check(row,'邀请无效、已使用或已过期','invalid_invite',403);
  return row;
}
export function accept(db,token,name,hash) {
  const i=invitation(db,token);
  const uid=db.newUser(name,hash,i.role,i.project);
  db.run('UPDATE invitations SET used=?,member=? WHERE id=?',now(),uid,i.id);
  db.log(name,'invite.accept',i.id,{role:i.role,project:i.project});
  return db.get('SELECT * FROM users WHERE id=?',uid);
}
export function revokeInvite(db,actor,iid) {
  return db.tx(()=>{
    const changed=db.run('UPDATE invitations SET revoked=? WHERE id=? AND used IS NULL AND revoked IS NULL',now(),iid).changes;
    check(changed===1,'邀请已失效','conflict',409);
    db.log(actor,'invite.revoke',iid);
    return {ok:true};
  });
}
