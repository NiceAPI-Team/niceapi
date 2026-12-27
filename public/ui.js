import {lines} from './icons.js';

export const $=(s,root=document)=>root.querySelector(s);
export const $$=(s,root=document)=>[...root.querySelectorAll(s)];
export function localPreference(k,value){
  try{
    if(value===undefined)return localStorage.getItem(k);
    localStorage.setItem(k,value);
  }catch{ /* Storage may be disabled. Preferences still work in this tab. */ }
}
export const store={
  me:null, data:null, route:'home', busy:false, range:'7d', group:'model',metric:'requests', project:'',
  log:{range:'7d',page:1}, query:'', revision:0, notices:[], theme:'light'
};
export const isAdmin=()=>store.me?.user?.role==='admin';
export const canEdit=()=>store.me?.user?.role!=='viewer';
export const role={admin:'管理员',member:'项目成员',viewer:'只读成员'};
export const policy={adaptive:'智能择优',throughput:'生成速度优先',latency:'低延迟优先',economy:'达标后选低价',balanced:'负载均衡',weighted:'按权重分流',cost:'成本优先',sticky:'会话亲和'};
export const features={tools:'工具调用',vision:'图片理解',structured:'结构化输出',audio:'音频',stream:'流式响应'};
export const kinds={chat:'对话',responses:'Responses',completion:'文本补全',embedding:'向量',rerank:'重排',image:'图像生成',imageEdit:'图像编辑',video:'视频任务',speech:'语音合成',transcription:'语音转写',translation:'语音翻译',moderation:'内容审核'};
export const providers={openai:'OpenAI 兼容',anthropic:'Anthropic',gemini:'Gemini'};
export const periods={month:'每月',day:'每日',week:'每周',lifetime:'累计'};
export const ranges={today:'今天','24h':'近 24 小时','7d':'近 7 天','30d':'近 30 天',month:'本月',all:'全部时间',custom:'自定义日期'};
export const colors={ok:'good',unknown:'neutral',healthy:'good',degraded:'warn',cooling:'bad',probe:'warn',pending:'blue',review:'warn',failed:'bad',confirmed:'good',released:'neutral',cancelled:'neutral',partial:'bad'};
export const status={ok:'成功',pending:'进行中',review:'待核对',failed:'失败',partial:'未完成',cancelled:'已取消',confirmed:'已核实',released:'已释放',healthy:'正常',unknown:'待观测',cooling:'冷却中',probe:'待恢复',degraded:'有波动'};
export const reason={disabled:'已停用',busy:'并发已满',cooling:'冷却中',zero_weight:'权重为零',protocol:'协议不符',simulated:'模拟停用',rpm:'请求限速',tpm:'用量限速',threshold:'未达目标',slow_first:'首字慢',low_speed:'生成慢',error_rate:'错误率高'};
Object.assign(reason,{context_limit:'超过上下文上限',output_limit:'超过输出上限'},Object.fromEntries(Object.entries(features).map(([id,label])=>['no_'+id,'不支持'+label])));
Object.assign(reason,{inactive_model:'模型已暂停',inactive_key:'密钥停用或到期',inactive_project:'项目停用或到期',forbidden_model:'未授权此模型',forbidden_channel:'项目未授权渠道',model_output_limit:'超过模型输出上限',missing_cost:'缺少采购价'});
export const rateNames={input:'普通输入',read:'缓存读取',write:'缓存写入',write1h:'1 小时写入',output:'输出',request:'按次',free:'免费'};
export const filterOptions=(s,keys)=>Object.fromEntries(keys.map(k=>[k,s[k]]));
export function byId(list,id) {return (list||[]).find(item=>item.id===id);}
export const modelByName=name=>store.data?.models.find(m=>m.name===name);
export const channelById=id=>byId(store.data?.channels,id);
export const optionMap=(list,key='id')=>Object.fromEntries((list||[]).map(i=>[i[key],i.name]));
export const sum=(rows,field)=>rows.reduce((n,r)=>n+(r[field]||0),0);

