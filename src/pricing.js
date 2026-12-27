import {check,choice,day,id,integer,json,list,modelName,now,parse,record,sha,str,uniq,Fault} from './lib.js';
import {getModel,current,exists,batch} from './catalog.js';
import {price} from './money.js';
import {analyse,cells,readCell} from '../public/price-rules.js';

export const calendarSchema=`
CREATE TABLE IF NOT EXISTS price_releases(
  id TEXT PRIMARY KEY, created INTEGER NOT NULL, actor TEXT NOT NULL,
  reason TEXT NOT NULL, status TEXT NOT NULL, scheduled INTEGER, finished INTEGER,
  revision TEXT NOT NULL UNIQUE, items TEXT NOT NULL, undo TEXT,
  issue TEXT, acknowledged INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS releases_due ON price_releases(scheduled) WHERE status='scheduled';
CREATE INDEX IF NOT EXISTS releases_date ON price_releases(created DESC);
`;
function load(db,data){
  const entries=list(data.entries,200,'模型');
  check(entries.length,'至少修改一个模型的单价');
  const names=uniq(entries.map(x=>modelName(record(x).name)),'模型');
  const pending=new Map();
  for(const row of db.all("SELECT items,id FROM price_releases WHERE status='scheduled'")){
    for(const {name} of parse(row.items))pending.set(name,row.id);
  }
  const undo=data.undo?exists(db.get("SELECT id,items FROM price_releases WHERE id=? AND status='applied'",str(data.undo,'原批次')),'原批次'):null;
  const previous=undo?new Map(parse(undo.items).map(r=>[r.name,r])):null;
  if(previous)check(previous.size===entries.length,'撤回必须包含该批次的所有模型');
  const items=[],models=[];
  for(const [i,name] of names.entries()){
    check(!pending.has(name),name+' 已有待生效的价格，请先取消原计划','scheduled_price',409);
    const entry=entries[i],m=exists(getModel(db,name),'模型 '+name);
    current(m,entry);
    const from=m.rate,to=price(entry.rate);
    check(from.mode!=='free'&&from.mode===to.mode&&from.tier?.above===to.tier?.above&&from.unit===to.unit&&
      json(cells(from).map(c=>c.path))===json(cells(to).map(c=>c.path)),'请在模型编辑器中调整计价类型、档位门槛或在售规格');
    check(cells(from).every(c=>readCell(entry.rate,c)!=null),name+' 的单价填写不完整，请明确填写所有单价');
    const changes=cells(to).filter(c=>readCell(to,c)!==readCell(from,c)).map(c=>({
      label:c.label,unit:c.unit,before:readCell(from,c),after:readCell(to,c)
    }));
    check(changes.length,name+' 价格没有变化');
    if(previous){
      const old=previous.get(name);
      check(old?.applied===m.priceId&&json(old.from)===json(to),name+' 的价格已再次变更，无法整批撤回','conflict',409);
    }
    const checks=analyse(m,to);
    check(checks.length&&!checks.some(c=>c.invalid),'存在无效单价，请核对');
    const losses=checks.filter(c=>c.loss).map(c=>c.label);
    const unknown=checks.filter(c=>c.unknown).length;
    models.push({...m,rate:to});
    items.push({name,version:m.version,priceId:m.priceId,from,to,changes,losses,unknown});
  }
  const reason=str(data.reason,'调价说明',140);
  const scheduled=data.scheduled==null?null:integer(data.scheduled,'生效时刻',now()+1000,now()+180*day);
  const release={reason,scheduled,undo:undo?.id??null,items};
  return {release,models,revision:sha(json(release)),needsReview:items.some(i=>i.losses.length||i.unknown)};
}
function preview(db,actor,data){
  const {release,models,revision,needsReview}=load(db,data);
  const {changes}=batch(db,actor,{models,reason:release.reason},true);
  const items=release.items.map((item,i)=>({...item,history:changes[i].history,warnings:changes[i].warnings}));
  let before=0n,after=0n,cost=0n,compared=0n;
  let matched=0,skipped=0,more=false,withCosts=0;
  for(const {history:r} of items){
    before+=BigInt(r.before);after+=BigInt(r.after);cost+=BigInt(r.knownCost);compared+=BigInt(r.knownSale);
    matched+=r.matched;skipped+=r.skipped;withCosts+=r.withCosts;more||=r.more;
  }
  const impact={before:String(before),after:String(after),delta:String(after-before),cost:String(cost),profit:String(compared-cost),
    withCosts,matched,skipped,more};
  return {...release,items,needsReview,revision,impact};
}
function apply(db,actor,items,reason){
  const models=items.map(row=>{
    const m=getModel(db,row.name);
    check(m&&m.version===row.version&&m.priceId===row.priceId,row.name+' 的模型配置或价格已变化','conflict',409);
    return {...m,rate:row.to};
  });
  batch(db,actor,{models,reason});
  return items.map(r=>({...r,applied:getModel(db,r.name).priceId}));
}
function submit(db,actor,data){
  return db.tx(()=>{
    const {release,revision,needsReview}=load(db,data);
    check(revision===data.revision,'提交内容与预览不一致，请重新预览','conflict',409);
    check(!needsReview||data.confirmed===true,'请先核对采购成本缺失或高于售价的项目','ack_required',400);
    const {reason,scheduled,undo}=release;
    const rid=id('pr'),ts=now();
    const status=scheduled?'scheduled':'applied';
    const items=scheduled?release.items:apply(db,actor,release.items,reason);
    db.run('INSERT INTO price_releases(id,created,actor,reason,status,scheduled,finished,revision,items,undo) VALUES(?,?,?,?,?,?,?,?,?,?)',
      rid,ts,actor,reason,status,scheduled,scheduled?null:ts,revision,json(items),undo);
    db.log(actor,'pricing.'+status,rid,{models:items.map(r=>r.name),scheduled,undo,reason,riskReviewed:needsReview});
    return {id:rid,status};
  });
}
export function runDue(db,ts=now()){
  const ready=db.all("SELECT * FROM price_releases WHERE status='scheduled' AND scheduled<=? ORDER BY scheduled,created",ts);
  for(const row of ready){
    db.tx(()=>{
      try{
        db.tx(()=>{
          const items=apply(db,row.actor,parse(row.items),row.reason);
          db.run("UPDATE price_releases SET status='applied',finished=?,items=? WHERE id=?",ts,json(items),row.id);
          db.log(row.actor,'pricing.applied',row.id,{scheduled:row.scheduled,models:items.map(m=>m.name),reason:row.reason,undo:row.undo});
        });
      }catch(e){
        if(!(e instanceof Fault))throw e;
        const detail=e.code==='conflict'?e.message:'模型、规格或渠道配置不再有效，请按当前设置重新核对';
        db.run("UPDATE price_releases SET status='conflict',finished=?,issue=? WHERE id=?",ts,detail,row.id);
        db.log('system','pricing.conflict',row.id,{code:e.code});
      }
    });
  }
  return ready.length;
}
const info='id,created,actor,reason,status,scheduled,finished,undo,issue,acknowledged';
function history(db,q){
  const page=integer(Number(q.get('page')??1),'页码',1,100000);
  const state=choice(q.get('state')||'all',['all','scheduled','applied','cancelled','conflict'],'发布状态');
  const args=state==='all'?[]:[state];
  const where=args.length?' WHERE status=?':'';
  const total=db.get('SELECT count(*) n FROM price_releases'+where,...args).n;
  const rows=db.all('SELECT '+info+',json_array_length(items) count FROM price_releases'+where+' ORDER BY created DESC,rowid DESC LIMIT 25 OFFSET ?',...args,(page-1)*25);
  return {items:rows,total,page,state,pages:Math.max(1,Math.ceil(total/25))};
}
function detail(db,rid){
  const row=exists(db.get('SELECT '+info+',items FROM price_releases WHERE id=?',str(rid,'批次编号')),'发布批次');
  const items=parse(row.items).map(r=>{
    const current=getModel(db,r.name);
    return {...r,current:current?.priceId,liveVersion:current?.version};
  });
  return {...row,items,canUndo:row.status==='applied'&&items.every(x=>x.current===x.applied)};
}
export class PriceCalendar {
  constructor(db){this.db=db;this.next=null;this.closed=false;this.failed=false;}
  read(item,q){return item?detail(this.db,item):history(this.db,q);}
  write(action,actor,data){
    const db=this.db;
    if(action==='preview')return preview(db,actor,data);
    if(action==='submit'){
      const r=submit(db,actor,data);
      if(r.status==='scheduled')this.schedule();
      return r;
    }
    choice(action,['cancel','ack'],'调价操作');
    const rid=str(data.id,'批次编号'),cancel=action==='cancel';
    db.tx(()=>{
      const row=exists(db.get('SELECT id,status,acknowledged FROM price_releases WHERE id=?',rid),'发布批次');
      check(cancel?row.status==='scheduled':row.status==='conflict'&&!row.acknowledged,'批次状态已变化','conflict',409);
      if(cancel)db.run("UPDATE price_releases SET status='cancelled',finished=? WHERE id=?",now(),rid);
      else db.run('UPDATE price_releases SET acknowledged=1 WHERE id=?',rid);
      db.log(actor,'pricing.'+action,rid,{});
    });
    this.schedule();
    return {id:rid};
  }
  schedule(){
    clearTimeout(this.timer);
    if(this.closed)return;
    this.next=this.db.get("SELECT min(scheduled) at FROM price_releases WHERE status='scheduled'").at;
    if(this.next==null)return;
    const delay=this.failed?5000:Math.min(3600000,Math.max(1,this.next-now()));
    this.timer=setTimeout(()=>{try{this.ensure();}catch{}},delay);
    this.timer.unref();
  }
  ensure(){
    if(this.next==null||this.closed)return;
    try{runDue(this.db);this.failed=false;}
    catch{this.failed=true;}
    finally{this.schedule();}
  }
  start(){this.schedule();if(this.next!=null&&this.next<=now())this.ensure();}
  close(){this.closed=true;clearTimeout(this.timer);}
}
