import {check,Fault,id,str,now,day,periodStart,parse,json} from './lib.js';
import {configuration,accessLane,exposure,monitorStatus} from './check-plans.js';
import {current,exists} from './catalog.js';
import {incoming} from './protocol.js';
import {upstreamJSON} from './transport.js';
import {streamReply} from './stream.js';
import {invoice,totalIn} from './money.js';
import {speed} from './performance.js';

const discard={writeHead(){},write(){return true;}};
const dueAt=(at,cfg)=>cfg.minutes?at+60000*cfg.minutes:null;
const tomorrow=(at,zone)=>periodStart(periodStart(at,zone,'day')+36*3600000,zone,'day');
function stale(db,p){
  return !db.get('SELECT 1 ok FROM monitors WHERE id=? AND version=? AND enabled=1',p.id,p.version);
}
function checkPlan(db,input){
  const p=exists(db.get('SELECT * FROM monitors WHERE id=?',str(input.id,'实测编号')),'实测计划');
  current(p,input);
  check(p.enabled,'计划已暂停，请重新预览','monitor_paused',409);
  return p;
}
function restore(db,observed){
  const t=now();
  db.tx(()=>{
    const interrupted=db.all("SELECT * FROM measurements WHERE ended IS NULL");
    for(const m of interrupted){
      db.run("UPDATE measurements SET status='interrupted',ended=?,error='restart' WHERE id=?",t,m.id);
      db.run("UPDATE monitors SET enabled=0,version=version+1,reason='interrupted',due=NULL WHERE id=? AND version=?",m.monitor,m.version);
      db.log('system','monitor.interrupt',m.monitor,{measurement:m.id});
    }
    db.run('DELETE FROM measurements WHERE ended IS NOT NULL AND started<?',t-day*30);
  });
  for(const p of db.all("SELECT * FROM monitors WHERE enabled=1 AND config->>'participate'=1")){
    const rows=db.all("SELECT * FROM measurements WHERE monitor=? AND version=? AND ended>? AND status IN ('ok','failed') ORDER BY started DESC,rowid DESC LIMIT 40",p.id,p.version,t-day);
    for(const r of rows.reverse())observed.addCheck(p,r);
  }
}
// The relay parser observes actual content. Role-only and keepalive frames
// cannot complete a probe or move its first-content timestamp forward.
async function measure(ctx,job,abort){
  const {lane,target,req,planned,started,options}=job;
  const ch=lane.target;
  const timer=AbortSignal.timeout(Math.min(ch.timeout,options.timeout)*1000);
  const signal=AbortSignal.any([timer,abort.signal]);
  const state={started:false,delivered:false,finalUsage:false};
  let upstream,error,http=null,retryAfter=0;
  try{
    const apiKey=ctx.db.vault.open(ch.secret,ch.id);
    upstream=await ctx.client.send(ch,apiKey,target.path,target.body,signal);
    http=upstream.statusCode;
    if(http===429){
      const seconds=Number(upstream.headers['retry-after']);
      retryAfter=Math.min(300000,seconds>0?seconds*1000:10000);
    }
    check(http>=200&&http<300,'上游状态异常','upstream_'+http);
    if(req.stream){
      check(String(upstream.headers['content-type']).toLowerCase().includes('text/event-stream'),'未返回事件流','invalid_stream');
      await streamReply(req,ch,upstream,discard,{requestId:job.id,ts:started},signal,state,target.bridge);
      check(state.delivered,'上游未提供任何内容','empty_response');
    }else{
      const result=incoming(req,ch,await upstreamJSON(upstream),job.id,target.bridge);
      state.usage=result.usage;
      state.finalUsage=!!result.usage;
      const answer=result.payload.choices?.[0]?.message;
      check(answer?.content||answer?.reasoning_content,'没有回答','empty_response');
    }
    signal.throwIfAborted();
  }catch(e){
    error=abort.signal.aborted?'cancelled':timer.aborted?'upstream_timeout':e instanceof Fault?e.code:'upstream_io';
  }finally{
    if(upstream&&!upstream.complete)upstream.destroy();
  }
  const ended=now(),usage=state.finalUsage?state.usage:null;
  let cost=null;
  try{
    if(usage||(!error&&lane.cost.mode!=='tokens'))cost=invoice(lane.cost,usage||{}).amount;
  }catch{error='amount_out_of_range';}
  const over=cost>planned||error==='amount_out_of_range';
  const status=error==='cancelled'?'cancelled':error?'failed':'ok';
  return {ended,stream:req.stream,status,error:error??null,http,elapsed:Math.max(0,ended-started),
    ttft:state.ttft??null,tps:speed(state),retryAfter,cost,accounted:cost??planned,
    input:usage?totalIn(usage):null,output:usage?.output??null,over};
}
function storeMeasurement(db,p,job,r){
  return db.tx(()=>{
    const changed=db.run(`UPDATE measurements SET ended=?,status=?,error=?,http=?,ttft=?,tps=?,elapsed=?,cost=?,accounted=?,input=?,output=?
      WHERE id=? AND ended IS NULL`,r.ended,r.status,r.error,r.http,r.ttft,r.tps,r.elapsed,r.cost,r.accounted,r.input,r.output,job.id).changes;
    check(changed===1,'实测记录已处理','already_measured',409);
    const valid=!stale(db,p);
    if(valid){
      if(r.over){
        db.run("UPDATE monitors SET enabled=0,due=NULL,reason='overrun',version=version+1 WHERE id=?",p.id);
      } else {
        const failures=r.status==='ok'?0:r.status==='failed'?p.failures+1:p.failures;
        db.run('UPDATE monitors SET failures=?,reason=NULL WHERE id=?',failures,p.id);
      }
    }
    db.log(job.actor,'monitor.finish',p.id,{measurement:job.id,status:r.status,error:r.error,over:r.over,superseded:!valid});
    return valid&&!r.over;
  });
}

