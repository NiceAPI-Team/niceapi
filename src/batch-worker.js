import {check,Fault,id,now,json,parse} from './lib.js';
import {authoriseDigest} from './ledger.js';
import {getModel} from './catalog.js';
import {endpoints} from './protocol.js';
import {relay} from './relay.js';
import {usd} from './money.js';
import {allowBatch,openLine,finalize,settleLine,errorLine,recoverBatches,purge,resultLimit} from './batch-store.js';

const read=(db,bid)=>db.get('SELECT * FROM batches WHERE id=?',bid);
const waitFor=new Set(['rate_limit','concurrency_limit','project_rate_limit','project_concurrency','no_route','price_calendar_failed']);
const stopFor=new Set(['price_changed','configuration_changed','invalid_api_key','batch_disabled','batch_key_retired','project_expired','source_denied','batch_storage_full','model_not_found']);
function guardTime(db,b){
  if(!b||b.ended||b.running)return false;
  if(b.status==='cancelling'){finalize(db,b,'cancelled');return false;}
  if(b.expires<=now()){finalize(db,b,'expired');return false;}
  return true;
}
function access(ctx,b){
  const {db,calendar}=ctx;
  const {digest,peer}=parse(db.vault.open(b.grant,'grant:'+b.id));
  const key=authoriseDigest(db,digest,peer);
  allowBatch(key);
  check(key.id===b.owner&&key.project===b.project,'批次持有人发生变化','invalid_api_key',401);
  check(!calendar.failed&&!(calendar.next!=null&&calendar.next<=now()),'等待调价计划生效','price_calendar_failed',503);
  const cfg=getModel(db,b.model);
  check(cfg?.enabled,'批次模型已停用','model_not_found',404);
  check(cfg.priceId===b.price,'价表已更新','price_changed',409);
  check(cfg.version===b.version,'模型配置已更新','configuration_changed',409);
  return key;
}
function pending(db,b){
  // Leave the final successful line intact even if it crossed the watermark.
  const used=db.get('SELECT coalesce(sum(bytes),0) n FROM batch_files WHERE id IN (?,?)',b.output,b.errors).n;
  check(used<resultLimit,'批次结果已达软上限','batch_storage_full',413);
  check(db.get('SELECT coalesce(sum(bytes),0) n FROM batch_files').n<256*1024*1024,'设备空间已达上限','batch_storage_full',503);
}
function execution(ctx,b,row){
  const {db}=ctx;
  const seq=b.completed+b.failed;
  let rid;
  return {
    identity(retry=false){
      const live=read(db,b.id);
      check(live?.status==='in_progress'&&live.completed+live.failed===seq&&
        (retry?live.running===rid:!live.running)&&live.expires>now(),
        '批次已取消或任务已过期','batch_changed',409);
      if(!retry)pending(db,live);
      return access(ctx,live);
    },
    start(ticket){
      check(b.allocated+ticket.amount<=b.reserve,'批次预留累计超过预览上限','batch_limit_exceeded',402);
      rid=ticket.requestId;
      const sent=parse(b.sent);
      sent.push(seq);
      check(db.run("UPDATE batches SET running=?,allocated=allocated+?,started=coalesce(started,?),sent=?,wait=NULL WHERE id=? AND running IS NULL AND status='in_progress'",
        rid,ticket.amount,ticket.ts,json(sent),b.id).changes===1,'批次状态已变更','batch_changed',409);
    },
    finish(ticket,receipt,final,body,error){
      const live=read(db,b.id);
      check(live?.running===ticket.requestId,'任务状态已变更','batch_changed',409);
      const ok=final.status==='ok';
      const line=ok?{id:id('batch_req'),custom_id:row.custom_id,response:{status_code:200,request_id:rid,body},error:null,
        niceapi:{batch_id:b.id,admitted:true,billing:receipt.status,charged_usd:usd(receipt.charged)}}:
        errorLine(b,row.custom_id,error.code,error.status,rid,receipt);
      settleLine(db,live,line,ok);
    }
  };
}
// No artificial HTTP connection or internal bearer token. Foreground and
// queued work share the same routing, budget, retry and settlement logic.
export async function runItem(ctx,bid){
  const {db}=ctx;
  const b=read(db,bid);
  if(!b||b.running||b.ended)return;
  if(b.status==='cancelling'||b.expires<=now())return db.tx(()=>guardTime(db,b));
  if(ctx.calendar.next!=null&&ctx.calendar.next<=now())ctx.calendar.ensure();
  const seq=b.completed+b.failed;
  const row=openLine(db,b.source,seq);
  const request={headers:{'x-niceapi-price-version':String(b.price)}};
  const job=execution(ctx,b,row);
  try{
    await relay(ctx,request,null,{endpoint:endpoints.get(row.url),body:row.body},null,job);
  }catch(e){
    // A request ID can only be assigned together with an admission. Never
    // retry an admitted request, even if its response was lost in a restart.
    await db.write(()=>{
      const live=read(db,bid);
      if(!live||live.ended||live.completed+live.failed!==seq)return;
      if(live.running)throw e;
      if(!guardTime(db,live))return;
      if(!(e instanceof Fault))throw e;
      if(waitFor.has(e.code)){
        const delay=e.code.includes('rate_limit')?5000:e.code.includes('concurrency')?500:2000;
        db.run('UPDATE batches SET wait=?,due=? WHERE id=?',e.code,Math.min(now()+delay,live.expires),bid);
        return;
      }
      settleLine(db,live,errorLine(live,row.custom_id,e.code,e.status),false);
      const updated=read(db,bid);
      if(!updated.ended&&stopFor.has(e.code))finalize(db,updated,'failed');
    });
  }
}

