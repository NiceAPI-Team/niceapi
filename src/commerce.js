import {check,choice,integer,flag,record,now,id,day,str,parse,periodStart} from './lib.js';
import {budget,usd} from './money.js';
import {wallet,projectRules,post,commercePolicy} from './teams.js';
import {assign} from './subscriptions.js';
import {protect} from './policy.js';

export const commerceSchema=`
CREATE TABLE IF NOT EXISTS deposits(
  id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),applicant TEXT NOT NULL REFERENCES users(id),
  intent TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,amount INTEGER NOT NULL CHECK(amount>0),
  method TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL,decision TEXT NOT NULL DEFAULT '',
  remote TEXT UNIQUE, UNIQUE(applicant,intent)
) STRICT;
CREATE INDEX IF NOT EXISTS deposit_history ON deposits(project,created DESC);
CREATE INDEX IF NOT EXISTS deposit_actor ON deposits(applicant,created DESC);
CREATE INDEX IF NOT EXISTS deposit_review ON deposits(status,created);
CREATE UNIQUE INDEX IF NOT EXISTS deposit_credit ON movements(ref) WHERE kind='deposit';
CREATE UNIQUE INDEX IF NOT EXISTS purchase_debit ON movements(ref) WHERE kind='purchase';
CREATE INDEX IF NOT EXISTS movement_time ON movements(project,at);
CREATE TABLE IF NOT EXISTS purchases(
  id TEXT PRIMARY KEY REFERENCES subscriptions(id),buyer TEXT NOT NULL REFERENCES users(id),
  intent TEXT NOT NULL,amount INTEGER NOT NULL CHECK(amount>0),UNIQUE(buyer,intent)
) STRICT;
`;
const reason=value=>{
  const note=str(value,'说明',100,2);
  protect({rules:{protection:{secrets:'block',contact:'off'}}},'deposit',{text:note});
  return note;
};
const admin=u=>check(u.role==='admin','仅管理员可操作','forbidden',403);
const intent=s=>{
  check(typeof s==='string'&&/^[a-zA-Z0-9_-]{16,72}$/.test(s),'请重新打开订单');
  return s;
};
function scoped(db,u,project,write=true){
  check(u.role==='admin'||u.project===project&&(!write||u.role==='member'),'没有该项目的操作权限','forbidden',403);
  const p=db.get('SELECT id,enabled,version,name FROM projects WHERE id=?',project);
  check(p,'项目不存在','not_found',404);
  const rule=projectRules(db,project);
  const active=!!p.enabled&&rule.prepaid&&(!rule.expires||rule.expires>now());
  if(write)check(active,'请先启用项目和预付余额，并检查项目是否到期','inactive',409);
  return {policy:commercePolicy(db,project),active:!!active,p};
}
export function saveCommerce(db,u,data,provider=null) {
  admin(u);
  const project=str(data.project,'项目');
  return db.tx(()=>{
    const {policy}=scoped(db,u,project);
    check(policy.version===data.version,'项目钱包设置已更新，请刷新','conflict',409);
    const billing=choice(data.billing,['auto','plan','wallet','prefer_wallet'],'扣费顺序');
    const next={billing,requests:flag(data.requests,false),plans:flag(data.plans,false),checkout:flag(data.checkout,false),version:policy.version+1};
    if(next.checkout){
      check(provider&&data.provider===provider,'支付环境已变化或未配置，请刷新后核对','wrong_environment',409);
      next.provider=provider;
    }
    db.set('commerce:'+project,next);
    db.log(u.name,'wallet.settings',project,next);
    return next;
  });
}

