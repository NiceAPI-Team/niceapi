import {$,$$,h,show,icon,num,pct,short,time,ms,usd,empty} from './ui.js';
import {line,niceStep} from './overview.js';

const cash=n=>usd(n);
const speed=n=>n==null?'—':num(n,1)+' t/s';
const measures={
  charged:['实付费用','money',cash],requests:['请求量','network',short],tokens:['Token 用量','stack',short],
  ttft:['平均首字','bolt',ms],tps:['生成速度','pulse',speed]
};
const read=(d,k)=>d?.summary[k]??null;
function delta(n,prior){
  if(n==null||prior==null)return '无可比数据';
  if(!prior)return n?'本期新增':'持平';
  if(n===prior)return '持平';
  return (n>prior?'↗ ':'↘ ')+pct(Math.abs(n-prior)/prior);
}
export function cards(d,active){
  return h`<div class="panel measure-strip">${Object.entries(measures).map(([id,[label,symbol,fmt]])=>{
    const n=read(d,id),before=read(d.previous,id);
    return h`<button type="button" data-action="inspect-metric" data-value="${id}" aria-pressed="${String(id===active)}">
      <span>${icon(symbol,16)}${label}</span><strong title="${id==='charged'?usd(n,true):n}">${fmt(n)}</strong>
      <small>${d.previous?delta(n,before):'全部时间'}</small>
    </button>`;
  })}</div>`;
}
function plotPath(series,limit,prior){
  const chunks=[];
  for(const [i,v] of series.entries()){
    if(v==null){chunks.push([]);continue;}
    if(!chunks.length)chunks.push([]);
    chunks.at(-1).push([i*30,Math.round(1700-1700*v/limit)/10]);
  }
  return chunks.filter(c=>c.length).map(c=>{
    if(c.length===1)return h`<circle cx="${c[0][0]}" cy="${c[0][1]}" r="3" fill="currentColor"/>`;
    const path=line(c);
    return h`${prior?'':h`<path d="${path} L${c.at(-1)[0]} 170 L${c[0][0]} 170Z" fill="url(#area)"/>`}
      <path d="${path}" fill="none" vector-effect="non-scaling-stroke" stroke="currentColor" stroke-width="${prior?1.8:2.35}" stroke-dasharray="${prior?'5 5':'none'}" stroke-linecap="round"/>`;
  });
}
const at=(d,i)=>Math.min(d.to-1,d.from+i*d.bucket);
const exact=(key,n)=>key==='charged'?usd(n,true):['requests','tokens'].includes(key)?num(n):measures[key][2](n);
export function comparison(d,key){
  const [label,,format]=measures[key];
  const a=d.points.map(p=>p[key]),b=d.previous?.points.map(p=>p[key])??[];
  const valid=[...a,...b].filter(Number.isFinite);
  if(!valid.length||!d.summary.requests&&!d.previous?.summary.requests)return empty('chart','暂无可比较的样本','换一个指标或调整时间范围。');
  const limit=niceStep(Math.max(...valid))*4;
  const tick=t=>(d.to-d.from>172800000?time(t,'day'):time(t,'clock').slice(0,5));
  return h`<div class="graph compare-graph"><div class="y-axis">${[4,3,2,1,0].map(i=>h`<span>${format(limit*i/4)}</span>`)}</div>
    <div class="plot" role="group" aria-label="${label}，24 个等长时段">
      <svg viewBox="0 0 690 170" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".21"/><stop offset="1" stop-color="currentColor" stop-opacity=".01"/></linearGradient></defs>
        ${[0,42.5,85,127.5,170].map(y=>h`<path d="M0 ${y}H690" class="grid-line" fill="none" vector-effect="non-scaling-stroke" stroke-dasharray="4 4"/>`)}
        <g class="past">${plotPath(b,limit,true)}</g>${plotPath(a,limit,false)}
        <line x1="0" y1="0" x2="0" y2="170" stroke="currentColor" opacity="0" stroke-dasharray="3 3"/>
      </svg>
      <span class="chart-dot" hidden></span><output class="chart-tip" hidden></output>
      <div class="positions">${d.points.map((r,i)=>h`<button class="spot" data-y="${a[i]==null?-1:100-a[i]*100/limit}" type="button"
        aria-label="${time(at(d,i))} 起，${label} ${exact(key,a[i])}${b.length?'，前期 '+exact(key,b[i]):''}"></button>`)}</div>
      <div class="x-axis">${[0,5,9,14,18,23].map(i=>h`<span>${tick(at(d,i))}</span>`)}</div>
    </div></div>`;
}
export function bindComparison(d,key){
  const plot=$('.compare-graph .plot');
  if(!plot)return;
  const tip=$('.chart-tip',plot),dot=$('.chart-dot',plot),bar=$('line',plot);
  function clear(){tip.hidden=true;dot.hidden=true;bar.setAttribute('opacity','0');}
  const point=(data,i,prior)=>h`<small class="${prior?'past':''}">${time(at(data,i))} 起</small><b>${exact(key,data.points[i][key])}</b>`;
  plot.onpointerleave=clear;
  $$('.spot',plot).forEach((el,i)=>{
    const x=i/23;
    el.onblur=clear;
    el.onclick=el.onpointerenter=el.onfocus=()=>{
      const y=Number(el.dataset.y);
      dot.hidden=y<0;dot.style.left=x*100+'%';dot.style.top=y+'%';
      bar.setAttribute('x1',i*30);bar.setAttribute('x2',i*30);bar.setAttribute('opacity','.45');
      show(tip,h`${point(d,i,false)}${d.previous?point(d.previous,i,true):''}`);
      tip.hidden=false;
      tip.style.left=Math.max(0,Math.min(plot.clientWidth-tip.offsetWidth,plot.clientWidth*x+(x>.5?-tip.offsetWidth-12:12)))+'px';
      tip.style.top='4px';
    };
  });
}
