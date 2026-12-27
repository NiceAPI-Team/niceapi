import {check,choice,flag,integer,now,str,json,parse,id,day,periodStart,dateKey,dateStart,Fault} from './lib.js';
import {budget,usd} from './money.js';
import {wallet,reserveFunds} from './teams.js';
import {calendar,parseWindows,termWindows,externalWindow} from './windows.js';

export const subscriptionSchema=`
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, version INTEGER NOT NULL,
  terms TEXT NOT NULL, enabled INTEGER NOT NULL, created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS schedules (
  project TEXT PRIMARY KEY REFERENCES projects(id), version INTEGER NOT NULL, fallback TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), plan TEXT NOT NULL REFERENCES plans(id),
  snapshot TEXT NOT NULL, starts INTEGER NOT NULL, ends INTEGER NOT NULL, anchor INTEGER NOT NULL,
  cancelled INTEGER, actor TEXT NOT NULL, note TEXT NOT NULL, created INTEGER NOT NULL, CHECK(ends>starts)
) STRICT;
CREATE INDEX IF NOT EXISTS subscription_time ON subscriptions(project,ends DESC) WHERE cancelled IS NULL;
CREATE TABLE IF NOT EXISTS cycles (
  subscription TEXT NOT NULL REFERENCES subscriptions(id), start INTEGER NOT NULL, end INTEGER NOT NULL,
  quota INTEGER NOT NULL, held INTEGER NOT NULL, charged INTEGER NOT NULL, PRIMARY KEY(subscription,start),
  CHECK(held>=0 AND charged>=0 AND held+charged<=quota)
) STRICT;
CREATE TABLE IF NOT EXISTS coverage (
  request TEXT PRIMARY KEY REFERENCES requests(id), subscription TEXT NOT NULL, start INTEGER NOT NULL,
  reserved INTEGER NOT NULL CHECK(reserved>=0), FOREIGN KEY(subscription,start) REFERENCES cycles(subscription,start)
) STRICT;
CREATE INDEX IF NOT EXISTS covered_cycle ON coverage(subscription,start);
CREATE TRIGGER IF NOT EXISTS cover_move AFTER UPDATE OF charged,hold ON requests
WHEN EXISTS(SELECT 1 FROM coverage WHERE request=NEW.id) BEGIN
  UPDATE cycles SET
    held=held+(SELECT min(NEW.hold,reserved)-min(OLD.hold,reserved) FROM coverage WHERE request=NEW.id),
    charged=charged+(SELECT min(NEW.charged,reserved)-min(OLD.charged,reserved) FROM coverage WHERE request=NEW.id)
    WHERE (subscription,start)=(SELECT subscription,start FROM coverage WHERE request=NEW.id);
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing subscription cycle') END;
END;
CREATE TRIGGER IF NOT EXISTS prepaid_split_move AFTER UPDATE OF charged,hold ON requests
WHEN EXISTS(SELECT 1 FROM reservations WHERE request=NEW.id) BEGIN
  UPDATE wallets SET
    balance=balance+max(0,OLD.charged-coalesce((SELECT reserved FROM coverage WHERE request=NEW.id),0))
      -max(0,NEW.charged-coalesce((SELECT reserved FROM coverage WHERE request=NEW.id),0)),
    held=held+max(0,NEW.hold-coalesce((SELECT reserved FROM coverage WHERE request=NEW.id),0))
      -max(0,OLD.hold-coalesce((SELECT reserved FROM coverage WHERE request=NEW.id),0)),version=version+1
    WHERE project=NEW.project;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing settlement wallet') END;
  INSERT INTO movements(project,at,actor,kind,amount,balance,ref,note)
    SELECT NEW.project,CAST(unixepoch('subsec')*1000 AS INTEGER),'system',
      CASE WHEN NEW.charged>OLD.charged THEN 'usage' ELSE 'refund' END,
      max(0,OLD.charged-coalesce(c.reserved,0))-max(0,NEW.charged-coalesce(c.reserved,0)),w.balance,NEW.id,''
    FROM wallets w LEFT JOIN coverage c ON c.request=NEW.id
    WHERE w.project=NEW.project AND max(0,OLD.charged-coalesce(c.reserved,0))!=max(0,NEW.charged-coalesce(c.reserved,0));
END;`;

