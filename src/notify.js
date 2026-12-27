import http from 'node:http';
import https from 'node:https';
import {createHmac} from 'node:crypto';
import {baseURL,target} from './transport.js';
import {check,sha,str,json,now} from './lib.js';

// Configuration comes from the deployment only. Deliveries have a dedicated
// HTTPS policy, independent of private inference origins and HTTP cookies.
export function destination(opts) {
  if(!opts.alertURL&&!opts.alertSecret)return null;
  check(!opts.demo,'演示模式不支持对外发送通知');
  const raw=str(opts.alertURL,'NICEAPI_ALERT_URL',500);
  baseURL(raw);
  const url=new URL(raw);
  check(url.protocol==='https:','告警地址必须使用 HTTPS');
  const secret=str(opts.alertSecret,'NICEAPI_ALERT_SECRET',512,32);
  return {url,secret,scope:sha(url.href)};
}
export function payload(event,topic){
  // Event IDs are stable across retries. No title, account, URL, provider
  // data, amounts, prompt, actor, internal note or submitted key is included.
  return json({id:event.id,type:'incident.'+event.event,created_ms:event.at,
    incident:{id:topic.id,category:topic.code,severity:topic.level,opened_ms:topic.opened}});
}
export async function deliver(dest,event,body,signal,origins=new Set()){
  const {url,secret}=dest;
  const pinned=await target(url,origins,signal);
  const ts=Math.floor(now()/1000);
  const signature=createHmac('sha256',secret).update(ts+'.'+body).digest('hex');
  const headers={'content-type':'application/json','content-length':Buffer.byteLength(body),
    'user-agent':'NiceAPI-Notifications/1','x-niceapi-event':event,'x-niceapi-signature':'t='+ts+',v1='+signature};
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const client=url.protocol==='https:'?https:http;
    const req=client.request(url,{agent:false,method:'POST',headers,signal,
      family:pinned.family,autoSelectFamily:false,lookup:(_name,_opts,cb)=>cb(null,pinned.address,pinned.family)},res=>{
      const code=res.statusCode;
      res.destroy();
      resolve(code);
    });
    req.once('error',reject);
    req.end(body);
  });
}
const delays=[30000,120000,600000,3600000];
export class DeliveryQueue{
  constructor(db,dest,send=deliver){
    this.db=db;
    this.dest=dest;
    this.send=send;
    this.controller=new AbortController();
    this.lastError=null;
  }
  start(){
    // Never re-target previously enqueued events after an operator changes
    // destination, including a database restored to another deployment.
    this.db.run("UPDATE incident_events SET delivery='skipped',due=NULL WHERE delivery='waiting' AND endpoint IS NOT ?",this.dest?.scope??null);
    this.schedule();
  }
  schedule(){
    if(!this.dest||this.running||this.controller.signal.aborted)return;
    clearTimeout(this.timer);
    const row=this.db.get("SELECT min(due) due FROM incident_events e WHERE delivery='waiting' AND endpoint=? AND NOT EXISTS "+
      "(SELECT 1 FROM incident_events o WHERE o.incident=e.incident AND o.seq<e.seq AND o.delivery='waiting')",this.dest.scope);
    if(row.due==null)return;
    this.timer=setTimeout(()=>{this.flush().catch(()=>{this.lastError=now();});},Math.max(300,Math.min(3600000,row.due-now())));
    this.timer.unref();
  }
  flush(){
    if(!this.dest||this.controller.signal.aborted)return Promise.resolve();
    if(!this.running){
      clearTimeout(this.timer);
      this.running=this.sendNext().finally(()=>{this.running=null;if(!this.controller.signal.aborted)this.schedule();});
    }
    return this.running;
  }
  async sendNext(){
    const db=this.db;
    // Preserve causal order within each incident, including retries.
    const event=db.get("SELECT e.* FROM incident_events e WHERE e.delivery='waiting' AND e.endpoint=? AND e.due<=? AND NOT EXISTS "+
      "(SELECT 1 FROM incident_events older WHERE older.incident=e.incident AND older.seq<e.seq AND older.delivery='waiting') ORDER BY e.due,e.seq LIMIT 1",this.dest.scope,now());
    if(!event)return;
    const topic=db.get('SELECT * FROM incidents WHERE id=?',event.incident);
    const signal=AbortSignal.any([this.controller.signal,AbortSignal.timeout(5000)]);
    let code=null;
    try{code=await this.send(this.dest,event.id,payload(event,topic),signal);}
    catch{if(this.controller.signal.aborted)return;}
    const ok=Number.isInteger(code)&&code>=200&&code<300;
    const transient=code==null||code===429||code===408||code>=500;
    const next=!ok&&transient?delays[event.attempts]:null;
    const delivery=ok?'done':next?'waiting':'failed';
    db.run("UPDATE incident_events SET delivery=?,code=?,attempts=attempts+1,due=? WHERE seq=? AND delivery='waiting'",
      delivery,code,next?now()+next:null,event.seq);
  }
  async close(){
    this.controller.abort();clearTimeout(this.timer);
    if(this.running)await this.running.catch(()=>{});
  }
}