import {h,escape} from './html.js';
export {h};
export const show=(node,contents)=>{if(node) node.innerHTML=escape(contents);};
export const icon=(name,size=18)=>h`<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.75" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${lines[name]||lines.info}"/></svg>`;
export const brand=()=>h`<span class="brand"><img src="/mark.svg" width="34" height="34" alt="">NiceAPI</span>`;
export const num=(n,digits=0)=>n==null?'—':Number(n).toLocaleString('en-US',{maximumFractionDigits:digits});
export function short(n) {
  if (n==null) return '—';
  return n>=1e9?num(n/1e9,2)+'B':n>=1e6?num(n/1e6,2)+'M':n>=1e4?num(n/1e3,1)+'K':num(n);
}
export const pct=(n,d=1)=>n==null?'—':(n*100).toFixed(d).replace(/\.0+$/,'')+'%';
export const ms=n=>n==null?'—':n>=1000?num(n/1000,2)+' s':num(n)+' ms';
export const decimal=n=>n==null?'':(n/1e9).toFixed(9).replace(/0+$/,'').replace(/\.$/,'');
export function usd(n,exact=false) {
  if (n==null) return '—';
  const v=Math.abs(n);
  const amount=exact || (v && v<1e6) ? decimal(v) : (v/1e9).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:v<1e8?5:2});
  return (n<0?'−':'')+'$'+amount;
}
export function time(n,kind='short') {
  if (n==null) return '—';
  const opts={timeZone:store.me?.zone||'Asia/Shanghai',hourCycle:'h23'};
  if (kind!=='clock') Object.assign(opts,{month:'2-digit',day:'2-digit'});
  if (kind==='long'||kind==='date') opts.year='numeric';
  if (kind!=='date'&&kind!=='day') Object.assign(opts,{hour:'2-digit',minute:'2-digit'});
  if(kind==='long'||kind==='clock') opts.second='2-digit';
  return new Date(n).toLocaleString('zh-CN',opts);
}
export function ago(n) {
  if (!n) return '从未使用';
  const v=Math.max(0,(Date.now()-n)/1000);
  return v<60?'刚刚':v<3600?Math.floor(v/60)+' 分钟前':v<86400?Math.floor(v/3600)+' 小时前':v<604800?Math.floor(v/86400)+' 天前':time(n,'date');
}
export const pill=(label,tone='neutral',dot=false)=>h`<span class="pill ${tone}">${dot?h`<i class="dot"></i>`:''}${label}</span>`;
export const badge=s=>pill(status[s]||s,colors[s]||'neutral',true);
export const toggle=(name,label,value=false,hint='')=>h`<label class="switch-row"><input type="checkbox" name="${name}" ${value?'checked':''}><span class="switch" aria-hidden="true"></span><span>${label}${hint?h`<small>${hint}</small>`:''}</span></label>`;
export const button=(action,label,ico='',style='',value='',disabled=false)=>h`<button type="button" class="btn ${style}" data-action="${action}" data-value="${value}" ${disabled?'disabled':''}>${ico?icon(ico,16):''}${label}</button>`;
export const square=(action,ico,label,value='',style='')=>h`<button type="button" class="square ${style}" data-action="${action}" data-value="${value}" title="${label}" aria-label="${label}">${icon(ico)}</button>`;
export const submit=(label,ico='')=>h`<button type="submit" class="btn primary">${ico?icon(ico,16):''}${label}</button>`;
export function choices(values,current) {
  return Object.entries(values).map(([k,v])=>h`<option value="${k}" ${String(current)===k?'selected':''}>${v}</option>`);
}
export const select=(name,values,current,caption='',custom='')=>h`<select name="${name}" aria-label="${caption||name}" class="${custom}">${choices(values,current)}</select>`;
export const tabs=(action,values,current)=>h`<div class="tabs">${Object.entries(values).map(([k,label])=>h`<button type="button" data-action="${action}" data-value="${k}" class="${String(current)===k?'on':''}" aria-pressed="${String(String(current)===k)}">${label}</button>`)}</div>`;
export const field=(label,content,hint='',cls='')=>h`<label class="field ${cls}"><span>${label}</span>${content}${hint?h`<small>${hint}</small>`:''}</label>`;
export function input(name,value='',placeholder='',type='text',required=false,extra='') {
  return h`<input type="${type}" name="${name}" value="${value??''}" placeholder="${placeholder}" ${required?'required':''} ${extra}>`;
}
export const numeric=(name,v,min=0,max=1000000,step=1)=>h`<input type="number" name="${name}" value="${v}" min="${min}" max="${max}" step="${step}" required>`;
export const amount=(name,v='',placeholder='不设上限',required=false)=>h`<div class="input-affix"><span>$</span><input name="${name}" type="text" inputmode="decimal" placeholder="${placeholder}" value="${v}" ${required?'required':''}></div>`;
export const note=(text,tone='blue',symbol='info')=>h`<div class="note ${tone}">${icon(symbol,17)}<div>${text}</div></div>`;
export const progress=(n,limit)=>h`<progress max="${limit||1}" value="${limit===0?1:Math.max(0,Math.min(n||0,limit||0))}" class="${limit!=null && n>=limit?'bad':limit && n/limit>.8?'warn':''}"></progress>`;
export const def=(name,value)=>h`<div class="def"><dt>${name}</dt><dd>${value}</dd></div>`;
export const heading=(title,subtitle,actions='')=>h`<div class="heading"><div><h1>${title}</h1>${subtitle?h`<p>${subtitle}</p>`:''}</div><div class="actions">${actions}</div></div>`;
export const section=(title,body,actions='',cls='')=>h`<section class="panel ${cls}"><div class="panel-head"><h2>${title}</h2>${actions}</div>${body}</section>`;
export const empty=(symbol,title,description,actions='')=>h`<div class="empty"><div class="symbol">${icon(symbol,24)}</div><h3>${title}</h3><p>${description}</p><div class="actions">${actions}</div></div>`;
export const table=(headers,rows,cls='')=>h`<div class="table-wrap"><table class="${cls}"><thead><tr>${headers.map(label=>h`<th>${label}</th>`)}</tr></thead><tbody>${rows}</tbody></table></div>`;
export const form=(kind,content,footer)=>h`<form data-form="${kind}"><div class="form-body">${content}</div><div class="form-error" role="alert" hidden></div><footer>${footer}</footer></form>`;
export const foot=(label,more='')=>h`${more}${button('close','取消')}${submit(label)}`;
export function dialog(title,body,size='',description='') {
  const el=$('#modal');
  store.dialogRevision=(store.dialogRevision||0)+1;
  el.className=size;
  show(el,h`<header class="modal-head"><div><h2 id="dialog-title">${title}</h2>${description?h`<p>${description}</p>`:''}</div>${square('close','cross','关闭')}</header>${body}`);
  if (!el.open) el.showModal();
  el.scrollTop=0;
  const first=$('input:not([type=checkbox]):not([type=hidden]):not([readonly]),textarea',el);
  if (first && innerWidth>=768) first.focus({preventScroll:true});
}
export function close(){
  const el=$('#modal');
  if(!el.open)return;
  el.close();
  // Native close events are queued. Clean up this dialog before a save
  // callback starts fetching the next one, including on very fast devices.
  store.dialogClosed?.();
}
export function toast(message,variant='good') {
  const el=document.createElement('div');
  const container=$('#modal').open?$('#modal'):$('#toasts');
  for(const item of $$('.toast',container)) if(item.classList.contains(variant)||container.id==='modal') item.remove();
  el.className='toast '+variant;
  show(el,h`${icon(variant==='bad'?'alert':'check',17)}<span>${message}</span>`);
  container.append(el);
  setTimeout(()=>el.remove(),variant==='bad'?4600:2100);
}
export function errorMessage(error,target=$('#modal[open] .form-error')) {
  if (error.name==='AbortError') return;
  if (target) { target.textContent=error.message;target.hidden=false;target.scrollIntoView({block:'nearest'}); }
  else toast(error.message,'bad');
}
export function params(obj) {
  return new URLSearchParams(Object.entries(obj).filter(([,v])=>v!=null && v!=='')).toString();
}
export async function api(path,data,signal) {
  const r=await fetch('/api/'+path,{method:data==null?'GET':'POST',signal,
    headers:data==null?{}:{'Content-Type':'application/json','X-NiceAPI':'1','X-CSRF-Token':store.me?.csrf||''},
    body:data==null?undefined:JSON.stringify(data)});
  const out=await r.json().catch(()=>null);
  if (!r.ok) {
    if(r.status===401 && out?.error?.code==='unauthorized') document.dispatchEvent(new Event('session-end'));
    throw Object.assign(new Error(out?.error?.message||'请求失败 · HTTP '+r.status),{code:out?.error?.code,status:r.status});
  }
  return out;
}
export async function copy(text,button) {
  try {await navigator.clipboard.writeText(text);}
  catch {
    const el=document.createElement('textarea'),previous=document.activeElement;
    el.value=text;
    (document.querySelector('#modal[open]')||document.body).append(el);
    try {
      el.select();
      if(!document.execCommand('copy'))throw new Error('无法使用剪贴板，请选中文字手动复制。');
    } finally {el.remove();previous?.focus({preventScroll:true});}
  }
  toast('已复制');
  const path=button?.querySelector?.('.ico path');
  if(!path||!button.isConnected||button.classList.contains('copied'))return;
  const original=path.getAttribute('d');
  path.setAttribute('d',lines.check);
  button.classList.add('copied');
  setTimeout(()=>{button.classList.remove('copied');path.setAttribute('d',original);},1400);
}
export function saveFile(name,text,type='application/json') {
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
export const dataOf=f=>Object.fromEntries(new FormData(f));
export const checkOf=(f,name)=>!!f.elements.namedItem(name)?.checked;
export const asJSON=(text,title='输入')=>{try{return JSON.parse(text);}catch{throw new Error(title+' 需要有效的 JSON');}};
export const keyStatus=k=>k.revoked?'已撤销':!k.enabled?'已停用':k.expires&&k.expires<Date.now()?'已过期':'可用';
export function budgetText(p) {
  return h`<div class="budget"><span><b>${usd(p.spent)}</b> / ${p.budget==null?'不限':usd(p.budget)}</span>${p.budget==null?'':progress(p.spent+p.held,p.budget)}${p.held?h`<small>另有 ${usd(p.held,true)} 预留</small>`:''}</div>`;
}
export const searchBox=(name,placeholder,value='')=>h`<div class="search-box">${icon('search',16)}<input type="search" aria-label="${placeholder}" name="${name}" value="${value}" placeholder="${placeholder}" autocomplete="off"></div>`;
export const logoText=(name,index=0)=>h`<span class="mono-icon tone-${index%5}">${String(name).slice(0,1).toUpperCase()}</span>`;
export function confirmAction(title,text,buttonText,fn,danger=false) {
  store.confirm=fn;
  dialog(title,form('confirm',h`<p>${text}</p>`,h`${button('close','取消')}<button class="btn ${danger?'danger':'primary'}" type="submit">${buttonText}</button>`),'compact');
}
