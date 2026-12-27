import {check,choice,integer,flag,list,uniq,modelName,str,record,dateKey,now,id,rand,sha} from './lib.js';
import {budget,usd} from './money.js';
import {setRules,projectRules,post} from './teams.js';

export const rewardSchema=`
CREATE TABLE IF NOT EXISTS reward_accounts(
  user TEXT PRIMARY KEY REFERENCES users(id),balance INTEGER NOT NULL DEFAULT 0 CHECK(balance BETWEEN 0 AND 1000000000000000),
  earned INTEGER NOT NULL DEFAULT 0 CHECK(earned>=balance),version INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS reward_entries(
  id INTEGER PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id),at INTEGER NOT NULL,day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('daily','invite','welcome','transfer')),
  amount INTEGER NOT NULL, balance INTEGER NOT NULL CHECK(balance>=0),ref TEXT NOT NULL,
  project TEXT REFERENCES projects(id), UNIQUE(user,kind,ref),
  CHECK((kind='transfer' AND project IS NOT NULL AND amount<0) OR (kind!='transfer' AND project IS NULL AND amount>0))
) STRICT;
CREATE INDEX IF NOT EXISTS rewards_member ON reward_entries(user,id DESC);
CREATE INDEX IF NOT EXISTS rewards_calendar ON reward_entries(user,day) WHERE kind='daily';
CREATE INDEX IF NOT EXISTS rewards_month ON reward_entries(day,amount) WHERE amount>0;
CREATE TABLE IF NOT EXISTS referral_links(
  owner TEXT PRIMARY KEY REFERENCES users(id),digest TEXT NOT NULL UNIQUE,sealed TEXT NOT NULL,created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS referrals(
  id TEXT PRIMARY KEY, inviter TEXT NOT NULL REFERENCES users(id), entrant TEXT NOT NULL UNIQUE REFERENCES users(id),
  project TEXT NOT NULL UNIQUE REFERENCES projects(id), created INTEGER NOT NULL, decided INTEGER,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','declined')), gift INTEGER NOT NULL, bonus INTEGER NOT NULL,
  CHECK(inviter!=entrant)
) STRICT;
CREATE INDEX IF NOT EXISTS referral_status ON referrals(status,created);
CREATE INDEX IF NOT EXISTS referral_owner ON referrals(inviter,created DESC);
CREATE UNIQUE INDEX IF NOT EXISTS reward_move ON movements(ref) WHERE kind='reward';
`;
const defaults={version:0,daily:0,referrals:false,bonus:0,gift:0,limit:5,capacity:100,cap:0,monthly:0,models:[]};
const rules=db=>db.setting('rewardRules')||defaults;
const account=(db,user)=>db.get('SELECT balance,earned,version FROM reward_accounts WHERE user=?',user)||{balance:0,earned:0,version:0};
const pending=db=>db.get("SELECT count(*) n FROM referrals WHERE status='pending'").n;
const used=(db,month)=>db.get("SELECT coalesce(sum(amount),0) n FROM reward_entries WHERE day>=? AND day<? AND amount>0",month+'-01',month+'-32').n;
const count=(db,uid)=>uid?db.get('SELECT count(*) n FROM referrals WHERE inviter=?',uid).n:db.get('SELECT count(*) n FROM referrals').n;
const active=(db,pid,t)=>db.get(`SELECT 1 FROM projects p LEFT JOIN project_rules r ON r.project=p.id
  WHERE p.id=? AND p.enabled=1 AND (r.expires IS NULL OR r.expires>?)`,pid,t);