export class BatchQueue {
  constructor(ctx,opts={}){
    this.ctx=ctx;
    this.closed=false;
    this.tasks=new Map();
    this.failed=false;
    this.nextPurge=0;
    this.manual=opts.batchAuto===false;
  }
  start(){
    this.ctx.db.tx(()=>recoverBatches(this.ctx.db));
    this.schedule();
  }
  schedule(delay=10){
    clearTimeout(this.timer);
    if(this.closed||this.manual)return;
    this.timer=setTimeout(()=>this.tick(),delay);
    this.timer.unref();
  }
  fault(bid){
    this.failed=true;
    try{
      const {db}=this.ctx;
      db.tx(()=>{
        const b=read(db,bid);
        if(!b||b.ended)return;
        if(b.running){
          db.run("UPDATE requests SET status='review',ended=?,elapsed=?-started,error='batch_interrupted' WHERE id=? AND status='pending'",now(),now(),b.running);
          db.run('UPDATE batches SET running=NULL WHERE id=?',bid);
        }
        finalize(db,read(db,bid),'failed');
        db.log('system','batch.interrupted',bid,{admitted:!!b.running});
      });
    }catch{ /* Retain the admission for normal restart recovery. */ }
  }
  tick(){
    if(this.closed)return;
    const {db}=this.ctx;
    try{
      const t=now();
      if(t>=this.nextPurge){
        db.tx(()=>purge(db,t));
        this.nextPurge=t+60000;
      }
      // One line per batch, two globally. Due time rotates the queue so one
      // large input cannot occupy every worker. Sync traffic retains priority.
      const ready=db.all('SELECT id,due FROM batches WHERE ended IS NULL AND running IS NULL ORDER BY due,created');
      let delay=60000;
      for(const row of ready){
        if(this.tasks.size>=2)break;
        if(this.tasks.has(row.id))continue;
        if(row.due>t){delay=Math.min(delay,row.due-t);break;}
        const task=runItem(this.ctx,row.id)
          .catch(()=>this.fault(row.id))
          .finally(()=>{this.tasks.delete(row.id);this.schedule();});
        this.tasks.set(row.id,task);
      }
      this.schedule(Math.max(10,delay));
    }catch{
      this.failed=true;
      this.schedule(10000);
    }
  }
  async close(){
    this.closed=true;
    clearTimeout(this.timer);
    await Promise.allSettled(this.tasks.values());
  }
}
