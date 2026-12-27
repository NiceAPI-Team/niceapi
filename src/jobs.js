import {check,Fault,id,json,now,parse} from './lib.js';
import {complete} from './ledger.js';
import {usd} from './money.js';
import {upstreamJSON} from './transport.js';
import {arkPath,resultSummary,taskId,videoSpec} from './video.js';

const hour=3600000;
const base='SELECT j.*,r.model,r.key,r.project,r.started,r.channel,r.upstream,r.rate,r.wholesale,r.trail,r.hold,r.reserved,r.charged,r.status billing,r.price FROM video_tasks j JOIN requests r ON r.id=j.request';
const epoch=(db,c)=>db.setting('channel_epoch:'+c)??1;
const allowed=new Set(['queued','running','succeeded','expired','failed','cancelled']);

export function acceptTask(ctx,ticket,req,final){
  const db=ctx.db;
  const handle=id('job'),ts=now();
  const {channel,upstream,wholesale,trail,remoteTask}=final;
  const secret=db.vault.seal(remoteTask,'job:'+handle);
  const changed=db.run("UPDATE requests SET provider=?,channel=?,upstream=?,wholesale=?,trail=?,http=200 WHERE id=? AND status='pending'",
    channel.provider,channel.id,upstream,wholesale?json(wholesale):null,json(trail),ticket.requestId).changes;
  check(changed===1,'请求已结束','already_settled',409);
  db.run('INSERT INTO video_tasks(id,request,phase,epoch,origin,spec,created,updated,next) VALUES(?,?,?,?,?,?,?,?,?)',
    handle,ticket.requestId,'queued',Math.min(channel.version,epoch(db,channel.id)),secret,json(videoSpec(req.body)),ts,ts,ts+ctx.jobs.initial);
  return {status:'pending',charged:0,id:handle};
}
function summary(db,job,withResult=false){
  const state={id:job.id,model:job.model,status:job.phase,created_at:Math.floor(job.created/1000),updated_at:Math.floor(job.updated/1000),
    request_id:job.request,...parse(job.spec),billing:{status:job.billing,currency:'USD',reserved:usd(job.reserved),held:usd(job.hold),charged:usd(job.charged),version:job.price}};
  if(job.detail)state.notice=job.detail;
  if(job.next!=null)state.poll_after_ms=Math.max(500,job.next-now());
  if(withResult&&job.data&&job.expires>now()){
    Object.assign(state,parse(db.vault.open(job.data,'result:'+job.id)));
    state.result_expires_at=Math.floor(job.expires/1000);
  }else if(job.phase==='succeeded'&&withResult)state.notice='result_expired';
  return state;
}

export function jobPage(db,key,handle,params) {
  const actor=[key.id,key.project];
  if(handle){
    const job=db.get(base+' WHERE j.id=? AND r.key=? AND r.project=?',handle,...actor);
    check(job,'任务不存在或未授权','task_not_found',404);
    return summary(db,job,true);
  }
  const size=Number(params.get('page_size')||20),page=Number(params.get('page_num')||1);
  check(Number.isSafeInteger(size)&&size>0&&size<=100&&Number.isSafeInteger(page)&&page>0&&page<=100000,'任务分页范围无效');
  const status=params.get('filter.status');
  check(!status||allowed.has(status)||status==='review','未知任务状态');
  const scope=' WHERE r.key=? AND r.project=?'+(status?' AND j.phase=?':'');
  if(status)actor.push(status);
  const total=db.get('SELECT count(*) n FROM video_tasks j JOIN requests r ON r.id=j.request'+scope,...actor).n;
  const items=db.all(base+scope+' ORDER BY j.created DESC,j.id DESC LIMIT ? OFFSET ?',...actor,size,(page-1)*size);
  return {total,items:items.map(j=>summary(db,j))};
}

function settle(db,job,{phase,detail,content}){
  const ts=now();
  const success=phase==='succeeded';
  const outcome=success?'ok':phase==='cancelled'?'cancelled':'failed';
  const result=content?db.vault.seal(json(content),'result:'+job.id):null;
  const changed=db.run('UPDATE video_tasks SET next=NULL,phase=?,updated=?,data=?,detail=?,expires=?,origin=? WHERE id=? AND next IS NOT NULL',
    phase,ts,result,detail||null,result?ts+24*hour:null,'',job.id).changes;
  if(!changed)return;
  const usage=success&&content?.usage?.completion_tokens;
  const spec=JSON.parse(job.spec);
  const ticket={requestId:job.request,ts:job.started,amount:job.reserved,rate:parse(job.rate)};
  const trail=parse(job.trail);
  if(trail.length)Object.assign(trail.at(-1),{job:job.id,phase,jobElapsed:ts-job.created,spec});
  complete(db,ticket,{
    channel:{provider:'openai',id:job.channel},upstream:job.upstream,
    wholesale:job.wholesale&&detail!=='task_spec_changed'?parse(job.wholesale):null,trail,status:outcome,
    code:success?200:phase==='cancelled'?499:502,error:detail||(!success?'task_'+phase:undefined),
    usage:Number.isSafeInteger(usage)&&usage<=100000000?{output:usage}:undefined,
    forceReview:phase==='review'||detail==='task_spec_changed'
  });
}
function decide(job,data){
  check(taskId(data)===job.remote&&allowed.has(data.status),'上游任务状态无效','invalid_task',502);
  const phase=data.status;
  if(['queued','running'].includes(phase))return {phase,wait:true};
  if(phase!=='succeeded')return {phase};
  const content=resultSummary(data);
  check(content.content.video_url,'任务缺少结果地址','invalid_task',502);
  const spec=parse(job.spec);
  const mismatch=Object.entries(spec).some(([k,v])=>content[k]!=null&&content[k]!==v);
  return {phase,content,detail:mismatch?'task_spec_changed':null};
}