export class LaneMonitor {
  constructor(ctx){
    this.ctx=ctx;
    this.stopped=false;
    restore(ctx.db,ctx.router.observed);
  }
  status(one){
    const plans=monitorStatus(this.ctx.db,one);
    return {plans,active:this.active?.plan.id||null,failed:!!this.failed};
  }
  configure(actor,input,preview=false){
    const {db,router}=this.ctx;
    const data=configuration(db,input);
    if(preview)return data;
    check(input.confirmed===true&&input.revision===data.revision,'请重新预览并确认实测内容和采购支出','preview_required',409);
    check(!this.failed,'实测服务需要维护','monitor_stopped',503);
    check(!this.active||this.active.plan.id!==data.id,'计划正在实测，稍后再修改','monitor_busy',409);
    const {model,channel,modelVersion,channelVersion}=data;
    const key=data.id||id('mon');
    const config={...data.options,upstream:data.upstream,planned:data.planned,output:data.output};
    const t=now();
    db.tx(()=>{
      db.run(`INSERT INTO monitors(id,model,channel,modelVersion,channelVersion,config,enabled,version,updated,due)
        VALUES(?,?,?,?,?,?,1,1,?,?) ON CONFLICT(model,channel) DO UPDATE SET modelVersion=excluded.modelVersion,
        channelVersion=excluded.channelVersion,config=excluded.config,enabled=1,version=version+1,updated=excluded.updated,
        due=excluded.due,reason=NULL,failures=0`,key,model,channel,modelVersion,channelVersion,json(config),t,dueAt(t,config));
      db.log(actor,'monitor.configure',key,{model,channel,...data.options});
    });
    router.observed.forgetCheck(model,channel);
    this.start();
    return {id:key,version:data.version+1};
  }
  pause(actor,input){
    const {db,router}=this.ctx;
    const p=checkPlan(db,input);
    db.tx(()=>{
      db.run("UPDATE monitors SET enabled=0,due=NULL,reason='manual',version=version+1,updated=? WHERE id=?",now(),p.id);
      db.log(actor,'monitor.pause',p.id);
    });
    if(this.active?.plan.id===p.id)this.active.abort.abort();
    router.observed.forgetCheck(p.model,p.channel);
    this.start();
    return {paused:true};
  }
  keepPaused(actor,input){
    const {db}=this.ctx;
    return db.tx(()=>{
      const p=exists(db.get('SELECT * FROM monitors WHERE id=?',str(input.id,'实测编号')),'实测计划');
      current(p,input);
      check(!p.enabled&&p.reason!=='manual','计划状态已变化','conflict',409);
      db.run("UPDATE monitors SET reason='manual',version=version+1,updated=? WHERE id=?",now(),p.id);
      db.log(actor,'monitor.ack',p.id,{reason:p.reason});
      return {paused:true};
    });
  }
  run(actor,input){
    check(input.confirmed===true,'确认后才能向上游发送实测请求','confirmation_required');
    const db=this.ctx.db;
    const p=checkPlan(db,input);
    const latest=db.get('SELECT id FROM measurements WHERE monitor=? ORDER BY started DESC,rowid DESC LIMIT 1',p.id);
    check((latest?.id??null)===(input.latest??null),'计划已有新结果，请刷新再试','conflict',409);
    return this.begin(p,actor);
  }
  begin(p,actor=null){
    check(!this.stopped&&!this.failed,'实测服务不可用','monitor_stopped',503);
    check(!this.active,'另一个线路正在实测，请稍后再试','monitor_busy',409);
    const {db,router}=this.ctx;
    const options=parse(p.config);
    const route=accessLane(db,p.model,p.channel,options);
    const {lane,m,planned,req}=route;
    const ch=lane.target;
    const started=now();
    const skip=(reason,message,due=dueAt(started,options))=>{
      if(actor)throw new Fault(409,reason,message);
      db.run('UPDATE monitors SET reason=?,due=? WHERE id=? AND version=?',reason,due,p.id,p.version);
      return {skipped:reason};
    };
    check(ch.version===p.channelVersion&&m.version===p.modelVersion&&lane.upstream===options.upstream&&planned===options.planned&&req.output===options.output,
      '线路或计价已变化，请重新确认','monitor_changed',409);
    const usage=exposure(db,p.id);
    if(usage.runs>=options.dailyRuns||usage.accounted+planned>options.dailyBudget)
      return skip('check_budget','当日次数或预估预算已用完',tomorrow(started,db.zone));
    if(!actor&&options.when==='idle'&&router.observed.recent(ch.id,lane.upstream,started-options.minutes*60000,options.stream))
      return skip('recent','近期已有成功调用');
    const slot={tokens:req.input+req.output};
    if(router.health(ch.id).inFlight||!router.acquire(ch,slot))return skip('occupied','线路忙碌、冷却中或已达到限额');
    const job={...route,id:id('measure'),started,options,actor:actor||'system'};
    try{
      db.tx(()=>{
        db.run(`INSERT INTO measurements(id,monitor,version,started,manual,stream,upstream,status,planned,accounted)
          VALUES(?,?,?,?,?,?,?,'running',?,?)`,job.id,p.id,p.version,started,+!!actor,+req.stream,lane.upstream,planned,planned);
        db.run('UPDATE monitors SET due=?,reason=NULL WHERE id=?',dueAt(started,options),p.id);
        db.log(job.actor,'monitor.start',p.id,{measurement:job.id,manual:!!actor,planned});
      });
    }catch(e){
      router.finish(ch.id,'ignore',0,0,{slot,actual:0});
      throw e;
    }
    clearTimeout(this.timer);
    const abort=new AbortController();
    this.active={plan:p,abort};
    const work=this.execute(p,job,slot,abort).finally(()=>{
      this.active=null;
      this.start();
    });
    this.active.work=work;
    return work;
  }