function eligible(db,u,t){
  if(!u||u.enabled===0||u.role==='viewer')return false;
  if(u.role==='admin')return true;
  return !!active(db,u.project,t)&&!db.get("SELECT 1 FROM referrals WHERE entrant=? AND status!='approved'",u.id);
}
function validModels(db,models){
  return models.length>0&&models.every(m=>db.get('SELECT 1 FROM models WHERE name=? AND enabled=1 AND archived=0',m));
}
function tooMany(db,uid,policy){
  return count(db,uid)>=policy.limit||count(db)>=policy.capacity;
}
function able(db,u,t) {
  check(eligible(db,u,t),'此账号暂不可领取或使用奖励','forbidden',403);
}
function grant(db,uid,kind,amount,ref,t,project=null) {
  const day=dateKey(t,db.zone);
  db.run('INSERT OR IGNORE INTO reward_accounts(user) VALUES(?)',uid);
  const a=account(db,uid);
  check(a.balance+amount>=0,'奖励额度不足','insufficient_reward',409);
  check(a.balance+amount<=1e15&&Number.isSafeInteger(a.earned+Math.max(0,amount)),'超出个人额度上限');
  db.run('UPDATE reward_accounts SET balance=balance+?,earned=earned+?,version=version+1 WHERE user=?',amount,Math.max(0,amount),uid);
  db.run('INSERT INTO reward_entries(user,at,day,kind,amount,balance,ref,project) VALUES(?,?,?,?,?,?,?,?)',uid,t,day,kind,amount,a.balance+amount,ref,project);
}
function reservePool(db,p,amount,t){
  check(amount+used(db,dateKey(t,db.zone).slice(0,7))<=p.cap,'本月奖励池剩余额度不足，未发放任何奖励','pool_exhausted',409);
}

