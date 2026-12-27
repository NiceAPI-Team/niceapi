import {h,store,field,amount,decimal,time,progress,usd,def,budgetText} from './ui.js';

const names={day:'每日',week:'每周',month:'每月',lifetime:'累计',term:'整期',hours:'小时周期'};
const scope={key:'密钥',project:'项目共享',project_key:'项目规定的单密钥',model:'模型子预算',subscription:'套餐消费上限',
  plan:'套餐额度',plan_wallet:'套餐与预付余额',wallet:'预付余额',expired:'套餐已到期'};
const windows=['day','week','month','lifetime'];
const periodLabel=(p,term=false)=>p==='lifetime'&&term?'整期':names[p];
const label=row=>[scope[row.source||row.scope],periodLabel(row.period,(row.source||row.scope)==='subscription')].filter(Boolean).join(' · ');
const used=obj=>windows.filter(p=>obj?.[p]!=null);
const tight=rows=>rows?.reduce((a,b)=>!a||a.remaining>b.remaining?b:a,null);

export function windowFields(prefix,title,caps={},mode='all'){
  const keys=windows.filter(k=>mode!=='extra'||k!=='month');
  const n=keys.filter(k=>caps[k]!=null).length;
  const hint=mode==='term'?'同时计算套餐抵扣和预付补差，整期指单份订单的有效期。':
    prefix==='each'?'每个密钥分别计算，已有密钥和成员新建的密钥都会受限。':'同一笔请求计入所有周期，各项上限同时生效。';
  return h`<details class="window-config"><summary>${title}${n?' · 已设 '+n+' 项':''}</summary>
    <p>${hint}每周一零点按 ${store.data.zone} 重置周预算。留空不限，填 0 只允许免费调用。</p>
    <div class="cols">${keys.map(k=>field(periodLabel(k,mode==='term')+'上限 · USD',amount(prefix+'_'+k,decimal(caps[k]))))}</div>
  </details>`;
}
export function windowForm(d,prefix){
  return Object.fromEntries(windows.map(p=>[p,d[prefix+'_'+p]]).filter(([,v])=>v!=null&&v.trim()!==''));
}
export function capsText(caps,term=false) {
  return used(caps).map(k=>periodLabel(k,term)+' '+usd(caps[k],true)).join(' · ');
}
export function keyPolicy(project){
  const text=capsText(project?.perKey);
  return text?h`<p class="window-policy">项目规定每个密钥的上限为 ${text}。下方填写的金额只能进一步收紧上限。</p>`:'';
}
export function activeBudget(item){
  const rows=item.budgets;
  const row=tight(rows);
  if(!row)return h`${budgetText(item)}<small class="sub">${names[item.period||'month']}</small>`;
  const others=rows.length>1?h`<details class="window-others"><summary>查看 ${rows.length} 项上限</summary>${windowBars(rows)}</details>`:'';
  return h`${budgetText({...row,budget:row.limit})}
    <small class="sub">${label(row)} · 余 ${usd(row.remaining,true)}</small>${others}`;
}
export function windowBars(rows){
  const first=tight(rows);
  if(!first)return '';
  return h`<div class="window-bars">${rows.map(row=>h`<div>
    <div class="split"><b>${label(row)}</b><span>余 ${usd(row.remaining,true)}</span></div>
    ${progress(row.held+row.spent,row.limit)}
    <small>上限 ${usd(row.limit,true)} · 已用 ${usd(row.spent,true)}${row.held?' · 预留 '+usd(row.held,true):''}</small>
    ${row.until?h`<small>${time(row.until,'long')} ${row.source==='subscription'&&row.period==='lifetime'?'到期':'截止'}</small>`:''}
  </div>`)}</div>`;
}
export function constraintInfo(c){
  return c?h`${def('当前限制来源',label(c))}${c.reset_ms?def('当前周期截止',time(c.reset_ms,'long')):''}`:'';
}
