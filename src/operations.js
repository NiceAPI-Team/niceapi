import {monitorIssues} from './check-plans.js';
import { now, day, parse } from './lib.js';
import { models, expandLanes, listChannels } from './catalog.js';
import { projects, listKeys } from './access.js';
import { sampleModel } from './money.js';
import { statuses } from './inventory.js';

function inspection(db) {
  return db.all("SELECT coalesce(error,'unknown') error,model,count(*) n FROM requests WHERE started>=? AND outcome IN ('failed','partial') GROUP BY error,model ORDER BY n DESC LIMIT 8",now()-day);
}
export function inspect(ctx,user) {
  const {db,router}=ctx;
  const ts=now(), alerts=[];
  const lines=[];
  const list=listChannels(ctx);
  const inventory=statuses(db);
  const single=[];
  const review=db.get("SELECT count(*) n, min(started) oldest, coalesce(sum(hold),0) amount FROM requests WHERE status='review'");
  const add=(level,code,title,hint,action,value='',subject=value)=>alerts.push({level,code,title,hint,action,value,subject});
  if (review.n) add('warn','review',review.n+' 笔用量待核对','上游没有给出可靠用量，或请求可能已被接受。请核对后释放或确认。','review-list');
  if(ctx.batches?.failed)add('bad','batch_worker','批处理遇到内部错误','查看审计日志中的中断记录，核对数据库空间与待核对请求。修复后重启服务。','review-list');
  if(ctx.monitor?.failed)add('bad','monitor_stopped','主动实测已停止','请检查数据库状态和磁盘空间。重启后复核进行中计划，避免重复调用。','lane-monitor');
  for(const p of monitorIssues(db)){
    if(p.enabled)add('warn','monitor_failed',p.model+' · '+p.name+' 连续 '+p.failures+' 次实测失败','查看最近错误，核对上游能力、凭据、超时和额度。','lane-monitor',p.id);
    else add(p.reason==='overrun'?'bad':'neutral','monitor_paused',p.model+' · '+p.name+' 实测已暂停',
      p.reason==='overrun'?'记录的采购成本超出预估，请核实上游用量和采购价。':'请复核配置后再启用实测。','lane-monitor',p.id);
  }
  for (const c of list) {
    if (!c.enabled) continue;
    const snapshot=inventory.get(c.id);
    if(snapshot?.failures>=2)add('warn','inventory_failure',c.name+' 连续 '+snapshot.failures+' 次无法读取目录','检查账号权限、服务地址或接口兼容性。目录故障不会直接暂停推理。','inventory',c.id);
    if(snapshot?.added||snapshot?.removed)add('neutral','inventory_change',c.name+' 的模型目录有变化','新增 '+snapshot.added+' 项，缺少 '+snapshot.removed+' 项。确认前不会自动改动路由或价格。','inventory',c.id);
    if (c.health.state==='cooling'||c.health.state==='probe') {
      const probe=c.health.state==='probe';
      add('bad','cooling',c.name+(probe?' 等待恢复验证':' 暂停接单'),probe?'冷却已经结束，等待下一次推理成功后再恢复。':'正在等待冷却结束。检查上游的认证状态、额度与并发限制。','channel-logs',c.id);
    }
    if (c.health.inFlight>=c.parallel) add('warn','busy',c.name+' 已满载','可以增加备用渠道，或检查是否存在长时间未完成的请求。','edit-channel',c.id);
  }
  for (const m of models(db)) {
    if (!m.enabled) continue;
    const stream=['chat','responses','completion'].includes(m.kind);
    const example=sampleModel(m);
    const plan=router.plan(example,expandLanes(db,example),{preview:true,stream});
    const active=plan.filter(p=>!p.reason);
    if (!active.length) add('bad','offline',m.name+' 当前没有可用线路','检查是否所有上游均暂停、超出限额或无法达到设定的性能目标。','simulate',m.name);
    else if(active.length===1&&m.attempts>1)single.push(m.name);
    for(const lane of plan) {
      if(example.rate.mode==='variant')lane.example={spec:example.rate.spec,quantity:example.rate.quantity,unit:example.rate.unit};
      const ch=list.find(c=>c.id===lane.channel);
      if(!ch || !lane.weight || !ch.enabled)continue;
      lines.push({...lane,model:m.name,name:ch.name,policy:m.policy,window:m.tuning.window});
      if(lane.flags.length) add('warn','slow',m.name+' 在 '+ch.name+' 未达调度目标','查看选路依据，判断是否需要更换上游或调整目标。','simulate',m.name,[m.name,ch.id]);
    }
  }
  if(single.length)add('neutral','single',single.length+' 个模型仅有一条候选线路','需要故障切换的模型可以配置第二条线路。','single-lanes');
  for (const p of projects(db,user)) {
    if(p.enabled && p.budget!=null && p.spent+p.held>=.85*p.budget) add('warn','project_limit',p.name+' 的月预算已用至 85% 以上','用量含正在占用的预留。检查近期来源或调整预算。','project-logs',p.id);
    if (p.enabled && p.subscription?.paused) add('bad','subscription_expired',p.name+' 的套餐服务已暂停','可发放新套餐，或恢复项目原有规则。','term-list',p.id);
    if (p.enabled && p.subscription?.active && p.subscription.available<=p.subscription.terms.quota*.15) add('warn','subscription_low',p.name+' 的套餐剩余额度不足 15%','包含在途预留。查看本期用量、下次重置和补差规则。','term-list',p.id);
    if(p.enabled && p.prepaid && !p.wallet?.available && !p.subscription?.available) add('warn','wallet_empty',p.name+' 可用余额为零','需要预付的请求会因余额不足而暂停。请核对在途预留或补充额度。','go','wallet',p.id);
    if(p.enabled && p.expires && p.expires<ts+3*day) add('warn','project_expiry',p.name+(p.expires<ts?' 已到期':' 将在三天内到期'),'服务期限影响该项目的全部访问密钥。','edit-project',p.id);
  }
  for (const k of listKeys(db,user)) {
    if (k.revoked||!k.enabled) continue;
    if(k.expires && k.expires>ts && k.expires-ts<3*day) add('warn','expiring',k.name+' 将在三天内到期','到期后调用会被拒绝。如仍在使用，请调整有效期。','edit-key',k.id);
    if(k.budget!=null && k.spent+k.held>=.85*k.budget) add('warn','key_limit',k.name+' 接近或已达预算上限','检查使用明细和预留。','key-logs',k.id);
  }
  for(const r of db.all("SELECT id,reason,issue FROM price_releases WHERE status='conflict' AND acknowledged=0 ORDER BY created DESC"))
    add('warn','price_conflict','计划调价未生效 · '+r.reason,r.issue,'price-release',r.id);
  if(ctx.calendar?.failed)add('bad','price_calendar','定时调价暂时无法完成','为避免误扣费，暂时拒绝新推理请求。请检查 SQLite 是否可写及磁盘空间。','price-history');
  const order={bad:0,warn:1,neutral:2};
  alerts.sort((a,b)=>order[a.level]-order[b.level]);
  return {alerts,lines,ts,list,review,single};
}
export function health(ctx) {
  const {db}=ctx;
  const {alerts,tracking,lines,ts,list,review,single}=ctx.alerts.refresh();
  const summary=db.get("SELECT count(*) requests,coalesce(sum(outcome='ok'),0) successes,coalesce(sum(outcome='cancelled'),0) cancelled,coalesce(sum(outcome IN ('failed','partial')),0) failed,coalesce(sum(status='pending'),0) pending,coalesce(sum(json_array_length(trail)>1),0) switched,coalesce(sum(json_array_length(trail)>1 AND outcome='ok'),0) rescued FROM requests WHERE started>=?",ts-day);
  return {
    summary,lines,signals:alerts.slice(0,100),count:alerts.length,review,errors:inspection(db),at:ts,tracking,single,
    runtime:{uptime:Math.round(process.uptime()),node:process.version,memory:process.memoryUsage().rss,
      bytes:db.get('SELECT page_count * page_size size FROM pragma_page_count(), pragma_page_size()').size,
      modelCount:db.get('SELECT count(*) n FROM models WHERE archived=0').n,channelCount:list.length,healthy:list.filter(c=>c.enabled&&['healthy','unknown'].includes(c.health.state)).length,
      maxBody:ctx.maxBody,prometheus:!!ctx.metricsToken}
  };
}

