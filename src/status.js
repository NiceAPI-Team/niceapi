import {check,str,choice,list,flag,integer,modelName,record,uniq,sha,json,day,now} from './lib.js';
import {measure,serviceDates,minimum} from './service-health.js';
import {protect} from './policy.js';
import {renderSite} from '../public/status-view.js';
import {escape} from '../public/html.js';

const defaults={version:0,enabled:false,title:'NiceAPI',intro:'',support:'',timing:true,services:[],notices:[],updated:0};
const severities=['operational','unknown','maintenance','degraded','unavailable'];
const worst=(a,b)=>severities.indexOf(a)>severities.indexOf(b)?a:b;
const text=(value,field,max,min=1)=>{
  const s=str(value,field,max,min);
  check(!/[\ufffe\uffff]/.test(s)&&s.isWellFormed(),field+' 含无法显示的字符');
  protect({rules:{protection:{secrets:'block',contact:'off'}}},'status',{text:s});
  return s;
};
export const statusSettings=db=>db.setting('statusPage')??structuredClone(defaults);
export const hasPage=db=>!!db.setting('statusPage')?.enabled;
function settings(db,prior,c) {
  const title=text(c.title,'站点名称',48),intro=text(c.intro??'','说明',180,0);
  const enabled=flag(c.enabled,false),timing=flag(c.timing,false);
  let support=text(c.support??'','帮助地址',320,0);
  if(support){
    let u;
    try{u=new URL(support);}catch{}
    check(u&&u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash,'帮助地址需为不含参数或账号信息的 HTTPS 地址');
    support=u.href;
  }
  const services=list(c.services,24,'服务').map(s=>{
    const name=modelName(record(s).model);
    check(db.get('SELECT 1 FROM models WHERE name=? AND archived=0',name)||!enabled&&prior.services.some(v=>v.model===name),'请选择仍存在的模型');
    return {model:name,label:text(s.label,'对外服务名',64)};
  });
  uniq(services.map(s=>s.model),'服务模型');
  uniq(services.map(s=>s.label.toLowerCase()),'对外服务名');
  check(!enabled||services.length,'请至少选择一个服务，或关闭访客页面');
  return {title,intro,enabled,support,timing,services};
}
function target(c,services){
  const targets=uniq(list(c.targets??[],services.length,'影响范围').map(modelName),'影响范围');
  for(const model of targets)check(services.some(s=>s.model===model),'只能关联已展示的服务');
  return targets;
}
function draft(db,data,t) {
  const prior=statusSettings(db);
  check(prior.version===data.version,'状态页已被其他人修改，请重新打开','conflict',409);
  const c=record(data.change),action=choice(c.action,['settings','post','update','remove'],'公告操作');
  const revision=sha(json([prior.version,c]));
  let next={...prior,version:prior.version+1,updated:t};
  if(action==='settings'){
    next={...next,...settings(db,prior,c)};
  }else if(action==='post'){
    check(prior.notices.length<40,'最多保留 40 条公告，请先撤下已结束的旧公告');
    const kind=choice(c.kind,['incident','maintenance','notice'],'公告类型');
    const title=text(c.title,'标题',80),message=text(c.message,'正文',800);
    const targets=target(c,prior.services);
    const severity=kind==='incident'?choice(c.severity,['degraded','unavailable'],'影响程度'):kind==='maintenance'?'maintenance':null;
    const start=kind==='maintenance'?integer(c.start,'维护开始时间',t-day,t+180*day):t;
    const end=kind==='maintenance'?integer(c.end,'维护结束时间',Math.max(t+1000,start+60000),start+30*day):null;
    const stage=kind==='incident'?'investigating':kind==='maintenance'?'scheduled':'published';
    const post={id:'post_'+revision.slice(0,20),kind,title,targets,severity,start,end,created:t,updated:t,stage,updates:[{at:t,stage,message}]};
    next.notices=[post,...prior.notices];
  }else{
    const post=prior.notices.find(p=>p.id===c.id);
    check(post,'找不到该公告','not_found',404);
    const others=prior.notices.filter(p=>p!==post);
    if(action==='remove')next.notices=others;
    else{
      check(post.updates.length<24,'一条公告最多保留 24 条进展');
      check(!['resolved','cancelled'].includes(post.stage),'公告已经结束','conflict',409);
      const stages={incident:['investigating','identified','monitoring','resolved'],maintenance:['scheduled','resolved','cancelled'],notice:['published']};
      const stage=choice(c.stage,stages[post.kind],'处理阶段');
      const update={at:t,stage,message:text(c.message,'进展说明',800)};
      next.notices=[{...post,stage,updated:t,updates:[update,...post.updates]},...others];
    }
  }
  check(Buffer.byteLength(json(next))<=196608,'公告存储达到上限，请先撤下较早的记录');
  return {next,revision,action};
}
function publicNotice(settings,p,t) {
  const labels=p.targets.map(name=>settings.services.find(s=>s.model===name)?.label).filter(Boolean);
  if(p.targets.length&&!labels.length)return;
  const {id,kind,title,start,end,created,updated,severity,updates}=p;
  let stage=p.stage;
  if(stage==='scheduled')stage=t<start?'scheduled':t<end?'maintaining':'resolved';
  const ongoing=!['published','resolved','cancelled','scheduled'].includes(stage);
  return {id,kind,title,start,end,created,updated,stage,severity,ongoing,labels,updates};
}
// The public projection is an allowlist. No actor, project, channel, alias,
// credentials, volumes, charges, or raw request objects are serialized here.
export function publicStatus(ctx,s=statusSettings(ctx.db),t=now()){
  const {title,intro,support,timing}=s;
  const zone=ctx.db.zone;
  const days=serviceDates(t,zone);
  const notices=s.notices.map(p=>publicNotice(s,p,t)).filter(Boolean);
  const services=s.services.map(def=>{
    const item=measure(ctx,def,days,t,timing);
    const manual=notices.filter(n=>n.ongoing&&(!n.labels.length||n.labels.includes(item.label)));
    const incident=manual.filter(n=>n.kind==='incident').reduce((v,n)=>worst(v,n.severity),'operational');
    if(manual.some(n=>n.kind==='maintenance'))item.status='maintenance';
    item.status=worst(item.status,incident);
    return item;
  });
  const status=services.reduce((v,x)=>worst(v,x.status),services.length?'operational':'unknown');
  return {title,intro,support,timing,zone,status,generated:t,changed:s.updated,sample_minimum:minimum,dates:days.map(d=>d.date),services,notices};
}
export function statusChange(ctx,actor,data,preview=false) {
  const {db}=ctx;
  return db.tx(()=>{
    const t=now();
    const {next,revision,action}=draft(db,data,t);
    if(preview)return {revision,enabled:next.enabled,snapshot:publicStatus(ctx,next,t)};
    check(revision===data.revision,'与预览不一致，请重新核对','conflict',409);
    check(!next.enabled||data.confirmed===true,'请确认本次内容可以对所有访客公开','ack_required',400);
    db.set('statusPage',next);
    db.log(actor,'status.'+action,'status-page',{version:next.version,enabled:next.enabled,services:next.services.length,notices:next.notices.length});
    ctx.statusCache=null;
    return {version:next.version,enabled:next.enabled};
  });
}

