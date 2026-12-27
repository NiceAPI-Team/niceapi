import {id,check,choice,str,sha,json,day,now,integer} from './lib.js';
import {DeliveryQueue} from './notify.js';

export const alertSchema=`
CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, code TEXT NOT NULL, level TEXT NOT NULL, title TEXT NOT NULL, hint TEXT NOT NULL,
  action TEXT NOT NULL, value TEXT NOT NULL, opened INTEGER NOT NULL, resolved INTEGER,
  owner TEXT, muted INTEGER, version INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS incident_once ON incidents(fingerprint) WHERE resolved IS NULL;
CREATE INDEX IF NOT EXISTS incident_active ON incidents(resolved,opened);
CREATE INDEX IF NOT EXISTS incident_opened ON incidents(opened DESC);
CREATE TABLE IF NOT EXISTS incident_events (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, incident TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, actor TEXT, event TEXT NOT NULL, minutes INTEGER,
  delivery TEXT NOT NULL, endpoint TEXT, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER, code INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS incident_timeline ON incident_events(incident,seq);
CREATE INDEX IF NOT EXISTS incident_delivery ON incident_events(due) WHERE delivery='waiting';
`;
const tracked=s=>s.level!=='neutral'||s.code==='inventory_change';
const signature=s=>sha(json([s.code,s.subject??s.value]));
const visible='id,code,level,title,hint,action,value,opened,resolved,owner,muted,version';
const mode=row=>row.resolved?'resolved':row.muted?'muted':row.owner?'ack':'open';
const current=(row,data)=>{
  check(row,'未找到告警','not_found',404);
  check(!row.resolved&&row.version===data.version,'告警状态已变化，请刷新','conflict',409);
};
export class AlertCenter{
  constructor(ctx,collect,dest,send){
    this.ctx=ctx;this.collect=collect;this.queue=new DeliveryQueue(ctx.db,dest,send);
    this.last=0;this.failure=null;this.closed=false;this.housekeeping=0;
  }
  event(incident,event,ts,actor=null,minutes=null){
    const db=this.ctx.db;
    const ticket=this.queue.dest&&['opened','resolved','resumed'].includes(event)&&incident.level!=='neutral';
    const endpoint=ticket?this.queue.dest.scope:null;
    db.run('INSERT INTO incident_events(id,incident,at,actor,event,minutes,delivery,endpoint,due) VALUES(?,?,?,?,?,?,?,?,?)',
      id('evt'),incident.id,ts,actor,event,minutes,ticket?'waiting':'local',endpoint,ticket?ts:null);
  }
  sync(signals,ts=now()){
    const db=this.ctx.db;
    const active=new Map(db.all('SELECT * FROM incidents WHERE resolved IS NULL').map(r=>[r.fingerprint,r]));
    const seen=new Set(),result=[];
    const jobs=[];
    for(const signal of signals){
      if(!tracked(signal)){result.push(signal);continue;}
      const key=signature(signal);
      if(seen.has(key))continue;
      seen.add(key);
      let r=active.get(key);
      if(!r){
        r={...signal,id:id('inc'),opened:ts,version:1,owner:null,muted:null};
        jobs.push(()=>{
          db.run('INSERT INTO incidents(id,fingerprint,code,level,title,hint,action,value,opened) VALUES(?,?,?,?,?,?,?,?,?)',
            r.id,key,r.code,r.level,r.title,r.hint,r.action,r.value,ts);
          this.event(r,'opened',ts);
        });
      }else{
        active.delete(key);
        if(r.title!==signal.title||r.hint!==signal.hint||r.value!==signal.value||r.level!==signal.level){
          jobs.push(()=>db.run('UPDATE incidents SET title=?,hint=?,value=?,action=?,level=? WHERE id=?',
            signal.title,signal.hint,signal.value,signal.action,signal.level,r.id));
        }
        if(r.muted&&r.muted<=ts){
          r.muted=null;r.owner=null;r.version++;
          jobs.push(()=>{
            db.run('UPDATE incidents SET muted=NULL,owner=NULL,version=version+1 WHERE id=?',r.id);
            this.event(r,'resumed',ts);
          });
        }
      }
      result.push({...signal,id:r.id,opened:r.opened,owner:r.owner,muted:r.muted,version:r.version,state:mode(r)});
    }
    for(const r of active.values())jobs.push(()=>{
      db.run('UPDATE incidents SET resolved=?,muted=NULL,version=version+1 WHERE id=?',ts,r.id);
      this.event(r,'resolved',ts);
    });
    if(jobs.length){
      db.tx(()=>{for(const job of jobs)job();});
      this.queue.schedule();
    }
    this.last=ts;this.failure=null;
    return result;
  }
  refresh(){
    const sample=this.collect(this.ctx,{role:'admin'});
    const results=this.sync(sample.alerts,sample.ts);
    const pending=results.filter(s=>s.state==='open');
    const quiet=results.filter(s=>s.state==='ack'||s.state==='muted');
    const notes=results.filter(s=>!s.id);
    return {...sample,alerts:[...pending,...quiet,...notes],tracking:{active:pending.length,quiet:quiet.length,total:pending.length+quiet.length,
      signed:!!this.queue.dest,delivery:this.delivery(),sampled:this.last}};
  }
  delivery(){
    const rows=this.ctx.db.all("SELECT delivery,count(*) n FROM incident_events WHERE delivery IN ('waiting','failed') GROUP BY delivery");
    return {waiting:0,failed:0,...Object.fromEntries(rows.map(s=>[s.delivery,s.n]))};
  }
  change(actor,data,ts=now()){
    const db=this.ctx.db;
    const object=str(data.id,'告警编号');
    const action=choice(data.action,['ack','mute','resume'],'告警动作');
    const minutes=action==='mute'?choice(data.minutes,[60,480,1440],'静默时长'):null;
    db.tx(()=>{
      const r=db.get('SELECT * FROM incidents WHERE id=?',object);
      current(r,data);
      check(action!=='resume'||r.owner||r.muted,'该告警已经开放');
      check(action!=='ack'||!r.owner||r.muted,'该告警已认领');
      const owner=action==='resume'?null:actor;
      const muted=minutes?ts+minutes*60000:null;
      db.run('UPDATE incidents SET muted=?,owner=?,version=version+1 WHERE id=?',muted,owner,r.id);
      this.event(r,action==='mute'?'muted':action==='ack'?'acknowledged':'reopened',ts,actor,minutes);
      db.log(actor,'alert.'+action,object,{code:r.code,minutes});
    });
    return this.detail(object);
  }
  detail(object){
    const db=this.ctx.db;
    const row=db.get('SELECT '+visible+' FROM incidents WHERE id=?',str(object,'告警编号'));
    check(row,'未找到告警','not_found',404);
    return {...row,state:mode(row),events:db.all('SELECT id,at,actor,event,minutes,delivery,due,attempts,code FROM incident_events WHERE incident=? ORDER BY seq DESC LIMIT 100',row.id)};
  }
  history(q){
    const state=choice(q.get('state')||'all',['all','open','quiet','resolved','failed'],'事件状态');
    const size=integer(Number(q.get('limit')??30),'每页条数',1,100);
    const page=integer(Number(q.get('page')??1),'页码',1,100000);
    const where={all:'1',open:'resolved IS NULL AND owner IS NULL AND muted IS NULL',quiet:'resolved IS NULL AND (owner IS NOT NULL OR muted IS NOT NULL)',
      resolved:'resolved IS NOT NULL',failed:"EXISTS (SELECT 1 FROM incident_events e WHERE e.incident=incidents.id AND e.delivery='failed')"}[state];
    const db=this.ctx.db;
    const total=db.get('SELECT count(*) n FROM incidents WHERE '+where).n;
    const rows=db.all('SELECT '+visible+' FROM incidents WHERE '+where+' ORDER BY opened DESC,id DESC LIMIT ? OFFSET ?',size,(page-1)*size);
    return {page,total,size,state,delivery:this.delivery(),signed:!!this.queue.dest,sampled:this.last,failure:this.failure,
      items:rows.map(row=>({...row,state:mode(row)}))};
  }
  prune(ts){
    if(ts-this.housekeeping<3600000)return;
    const db=this.ctx.db;
    db.run('DELETE FROM incidents WHERE id IN (SELECT id FROM incidents WHERE resolved IS NOT NULL AND resolved<? LIMIT 1000)',ts-30*day);
    db.run('DELETE FROM response_links WHERE digest IN (SELECT digest FROM response_links WHERE expires<=? LIMIT 512)',ts);
    this.housekeeping=ts;
  }
  tick(){
    if(this.closed)return;
    try{
      const ts=now();
      this.prune(ts);
      if(ts-this.last>=55000&&this.ctx.db.userCount())this.refresh();
    }catch{this.failure=now();}
    finally{if(!this.closed)this.schedule(60000);}
  }
  schedule(delay=15000){
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.tick(),delay);
    this.timer.unref();
  }
  start(){this.queue.start();this.schedule();}
  async close(){this.closed=true;clearTimeout(this.timer);await this.queue.close();}
}