// Cardinality stays bounded. Never expose names, URLs, query contents or key IDs.
export function metrics(ctx) {
  const ts=now(),db=ctx.db;
  const rows=db.all("SELECT coalesce(outcome,'unknown') outcome,count(*) n FROM requests WHERE started>=? GROUP BY outcome",ts-60000);
  const byOutcome=new Map(rows.map(row=>[row.outcome,row.n]));
  const states=db.all("SELECT status,count(*) n,coalesce(sum(hold),0) amount FROM requests WHERE status IN ('pending','review') GROUP BY status");
  const out=['# TYPE niceapi_requests_last_minute gauge'];
  for(const key of ['ok','failed','partial','cancelled','unknown']) out.push('niceapi_requests_last_minute{outcome="'+key+'"} '+(byOutcome.get(key)||0));
  for (const key of ['pending','review']) {
    const row=states.find(s=>s.status===key);
    out.push('# TYPE niceapi_'+key+'_requests gauge','niceapi_'+key+'_requests '+(row?.n||0));
  }
  const c=listChannels(ctx);
  out.push('# TYPE niceapi_channels gauge');
  for(const state of ['healthy','cooling','degraded','probe','unknown']) out.push('niceapi_channels{state="'+state+'"} '+c.filter(x=>x.enabled&&x.health.state===state).length);
  const incidents=db.get("SELECT count(*) ongoing,coalesce(sum(owner IS NULL AND muted IS NULL),0) actionable FROM incidents WHERE resolved IS NULL");
  out.push('# TYPE niceapi_incidents_open gauge','niceapi_incidents_open '+incidents.actionable);
  out.push('# TYPE niceapi_incidents_quiet gauge','niceapi_incidents_quiet '+(incidents.ongoing-incidents.actionable));
  out.push('# TYPE niceapi_incident_scan_ok gauge','niceapi_incident_scan_ok '+(ctx.alerts?.failure?0:1));
  const queue=db.get('SELECT count(*) n,coalesce(sum(total-completed-failed),0) remaining,coalesce(sum(running IS NOT NULL),0) active FROM batches WHERE ended IS NULL');
  out.push('# TYPE niceapi_batches_running gauge','niceapi_batches_running '+queue.n);
  out.push('# TYPE niceapi_batch_items_queued gauge','niceapi_batch_items_queued '+(queue.remaining-queue.active));
  out.push('# TYPE niceapi_batch_worker_ok gauge','niceapi_batch_worker_ok '+(ctx.batches?.failed?0:1));
  const checks=db.get('SELECT count(*) active,coalesce(sum(failures>=2),0) failing FROM monitors WHERE enabled=1');
  out.push('# TYPE niceapi_monitors_enabled gauge','niceapi_monitors_enabled '+checks.active);
  out.push('# TYPE niceapi_monitors_failing gauge','niceapi_monitors_failing '+checks.failing);
  out.push('# TYPE niceapi_monitor_worker_ok gauge','niceapi_monitor_worker_ok '+(ctx.monitor?.failed?0:1));
  out.push('# TYPE niceapi_resident_memory_bytes gauge','niceapi_resident_memory_bytes '+process.memoryUsage().rss);
  return out.join('\n')+'\n';
}