// Each assignment is a snapshot. Neither catalog edits nor a renewal alter
// a previous term. Boundaries use half-open intervals, including at expiry.
export function plans(db) {
  return db.all('SELECT * FROM plans ORDER BY enabled DESC,name').map(p=>({...p,terms:parse(p.terms),enabled:!!p.enabled}));
}
export function savePlan(db,actor,data,pid) {
  const old=pid?db.get('SELECT * FROM plans WHERE id=?',pid):null;
  check(!pid||old,'找不到套餐','not_found',404);
  check((data.version??0)===(old?.version??0),'套餐已经变化，请刷新','conflict',409);
  const name=str(data.name,'套餐名称');
  const unit=choice(data.unit??'months',['months','days'],'期限单位');
  const length=integer(data.length??1,'期限长度',1,unit==='months'?120:3650);
  const cycle=choice(data.cycle??'term',['term','day','week','month','hours'],'额度重置方式');
  const hours=cycle==='hours'?integer(data.hours,'重置小时数',1,8760):0;
  const quota=budget(data.quota);
  check(quota>0,'周期额度需大于零');
  const overage=choice(data.overage??'stop',['stop','wallet'],'额度不足时');
  const enabled=+flag(data.enabled);
  const windows=data.windows===undefined?(old?parse(old.terms).windows||{}:{}):parseWindows(data.windows);
  const price=data.price===undefined?(old?parse(old.terms).price:null):budget(data.price);
  if(price!=null)check(price>0,'自助购买价格必须大于零');
  const terms={unit,length,cycle,hours,quota,overage,windows,...(price?{price}:{})};
  const key=old?.id||id('plan');
  return db.tx(()=>{
    if(old)db.run('UPDATE plans SET name=?,terms=?,enabled=?,version=version+1 WHERE id=?',name,json(terms),enabled,key);
    else db.run('INSERT INTO plans VALUES(?,?,1,?,?,?)',key,name,json(terms),enabled,now());
    db.log(actor,old?'plan.update':'plan.create',key,{name,enabled:!!enabled,...terms});
    return {id:key,version:(old?.version??0)+1};
  });
}

const hour=3600000;
const dates=new Map();
function wall(ts,zone) {
  if (!dates.has(zone)) dates.set(zone,new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}));
  const d=Object.fromEntries(dates.get(zone).formatToParts(ts).map(p=>[p.type,Number(p.value)]));
  return Date.UTC(d.year,d.month-1,d.day,d.hour,d.minute,d.second,ts%1000);
}
export function termEnd(start,terms,zone,anchor) {
  if (terms.unit==='days') return start+terms.length*day;
  const t=new Date(wall(start,zone));
  const month=t.getUTCMonth()+terms.length;
  const last=new Date(Date.UTC(t.getUTCFullYear(),month+1,0)).getUTCDate();
  t.setUTCMonth(month,Math.min(last,anchor||t.getUTCDate()));
  const desired=t.valueOf();
  let guess=desired;
  // Prefer the later representable local time in a daylight-saving gap.
  for(let i=0;i<5;i++) {
    const diff=desired-wall(guess,zone);
    if (!diff) return guess;
    if (i===4) return Math.max(guess,guess+diff);
    guess+=diff;
  }
}
export function cycleWindow(sub,ts,zone) {
  const {starts,ends,terms}=sub;
  let start=starts,end=ends;
  if(terms.cycle==='hours') {
    const duration=terms.hours*hour;
    start=starts+Math.floor((ts-starts)/duration)*duration;
    end=Math.min(start+duration,ends);
  } else if (terms.cycle!=='term') {
    const {since:d,until:next}=calendar(ts,zone,terms.cycle);
    start=Math.max(starts,d);
    end=Math.min(ends,next);
  }
  return {start,end};
}
function schedule(db,project) {
  return db.get('SELECT version,fallback FROM schedules WHERE project=?',project)||{version:0,fallback:'base'};
}
export function subscription(db,project,ts=now()) {
  const policy=db.get('SELECT version,fallback FROM schedules WHERE project=?',project);
  if (!policy) return null;
  const sub=db.get('SELECT id,snapshot,starts,ends FROM subscriptions WHERE project=? AND starts<=? AND ends>? AND cancelled IS NULL ORDER BY ends LIMIT 1',project,ts,ts);
  if (!sub) return {...policy,active:false,paused:policy.fallback==='pause'};
  const {terms,name}=parse(sub.snapshot);
  const range=cycleWindow({...sub,terms},ts,db.zone);
  const usage=db.get('SELECT charged,held FROM cycles WHERE subscription=? AND start=?',sub.id,range.start) || {charged:0,held:0};
  return {...policy,id:sub.id,name,active:true,starts:sub.starts,ends:sub.ends,terms,...range,...usage,
    windows:termWindows(db,sub,terms,ts),
    available:terms.quota-usage.charged-usage.held};
}

