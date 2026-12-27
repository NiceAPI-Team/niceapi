// This offline reader accepts a trusted SQLite snapshot or a channel JSON
// export. Never uploads a database, reads old access tokens or calls a vendor.
import {DatabaseSync} from 'node:sqlite';
import {resolve,extname} from 'node:path';
import {statSync,readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {check,modelName,str,Fault} from '../src/lib.js';
import {price} from '../src/money.js';

const options=['ModelPrice','ModelRatio','CompletionRatio','CacheRatio','CreateCacheRatio','GroupRatio','GroupGroupRatio','QuotaPerUnit',
  'billing_setting.billing_mode','billing_setting.billing_expr','billing_setting.plugin_billing_expr'];
const columns=['id','name','type','status','group','base_url','priority','weight','models','model_mapping','channel_info'];
const kinds=new Map([
  [1,['openai','https://api.openai.com/v1']],[4,['openai','http://127.0.0.1:11434/v1']],
  [14,['anthropic','https://api.anthropic.com/v1']],[20,['openai','https://openrouter.ai/api/v1']],
  [24,['gemini','https://generativelanguage.googleapis.com/v1beta']],[25,['openai','https://api.moonshot.cn/v1']],
  [40,['openai','https://api.siliconflow.cn/v1']],[43,['openai','https://api.deepseek.com/v1']],
  [62,['openai','']],[63,['openai','']]
]);

function sqlite(file) {
  const db=new DatabaseSync(file,{readOnly:true,allowExtension:false});
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=2000; BEGIN');
    const table=name=>db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
    check(table('channels'),'没有识别到 channels 表，请提供受信任的 New API SQLite 备份');
    const fields=new Set(db.prepare('PRAGMA table_info(channels)').all().map(r=>r.name));
    check(['id','type','models'].every(c=>fields.has(c)),'不兼容的渠道结构');
    const selected=columns.filter(k=>fields.has(k)).map(k=>'"'+k+'"').join(',');
    const rows=db.prepare('SELECT '+selected+' FROM channels ORDER BY id LIMIT 5001').all();
    const config=table('options')?db.prepare('SELECT "key",value FROM options WHERE "key" IN ('+options.map(()=>'?').join(',')+')').all(...options):[];
    return {rows,settings:Object.fromEntries(config.map(r=>[r.key,r.value]))};
  } finally {db.close();}
}
function read(file) {
  if (extname(file).toLowerCase()!=='.json') return sqlite(file);
  check(statSync(file).size<=24*1024*1024,'JSON 文件过大，请按分组导出');
  const data=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  const channels=Array.isArray(data)?data:data.channels??data.data?.items??data.data??data.items;
  check(Array.isArray(channels),'JSON 中未找到渠道列表');
  const entries=Array.isArray(data.options)?data.options.map(o=>[o.key,o.value]):Object.entries(data.options||{});
  return {rows:channels.map(c=>Object.fromEntries(columns.map(k=>[k,c[k]]))),settings:Object.fromEntries(entries.filter(([k])=>options.includes(k)))};
}
function dict(raw) {
  if(raw instanceof Uint8Array) raw=Buffer.from(raw).toString();
  if(typeof raw==='string') {try{raw=JSON.parse(raw);} catch{return {};}}
  return raw && typeof raw==='object'&&!Array.isArray(raw)?raw:{};
}
function field(value,key) {
  if(Object.hasOwn(value,key))return value[key];
}
function decimal(v) {
  if (typeof v==='number' && Number.isFinite(v) && v>=0 && v<=1000000) return String(Number(v.toFixed(6)));
  return null;
}
function pricing(settings,group,name) {
  const value=k=>field(settings[k],name);
  const q=+settings.QuotaPerUnit;
  const multiplier=field(settings.GroupRatio,group)??1;
  if (!Number.isFinite(q)||q<=0||decimal(multiplier)==null || options.some(k=>k.startsWith('billing_setting.')&&value(k))) {
    return {warning:'存在表达式、特殊倍率或异常配额设置，须手动定价'};
  }
  if (multiplier===0) return {warning:'分组倍率为零，需明确确认是否免费'};
  const fixed=value('ModelPrice');
  try {
    if (fixed!=null) {
      if (decimal(fixed)==null || fixed===0) return {warning:'按次价格为零或无效，请手动确认'};
      return {rate:price({mode:'request',each:decimal(fixed*multiplier)}),warning:'按次试算，需确认模型类型和分组定价'};
    }
    const ratio=value('ModelRatio'),output=value('CompletionRatio');
    const read=value('CacheRatio')??1,write=value('CreateCacheRatio')??1.25;
    if([ratio,output,read,write].some(n=>decimal(n)==null)||ratio===0)return {warning:'缺少明确的基础或补全倍率，未推测默认价格'};
    const input=ratio*multiplier*1000000/q;
    return {rate:price({mode:'tokens',input:decimal(input),output:decimal(input*output),read:decimal(input*read),write:decimal(input*write),write1h:decimal(input*write*1.6)}),
      warning:'仅按显式倍率试算，需核对内置补全倍率、缓存和特殊定价'};
  } catch {return {warning:'价格无法转换，请手动确认'};}
}
const sensitive=/(?:sk|nk|ghp|github_pat|AIza)[_-]?[a-z0-9_-]{15,}|(?:token|password|api[_-]?key)\s*[=:]/i;
function endpoint(row,family,defaultUrl) {
  const raw=String(row.base_url||defaultUrl).trim();
  if (!raw || sensitive.test(raw) || /[?#\\]/.test(raw)) return;
  let u;
  try{u=new URL(raw);}catch{return;}
  if (!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port==='0') return;
  if(u.pathname.length>160 || u.pathname.split('/').some(s=>!/^[a-z0-9_.-]{0,32}$/i.test(s)))return;
  const root=u.href.replace(/\/+$/,'');
  const suffix=family==='gemini'?'/v1beta':'/v1';
  return root.endsWith(suffix)?root:root+suffix;
}
function alias(name) {
  if(sensitive.test(name))return;
  try{return modelName(name);}catch{return;}
}
function resolveAlias(mapping,name) {
  const visited=new Set();
  let target=name;
  while (field(mapping,target) && mapping[target]!==target) {
    if(visited.has(target)||visited.size>24)return;
    visited.add(target);
    target=alias(mapping[target]);
    if(!target)return;
  }
  return target;
}
function guess(name) {
  if(/embed|bge-[a-z]/i.test(name))return 'embedding';
  if(/rerank/i.test(name))return 'rerank';
  if(/tts|speech/i.test(name))return 'speech';
  if(/dall-e|image|flux-/i.test(name))return 'image';
  return 'chat';
}
export function convert(file,group='default') {
  group=str(group,'来源分组',64);
  check(!sensitive.test(group),'请使用无敏感信息的分组名');
  const {rows,settings}=read(file);
  check(rows.length<=5000,'渠道数量过多，请分批导出');
  const opts=Object.fromEntries(options.map(k=>[k,k==='QuotaPerUnit'?(settings[k]??500000):dict(settings[k])]));
  const channels=[],warnings=[],models=new Map(),priorities=new Set();
  let filtered=0,skipped=0;
  const names=new Set();
  for (const row of rows) {
    const source=Number(row.id),family=kinds.get(Number(row.type));
    if(!Number.isSafeInteger(source)||source<=0){skipped++;warnings.push('缺失有效渠道编号，已跳过');continue;}
    const warn=t=>warnings.push('渠道 '+source+' · '+t);
    if (!(String(row.group||'default').split(',').map(v=>v.trim()).includes(group))){filtered++;continue;}
    if (!family){warn('暂不支持该协议，已跳过');skipped++;continue;}
    const url=endpoint(row,...family);
    if (!url){warn('地址为空、过长或含敏感信息，已跳过');skipped++;continue;}
    const priority=Number.isSafeInteger(row.priority)?row.priority:0;
    const weight=Number.isSafeInteger(row.weight)&&row.weight>=0&&row.weight<=10000?row.weight:0;
    if(weight===0)warn('零或缺失权重在 NiceAPI 中暂停，启用前请核对');
    const extra=dict(row.channel_info);
    if(extra.is_multi_key)warn('包含多份凭据，不读取原密钥，需在目标端单独配置');
    const sourceName=typeof row.name==='string'&&!sensitive.test(row.name)?row.name.trim().replace(/[\x00-\x1f\x7f]/g,'').slice(0,62):'';
    let name=sourceName||'迁入渠道 '+source;
    if(names.has(name.toLowerCase())) name+=' #'+source;
    names.add(name.toLowerCase());
    channels.push({ref:String(source),name,provider:family[0],url,wasEnabled:row.status===1,multi:!!extra.is_multi_key});
    priorities.add(priority);
    const map=dict(row.model_mapping);
    if (row.model_mapping && !Object.keys(map).length && String(row.model_mapping).trim()!=='{}')warn('映射为空或结构异常，需核对上游名');
    const identifiers=new Set((Array.isArray(row.models)?row.models:String(row.models||'').split(',')).map(x=>String(x).trim()).filter(Boolean));
    for(const raw of identifiers) {
      const name=alias(raw);
      const upstream=name && resolveAlias(map,name);
      if(!name||!upstream){warn('包含无效模型名或循环映射，已跳过相关线路');continue;}
      if (!models.has(name)) models.set(name,{name,kind:guess(name),...pricing(opts,group,name),lanes:[]});
      const m=models.get(name);
      m.lanes.push({ref:String(source),upstream,priority,weight:row.status===1?weight:0});
    }
  }
  const order=[...priorities].sort((a,b)=>a-b);
  for (const m of models.values()) for(const l of m.lanes) l.priority=1+order.indexOf(l.priority);
  if(Object.keys(opts.GroupGroupRatio).length)warnings.push('原站有用户分组特殊倍率，未计入试算');
  if(settings.GroupRatio!=null&&field(opts.GroupRatio,group)==null)warnings.push('缺少所选分组倍率，暂按 1 试算');
  const result={format:'niceapi-draft-1',group,channels,models:[...models.values()],warnings,filtered,skipped};
  check(channels.length<=200 && models.size<=500 && !result.models.some(m=>m.lanes.length>32),'单次最多 200 条渠道、500 个模型，每个模型 32 条线路。请按分组拆分');
  return result;
}
async function main() {
  const [source,...args]=process.argv.slice(2);
  check(source && !source.startsWith('--'),'用法  node scripts/migrate.js <旧库备份或 JSON> [--group=default] [--out=review.niceapi.json]');
  check(args.every(a=>/^--(group|out)=.+/.test(a)),'请检查转换参数');
  const option=k=>args.find(v=>v.startsWith('--'+k+'='))?.slice(k.length+3);
  const draft=convert(resolve(source),option('group')||'default');
  const payload=JSON.stringify(draft,null,2)+'\n';
  console.log('可迁入渠道 '+draft.channels.length+' · 待核对模型 '+draft.models.length+' · 其他组 '+draft.filtered+' · 跳过 '+draft.skipped);
  for(const message of draft.warnings.slice(0,40))console.log(message);
  if (option('out')) {
    check(option('out').endsWith('.niceapi.json'),'请使用 .niceapi.json 结尾的清单文件名');
    check(Buffer.byteLength(payload)<=2*1024*1024,'清单超过 2 MiB，请拆分');
    writeFileSync(resolve(option('out')),payload,{mode:0o600,flag:'wx'});
    console.log('清单已写入新文件。请核对域名、别名、分组和价格。请勿公开内部配置。');
  } else console.log('仅检查，没有写入文件。');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) main().catch(e=>{
  console.error(e instanceof Fault?e.message:e.code==='EEXIST'?'目标文件已存在，请选择新文件名':'无法读取来源或写入新文件，请检查格式与权限');
  process.exitCode=1;
});