export function commerce(db,u,project,provider=null){
  const {policy,active}=scoped(db,u,project,false);
  const can=active&&u.role!=='viewer';
  const plans=can&&(u.role==='admin'||policy.plans);
  const offers=plans?db.all("SELECT id,name,version,terms FROM plans WHERE enabled=1 AND json_extract(terms,'$.price')>0 ORDER BY name LIMIT 100")
    .map(r=>({...r,terms:parse(r.terms)})):[];
  const tally=db.get(`SELECT coalesce(sum(CASE WHEN kind IN ('credit','deposit','voucher','reward') THEN amount END),0) incoming,
    coalesce(-sum(CASE WHEN kind='debit' THEN amount END),0) deductions,
    coalesce(-sum(CASE WHEN kind IN ('usage','refund') THEN amount END),0) net,
    coalesce(-sum(CASE WHEN kind='purchase' THEN amount END),0) purchases
    FROM movements WHERE project=? AND at>=?`,project,periodStart(now(),db.zone));
  const count=db.get(`SELECT count(*) n FROM deposits WHERE project=? AND status IN ('pending','checkout','review')
    AND (?='admin' OR applicant=?)`,project,u.role,u.id).n;
  const online=!!provider&&policy.checkout&&policy.provider===provider;
  return {active,policy:{...policy,checkout:online},tally,offers,count,provider,requests:can&&policy.requests,checkout:can&&online};
}
export function pendingDeposits(db) {
  return db.get("SELECT count(*) n FROM deposits WHERE status IN ('pending','review')").n;
}
export function orders(db,u,q){
  const queue=q.get('queue')==='1';
  if(queue)admin(u);
  const project=queue?null:str(q.get('project'),'项目');
  if(!queue)scoped(db,u,project,false);
  const cursor=integer(Number(q.get('before')||Number.MAX_SAFE_INTEGER),'游标',1,Number.MAX_SAFE_INTEGER);
  const condition=queue?"d.status IN ('pending','review')":u.role==='admin'?'d.project=?':'d.project=? AND d.applicant=?';
  const binds=queue?[]:u.role==='admin'?[project]:[project,u.id];
  const rows=db.all(`SELECT d.rowid cursor,d.id,d.project,p.name projectName,d.amount,d.created,d.updated,d.status,d.method,d.note,d.decision,
    d.applicant=? own ${u.role==='admin'?',u.name applicant':''} FROM deposits d JOIN projects p ON d.project=p.id JOIN users u ON u.id=d.applicant
    WHERE ${condition} AND d.rowid<? ORDER BY d.rowid DESC LIMIT 31`,u.id,...binds,cursor);
  return {rows:rows.slice(0,30),more:rows.length>30};
}
export function createDeposit(db,u,data,method='manual'){
  const project=str(data.project,'项目'),key=intent(data.intent);
  const amount=budget(data.amount),manual=method==='manual';
  check(amount>=1e9&&amount<=10000e9&&amount%1e7===0,'单次申请为 1 至 10000 USD，最多两位小数');
  const note=manual?reason(data.note):'';
  return db.tx(()=>{
    const {policy}=scoped(db,u,project);
    check(manual?policy.requests:policy.checkout&&policy.provider===(method==='test'?'test':'live'),'此项目未开放该方式','forbidden',403);
    const prior=db.get('SELECT id,project,method,amount,note,status,remote,created FROM deposits WHERE applicant=? AND intent=?',u.id,key);
    if(prior){
      check(prior.project===project&&prior.method===method&&prior.amount===amount&&prior.note===note,'订单已提交，内容不一致','conflict',409);
      return prior;
    }
    const t=now();
    check(db.get('SELECT count(*) n FROM deposits WHERE applicant=? AND created>?',u.id,t-day).n<30,'今日提交过多，请稍后再试','rate_limit',429);
    // An interrupted redirect may leave an order without a session ID. Keep
    // it reconcilable, but do not let it consume a pending slot forever.
    check(db.get(`SELECT count(*) n FROM deposits WHERE applicant=? AND project=?
      AND (status='pending' OR (status='checkout' AND (remote IS NOT NULL OR created>?)))`,u.id,project,t-day).n<5,
      '请先处理已有的待办订单','rate_limit',429);
    const oid=id('nco'),status=manual?'pending':'checkout';
    db.run('INSERT INTO deposits(id,project,applicant,intent,created,updated,amount,method,status,note) VALUES(?,?,?,?,?,?,?,?,?,?)',
      oid,project,u.id,key,t,t,amount,method,status,note);
    db.log(u.name,'wallet.request',oid,{project,amount:usd(amount),method});
    return {id:oid,status,amount,project,method,created:t,remote:null};
  });
}
export function manualDeposit(db,u,data){
  const {id,status}=createDeposit(db,u,data);
  return {id,status};
}
export function decideDeposit(db,u,data){
  return db.tx(()=>{
    const row=db.get('SELECT * FROM deposits WHERE id=?',str(data.id,'订单号'));
    check(row&&(u.role==='admin'||row.applicant===u.id&&row.project===u.project),'无权操作此订单','forbidden',403);
    check(row.method==='manual'&&row.status==='pending','订单已处理或无法手动入账','conflict',409);
    const status=choice(data.status,['settled','declined','cancelled'],'订单处理');
    if(status==='cancelled')check(u.id===row.applicant,'仅申请人可撤销','forbidden',403);
    else admin(u);
    const decision=status==='cancelled'?'用户撤销':reason(data.decision);
    if(status==='settled'){
      check(row.amount===data.expected&&row.project===data.project,'金额或项目不符，请重新核对','conflict',409);
      check(db.get(`SELECT 1 FROM users WHERE id=? AND enabled=1 AND (role='admin' OR role='member' AND project=?)`,row.applicant,row.project),'申请人权限已变化，无法入账','conflict',409);
      scoped(db,u,row.project);
      post(db,u.name,row.project,'deposit',row.amount,row.id,decision);
    }
    db.run('UPDATE deposits SET status=?,decision=?,updated=? WHERE id=?',status,decision,now(),row.id);
    db.log(u.name,'order.'+status,row.id,{project:row.project,amount:usd(row.amount)});
    return {id:row.id,status};
  });
}

