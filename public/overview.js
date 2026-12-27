import {h, $, store, icon, pill, badge, button, square, heading, section, empty, table, tabs, select, optionMap, filterOptions, ranges, isAdmin, canEdit, progress, num, pct, short, usd, time, ms, api, params, show, logoText, status, note} from './ui.js';

const metrics={
  requests:{label:'请求量',color:'blue',icon:'network',format:n=>num(n),axis:n=>short(n)},
  charged:{label:'实际费用',color:'plum',icon:'money',format:n=>usd(n),axis:n=>usd(n)},
  tokens:{label:'Token 用量',color:'orange',icon:'stack',format:n=>short(n),axis:n=>short(n)},
  successRate:{label:'成功率',color:'green',icon:'pulse',format:n=>pct(n,2),axis:n=>pct(n)},
  ttft:{label:'平均首字时间',color:'blue',icon:'bolt',format:n=>ms(n),axis:n=>ms(n)}
};
const groups={model:'模型',key:'密钥',channel:'渠道',project:'项目'};
const rate=r=>r.success+r.failed>0?r.success/(r.success+r.failed):null;
function value(r,k) {
  if(!r) return ['ttft','successRate'].includes(k)?null:0;
  if(k==='tokens') return r.input+r.output;
  if(k==='successRate') return rate(r);
  return r[k]??null;
}
function numbers(d,k) {
  const byIdx=new Map(d.points.map(row=>[row.idx,row]));
  return Array.from({length:24},(_,i)=>value(byIdx.get(i),k));
}
export function line(points) {
  // Monotone y at the knots. Horizontal tangents never invent an overshoot.
  return points.map(([x,y],i)=>{
    const prev=points[i-1];
    if (!prev) return 'M'+x+' '+y;
    const mid=+(prev[0]+(x-prev[0])/2).toFixed(2);
    return 'C'+mid+' '+prev[1]+' '+mid+' '+y+' '+x+' '+y;
  }).join(' ');
}
function spark(d,k) {
  const series=numbers(d,k);
  const vals=series.filter(Number.isFinite);
  if(!vals.length) return '';
  const min=Math.min(...vals);
  const scale=Math.max(...vals)-min||1;
  const points=series.map((n,i)=>n==null?null:[i*4,Math.round(26-(n-min)/scale*21)]).filter(Boolean);
  const path=line(points);
  return h`<svg class="spark" width="96" height="32" viewBox="-2 0 96 32" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="fade-${k}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".18"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
    <path d="${path} L${points.at(-1)[0]} 32 L${points[0][0]} 32Z" fill="url(#fade-${k})"/>
    <path d="${path}" stroke="currentColor" fill="none" stroke-linecap="round" stroke-width="1.65" vector-effect="non-scaling-stroke"/>
  </svg>`;
}
function stat(d,k,sub) {
  const meta=metrics[k],n=value(d.summary,k);
  return h`<button type="button" class="panel stat ${meta.color} ${store.metric===k?'selected':''}" data-action="metric" data-value="${k}" aria-pressed="${String(store.metric===k)}">
    <span class="stat-top"><span class="stat-icon">${icon(meta.icon,16)}</span>${meta.label}</span>
    <strong title="${k==='charged'?usd(n,true):n}">${meta.format(n)}</strong>
    <span class="stat-bottom">${sub}</span>${spark(d,k)}</button>`;
}
function tick(t) {
  const date=new Date(t);
  const shortRange=['today','24h'].includes(store.range);
  return shortRange ? date.toLocaleTimeString('zh-CN',{timeZone:store.me.zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):time(t,'day').replace('/','.');
}
export function niceStep(max) {
  if(!max) return .25;
  const unit=10**Math.floor(Math.log10(max/4));
  return [1,1.5,2,2.5,3,4,5,6,8,10].find(k=>unit*k>=max/4)*unit||unit*10;
}
export function chart(d,k) {
  const meta=metrics[k],arr=numbers(d,k);
  if (!arr.some(Number.isFinite)||!d.summary.requests) return empty('chart','暂无可分析的数据','切换时间范围或完成第一笔调用。');
  const ceiling=k==='successRate'?1:Math.max(1,niceStep(Math.max(...arr))*4);
  const w=690,ht=190;
  const points=arr.map((n,i)=>n==null?null:[+(i*w/23).toFixed(1),+(ht-n/ceiling*ht).toFixed(1)]);
  const chunks=[];
  for (const p of points) {
    if (!p) {chunks.push([]);continue;}
    if (!chunks.length) chunks.push([]);
    chunks.at(-1).push(p);
  }
  const labels=[0,1,2,3,4].map(i=>h`<span>${meta.axis(ceiling*(4-i)/4)}</span>`);
  const times=[0,4,8,12,16,20,23].map(i=>h`<span>${tick(d.from+d.bucket*i)}</span>`);
  const end=points.filter(Boolean).at(-1);
  return h`<div class="graph metric-${meta.color}"><div class="y-axis">${labels}</div><div class="plot" role="group" aria-label="${meta.label}，24 个时间段">
    <svg viewBox="0 0 690 190" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="main-gradient" x1="0" y1="0" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/></linearGradient></defs>
      ${[0,1,2,3,4].map(i=>h`<path d="M0 ${i*ht/4}H690" fill="none" class="grid-line" stroke-dasharray="4 5" vector-effect="non-scaling-stroke"/>`)}
      ${chunks.filter(c=>c.length).map(c=>c.length===1?h`<circle cx="${c[0][0]}" cy="${c[0][1]}" r="3" fill="currentColor"/>`:h`
        <path d="${line(c)} L${c.at(-1)[0]} ${ht} L${c[0][0]} ${ht}Z" fill="url(#main-gradient)"/>
        <path d="${line(c)}" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`)}
      <line class="hover-line" x1="${end[0]}" x2="${end[0]}" y1="0" y2="190" stroke="currentColor" stroke-opacity="0" stroke-dasharray="3 3"/>
    </svg>
    <span class="chart-dot"></span><output class="chart-tip" hidden></output>
    <div class="positions">${arr.map((n,i)=>h`<button class="spot" type="button" data-index="${i}" data-y="${points[i]?.[1]??-1}" aria-label="${time(d.from+d.bucket*i)} ${meta.format(n)}"></button>`)}</div>
    <div class="x-axis">${times}</div>
  </div></div>`;
}
export function bindChart() {
  const plot=$('.plot');
  if(!plot) return;
  const d=store.overview,k=store.metric,series=numbers(d,k);
  const dot=$('.chart-dot',plot),line=$('.hover-line',plot),tip=$('.chart-tip',plot);
  const spots=[...plot.querySelectorAll('.spot')];
  function point(el,hover=true) {
    const i=+el.dataset.index;
    const x=i/23,y=+el.dataset.y;
    dot.style.left=x*100+'%';dot.style.top=y/190*100+'%';dot.hidden=y<0;
    line.setAttribute('x1',x*690);line.setAttribute('x2',x*690);line.setAttribute('stroke-opacity',hover?'.5':'0');
    tip.hidden=!hover;
    if(!hover) return;
    tip.style.left=Math.max(0,Math.min(plot.clientWidth-164,plot.clientWidth*x-80))+'px';
    tip.style.top=y>90?'4px':'auto';tip.style.bottom=y>90?'auto':'4px';
    show(tip,h`<small>${time(d.from+d.bucket*i)} 起</small><b>${metrics[k].label}　${metrics[k].format(series[i])}</b>`);
  }
  const reset=()=>point(spots.filter(el=>+el.dataset.y>=0).at(-1),false);
  reset();
  plot.addEventListener('pointerleave',reset);
  for (const el of spots) {
    el.onpointerenter=()=>point(el);el.onfocus=()=>point(el);el.onclick=()=>point(el);el.onblur=reset;
  }
}
export const views={home};
export function mounted(route){if(route==='home')bindChart();}
function ring(d) {
  const r=d.summary, total=r.input+r.output;
  const pie=[
    ['普通输入及写入',r.input-r.cached,'#4053f3'],
    ['缓存命中',r.cached,'#ff884f'],['模型输出',r.output,'#28b8a1']
  ];
  let start=0;
  return h`<div class="composition"><div class="ring"><svg viewBox="0 0 130 130" aria-hidden="true">
    <circle cx="65" cy="65" r="55" fill="none" stroke="var(--line)" stroke-width="11"/>
    ${total?pie.map(([,n,c])=>{
      const len=100*n/total,offset=start;start+=len;
      return h`<circle cx="65" cy="65" r="55" fill="none" stroke="${c}" stroke-width="11" pathLength="100" stroke-dasharray="${Math.max(0,len-.65)} 100" stroke-dashoffset="-${offset}" transform="rotate(-90 65 65)"/>`;
    }):''}
  </svg><div><strong>${short(total)}</strong><small>Tokens</small></div></div>
  <dl>${pie.map(([label,n],i)=>h`<div><dt><i class="legend color-${i}"></i>${label}</dt><dd title="${num(n)}">${short(n)}</dd><dd>${total?pct(n/total):'—'}</dd></div>`)}</dl></div>`;
}

function ranking(d) {
  const options=isAdmin()?groups:filterOptions(groups,['model','key']);
  const body=d.groups.length?table([groups[store.group],'请求量','成功率','首字时间','Token','实付费用',''],d.groups.slice(0,6).map((g,i)=>h`<tr>
    <td><span class="with-icon">${logoText(g.name,i)}<b>${g.name}</b></span></td><td>${num(g.requests)}</td><td>${pct(rate(g),2)}</td><td>${ms(g.ttft)}</td><td>${short(g.input+g.output)}</td><td><b>${usd(g.charged)}</b></td>
    <td>${square('drill','right','查看相关请求',g.id)}</td></tr>`)):empty('stack','这段时间还没有请求','完成一次调用后，相关数据会出现在这里。');
  return section('用量排行',body,tabs('group',options,store.group),'rank');
}
export function welcome() {
  const {channels,models,keys}=store.data;
  const opts=[
    [channels?.length,'连接上游','添加渠道','new-channel','network'],
    [models.length,'映射模型与计价','创建模型','new-model','stack'],
    [keys.some(k=>!k.revoked),'生成访问密钥','创建密钥','new-key','key'],
    [false,'发起第一次调用','打开体验台','play','terminal']
  ];
  return h`<div class="welcome panel"><h2>接通你的第一条线路</h2><p>从上游到应用，按顺序完成首次配置。</p><div class="steps">${opts.map(([done,name,label,action,symbol],i)=>h`<div class="step ${done?'complete':''}"><span>${icon(done?'check':symbol,17)}</span><b>${i+1}. ${name}</b>${done?pill('已配置','good'):button(action,label,'','text','',i>0&&!opts[i-1][0])}</div>`)}</div></div>`;
}
export async function home(signal) {
  const d=await api('overview?'+params({range:store.range,group:store.group,project:store.project}),null,signal);
  store.overview=d;
  const s=d.summary;
  const actions=h`${store.data.projects.length>1?select('home-project',{'':'全部项目',...optionMap(store.data.projects)},store.project,'筛选项目'):''}
    ${tabs('range',filterOptions(ranges,['today','7d','30d','month']),store.range)}
    ${button('open-insights','用量分析','chart')}
    ${canEdit()?button('new-key','创建密钥','plus','primary'):''}`;
  const title=heading('用量概览','',actions);
  if(isAdmin() && (!store.data.channels.length || !store.data.models.length || !store.data.keys.some(k=>!k.revoked) || !store.data.hasRequests)) {
    return h`${title}${welcome()}${s.requests?ranking(d):''}
      ${!s.requests?h`<div class="toolbar">${note('请查看所选时间范围和项目。只在完成调用后才会生成用量数据。')}</div>`:''}`;
  }
  return h`${title}<div class="stats">
    ${stat(d,'requests',h`成功 ${num(s.success)} 笔`)}
    ${stat(d,'charged',h`预留 ${usd(s.held)}`)}
    ${stat(d,'successRate',h`失败 ${num(s.failed)} 笔`)}
    ${stat(d,'ttft',h`P95　${ms(s.p95)}`)}
    </div><div class="dash-grid">
    ${section('调用趋势',chart(d,store.metric),select('home-metric',Object.fromEntries(Object.entries(metrics).map(([k,m])=>[k,m.label])),store.metric,'趋势指标','small-select'),'trend')}
    ${section('用量构成',ring(d),square('metric','diagonal','查看 Token 趋势','tokens'),'tokens')}
    </div>${d.totalReview?h`<div class="strip"><span>${icon('alert',17)}<b>${d.totalReview} 笔请求待核对</b><span>用量信息不完整，未自动扣费。</span></span>${button('review-list','查看记录','forward','text')}</div>`:''}
    ${ranking(d)}<p class="caption">按 ${d.zone} 统计 · 成功率排除主动取消与处理中请求 · 首字时间仅统计有内容的成功流式响应</p>`;
}