export function timeline(db,user,project) {
  check(user.role==='admin'||user.project===project,'项目权限不足','forbidden',403);
  check(db.get('SELECT 1 FROM projects WHERE id=?',project),'找不到项目','not_found',404);
  const rows=db.all('SELECT * FROM subscriptions WHERE project=? ORDER BY starts DESC,created DESC LIMIT 100',project);
  const current=subscription(db,project);
  const usage=db.all('SELECT c.*,s.snapshot FROM cycles c JOIN subscriptions s ON c.subscription=s.id WHERE s.project=? ORDER BY c.start DESC LIMIT 60',project);
  return {current,...schedule(db,project),terms:rows.map(({id,starts,ends,snapshot,cancelled,actor,note})=>({
    id,starts,ends,cancelled,...parse(snapshot),...(user.role==='admin'?{actor,note}:{})
  })),cycles:usage.map(({snapshot,...c})=>({...c,name:parse(snapshot).name}))};
}
function settings(db,data) {
  const project=str(data.project,'项目');
  check(db.get('SELECT 1 FROM projects WHERE id=?',project),'找不到项目','not_found',404);
  const old=schedule(db,project);
  check(old.version===data.version,'该项目套餐已有变化，请刷新后再试','conflict',409);
  const fallback=choice(data.fallback,['pause','base'],'到期策略');
  return {project,fallback,version:old.version+1};
}
function scheduleSave(db,config) {
  db.run('INSERT INTO schedules VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET version=excluded.version,fallback=excluded.fallback',
    config.project,config.version,config.fallback);
}
export function assign(db,actor,data,preview=false,ts=now()) {
  return db.tx(()=>{
    const config=settings(db,data),{project,fallback}=config;
    const template=db.get('SELECT * FROM plans WHERE id=? AND enabled=1',str(data.plan,'套餐'));
    check(template && template.version===data.planVersion,'套餐已变化或停用，请刷新','conflict',409);
    const terms=parse(template.terms);
    const last=db.get('SELECT * FROM subscriptions WHERE project=? AND ends>? AND cancelled IS NULL ORDER BY ends DESC LIMIT 1',project,ts);
    const starts=last?.ends??ts;
    const old=last?parse(last.snapshot):null;
    const anchor=old?.terms.unit==='months'&&terms.unit==='months'?last.anchor:Number(dateKey(starts,db.zone).slice(-2));
    const ends=termEnd(starts,terms,db.zone,anchor);
    check(ends<=ts+3660*day,'在排套餐总期限不能超过十年');
    const snapshot={name:template.name,terms,revision:template.version};
    const first=cycleWindow({starts,ends,terms},starts,db.zone);
    const next={...snapshot,starts,ends,...first,fallback,queued:!!last};
    if (preview) return next;
    const note=str(data.note,'发放依据',240,2);
    const sid=id('sub');
    db.run('INSERT INTO subscriptions VALUES(?,?,?,?,?,?,?,NULL,?,?,?)',sid,project,template.id,json(snapshot),starts,ends,anchor,actor,note,ts);
    scheduleSave(db,config);
    db.log(actor,'subscription.assign',project,{id:sid,plan:template.id,...next,note});
    return {id:sid,...next};
  });
}
export function endSchedule(db,actor,data,ts=now()) {
  return db.tx(()=>{
    const config=settings(db,data);
    check(config.version>1,'该项目没有套餐历史');
    const {project,fallback}=config;
    const note=str(data.note,'调整依据',240,2);
    const count=db.run('UPDATE subscriptions SET cancelled=? WHERE project=? AND ends>? AND cancelled IS NULL',ts,project,ts).changes;
    scheduleSave(db,config);
    db.log(actor,'subscription.stop',project,{note,fallback,count});
    return {count};
  });
}

