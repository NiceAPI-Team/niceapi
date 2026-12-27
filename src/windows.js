import {choice,dateKey,dateStart,periodStart,record} from './lib.js';
import {budget,usd} from './money.js';

export const periods=['day','week','month','lifetime'];
export const captions={day:'日',week:'周',month:'月',lifetime:'累计',term:'整期',hours:'小时周期'};
export function parseWindows(input,allowed=periods){
  const out={};
  for(const [period,value] of Object.entries(record(input))){
    choice(period,allowed,'预算周期');
    const cap=budget(value);
    if(cap!=null)out[period]=cap;
  }
  return out;
}
export function calendar(ts,zone,period){
  if(period==='lifetime')return {since:0,until:null};
  const since=periodStart(ts,zone,period);
  const local=new Date(dateKey(since,zone)+'T00:00:00Z');
  if(period==='month')local.setUTCMonth(local.getUTCMonth()+1,1);
  else local.setUTCDate(local.getUTCDate()+(period==='week'?7:1));
  return {since,until:dateStart(local.toISOString().slice(0,10),zone)};
}
export function spent(db,where,args,since=0){
  const row=db.get('SELECT COALESCE(SUM(charged),0) spent,COALESCE(SUM(hold),0) held FROM usage_daily WHERE '+where+' AND accountDay>=?',...args,since);
  return {spent:row.spent,held:row.held};
}
function summary(source,period,limit,range,values){
  const {spent,held}=values;
  return {source,period,...range,spent,held,limit,remaining:Math.max(0,limit-spent-held)};
}
export function externalWindow(row){
  return {scope:row.source,period:row.period,since_ms:row.since,reset_ms:row.until,limit:usd(row.limit),
    spent:usd(row.spent),held:usd(row.held),remaining:usd(row.remaining)};
}
export function narrowest(rows){
  let least=null;
  for(const r of rows)if(!least||r.remaining<least.remaining)least=r;
  return least;
}
function windows(db,source,caps,where,args,ts){
  const rows=[];
  for(const [period,limit] of Object.entries(caps)){
    if(limit==null)continue;
    const range=calendar(ts,db.zone,period);
    rows.push(summary(source,period,limit,range,spent(db,where,args,range.since)));
  }
  return rows;
}
export function projectWindows(db,project,limit,rules,ts){
  return windows(db,'project',{month:limit,...rules?.windows},'project=?',[project],ts);
}
export function keyWindows(db,key,ts){
  const own={...key.windows,[key.period]:key.budget};
  // Apply project ceilings even to keys issued before a policy change. Keep
  // only the tighter cap per period and name the authority that imposed it.
  const enforced=key.rules?.perKey||{};
  const caps={};
  for(const period of periods){
    const ceiling=enforced[period],requested=own[period];
    caps[period]=ceiling==null?requested:requested==null?ceiling:Math.min(requested,ceiling);
  }
  const result=windows(db,'key',caps,'key=?',[key.id],ts);
  for(const row of result)if(enforced[row.period]===row.limit)row.source='project_key';
  return result;
}
export function accountWindows(db,key,name,ts){
  const limits=projectWindows(db,key.project,key.projectBudget,key.rules,ts);
  limits.push(...keyWindows(db,key,ts));
  if(name&&Object.hasOwn(key.modelCaps,name)&&key.modelCaps[name]!=null)
    limits.push(...windows(db,'model',{[key.period]:key.modelCaps[name]},'key=? AND model=?',[key.id,name],ts));
  return limits;
}
export function termWindows(db,sub,terms,ts){
  const limits=[];
  for(const [period,limit] of Object.entries(terms.windows||{})){
    const calendarRange=calendar(ts,db.zone,period);
    const range={since:Math.max(sub.starts,calendarRange.since),until:Math.min(sub.ends,calendarRange.until??sub.ends)};
    const usage=db.get(`SELECT coalesce(sum(charged),0) spent,coalesce(sum(held),0) held
      FROM subscription_daily WHERE subscription=? AND accountDay>=?`,sub.id,calendarRange.since);
    limits.push(summary('subscription',period,limit,range,usage));
  }
  return limits;
}

// Only access keys and project rules have editable, extra calendars. Issued
// subscriptions keep their immutable terms and share one full-debit rollup
// independent of whether the payer was the plan or its prepaid supplement.
export function installWindows(db,version){
  if(version<15){
    for(const [table,name] of [['keys','windows'],['project_rules','windows'],['project_rules','perKey']]){
      if(!db.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name===name))
        db.exec('ALTER TABLE '+table+' ADD COLUMN '+name+" TEXT NOT NULL DEFAULT '{}'");
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS subscription_daily(
    subscription TEXT NOT NULL REFERENCES subscriptions(id),accountDay INTEGER NOT NULL,
    charged INTEGER NOT NULL CHECK(charged>=0), held INTEGER NOT NULL CHECK(held>=0),
    PRIMARY KEY(subscription,accountDay)
  ) STRICT, WITHOUT ROWID;`);
  if(version<15)db.exec(`INSERT OR REPLACE INTO subscription_daily
    SELECT c.subscription,r.accountDay,sum(r.charged),sum(r.hold)
    FROM coverage c JOIN requests r ON c.request=r.id GROUP BY c.subscription,r.accountDay`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS subscription_day_insert AFTER INSERT ON coverage BEGIN
    INSERT INTO subscription_daily SELECT NEW.subscription,r.accountDay,r.charged,r.hold FROM requests r WHERE r.id=NEW.request
      ON CONFLICT(subscription,accountDay) DO UPDATE SET charged=charged+excluded.charged,held=held+excluded.held;
    SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing covered request') END;
  END;
  CREATE TRIGGER IF NOT EXISTS subscription_day_update AFTER UPDATE OF charged,hold ON requests
    WHEN EXISTS(SELECT 1 FROM coverage WHERE request=NEW.id) BEGIN
    UPDATE subscription_daily SET charged=charged+(NEW.charged-OLD.charged),held=held+(NEW.hold-OLD.hold)
      WHERE subscription=(SELECT subscription FROM coverage WHERE request=NEW.id) AND accountDay=NEW.accountDay;
    SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing subscription day') END;
  END;`);
}
export function verifyWindows(db){
  return !db.prepare(`SELECT 1 FROM (
    SELECT c.subscription,r.accountDay,r.charged,r.hold FROM coverage c JOIN requests r ON c.request=r.id
    UNION ALL SELECT subscription,accountDay,-charged,-held FROM subscription_daily
  ) GROUP BY subscription,accountDay HAVING sum(charged)!=0 OR sum(hold)!=0 LIMIT 1`).get();
}