  async execute(p,job,slot,abort){
    const {db,router}=this.ctx;
    let r,applied=false;
    try{
      r=await measure(this.ctx,job,abort);
      const valid=storeMeasurement(db,p,job,r);
      if(!valid)router.observed.forgetCheck(p.model,p.channel);
      else if(job.options.participate&&r.status!=='cancelled'){
        router.observed.addCheck(p,r);
        applied=true;
      }
      return {id:job.id,applied,...r};
    }catch(e){
      this.failed=true;
      throw e;
    }finally{
      // Do not mix active samples into passive traffic or destabilize other
      // models. Only a fresh half-open success can close a channel circuit.
      const recovery=applied&&slot.probe&&r?.status==='ok';
      const limited=applied&&r?.http===429;
      router.finish(p.channel,recovery?'ok':limited?'failed':'ignore',r?.ttft??r?.elapsed??0,
        limited?r.retryAfter:0,{slot,actual:r?.input!=null?r.input+r.output:null});
    }
  }
  start(){
    clearTimeout(this.timer);
    if(this.stopped||this.active||this.failed)return;
    const next=this.ctx.db.get('SELECT min(due) at FROM monitors WHERE enabled=1 AND due IS NOT NULL').at;
    if(next==null)return;
    const delay=Math.min(3600000,Math.max(1000,next-now()));
    this.timer=setTimeout(()=>this.tick().catch(()=>{this.failed=true;}),delay).unref();
  }
  async tick(){
    if(this.stopped||this.active||this.failed)return;
    const db=this.ctx.db;
    const p=db.get('SELECT * FROM monitors WHERE enabled=1 AND due<=? ORDER BY due,id LIMIT 1',now());
    try{
      if(!p)return;
      db.run('DELETE FROM measurements WHERE ended IS NOT NULL AND started<?',now()-30*day);
      return await this.begin(p);
    }catch(e){
      if(!(e instanceof Fault)||this.failed)throw e;
      db.run("UPDATE monitors SET enabled=0,due=NULL,reason='model_changed',version=version+1 WHERE id=? AND version=?",p.id,p.version);
      this.ctx.router.observed.forgetCheck(p.model,p.channel);
    }finally{this.start();}
  }
  async close(){
    this.stopped=true;
    clearTimeout(this.timer);
    this.active?.abort.abort();
    await Promise.allSettled([this.active?.work]);
  }
}