function atom(d,origin){
  const url=escape(origin)+'/status';
  const iso=t=>new Date(t).toISOString();
  const entries=d.notices.map(n=>{
    const body=n.updates.map(u=>iso(u.at)+'  '+u.message).join('\n');
    return `<entry><id>${url}#${n.id}</id><title>${escape(n.title)}</title><link href="${url}#${n.id}"/>
      <published>${iso(n.created)}</published><updated>${iso(n.updated)}</updated>
      <category term="${n.kind}"/><content type="text">${escape(body)}</content></entry>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>${escape(d.title)} · 服务动态</title>
  <id>${url}.atom</id><author><name>${escape(d.title)}</name></author><updated>${iso(d.changed)}</updated>
  <link rel="self" href="${url}.atom"/><link href="${url}"/>${entries}</feed>`;
}
const paths={'/status':'text/html','/status.json':'application/json','/status.atom':'application/atom+xml'};
export const isStatusPath=path=>Object.hasOwn(paths,path);
export function serveStatus(ctx,req,res,path){
  check(['GET','HEAD'].includes(req.method),'仅支持 GET 和 HEAD','method_not_allowed',405);
  const t=now();
  if(!ctx.statusCache||ctx.statusCache.expires<=t){
    const s=statusSettings(ctx.db);
    check(s.enabled,'页面不存在','not_found',404);
    const d=publicStatus(ctx,s,t);
    const next=d.notices.flatMap(n=>[n.start,n.end]).filter(x=>x>t);
    ctx.statusCache={data:d,expires:Math.min(t+30000,...next),html:Buffer.from(renderSite(d).toString()),json:Buffer.from(json(d))};
  }
  const cache=ctx.statusCache;
  const data=path==='/status'?cache.html:path==='/status.json'?cache.json:
    Buffer.from(atom(cache.data,ctx.origin||'http://'+req.headers.host));
  res.writeHead(200,{'content-type':paths[path]+'; charset=utf-8','content-length':data.length,'x-robots-tag':'noindex, nofollow'});
  res.end(req.method==='HEAD'?null:data);
}