export function program(db){
  const r=rules(db);
  return {...r,used:used(db,dateKey(now(),db.zone).slice(0,7)),registered:count(db),pending:pending(db)};
}
export function setProgram(db,user,data) {
  return db.tx(()=>{
    check(user.role==='admin','仅管理员可配置奖励','forbidden',403);
    const prior=rules(db);
    check(prior.version===record(data).version,'规则已更新，请刷新','conflict',409);
    const daily=budget(data.daily)||0,cap=budget(data.cap)||0;
    const referrals=flag(data.referrals,false),bonus=budget(data.bonus)||0,gift=budget(data.gift)||0;
    const monthly=budget(data.monthly)||0;
    const limit=integer(data.limit??5,'每人邀请上限',1,500);
    const capacity=integer(data.capacity??100,'站点邀请上限',1,10000);
    const models=uniq(list(data.models??[],100,'新项目可用模型').map(modelName),'模型');
    check(!daily||daily<=cap,'月奖励池不能小于单次签到额度');
    if(referrals){
      check(validModels(db,models),'请明确指定至少一个可用模型，不能向新用户开放全部模型');
      check(monthly>0,'请设置独立项目月预算');
      check(bonus+gift>0&&bonus+gift<=cap,'每次邀请的双方奖励之和应大于零且不超过月奖励池');
      check(data.confirmed===true,'请确认仅凭邀请链接可提交新账号申请');
    }
    const next={daily,referrals,bonus,gift,limit,capacity,monthly,models,cap,version:prior.version+1};
    db.set('rewardRules',next);
    if(!referrals)db.run('DELETE FROM referral_links');
    db.log(user.name,'rewards.configure','rewards',{...next,models:models.length});
    return program(db);
  });
}
export function rewardState(db,u,t=now()){
  const p=rules(db),own=account(db,u.id),admin=u.role==='admin';
  const signup=db.get('SELECT status,project FROM referrals WHERE entrant=?',u.id);
  const can=eligible(db,u,t),today=dateKey(t,db.zone);
  const daily=can?p.daily:0;
  return {balance:own.balance,earned:own.earned,daily,referrals:can&&p.referrals,today,
    signed:!!(daily&&db.get("SELECT 1 FROM reward_entries WHERE user=? AND kind='daily' AND ref=?",u.id,today)),
    signup:signup?.project===u.project?signup.status:null,pending:admin?pending(db):0,
    visible:admin||!!signup||!!own.version||!!(can&&(p.daily||p.referrals))};
}
export function rewards(db,u,q,t=now()){
  const p=rules(db),state=rewardState(db,u,t),info=account(db,u.id);
  const month=q.get('month')||state.today.slice(0,7);
  check(/^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&month<=state.today.slice(0,7),'月份无效');
  const before=integer(Number(q.get('before')||Number.MAX_SAFE_INTEGER),'翻页',1,Number.MAX_SAFE_INTEGER);
  const days=db.all("SELECT day,amount FROM reward_entries WHERE user=? AND kind='daily' AND day>=? AND day<? ORDER BY day",u.id,month+'-01',month+'-32');
  const rows=db.all(`SELECT id,kind,amount,at,balance,CASE WHEN kind='transfer' THEN ref END ref,
    CASE WHEN ?='admin' OR project=? THEN project END project FROM reward_entries WHERE user=? AND id<? ORDER BY id DESC LIMIT 31`,u.role,u.project??'',u.id,before);
  const stats=db.get(`SELECT count(*) total,count(*) FILTER(WHERE status='approved') approved,
    count(*) FILTER(WHERE status='pending') pending FROM referrals WHERE inviter=?`,u.id);
  const history=db.all('SELECT created,decided,status,bonus FROM referrals WHERE inviter=? ORDER BY created DESC LIMIT 15',u.id);
  const left=state.referrals?Math.max(0,Math.min(p.limit-stats.total,p.capacity-count(db))):0;
  const fundable=!state.daily||used(db,state.today.slice(0,7))+state.daily<=p.cap;
  const hasLink=!!db.get('SELECT 1 FROM referral_links WHERE owner=?',u.id);
  return {...state,...info,days,month,stats,history,left,hasLink,fundable,canTransfer:eligible(db,u,t),
    bonus:state.referrals?p.bonus:0,gift:state.referrals?p.gift:0,rows:rows.slice(0,30),more:rows.length>30};
}
export function signDay(db,u,data,t=now()) {
  return db.tx(()=>{
    able(db,u,t);
    const p=rules(db),today=dateKey(t,db.zone);
    check(p.daily>0,'每日签到未开放','inactive',409);
    check(data.day===today&&data.expected===p.daily,'签到日期或额度已变化，请刷新','conflict',409);
    check(!db.get("SELECT 1 FROM reward_entries WHERE user=? AND kind='daily' AND ref=?",u.id,today),'今天已签到','already_signed',409);
    reservePool(db,p,p.daily,t);
    grant(db,u.id,'daily',p.daily,today,t);
    db.log(u.name,'rewards.daily',u.id,{amount:usd(p.daily),today});
    return {amount:p.daily,...account(db,u.id)};
  });
}
export function transfer(db,u,data,t=now()){
  return db.tx(()=>{
    able(db,u,t);
    const project=str(data.project,'项目'),amount=budget(data.amount);
    check(u.role==='admin'||u.project===project,'不可向此项目划转','forbidden',403);
    check(active(db,project,t)&&projectRules(db,project).prepaid,'请先启用该项目的预付余额');
    check(amount>0,'请输入正数');
    check(account(db,u.id).version===data.version,'奖励余额已变化，请刷新','conflict',409);
    const ref=id('reward');
    grant(db,u.id,'transfer',-amount,ref,t,project);
    const result=post(db,u.name,project,'reward',amount,ref,'个人奖励划入');
    return {available:result.available,ref,...account(db,u.id)};
  });
}

