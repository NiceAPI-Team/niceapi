import {check,choice,str,list,record,uniq,now,json,parse,Fault} from './lib.js';
import {discover} from './transport.js';
import {exists,current} from './catalog.js';

export const inventorySchema=`
CREATE TABLE IF NOT EXISTS pool_members(channel TEXT PRIMARY KEY REFERENCES channels(id),root TEXT NOT NULL REFERENCES channels(id)) STRICT;
CREATE INDEX IF NOT EXISTS pool_root ON pool_members(root);
CREATE TABLE IF NOT EXISTS inventory(
  channel TEXT PRIMARY KEY REFERENCES channels(id),minutes INTEGER NOT NULL DEFAULT 0,due INTEGER,
  checked INTEGER,latency INTEGER,error TEXT,failures INTEGER NOT NULL DEFAULT 0,
  confirmed TEXT,latest TEXT,items INTEGER,added INTEGER NOT NULL DEFAULT 0,removed INTEGER NOT NULL DEFAULT 0,
  history TEXT NOT NULL DEFAULT '[]',revision INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS inventory_due ON inventory(due) WHERE due IS NOT NULL;
`;
const diff=(before,after)=>{
  const a=new Set(before),b=new Set(after);
  return {added:after.filter(m=>!a.has(m)),removed:before.filter(m=>!b.has(m))};
};
const channelFor=(db,id)=>exists(db.get('SELECT * FROM channels WHERE id=? AND archived=0',str(id,'渠道')),'渠道');
const fresh=()=>({minutes:0,revision:0,checked:null,history:[],added:0,removed:0,items:null,failures:0});
const compact='channel,minutes,checked,latency,error,failures,items,added,removed,due,revision';
export function statuses(db){
  const rows=db.all('SELECT '+compact+' FROM inventory');
  return new Map(rows.map(row=>[row.channel,row]));
}
export function inventory(db,id) {
  const ch=channelFor(db,id);
  const r=db.get('SELECT * FROM inventory WHERE channel=?',id);
  const latest=r?.latest?parse(r.latest):[];
  const baseline=r?.confirmed?parse(r.confirmed):[];
  const linked=[...new Set(db.all('SELECT lanes FROM models WHERE archived=0 AND enabled=1').flatMap(m=>parse(m.lanes).filter(l=>l.channel===id&&l.weight).map(l=>l.upstream)))];
  const have=new Set(latest);
  return {name:ch.name,channel:ch.id,version:ch.version,minutes:r?.minutes??0,checked:r?.checked,revision:r?.revision??0,
    latency:r?.latency,items:r?.items??null,error:r?.error,failures:r?.failures??0,next:r?.due,
    history:r?parse(r.history):[],...diff(baseline,latest),missing:r?.latest?linked.filter(m=>!have.has(m)):[],models:latest};
}
function storeResult(db,ch,result,error){
  const existing=db.get('SELECT * FROM channels WHERE id=? AND archived=0',ch.id);
  check(existing&&existing.version===ch.version,'检测期间渠道发生变化，已丢弃旧结果','conflict',409);
  const r=db.get('SELECT * FROM inventory WHERE channel=?',ch.id);
  const previous=r||fresh();
  const ts=now(),minutes=previous.minutes;
  const history=r?parse(r.history):[];
  const latest=result?.models??(r?.latest?parse(r.latest):null);
  const confirmed=r?.confirmed?parse(r.confirmed):latest;
  const changes=latest&&confirmed?diff(confirmed,latest):{added:[],removed:[]};
  const latency=result?.latency??null;
  history.push({at:ts,latency,items:result?.models.length??null,error:error??null});
  db.run('INSERT INTO inventory(channel,minutes,due,checked,latency,error,failures,confirmed,latest,items,added,removed,history,revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) '+
    'ON CONFLICT(channel) DO UPDATE SET due=excluded.due,checked=excluded.checked,latency=excluded.latency,error=excluded.error,failures=excluded.failures,'+
    'confirmed=excluded.confirmed,latest=excluded.latest,items=excluded.items,added=excluded.added,removed=excluded.removed,history=excluded.history,revision=excluded.revision',
    ch.id,minutes,minutes?ts+minutes*60000:null,ts,latency,error??null,error?previous.failures+1:0,
    confirmed?json(confirmed):null,latest?json(latest):null,latest?.length??null,changes.added.length,changes.removed.length,json(history.slice(-24)),previous.revision+1);
}
function cleanList(result,channel,db){
  // Persist only valid model identifiers. Never use arbitrary API response
  // fields in the change log, and omit credential-like strings.
  const secret=db.vault.open(channel.secret,channel.id);
  const names=result.models.filter(s=>/^[a-zA-Z0-9][a-zA-Z0-9@+_.:/-]{0,149}$/.test(s)&&!s.includes('..')&&!s.includes('//')&&
    !/^(sk-|nk_|gh[pousr]_|github_pat_|AIza)[\w-]{12,}/.test(s)&&(!secret||s!==secret));
  check(!result.models.length||names.length,'当前列表没有可用的模型标识','invalid_model_list',502);
  return {...result,models:names};
}
export class InventoryChecks {
  constructor(ctx){this.ctx=ctx;this.pending=new Set();this.stopped=false;}
  configure(actor,data){
    const {db}=this.ctx;
    const ch=channelFor(db,data.channel);
    current(ch,data);
    const r=db.get('SELECT * FROM inventory WHERE channel=?',ch.id);
    check((r?.revision??0)===data.revision,'检查结果已更新，请刷新','conflict',409);
    const minutes=choice(data.minutes,[0,10,30,60,360,1440],'检查间隔');
    check(!minutes||!!ch.secret,'请先配置上游凭据');
    const ack=data.ack===true;
    check(!ack||r?.latest&&!r.error,'暂无可确认的成功快照');
    const due=minutes?now()+minutes*60000:null;
    db.tx(()=>{
      db.run('INSERT INTO inventory(channel,minutes,due,revision) VALUES(?,?,?,1) ON CONFLICT(channel) DO UPDATE SET minutes=excluded.minutes,due=excluded.due,revision=revision+1',ch.id,minutes,due);
      if(ack)db.run('UPDATE inventory SET confirmed=latest,added=0,removed=0 WHERE channel=?',ch.id);
      db.log(actor,'channel.monitor',ch.id,{minutes,ack});
    });
    this.schedule();
    return inventory(db,ch.id);
  }
  check(ch,actor){
    const {db,probes}=this.ctx;
    check(!this.stopped&&probes.size<8&&!probes.has(ch.id),'该渠道已有检查或当前检查量达到上限','busy',429);
    check(ch.secret,'迁入渠道需要先核对认证方式','credential_required');
    probes.add(ch.id);
    const work=(async()=>{
      let result,error;
      try{result=cleanList(await discover(this.ctx,ch),ch,db);}
      catch(e){error=e instanceof Fault?e:new Fault(502,'connection_failed','读取模型列表失败');}
      db.tx(()=>{
        storeResult(db,ch,result,error?.code);
        if(actor)db.log(actor,'channel.discover',ch.id,{count:result?.models.length,latency:result?.latency,error:error?.code});
      });
      if(error)throw error;
      return result;
    })().finally(()=>{probes.delete(ch.id);this.pending.delete(work);});
    this.pending.add(work);
    return work;
  }
  async batch(actor,data){
    const {db}=this.ctx;
    const versions=list(data.channels,50,'检测渠道');
    check(versions.length,'请至少选择一个渠道');
    const jobs=versions.map(item=>{
      const ch=channelFor(db,record(item).id);
      current(ch,item);return ch;
    });
    uniq(jobs.map(ch=>ch.id),'渠道');
    const out=[];
    let i=0;
    const worker=async()=>{
      while(i<jobs.length&&!this.stopped){
        const n=i++,ch=jobs[n];
        try {
          const live=channelFor(db,ch.id);current(live,ch);
          const r=await this.check(ch,actor);
          out[n]={id:ch.id,count:r.models.length,latency:r.latency};
        }catch(e){out[n]={id:ch.id,error:e instanceof Fault?e.code:'unavailable'};}
      }
    };
    await Promise.all(Array.from({length:Math.min(3,jobs.length)},worker));
    return {items:out};
  }
  schedule(){
    if(this.stopped)return;
    clearTimeout(this.timer);
    const due=this.ctx.db.get('SELECT min(i.due) due FROM inventory i JOIN channels c ON c.id=i.channel WHERE c.enabled=1 AND c.archived=0 AND i.due IS NOT NULL').due;
    if(due==null)return;
    this.timer=setTimeout(()=>this.tick().catch(()=>{if(!this.stopped)this.schedule();}),Math.min(3600000,Math.max(1000,due-now())));
    this.timer.unref();
  }
  async tick(){
    if(this.stopped)return;
    const jobs=this.ctx.db.all('SELECT c.* FROM channels c JOIN inventory i ON i.channel=c.id WHERE c.enabled=1 AND c.archived=0 AND i.due<=? ORDER BY i.due LIMIT 3',now());
    await Promise.allSettled(jobs.map(async ch=>this.check(ch,null)));
    this.schedule();
  }
  async close(){
    this.stopped=true;clearTimeout(this.timer);
    await Promise.allSettled([...this.pending]);
  }
}
