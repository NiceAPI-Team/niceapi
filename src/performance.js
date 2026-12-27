import { integer, record, choice, now, flag } from './lib.js';

// One observation per completed attempt. The first real content token anchors
// generation speed, excluding queueing and final usage/transport overhead.
export function speed(state) {
  const tokens = state.finalUsage ? state.usage?.output : null;
  const span = state.lastOutput - state.ttft;
  if (!(tokens>1 && span>=20 && state.fragments>=2)) return null;
  return Math.round(Math.min(100000,(tokens-1)*1000/span)*100)/100;
}
export function thresholds(raw={}) {
  const v=record(raw);
  return {
    maxLatency:integer(v.maxLatency??1800,'首字时间目标',25,600000),
    minSpeed:integer(v.minSpeed??20,'生成速度目标',0,100000),
    maxError:integer(v.maxError??15,'错误率目标',0,100),
    minSamples:integer(v.minSamples??3,'最小样本数',1,40),
    window:integer(v.window??900,'观测窗口',60,86400),
    explore:integer(v.explore??3,'探索比例',0,25),
    allowCount:flag(v.allowCount,false),
    allowPreference:flag(v.allowPreference,false),
    continuationHours:integer(v.continuationHours??0,'会话续接时长',0,720),
    firstContentMs:v.firstContentMs===0||v.firstContentMs==null?0:integer(v.firstContentMs,'首字等待上限',100,120000),
    vectorSize:integer(v.vectorSize??0,'固定向量维度',0,65536),
    fallback:choice(v.fallback??'best',['best','strict'],'无达标线路时')
  };
}
function percentile(sorted,p) {
  return sorted.length ? sorted[Math.max(0,Math.ceil(sorted.length*p)-1)] : null;
}
const numbers=a=>a.filter(Number.isFinite).sort((x,y)=>x-y);
const capped=40;
export class Observations {
  constructor(clock=now) { this.clock=clock; this.byChannel=new Map();this.checks=new Map(); }
  clear(id) {
    this.byChannel.delete(id);
    this.checks.delete(id);
  }
  forgetCheck(model,channel){this.checks.get(channel)?.delete(model);}
  addCheck(plan,result){
    if(!['failed','ok'].includes(result.status))return;
    if(!this.checks.has(plan.channel))this.checks.set(plan.channel,new Map());
    const checks=this.checks.get(plan.channel);
    let lane=checks.get(plan.model);
    if(!lane||lane.version!==plan.version){
      lane={version:plan.version,channelVersion:plan.channelVersion,modelVersion:plan.modelVersion,rows:[]};
      checks.set(plan.model,lane);
    }
    lane.rows.push({at:result.ended,stream:!!result.stream,ok:result.status==='ok',
      latency:result.ttft,tps:result.tps,elapsed:result.elapsed});
    if(lane.rows.length>capped)lane.rows.shift();
  }
  recent(id,upstream,since,stream){
    return !!this.byChannel.get(id)?.get(upstream)?.some(x=>x.ok&&x.stream===stream&&x.at>=since);
  }
  add(id,upstream,obs) {
    if (!['ok','failed'].includes(obs.kind) || !upstream) return;
    if (!this.byChannel.has(id)) this.byChannel.set(id,new Map());
    const map=this.byChannel.get(id);
    const key=upstream;
    if (!map.has(key)) {
      if (map.size>=512) map.delete(map.keys().next().value);
      map.set(key,[]);
    }
    const samples=map.get(key);
    samples.push({at:obs.at??this.clock(),ok:obs.kind==='ok',stream:!!obs.stream,latency:obs.latency,tps:obs.tps,elapsed:obs.elapsed});
    if (samples.length>capped) samples.shift();
  }
  window(id,upstream,seconds=900,route){
    const samples=this.byChannel.get(id)?.get(upstream)||[];
    const since=this.clock()-seconds*1000;
    const rows=samples.filter(x=>x.at>=since);
    let synthetic=0;
    const lane=route&&this.checks.get(id)?.get(route.model);
    if(lane&&lane.channelVersion===route.channelVersion&&lane.modelVersion===route.modelVersion){
      // Fill only the missing sample slots of this output mode. Once the
      // real sample minimum is met, synthetic observations have zero weight.
      const needed=route.minimum-rows.filter(x=>x.stream===route.stream).length;
      if(needed>0&&rows.length<capped){
        const extra=lane.rows.filter(x=>x.at>=since&&x.stream===route.stream).slice(-Math.min(needed,capped-rows.length));
        rows.push(...extra);synthetic=extra.length;
      }
    }
    const success=rows.filter(x=>x.ok);
    const latency=numbers(success.filter(x=>x.stream).map(x=>x.latency));
    const speed=numbers(success.filter(x=>x.stream).map(x=>x.tps));
    const response=numbers(success.filter(x=>!x.stream).map(x=>x.elapsed));
    return {
      count:rows.length,...(synthetic?{synthetic}:{}), errors:rows.length-success.length,
      errorRate:rows.length ? Math.round((1-success.length/rows.length)*1000)/10 : null,
      streams:latency.length, speeds:speed.length, responses:response.length,
      ttft:percentile(latency,.5), p90:percentile(latency,.9), tps:percentile(speed,.5), p10:percentile(speed,.1),
      response:percentile(response,.5), last:rows.length?Math.max(...rows.map(x=>x.at)):null
    };
  }
  restore(db) {
    const epochs=new Map(db.all("SELECT key,value FROM config WHERE key GLOB 'channel_epoch:*'").map(r=>[r.key.slice(14),Number(r.value)]));
    const rows=db.all("SELECT ended,stream,trail FROM requests WHERE ended>? AND trail!='[]' ORDER BY started DESC LIMIT 5000",this.clock()-86400000);
    for (const row of rows.reverse()) for (const a of JSON.parse(row.trail)) {
      if (!a.sample || (a.version??1)<(epochs.get(a.id)??1)) continue;
      this.add(a.id,a.upstream,{kind:a.sample,at:row.ended,stream:row.stream,latency:a.ttft,tps:a.tps,elapsed:a.elapsed});
    }
  }
}

export function assess(obs,tune,stream=true) {
  const flags=[];
  if (obs.count>=tune.minSamples && obs.errorRate>tune.maxError) flags.push('error_rate');
  if (stream && obs.streams>=tune.minSamples && obs.p90>tune.maxLatency) flags.push('slow_first');
  if (stream && obs.speeds>=tune.minSamples && obs.p10<tune.minSpeed) flags.push('low_speed');
  const cold=obs.count<tune.minSamples || (stream?obs.streams:obs.responses)<tune.minSamples;
  return {flags,cold};
}
// Estimate time to finish a typical answer. Avoid treating a missing measure
// as a zero-cost win. Limit the influence of extreme requested output caps.
export function performanceScore(policy,obs,tune,load,tokens,stream) {
  const latency=(stream?obs.ttft:obs.response)??tune.maxLatency;
  const throughput=obs.tps??Math.max(tune.minSpeed,20);
  const volume=Math.min(2048,Math.max(16,tokens||300));
  const pressure=1+load*1.5;
  const loss=1+(obs.errorRate??0)/25;
  const base=policy==='latency'||!stream ? latency :
    policy==='throughput' ? 100000/Math.max(0.1,throughput) : latency+volume*1000/Math.max(0.1,throughput);
  return Math.round(base*pressure*loss);
}
