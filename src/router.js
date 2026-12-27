import { createHash } from 'node:crypto';
import { invoice, counts, totalIn } from './money.js';
import { now } from './lib.js';
import { Observations, assess, thresholds, performanceScore } from './performance.js';
import { constraintReason } from './capabilities.js';
import { adaptivePolicies } from './preferences.js';

const automatic = new Set(adaptivePolicies);
function empty() {
  return { inFlight:0, failures:0, until:0, latency:null, last:0, half:false, window:[], head:0, tokens:0, generation:0, circuit:0 };
}
function expire(s,time) {
  while (s.head<s.window.length && s.window[s.head].at<=time-60000) s.tokens-=s.window[s.head++].tokens;
  if (s.head && (s.head===s.window.length || s.head>512 && s.head>=s.window.length/2)) {
    s.window=s.window.slice(s.head);
    s.head=0;
  }
}
function capacity(channel,h,tokens) {
  const {rpm,tpm}=channel.limits||{};
  return h.state==='cooling'||h.half ? 'cooling' : h.inFlight>=channel.parallel ? 'busy' :
    rpm && h.rpm>=rpm ? 'rpm' : tpm && tokens>tpm-h.tpm ? 'tpm' : '';
}
function weighted(seed,channel,random,preview) {
  if (seed) return (createHash('sha256').update(seed+':'+channel).digest().readUInt32BE()+1)/4294967297;
  return preview ? 0.5 : random();
}

