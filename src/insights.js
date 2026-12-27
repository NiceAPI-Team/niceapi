import {check,choice,integer,dateKey,dateStart,day} from './lib.js';
import {windowFor,filters,gross,writes,csvCell} from './reports.js';
import {usd} from './money.js';

// Match civil days across DST and compare an unfinished day to the same
// elapsed time on the prior date, not to a full day. "24h" is a rolling window.
const midnight=s=>Date.parse(s+'T00:00:00Z');
const dateAt=(stamp,zone)=>dateStart(new Date(stamp).toISOString().slice(0,10),zone);
export function priorPeriod(range,zone,from,to){
  if(!from || range==='all') return null;
  if(range==='24h')return [from-day,from];
  const first=midnight(dateKey(from,zone)),last=midnight(dateKey(to-1,zone));
  const span=last-first+day;
  const end=dateAt(last,zone);
  const through=to===dateAt(last+day,zone)?from:Math.min(from,dateAt(first-day,zone)+to-end);
  return [dateAt(first-span,zone),through];
}

function totals(admin) {
  return {requests:0,success:0,failed:0,cancelled:0,pending:0,review:0,streams:0,
    input:0,cached:0,writes:0,write1h:0,output:0,usageSamples:0,cacheHits:0,
    charged:0,held:0,gross:0,refunded:0,credits:0,uncovered:0,
    elapsed:0,responses:0,ttft:0,firsts:0,tps:0,speeds:0,
    ...(admin?{cost:0,costSamples:0,knownNet:0,rescued:0,switched:0}:{})};
}
const counted=['input','cached','writes','write1h','output','charged','gross','uncovered'];
function add(v,r){
  v.requests++;
  if(r.outcome==='ok'){
    v.success++;
    if(r.elapsed!=null){v.elapsed+=r.elapsed;v.responses++;}
    if(r.ttft!=null){v.ttft+=r.ttft;v.firsts++;}
    if(r.tps!=null){v.tps+=r.tps;v.speeds++;}
  }
  else if(r.outcome==='failed'||r.outcome==='partial')v.failed++;
  else if(r.outcome==='cancelled')v.cancelled++;
  if(r.status==='pending')v.pending++;
  if(r.status==='review')v.review++;
  if(r.hasUsage)v.usageSamples++;
  if(r.cached>0)v.cacheHits++;
  if(r.stream)v.streams++;
  v.held+=r.hold;
  v.credits+=r.credits;
  if(r.cost!=null){v.cost+=r.cost;v.costSamples++;v.knownNet+=r.charged;}
  if(r.attempts>1){v.switched++;if(r.outcome==='ok')v.rescued++;}
  for(const key of counted)v[key]+=r[key];
}
const ratio=(n,d)=>d?n/d:null;
function finish(v){
  for(const n of [v.gross,v.held,v.uncovered,v.cost??0])check(Number.isSafeInteger(n),'累计金额过大，请缩短统计区间','summary_overflow');
  return {...v,tokens:v.input+v.output,refunded:v.gross-v.charged,
    elapsed:ratio(v.elapsed,v.responses),ttft:ratio(v.ttft,v.firsts),tps:ratio(v.tps,v.speeds),
    cacheRatio:ratio(v.cached,v.input),successRate:ratio(v.success,v.success+v.failed),
    ...(v.costSamples!=null?{margin:v.costSamples?v.knownNet-v.cost:null}:{})};
}
// Sparse histograms give exact nearest-rank quantiles without storing rows.
function distribution(){
  const hist=new Map();
  let n=0;
  return {
    add(x){if(x!=null){hist.set(x,(hist.get(x)||0)+1);n++;}},
    read(){
      const levels=[10,50,90,95,99];
      const stats={n,p10:null,p50:null,p90:null,p95:null,p99:null};
      let count=0;
      for(const x of [...hist.keys()].sort((a,b)=>a-b)){
        count+=hist.get(x);
        while(levels.length&&count*100>=levels[0]*n)stats['p'+levels.shift()]=x;
      }
      return stats;
    }
  };
}
const quantiles=()=>({ttft:distribution(),elapsed:distribution(),tps:distribution()});
const unpack=h=>Object.fromEntries(Object.entries(h).map(([name,d])=>[name,d.read()]));
function groupBy(name,admin){
  const choices={model:'r.model',key:"k.name||' · '||k.prefix",endpoint:'r.endpoint'};
  if(admin)Object.assign(choices,{project:'p.name',channel:'c.name'});
  return choices[choice(name,Object.keys(choices),'分组字段')];
}
function rows(db,user,q,window,group,admin){
  const label=groupBy(group,admin);
  const {sql,args}=filters(db,q,user,{window});
  const select=`SELECT r.started,r.charged,r.hold,r.status,r.outcome,r.stream,r.input,r.cached,r.output,
    r.error,r.ttft,r.elapsed,r.usage IS NOT NULL hasUsage,${writes},${gross} AS gross,
    coalesce(json_array_length(r.receipt,'$.credits'),0) credits,coalesce(r.receipt->>'uncovered',0) uncovered,
    CASE WHEN r.stream=1 THEN r.trail->>'$[#-1].tps' END tps,r.${group} AS bucket,${label} AS label
    ${admin?',r.cost,json_array_length(r.trail) attempts':''}${sql}`;
  return db.stmt(select).iterate(...args);
}
function posting(db,user,q,window){
  const {sql,args}=filters(db,q,user,{window,posted:true});
  return db.get('SELECT count(*) n,count(distinct f.request) requests,coalesce(sum(f.amount),0) amount'+sql,...args);
}