// Referral links invite a new, isolated workspace. They never convey access
// to the inviter's keys, request history, wallet or project membership.
export function referralLink(db,u,data){
  return db.tx(()=>{
    const action=choice(data.action,['show','rotate','disable'],'链接操作');
    const p=rules(db);
    able(db,u,now());
    check(p.referrals,'邀请活动未开放','inactive',409);
    const previous=db.get('SELECT sealed FROM referral_links WHERE owner=?',u.id);
    if(action==='disable'){
      db.run('DELETE FROM referral_links WHERE owner=?',u.id);
      db.log(u.name,'referral.disable',u.id);return {disabled:true};
    }
    check(!tooMany(db,u.id,p),'已达到邀请上限','capacity',409);
    check(validModels(db,p.models),'活动的可用模型已变化，请联系管理员','inactive',409);
    const label='referral:'+u.id;
    if(previous&&action==='show')return {token:db.vault.open(previous.sealed,label)};
    const token='nr_'+rand(32);
    db.run('INSERT OR REPLACE INTO referral_links VALUES(?,?,?,?)',u.id,sha(token),db.vault.seal(token,label),now());
    db.log(u.name,'referral.link',u.id,{rotated:!!previous});
    return {token};
  });
}
export function lookup(db,token,t=now()){
  const p=rules(db);
  const inviter=p.referrals&&typeof token==='string'&&/^nr_[\w-]{43}$/.test(token)&&db.get(
    'SELECT u.id,u.role,u.enabled,u.project FROM users u JOIN referral_links l ON l.owner=u.id WHERE l.digest=?',sha(token));
  check(inviter&&eligible(db,inviter,t)&&!tooMany(db,inviter.id,p)&&validModels(db,p.models),
    '链接已停用、名额已满或活动已结束','invalid_referral',403);
  return {inviter,p};
}
export function enroll(db,data,name,hash,t=now()){
  return db.tx(()=>{
    const {inviter,p}=lookup(db,data.token,t);
    check(!db.get('SELECT 1 FROM users WHERE name=?',name),'此用户名已使用','conflict',409);
    const pid=id('p'),rid=id('ref');
    db.run('INSERT INTO projects VALUES(?,?,?,0,1,?)',pid,'个人项目 · '+name+' · '+pid.slice(-5),p.monthly,t);
    setRules(db,pid,{models:p.models,rpm:30,parallel:2,prepaid:true});
    const uid=db.newUser(name,hash,'member',pid);
    db.run("INSERT INTO referrals VALUES(?,?,?,?,?,NULL,'pending',?,?)",rid,inviter.id,uid,pid,t,p.gift,p.bonus);
    db.log(name,'referral.apply',rid,{project:pid});
    return db.get('SELECT * FROM users WHERE id=?',uid);
  });
}
export function reviews(db,u){
  check(u.role==='admin','仅管理员可审批','forbidden',403);
  return db.all(`SELECT r.id,r.created,r.gift,r.bonus,i.name inviter,n.name entrant,p.name project,p.budget,
    pr.models FROM referrals r JOIN users i ON i.id=r.inviter JOIN users n ON n.id=r.entrant
    JOIN projects p ON p.id=r.project JOIN project_rules pr ON pr.project=p.id
    WHERE status='pending' ORDER BY r.created LIMIT 100`).map(r=>({...r,models:JSON.parse(r.models)}));
}
export function decide(db,u,data,t=now()){
  check(u.role==='admin','仅管理员可审批','forbidden',403);
  return db.tx(()=>{
    const status=choice(data.status,['approved','declined'],'申请状态');
    const row=db.get("SELECT * FROM referrals WHERE id=? AND status='pending'",str(data.id,'申请编号'));
    check(row,'申请已处理或不存在','conflict',409);
    if(status==='approved'){
      const p=rules(db);
      check(p.referrals,'邀请活动已暂停，请先核对并重新启用','inactive',409);
      const inviter=db.get('SELECT id,enabled,role,project FROM users WHERE id=?',row.inviter);
      check(eligible(db,inviter,t),'邀请人已停用或无权限','conflict',409);
      check(db.get("SELECT 1 FROM users WHERE id=? AND project=? AND role='member' AND enabled=1",row.entrant,row.project),'申请人或项目归属已变化','conflict',409);
      const r=projectRules(db,row.project);
      check(r.prepaid&&validModels(db,r.models)&&r.models.every(m=>p.models.includes(m)),'请先核对申请项目的模型权限','conflict',409);
      reservePool(db,p,row.gift+row.bonus,t);
      check(db.run('UPDATE projects SET enabled=1,version=version+1 WHERE id=? AND enabled=0 AND version=1 AND budget<=?',row.project,p.monthly).changes===1,
        '项目或可批预算已发生变化，未发放奖励','conflict',409);
      if(row.gift)grant(db,row.entrant,'welcome',row.gift,row.id,t);
      if(row.bonus)grant(db,row.inviter,'invite',row.bonus,row.id,t);
    }
    db.run('UPDATE referrals SET decided=?,status=? WHERE id=?',t,status,row.id);
    db.log(u.name,'referral.'+status,row.id,{project:row.project});
    return {status};
  });
}