// The price, permission and queue are recomputed inside the debit transaction.
// An idempotent retry returns the original order. It never buys another term.
export function buyPlan(db,u,data,preview){
  const project=str(data.project,'项目'),plan=str(data.plan,'套餐');
  return db.tx(()=>{
    const {policy,p}=scoped(db,u,project);
    check(u.role==='admin'||policy.plans,'此项目未开放成员购买套餐','forbidden',403);
    const key=preview?'':intent(data.intent);
    if(!preview) {
      const prior=db.get('SELECT s.id,s.plan,s.project,b.amount FROM purchases b JOIN subscriptions s ON s.id=b.id WHERE buyer=? AND intent=?',u.id,key);
      if(prior){
        check(prior.plan===plan&&prior.project===project,'此标识已被其他订单使用','conflict',409);
        return {id:prior.id,amount:prior.amount,repeated:true};
      }
    }
    check(policy.billing!=='wallet','项目当前仅用余额，套餐无法抵扣。请先调整钱包的扣费顺序。','wallet_only',409);
    const template=db.get('SELECT version,terms FROM plans WHERE enabled=1 AND id=?',plan);
    const price=template&&parse(template.terms).price;
    check(price>0&&template.version===data.planVersion,'商品已调整或下架，请刷新','conflict',409);
    const schedule=db.get('SELECT version,fallback FROM schedules WHERE project=?',project)??{version:0,fallback:'base'};
    const w=wallet(db,project);
    const guard={version:schedule.version,walletVersion:w.version,policyVersion:policy.version,projectVersion:p.version,amount:price};
    const order={project,plan,planVersion:template.version,version:schedule.version,fallback:schedule.fallback,note:'项目余额自助购买'};
    const t=now(),terms=assign(db,u.name,order,true,t);
    if(preview)return {...guard,project,plan,planVersion:template.version,available:w.available,terms};
    check(data.confirmed===true,'请确认使用项目共用余额');
    check(Object.entries(guard).every(([k,v])=>data[k]===v)&&terms.queued===data.queued,'余额、排期或配置有变化，请重新确认','conflict',409);
    check(w.available>=price,'可用余额不足，未购买套餐','insufficient_balance',402);
    const next=assign(db,u.name,order,false,t);
    const result=post(db,u.name,project,'purchase',-price,next.id,'购买套餐 · '+next.name);
    db.run('INSERT INTO purchases VALUES(?,?,?,?)',next.id,u.id,key,price);
    return {id:next.id,amount:price,available:result.available,starts:next.starts,ends:next.ends};
  });
}