// Roll local weekday/hour cells up by quarter hour. IANA civil offsets for
// modern requests include half- and quarter-hour boundaries and DST folds.
function traffic(zone) {
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone:zone,weekday:'short',hourCycle:'h23',hour:'2-digit'});
  const cells=Array(168).fill(0),slots=new Map();
  return {
    add(t){const slot=Math.floor(t/900000);slots.set(slot,(slots.get(slot)||0)+1);},
    read(){
      for(const [slot,n] of slots){
        const parts=Object.fromEntries(fmt.formatToParts(slot*900000).map(p=>[p.type,p.value]));
        const weekday=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].indexOf(parts.weekday);
        cells[24*weekday+Number(parts.hour)]+=n;
      }
      return cells;
    }
  };
}
function populate(db,q,user,group,window,includeTraffic=true){
  const admin=user.role==='admin';
  const [from,to]=window;
  let first=from;
  if(!first){
    const {sql,args}=filters(db,q,user,{window});
    first=db.get('SELECT min(r.started) t'+sql,...args).t??to;
  }
  const size=Math.ceil((to-first)/24)||1;
  const activity=includeTraffic?traffic(db.zone):null;
  const points=Array.from({length:24},()=>totals(admin));
  const groups=new Map(),errors=new Map(),current=totals(admin),distribution=quantiles();
  let errorCount=0;
  for(const r of rows(db,user,q,window,group,admin)){
    if(!groups.has(r.bucket))groups.set(r.bucket,{id:r.bucket,name:r.label||'未选中渠道',...totals(admin)});
    add(current,r);
    activity?.add(r.started);
    add(groups.get(r.bucket),r);
    add(points[Math.floor((r.started-first)/size)],r);
    if(r.outcome==='ok') {
      distribution.elapsed.add(r.elapsed);distribution.ttft.add(r.ttft);distribution.tps.add(r.tps);
    }
    if(r.error){
      errorCount++;
      const e=errors.get(r.error)??{code:r.error,n:0,held:0,charged:0,last:r.started};
      e.n++;e.held+=r.hold;e.charged+=r.charged;e.last=Math.max(e.last,r.started);
      errors.set(r.error,e);
    }
  }
  return {from:first,to,bucket:size,traffic:activity?.read(),summary:finish(current),quality:unpack(distribution),
    posted:posting(db,user,q,window),points:points.map(finish),
    errorCount,errors:[...errors.values()].sort((a,b)=>b.n-a.n||b.last-a.last).slice(0,12),
    groups:new Map([...groups].map(([k,v])=>[k,finish(v)]))};
}
function forComparison(data){
  const {summary,quality,from,to,posted,bucket,points}=data;
  return {summary,quality,from,to,posted,bucket,points};
}
export function insights(db,q,user){
  const group=q.get('group')||'model';
  const sort=choice(q.get('sort')||'charged',['charged','growth','requests','tokens','cached','refunded','failed','ttft'],'排序');
  const window=windowFor(q,db.zone),prior=priorPeriod(q.get('range'),db.zone,...window);
  const result=populate(db,q,user,group,window);
  const past=prior?populate(db,q,user,group,prior,false):null;
  // Include vanished groups when comparing so a drop to zero isn't hidden.
  const all=new Set([...result.groups.keys(),...(past?.groups.keys()??[])]);
  const groups=[];
  for(const id of all){
    const old=past?.groups.get(id);
    const current=result.groups.get(id)??{id,name:old.name,...finish(totals(user.role==='admin'))};
    groups.push({...current,previous:past?(old?.charged??0):null,growth:past?current.charged-(old?.charged??0):null});
  }
  groups.sort((a,b)=>(b[sort]??-Infinity)-(a[sort]??-Infinity)||b.requests-a.requests||a.name.localeCompare(b.name));
  const page=integer(Number(q.get('page')||1),'页数',1,1000000),size=12;
  return {...result,zone:db.zone,previous:past?forComparison(past):null,group,sort,
    groups:groups.slice((page-1)*size,page*size),page,size,count:groups.length};
}

const refundFields='f.id,f.at,f.amount,f.request,r.started,r.project,p.name projectName,r.key,k.name keyName,r.model,r.endpoint';
export function creditReport(db,q,user,exportRows=false){
  const posted=choice(q.get('basis')||'posted',['posted','original'],'日期依据')==='posted';
  const {sql:source,args,from,to}=filters(db,q,user,{posted,joinRefunds:true});
  const admin=user.role==='admin';
  const size=exportRows?10001:15;
  const page=exportRows?1:integer(Number(q.get('page')||1),'页数',1,1000000);
  const rows=db.all(`SELECT ${refundFields}${admin?',r.channel,c.name channelName':''}
    ${source} ORDER BY f.at DESC,f.id DESC LIMIT ? OFFSET ?`,...args,size,(page-1)*size);
  if(exportRows){
    check(rows.length<=10000,'一次最多导出一万条退款，请缩小范围');
    return rows;
  }
  const totals=db.get('SELECT count(*) n,count(distinct f.request) requests,coalesce(sum(f.amount),0) amount'+source,...args);
  return {rows,...totals,from,to,page,size};
}
export function creditCSV(rows,admin){
  const fields=['id','refundUTC','request','requestUTC','projectName','keyName','model','endpoint','refundedUSD'];
  if(admin)fields.push('channelName');
  const lines=rows.map(r=>{
    const row={...r,refundUTC:new Date(r.at).toISOString(),requestUTC:new Date(r.started).toISOString(),refundedUSD:usd(r.amount)};
    return fields.map(k=>csvCell(row[k])).join(',');
  });
  return '\ufeff'+[fields.join(','),...lines].join('\r\n')+'\r\n';
}