// Follow accepted jobs without replaying their original prompts. Status calls
// use the account epoch and exact upstream ID from the accepted POST. They
// never affect key billing, the circuit breaker or inference timing samples.
export class JobWorker {
  constructor(ctx,opts={}) {
    this.ctx=ctx;
    this.initial=opts.jobDelay??3000;
    this.enabled=opts.jobWorker!==false;
    this.active=new Map();
    this.stopped=false;
    this.cleanup=0;
    this.control=new AbortController();
  }
  schedule(){
    if(!this.enabled||this.stopped)return;
    clearTimeout(this.timer);
    const {db}=this.ctx;
    const next=db.get('SELECT min(next) ts FROM video_tasks WHERE next IS NOT NULL').ts;
    const cleanup=db.get('SELECT min(expires) ts FROM video_tasks WHERE expires IS NOT NULL').ts;
    if(next==null&&cleanup==null)return;
    const ms=Math.min(next??Infinity,cleanup==null?Infinity:Math.max(cleanup,this.cleanup))-now();
    const delay=Math.min(60*60000,Math.max(this.active.size?600:20,ms));
    this.timer=setTimeout(()=>this.tick().catch(()=>this.recover()),delay);
    this.timer.unref();
  }
  recover(){
    if(this.stopped)return;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.tick().catch(()=>this.recover()),5000);this.timer.unref();
    console.error('[NiceAPI] Could not persist task status. Polling again.');
  }
  async tick(){
    if(this.stopped)return;
    const db=this.ctx.db;
    const ts=now();
    if(this.cleanup<=ts){
      db.run('UPDATE video_tasks SET data=NULL,expires=NULL WHERE expires<=?',ts);
      this.cleanup=ts+60000;
    }
    const ready=db.all('SELECT id FROM video_tasks WHERE next IS NOT NULL AND next<=? ORDER BY next LIMIT 12',ts);
    const work=[];
    for(const row of ready){
      if(this.active.size>=4)break;
      if(!this.active.has(row.id))work.push(this.poll(row.id));
    }
    await Promise.all(work);
    this.schedule();
  }
  poll(id){
    if(this.stopped)return;
    if(this.active.has(id))return this.active.get(id);
    const work=this.fetch(id).finally(()=>this.active.delete(id));
    this.active.set(id,work);
    return work;
  }
  async fetch(id){
    const ctx=this.ctx,db=ctx.db;
    const job=db.get(base+' WHERE j.id=? AND j.next IS NOT NULL',id);
    if(!job)return;
    const ch=db.get('SELECT * FROM channels WHERE id=?',job.channel);
    const valid=()=>ch&&!ch.archived&&ch.enabled&&ch.secret&&epoch(db,ch.id)===job.epoch;
    if(!valid()||now()-job.created>50*hour)return db.write(()=>settle(db,job,{phase:'review',detail:valid()?'task_timeout':'task_account_changed'}));
    let outcome;
    try {
      job.remote=db.vault.open(job.origin,'job:'+id);
      const signal=AbortSignal.any([this.control.signal,AbortSignal.timeout(Math.min(15000,ch.timeout*1000))]);
      const res=await ctx.client.send(ch,db.vault.open(ch.secret,ch.id),arkPath+'/'+encodeURIComponent(job.remote),null,signal);
      if(res.statusCode!==200){res.destroy();throw new Fault(502,'task_poll_'+res.statusCode,'任务状态不可用');}
      outcome=decide(job,await upstreamJSON(res));
    }catch(err){
      if(this.stopped)return;
      const failure=err instanceof Fault?err.code:'task_unavailable';
      outcome=job.failures>=9?{phase:'review',detail:'task_poll_unresolved'}:{wait:true,phase:job.phase,detail:failure};
    }
    if(this.stopped)return;
    return db.write(()=>{
      if(!outcome.wait)return settle(db,job,outcome);
      const failures=outcome.detail?job.failures+1:0;
      const delay=failures?Math.min(600000,4000*2**failures):Math.min(30000,Math.max(this.initial,Math.floor((now()-job.created)/6)));
      const phase=job.phase==='running'?'running':outcome.phase;
      db.run('UPDATE video_tasks SET phase=?,updated=?,next=?,failures=?,detail=? WHERE id=? AND next IS NOT NULL',
        phase,now(),now()+delay,failures,outcome.detail||null,id);
    });
  }
  async close(){
    this.stopped=true;clearTimeout(this.timer);this.control.abort();
    await Promise.allSettled([...this.active.values()]);
  }
}