export class Router {
  constructor(random=Math.random,clock=now) {
    this.random=random;this.clock=clock;
    this.stats=new Map();
    this.observed=new Observations(clock);
  }
  state(id) {
    if (!this.stats.has(id)) this.stats.set(id,empty());
    return this.stats.get(id);
  }
  health(id) {
    const s=this.state(id);
    expire(s,this.clock());
    const state=s.until>this.clock()?'cooling':s.until?'probe':s.failures?'degraded':s.last?'healthy':'unknown';
    const {window,tokens,head,generation,circuit,...rest}=s;
    return {...rest,state,rpm:window.length-head,tpm:tokens};
  }
  clear(id) {
    const s=this.state(id);
    this.stats.set(id,{...empty(),inFlight:s.inFlight,generation:s.generation+1});
    this.observed.clear(id);
  }
  // Exponential races provide weighted sampling without replacement. A failed
  // request cannot revisit the same upstream channel on a later attempt.
  plan(model,lanes,{seed='',sample={input:1000,output:300},filter=()=>true,preview=false,stream=true,required=[],snapshot}={}) {
    const tuning=thresholds(model.tuning);
    const policy=model.policy;
    const auto=automatic.has(policy);
    const tokens=totalIn(counts(sample))+(sample.output||0);
    const features=stream && !required.includes('stream') ? [...required,'stream'] : required;
    const rows=lanes.map(lane=>{
      const {target,weight,channel,priority,upstream,cost}=lane;
      const cached=snapshot?.get(channel);
      const h=cached?.h??this.health(channel);
      const obs=cached?.obs??this.observed.window(channel,upstream,tuning.window,{
        model:model.name,modelVersion:model.version,channelVersion:target?.version,minimum:tuning.minSamples,stream
      });
      if(!cached&&snapshot)snapshot.set(channel,{h,obs});
      const {flags,cold}=assess(obs,tuning,stream);
      const reason=!target?.enabled?'disabled':!weight?'zero_weight':!filter(target,lane)?'protocol':
        constraintReason(lane,features,tokens-(sample.output||0),sample.output||0) || capacity(target,h,tokens)||
        (auto && flags.length && tuning.fallback==='strict'?'threshold':'');
      const estimate=cost?invoice(cost,sample).amount:null;
      const latency=h.latency??850;
      const rand=weighted(policy==='sticky'?seed:'',channel,this.random,preview);
      let effective=weight;
      if (policy==='balanced') effective/=(h.inFlight+1)*(1+h.failures)*Math.sqrt(Math.max(50,latency));
      const lottery=effective?-Math.log(Math.max(1e-12,rand))/effective:Infinity;
      const rank=policy==='cost'||policy==='economy'?estimate:
        auto ? performanceScore(policy,obs,tuning,h.inFlight/(target?.parallel||1),sample.output,stream) : 0;
      return {channel,...(lane.dialect?{dialect:lane.dialect}:{}),upstream,priority,weight,reason,latency:h.latency,inFlight:h.inFlight,rpm:h.rpm,tpm:h.tpm,estimate,
        metrics:obs,flags,cold,rank,effective,lottery,breach:auto && flags.length>0};
    });
    const eligible=rows.filter(r=>!r.reason);
    const healthy=eligible.filter(r=>!r.breach);
    const pool=healthy.length?healthy:eligible;
    const priority=Math.max(...pool.map(r=>r.priority));
    const group=pool.filter(r=>r.priority===priority);
    const measured=group.filter(r=>!r.cold);
    const warm=auto && measured.length>0;
    const shortlist=warm?measured:group;
    const best=Math.min(...shortlist.map(r=>r.rank));
    const candidates=shortlist.filter(r=>auto&&!warm || r.rank===best);
    const total=candidates.reduce((sum,r)=>sum+r.effective,0);
    const groupTotal=group.reduce((sum,r)=>sum+r.effective,0);
    const probe=warm && candidates.length<group.length?tuning.explore/100:0;
    const exploring=probe>0 && !preview && this.random()<probe;
    const favor=r=>group.includes(r) && (exploring || candidates.includes(r));
    rows.sort((a,b)=>Number(!!a.reason)-Number(!!b.reason) || Number(!favor(a))-Number(!favor(b)) ||
      Number(a.breach)-Number(b.breach) || b.priority-a.priority ||
      (favor(a) && favor(b) ? 0 : (a.rank??0)-(b.rank??0)) || a.lottery-b.lottery);
    return rows.map(({lottery,effective,...row},i)=>{
      const item=rows[i];
      let share=(group.includes(item)?probe*effective/groupTotal:0)+(candidates.includes(item)?(1-probe)*effective/total:0);
      if (policy==='sticky' && seed) share=+(i===0 && !row.reason);
      return {...row,share,exploring:i===0 && exploring};
    });
  }
  acquire(channel,slot={}) {
    const s=this.state(channel.id);
    if (capacity(channel,this.health(channel.id),slot.tokens||0)) return false;
    s.inFlight++;
    slot.generation=s.generation;
    slot.circuit=s.circuit;
    slot.probe=!!s.until;
    if (slot.probe) s.half=true;
    slot.at=this.clock();
    slot.tokens=slot.tokens||0;
    s.window.push(slot);
    s.tokens+=slot.tokens;
    return true;
  }
  finish(id,kind,ms,retryAfter=0,info={}) {
    const s=this.state(id);
    s.inFlight=Math.max(0,s.inFlight-1);
    const {slot,actual}=info;
    // A late result for a replaced credential must only free the old slot.
    if (slot && slot.generation!==s.generation) return;
    if (slot && Number.isFinite(actual) && slot.at>this.clock()-60000) {
      s.tokens+=actual-slot.tokens;
      slot.tokens=actual;
    }
    this.observed.add(id,info.upstream,{kind,latency:ms,...info});
    // Requests already in flight when a circuit opened cannot close it.
    // Only a newly admitted half-open probe is allowed to restore traffic.
    if (slot && slot.circuit!==s.circuit) {
      if (retryAfter>0) s.until=Math.max(s.until,this.clock()+Math.min(300000,retryAfter));
      return;
    }
    s.half=false;
    if (kind==='cancel'||kind==='ignore') return;
    s.last=this.clock();
    if (kind==='ok') {
      s.failures=0;
      s.until=0;
      s.latency=Math.round(s.latency==null?ms:s.latency*.75+ms*.25);
    } else {
      s.failures++;
      if (s.failures>=3 || retryAfter>0 || s.until) {
        const delay=retryAfter||5000*2**Math.min(6,Math.max(0,s.failures-3));
        s.until=this.clock()+Math.min(300000,Math.max(1000,delay));
        s.circuit++;
      }
    }
  }
}
