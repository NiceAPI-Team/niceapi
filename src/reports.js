import { check, choice, str, integer, now, day, dateKey, dateStart, periodStart, parse } from './lib.js';
import { usd } from './money.js';
import { exists } from './catalog.js';
import { scope } from './access.js';
import { fundingReceipt } from './subscriptions.js';

export function windowFor(q, zone, ts = now()) {
  const preset = choice(q.get('range') || 'today', ['today','24h','7d','30d','month','custom','all'], '统计周期');
  if (preset === 'all') return [0,ts + 1];
  if (preset === '24h') return [ts-day,ts + 1];
  if (preset === 'custom') {
    const start = dateStart(q.get('from'),zone);
    const end = dateStart(dateKey(dateStart(q.get('to'),zone) + 36*3600000,zone),zone);
    check(start < end && end - start < 368 * day, '请选择不超过一年的日期范围');
    return [start,end];
  }
  if (preset === 'month') return [periodStart(ts, zone), ts + 1];
  const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 1;
  const date = new Date(Date.parse(dateKey(ts,zone)+'T00:00:00Z') - (days-1)*day).toISOString().slice(0,10);
  return [dateStart(date,zone),ts + 1];
}
export function filters(db,q,user,{window=windowFor(q,db.zone),posted=false,joinRefunds=posted}={}) {
  const [from,to] = window;
  const args = [from,to];
  const filter = [posted?'f.at>=? AND f.at<?':'r.started>=? AND r.started<?'];
  if (user.role !== 'admin') {
    filter.push('r.project=?');
    args.push(user.project);
  }
  for (const k of ['key','project','model','channel','status','id','endpoint','error','outcome']) {
    if (!q.get(k)) continue;
    if (k === 'channel') check(user.role === 'admin','无渠道权限','forbidden',403);
    filter.push('r.' + k + '=?');
    args.push(str(q.get(k), k, 160));
  }
  if (q.get('stream')) {
    filter.push('r.stream=?');
    args.push(Number(choice(q.get('stream'),['0','1'],'流式响应')));
  }
  if(q.get('charge')){
    const conditions={refunded:"r.receipt->>'amount'>r.charged",held:'r.hold>0',charged:'r.charged>0',
      uncovered:"r.receipt->>'uncovered'>0",error:'r.error IS NOT NULL'};
    filter.push(conditions[choice(q.get('charge'),Object.keys(conditions),'账单条件')]);
  }
  if(q.get('missingChannel')){
    check(user.role==='admin','无渠道权限','forbidden',403);
    filter.push('r.channel IS NULL');
  }
  if (q.get('q')) {
    const text = str(q.get('q'), '搜索', 160);
    filter.push('(instr(lower(r.id),lower(?)) OR instr(lower(r.model),lower(?)) OR instr(lower(k.name),lower(?)) OR instr(lower(r.error),lower(?)))');
    args.push(text,text,text,text);
  }
  const sql = ' FROM requests r '+(joinRefunds?'JOIN refunds f ON f.request=r.id ':'')+'LEFT JOIN keys k ON r.key=k.id LEFT JOIN projects p ON p.id=r.project LEFT JOIN channels c ON c.id=r.channel WHERE ' + filter.join(' AND ');
  return { sql,args,from,to };
}
const columns = 'r.id,r.started,r.ended,r.model,r.key,r.project,k.name keyName,p.name projectName,r.stream,r.endpoint,r.status,r.outcome,r.http,r.error,r.reserved,r.hold,r.charged,r.input,r.output,r.cached,r.ttft,r.elapsed,r.price';
export const gross="coalesce(r.receipt->>'amount',r.charged)";
export const writes="coalesce(r.usage->>'write',0) AS writes,coalesce(r.usage->>'write1h',0) AS write1h";
function select(admin) { return 'SELECT ' + columns + ', '+gross+'-r.charged refunded,'+writes+(admin ? ',r.provider,r.cost,r.channel,c.name channelName,r.upstream,r.returned' : ''); }
export function report(db,q,user,exportRows = false) {
  const { sql,args,from,to } = filters(db,q,user);
  const admin = user.role === 'admin';
  const limit = exportRows ? 10001 : integer(Number(q.get('limit') || 30),'条数',1,100);
  const page = exportRows ? 1 : integer(Number(q.get('page') || 1),'页数',1,100000);
  const rows = db.all(select(admin) + sql + ' ORDER BY r.started DESC,r.id DESC LIMIT ? OFFSET ?', ...args,limit,(page-1)*limit);
  if (exportRows) {
    check(rows.length <= 10000, '筛选结果超过一万条，请缩小日期范围后导出');
    return rows;
  }
  const totals = db.get('SELECT count(*) n,coalesce(sum(r.charged),0) charged,coalesce(sum('+gross+'-r.charged),0) refunded,coalesce(sum(r.hold),0) held' + sql,...args);
  return { rows, count:totals.n, totals, page, limit, from, to };
}
export function detail(db,user,id) {
  const admin = user.role === 'admin';
  const extra = admin ? ',r.wholesale,r.trail' : '';
  const row = exists(db.get(select(admin) + ',r.usage,r.rate,r.receipt,r.note' + extra +
    ' FROM requests r LEFT JOIN keys k ON k.id=r.key LEFT JOIN projects p ON p.id=r.project LEFT JOIN channels c ON c.id=r.channel WHERE r.id=?',id));
  scope(user,row.project);
  row.funding=fundingReceipt(db,row);
  if(row.endpoint==='video'){
    row.task=db.get('SELECT id,phase,spec,updated FROM video_tasks WHERE request=?',row.id);
    if(row.task)row.task.spec=parse(row.task.spec);
  }
  for (const col of ['usage','rate','receipt','wholesale','trail']) if (row[col]) row[col] = parse(row[col]);
  if (!admin) {
    delete row.note;
    if (row.receipt?.credits) row.receipt.credits = row.receipt.credits.map(({ at,amount }) => ({ at,amount }));
  }
  return row;
}
function metrics(admin) {
  return "count(*) requests, coalesce(sum(r.outcome='ok'),0) success," +
    "coalesce(sum(r.outcome IN ('failed','partial')),0) failed," +
    "coalesce(sum(r.outcome='cancelled'),0) cancelled, coalesce(sum(r.status='review'),0) review," +
    "coalesce(sum(r.input),0) input,coalesce(sum(r.output),0) output,coalesce(sum(r.cached),0) cached,coalesce(sum(r.charged),0) charged,coalesce(sum(r.hold),0) held," +
    "round(avg(CASE WHEN r.outcome='ok' THEN r.ttft END)) ttft,round(avg(CASE WHEN r.outcome='ok' THEN r.elapsed END)) elapsed" +
    (admin ? ',sum(r.cost) cost,count(r.cost) costSamples' : '');
}
export function overview(db,q,user) {
  const { sql,args,from,to } = filters(db,q,user);
  const admin = user.role === 'admin';
  const group = choice(q.get('group') || 'model',admin ? ['model','channel','key','project'] : ['model','key'],'分组');
  const label = {model:'r.model',channel:'c.name',key:'k.name',project:'p.name'}[group];
  const stats = metrics(admin);
  const summary = db.get('SELECT ' + stats + sql,...args);
  const groups = db.all("SELECT r." + group + " id, COALESCE(" + label + ",'—') name," + stats + sql + ' GROUP BY r.' + group + ' ORDER BY charged DESC,requests DESC LIMIT 50',...args);
  const bucket = Math.ceil((to-from)/24) || 1;
  const points = db.all('SELECT CAST((r.started-?)/? AS INTEGER) idx,' + stats + sql + ' GROUP BY idx ORDER BY idx',from,bucket,...args);
  const p95 = db.get("SELECT r.ttft FROM (SELECT r.ttft,cume_dist() OVER(ORDER BY r.ttft) rank" + sql + " AND r.outcome='ok' AND r.ttft IS NOT NULL) r WHERE rank>=0.95 ORDER BY r.ttft LIMIT 1",...args)?.ttft;
  const targets = admin ? '' : ' AND project=?';
  const totalReview = db.get("SELECT count(*) n FROM requests WHERE status='review'" + targets,...(admin ? [] : [user.project])).n;
  return { summary:{...summary,p95:p95??null}, groups, points, bucket, from, to, zone:db.zone, totalReview };
}

export function csvCell(s) {
  const text = s == null ? '' : String(s);
  return '"' + (/^[\s]*[=+\-@]/.test(text) ? "'" : '') + text.replaceAll('"','""') + '"';
}
export function csv(rows,admin) {
  const fields = ['id','utc','projectName','keyName','model','endpoint','status','outcome','http','error','input','cached','writes','write1h','output','ttft','elapsed','price','grossUSD','refundedUSD','chargedUSD','heldUSD'];
  if (admin) fields.push('channelName','upstream','returned','costUSD');
  const output = [fields.join(',')];
  for (const r of rows) {
    const row = {...r,utc:new Date(r.started).toISOString(),grossUSD:usd(r.charged+(r.refunded||0)),refundedUSD:usd(r.refunded||0),chargedUSD:usd(r.charged),heldUSD:usd(r.hold),costUSD:usd(r.cost)};
    output.push(fields.map(k=>csvCell(row[k])).join(','));
  }
  return '\ufeff'+output.join('\r\n')+'\r\n';
}