export function funding(db,key,ts=now()) {
  const s=subscription(db,key.project,ts);
  const prepaid=!!key.rules?.prepaid,billing=prepaid?key.rules.billing??'auto':'auto';
  const walletOnly=billing==='wallet';
  const required=billing==='plan'&&!s?.active;
  const blocked=walletOnly&&s?.active&&s.terms.overage!=='wallet';
  if(s?.paused||required||blocked)return {s,paused:true,available:0,wallet:false,reason:required?'当前仅用套餐，暂无生效套餐':blocked?'当前仅用余额，但套餐禁止余额补差':null};
  const useWallet=prepaid&&billing!=='plan'&&(!s?.active||s.terms.overage==='wallet');
  const balance=useWallet?wallet(db,key.project)?.available??0:0;
  return {s,wallet:useWallet,billing,balance,available:s?.active&&!walletOnly?s.available+balance:prepaid?balance:null};
}
export function planShare(f,amount){
  if(!f.s?.active||f.paused||f.billing==='wallet'||(f.billing==='prefer_wallet'&&f.wallet&&f.balance>=amount))return 0;
  return Math.min(f.s.available,amount);
}
export function reserveCoverage(db,key,requestId,amount,ts,f=funding(db,key,ts)) {
  check(!f.paused,f.reason||'项目套餐已到期，服务暂停','subscription_expired',403);
  if (f.available!==null && amount>f.available) throw new Fault(402,
    f.s?.active?'subscription_limit':'insufficient_balance',f.s?.active?'本期套餐与可用补差额度不足':'项目余额不足以预留本次请求上限',{available:f.available,required:amount});
  const s=f.s;
  let share=0;
  if(s?.active) {
    // A zero plan share still records the request in the plan's time windows.
    share=planShare(f,amount);
    db.run('INSERT INTO cycles(subscription,start,end,quota,held,charged) VALUES(?,?,?,?,0,0) ON CONFLICT(subscription,start) DO NOTHING',s.id,s.start,s.end,s.terms.quota);
    const result=db.run('UPDATE cycles SET held=held+? WHERE subscription=? AND start=? AND charged+held+?<=quota',share,s.id,s.start,share);
    check(result.changes===1,'套餐可用额度已变动','subscription_limit',402);
    db.run('INSERT INTO coverage VALUES(?,?,?,?)',requestId,s.id,s.start,share);
  }
  if (f.wallet && amount>share) reserveFunds(db,key.project,requestId,amount-share);
}
export function fundingReceipt(db,row) {
  const plan=db.get('SELECT c.reserved,c.start,s.id,s.snapshot FROM coverage c JOIN subscriptions s ON c.subscription=s.id WHERE c.request=?',row.id);
  const prepaid=!!db.get('SELECT 1 FROM reservations WHERE request=?',row.id);
  const covered=Math.min(row.charged,plan?.reserved??0);
  return {subscription:plan?.id,name:plan?parse(plan.snapshot).name:null,cycle:plan?.start,covered,
    wallet:prepaid?row.charged-covered:0,base:prepaid?0:row.charged-covered,
    planHeld:Math.min(row.hold,plan?.reserved??0),walletHeld:prepaid?Math.max(0,row.hold-(plan?.reserved??0)):0};
}
export function publicCoverage(db,key) {
  const s=subscription(db,key.project);
  if(!s?.active) return s?.paused ? {active:false,paused:true} : null;
  return {active:true,expires:s.ends,cycle_start:s.start,cycle_end:s.end,quota:usd(s.terms.quota),available:usd(s.available),
    windows:s.windows.map(externalWindow),charged:usd(s.charged),held:usd(s.held),billing:key.rules?.billing||'auto',wallet_overage:!!key.rules?.prepaid&&key.rules.billing!=='plan'&&s.terms.overage==='wallet'};
}
