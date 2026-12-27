import {h} from './html.js';
import {lines} from './icons.js';

export const stages={investigating:'排查中',identified:'已定位',monitoring:'观察中',resolved:'已结束',scheduled:'计划维护',
  maintaining:'维护中',cancelled:'已取消',published:'公告'};
const severity={operational:'运行正常',unknown:'样本不足',maintenance:'维护中',degraded:'性能下降',unavailable:'不可用'};
const headline={operational:'各项服务运行正常',unknown:'部分服务样本不足',maintenance:'正在进行计划维护',degraded:'部分服务表现下降',unavailable:'部分服务暂不可用'};
const glyph=(name,w=16)=>h`<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${lines[name]}"/></svg>`;
const pct=n=>n==null?'样本不足':n.toFixed(2)+'%';
const band=n=>n==null?'unknown':n<50?'unavailable':n<98?'degraded':'operational';
function date(ts,zone){
  return new Intl.DateTimeFormat('zh-CN',{timeZone:zone,hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(ts);
}
function motif(){
  return h`<svg class="svc-motif" viewBox="0 0 402 151" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    ${Array.from({length:13},(_,i)=>h`<path d="M -8 ${138+i*6} C 68 ${129+i*6} 66 ${13+i*5} 137 ${13+i*5} S 192 ${116+i*4} 241 ${116+i*4} Q 283 ${116+i*4} 329 ${30+i*4}" fill="none" stroke="currentColor" stroke-width="1.4" opacity="${i===0?.75:.22+i*.015}"/>`)}
    <circle cx="350" cy="22" r="21" fill="currentColor" opacity=".11"/>
    <circle cx="350" cy="22" r="8" fill="#ff8047"/>
  </svg>`;
}
function timeline(n,zone){
  const event=u=>h`<div class="svc-update"><span>${stages[u.stage]} · ${date(u.at,zone)}</span><p>${u.message}</p></div>`;
  return h`<article class="svc-post" id="${n.id}">
    <div class="svc-between"><h3>${n.title}</h3><strong class="svc-stamp" data-state="${n.ongoing?n.severity:n.stage}">${stages[n.stage]}</strong></div>
    ${n.kind==='maintenance'?h`<p class="svc-period">${glyph('calendar')}${date(n.start,zone)} — ${date(n.end,zone)}</p>`:''}
    ${n.labels.length?h`<div class="svc-targets">${n.labels.map(label=>h`<span>${label}</span>`)}</div>`:''}
    ${event(n.updates[0])}
    ${n.updates.length>1?h`<details><summary>此前 ${n.updates.length-1} 条进展</summary>${n.updates.slice(1).map(event)}</details>`:''}
  </article>`;
}
function component(d,s,selected){
  return h`<div class="svc-item">
    <div class="svc-between"><h3>${s.label}</h3>
      <b class="svc-flag" data-state="${s.status}"><i></i>${severity[s.status]}</b></div>
    <div class="svc-numbers">
      <span>30 天成功率 <b>${pct(s.success)}</b></span>
      <span>近 2 小时样本 <b>${pct(s.recent)}</b></span>
      ${d.timing&&s.ttft_p90_ms!=null?h`<span>首字 P90 <b>${s.ttft_p90_ms} ms</b></span>`:''}
    </div>
    <div class="svc-strips" role="group" aria-label="${s.label} 30 天成功率">
      ${s.history.map((v,i)=>h`<button type="button" data-day="${d.dates[i]}" data-result="${pct(v)}" data-state="${band(v)}"
        tabindex="${selected===d.dates[i]?0:-1}" aria-pressed="${selected===d.dates[i]}" aria-label="${d.dates[i]} ${pct(v)}" title="${d.dates[i]} · ${pct(v)}"></button>`)}
    </div>
    <div class="svc-between svc-axis"><span>${d.dates[0].slice(5)}</span>
      <output class="svc-reading">${selected} · ${pct(s.history[d.dates.indexOf(selected)])}</output>
      <span>今天</span></div></div>`;
}
export function statusView(d,preview=false,selection=null){
  const selected=d.dates.includes(selection)?selection:d.dates.at(-1);
  const top=d.notices.filter(n=>n.ongoing||n.stage==='scheduled');
  const rest=d.notices.filter(n=>!top.includes(n));
  const label=d.services.length===1&&d.status==='unavailable'?'服务暂不可用':d.services.length===1&&d.status==='unknown'?'正在收集运行样本':headline[d.status];
  return h`<div class="service-hub">
    <div class="svc-header svc-between">
      <div class="svc-title"><img src="/mark.svg" alt="" width="34" height="34"><b>${d.title}</b></div>
      <div class="svc-links">${d.support&&!preview?h`<a href="${d.support}" rel="noopener noreferrer" target="_blank">获取帮助 ${glyph('right')}</a>`:''}
        ${preview?h`<span>访客预览</span>`:h`<a href="/status.atom" class="svc-atom">${glyph('layers')} 订阅动态</a>`}</div>
    </div>
    <div class="svc-hero" data-state="${d.status}">
      ${motif()}
      <div class="svc-headline">
        <p class="svc-indicator"><i></i> 服务状态</p>
        <h1>${label}</h1>
        ${d.intro?h`<p class="svc-about">${d.intro}</p>`:''}
        <p class="svc-time">${date(d.generated,d.zone)} 更新 · ${d.zone}</p>
      </div>
    </div>
    ${top.length?h`<section class="svc-box">${top.map(n=>timeline(n,d.zone))}</section>`:''}
    <div class="svc-between svc-history-head"><h2>服务表现</h2>
      <label>查看日期 <select aria-label="查看日期" name="service-day">${d.dates.slice().reverse().map(date=>h`<option value="${date}" ${selected===date?'selected':''}>${date}</option>`)}</select></label></div>
    <section class="svc-box">
      ${d.services.map(s=>component(d,s,selected))}
      <div class="svc-legend">${['operational','degraded','unavailable','unknown'].map((s,i)=>h`<span data-state="${s}"><i></i>${['≥ 98%','50% 至 98% 以下','< 50%','样本不足'][i]}</span>`)}</div>
    </section>
    <details class="svc-how" id="status-help"><summary>如何理解这些数字</summary>
      <p>每次请求只看最终结果。自动切换后完成算成功。排除用户取消、输入计数、常见客户端格式错误和受理前拒绝的请求。样本少于 ${d.sample_minimum} 条时不展示比率。每天按 ${d.zone} 划分。</p>
      <p>最近表现取过去 2 小时该服务最近 200 条记录中的有效样本。${d.timing?'首字 P90 表示 90% 的有效流式成功样本在此时间内开始输出，以 10 毫秒为单位向上取整。':''}无可用线路或样本成功率低于 50% 时显示不可用，低于 98% 时提示表现下降。人工故障和维护通告也参与当前状态判断。</p>
      <p>这份报告反映实际受理的请求及当前线路快照，不能衡量整站离线时间。近 30 天成功率按总请求量计算。</p>
    </details>
    <h2>近期动态</h2>
    ${rest.length?h`<section class="svc-box">${rest.map(n=>timeline(n,d.zone))}</section>`:h`<div class="svc-box svc-empty">暂无其他公告</div>`}
    <div class="svc-tail svc-between"><span>Powered by NiceAPI</span>${preview?'':h`<div class="svc-links"><a href="/status.json">JSON</a><a href="/status">刷新状态</a></div>`}</div>
  </div>`;
}
export function renderSite(d){
  return h`<!doctype html><html lang="zh-CN"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="color-scheme" content="light dark"><title>${d.title} · 服务状态</title>
    <link rel="icon" href="/mark.svg"><link rel="stylesheet" href="/status.css">
    <link rel="alternate" type="application/atom+xml" href="/status.atom" title="服务动态">
    </head><body class="status-site"><main id="service">${statusView(d)}</main>
    <script type="module" src="/status-live.js"></script></body></html>`;
}

export function pickDate(root,value){
  const hub=root.closest('.service-hub');
  if(!hub)return;
  const select=hub.querySelector('select[name=service-day]');
  select.value=value;
  for(const row of hub.querySelectorAll('.svc-item')){
    for(const marker of row.querySelectorAll('[data-day]')){
      const active=marker.dataset.day===value;
      marker.setAttribute('aria-pressed',String(active));
      marker.tabIndex=active?0:-1;
      if(active)row.querySelector('.svc-reading').textContent=value+' · '+marker.dataset.result;
    }
  }
}
export function bindStatus(target){
  target.addEventListener('change',e=>{
    if(e.target.name==='service-day')pickDate(e.target,e.target.value);
  });
  target.addEventListener('click',e=>{
    const el=e.target.closest('[data-day]');
    if(el?.closest('.service-hub'))pickDate(el,el.dataset.day);
  });
  target.addEventListener('keydown',e=>{
    const el=e.target.closest('.service-hub [data-day]');
    if(!el)return;
    const next=({ArrowLeft:el.previousElementSibling,ArrowRight:el.nextElementSibling,
      Home:el.parentElement.firstElementChild,End:el.parentElement.lastElementChild})[e.key];
    if(!next?.dataset?.day)return;
    e.preventDefault();
    pickDate(el,next.dataset.day);
    next.focus({preventScroll:true});
  });
}
