import {h,$,store,show,icon,api,params,time,num,short,pct,ms,usd,isAdmin,optionMap,table,empty,
  heading,section,def,tabs,pill,button,square,select,field,input,form,foot,note,dialog,close,ranges} from './ui.js';
import {endpointLabels,logStates,title,chargeOptions,streamOptions,exportSheet} from './logs.js';
import {cards,comparison,bindComparison} from './compare-chart.js';

const sorts={charged:'实付最高',growth:'费用增加最多',requests:'请求最多',tokens:'用量最多',refunded:'退款最多',failed:'失败最多',ttft:'平均首字最慢',cached:'缓存读取最多'};
const dimensions=()=>({model:'模型',key:'密钥',endpoint:'接口',...(isAdmin()?{channel:'渠道',project:'项目'}:{})});
const info=()=>store.analysis??={range:'7d',group:'model',sort:'charged'};
const defaults=()=>{store.analysis={range:'7d',group:'model',sort:'charged'};};
let metric='charged',data=null;
const common=()=>{
  const {sort,group,basis,page,limit,...filters}=info();
  return filters;
};
const move=(changes={})=>{
  Object.assign(info(),{page:1},changes);
  return store.render(false);
};
const jump=(route,changes={})=>{
  Object.assign(info(),{page:1},changes);
  return store.go(route);
};
const names={model:'模型',endpoint:'接口',project:'项目',channel:'渠道',key:'密钥',stream:'输出',status:'状态',charge:'账单条件',error:'错误码',q:'搜索',id:'请求',missingChannel:'无渠道'};
function choices(){
  const d=store.data;
  return {
    model:{'':'全部模型',...optionMap(d.models,'name')},endpoint:{'':'全部接口',...endpointLabels},
    ...(isAdmin()?{project:{'':'全部项目',...optionMap(d.projects)},channel:{'':'全部渠道',...optionMap(d.channels)}}:{}),
    key:{'':'全部密钥',...Object.fromEntries(d.keys.map(k=>[k.id,k.name+' · '+k.prefix]))},
    stream:streamOptions,status:{'':'所有状态',...logStates},charge:chargeOptions
  };
}
function toolbar(credit=false){
  const f=info(),opts=choices();
  const active=Object.keys(names).filter(k=>f[k]!=null&&f[k]!=='');
  const label=k=>Object.hasOwn(opts[k]||{},f[k])?opts[k][f[k]]:f[k];
  return h`<div class="toolbar insight-tools">
    ${select('analysis-range',ranges,f.range,'分析范围')}
    ${f.range==='custom'?button('analysis-filter',f.from+' 至 '+f.to,'calendar','small'):''}
    ${button('analysis-filter','筛选'+(active.length?' · '+active.length:''),'filter')}
    ${active.map(k=>h`<button type="button" class="filter-tag" data-action="analysis-clear" data-value="${k}" aria-label="清除${names[k]}">
      <span>${names[k]}${k==='missingChannel'?'':' · '+label(k)}</span>${icon('cross',13)}</button>`)}
    ${active.length>1?button('analysis-reset','重置','','text'):''}
    ${credit?h`<div class="end">${tabs('basis',{posted:'按到账时间',original:'按原请求时间'},f.basis||'posted')}</div>`:
      h`<small class="end">${store.me.zone} · 按请求开始时间</small>`}
  </div>`;
}
function picker(custom=false){
  const f=info(),today=store.data.date;
  dialog('筛选分析范围',form('analysis-filter',h`
    ${field('统计周期',select('arange',ranges,custom?'custom':f.range,'统计周期'))}
    <div class="insight-fields" id="dates" ${custom||f.range==='custom'?'':'hidden'}>
      ${field('开始日期',input('from',f.from||today,'','date',true))}
      ${field('结束日期',input('to',f.to||today,'','date',true))}
    </div>
    <div class="insight-fields">
      ${Object.entries(choices()).map(([k,map])=>field(names[k],select(k,map,f[k],names[k])))}
      ${field('关键词',input('q',f.q,'模型、密钥名、编号或错误码'))}
      ${field('指定错误码',input('error',f.error,'例如 upstream_503'))}
    </div>
    ${note('按 '+store.data.zone+' 统计。自定义日期包含结束日期当天，跨度最多一年。')}`,
    foot('应用筛选',button('analysis-reset','重置','','ghost'))));
}
function pager(d,count){
  const pages=Math.max(1,Math.ceil(count/d.size));
  if(pages<=1&&d.page===1)return '';
  return h`<div class="pager"><small>共 ${num(count)} 项</small><div class="actions">
    ${button('analysis-page','上一页','left','small',d.page-1,d.page===1)}
    <small>${d.page} / ${pages}</small>${button('analysis-page','下一页','','small',d.page+1,d.page>=pages)}
  </div></div>`;
}
const span=d=>time(d.from)+' – '+time(Math.max(d.from,d.to-1));

function account(d){
  const s=d.summary,known=s.costSamples>0;
  return section('账单核对',h`<div class="check-bill">
    <div class="net-pay"><small>实付费用</small><strong>${usd(s.charged,true)}</strong></div>
    <dl>${def('原计费',usd(s.gross,true))}
      ${def(button('analysis-refunds','原请求退款','right','text','original'),usd(s.refunded,true))}
      ${def('预留中',usd(s.held,true))}
      ${s.uncovered?def('超出预留未扣',usd(s.uncovered,true)):''}
    </dl>
    ${isAdmin()?h`<dl>${def('已知采购成本',known?usd(s.cost,true):'—')}
      ${def('可核算毛利',known?usd(s.margin,true):'—')}</dl>
      <small>采购价覆盖 ${num(s.costSamples)} / ${num(s.requests)} 笔，仅对已知成本请求计算毛利。</small>`:
      h`<small>实付已扣除原请求的历次退款。预留中的金额会在结算时调整。</small>`}
    <button type="button" class="posting" data-action="analysis-refunds" data-value="posted">
      本期到账 ${num(d.posted.n)} 笔 <b>${usd(d.posted.amount,true)}</b>${icon('right',15)}</button>
  </div>`,pill('USD','blue'),'analysis-bill');
}
function breakdown(d){
  const left=dimensions()[d.group];
  const name=r=>d.group==='endpoint'?endpointLabels[r.id]||r.id:r.name;
  const rows=d.groups.map((r,i)=>h`<tr>
    <td><button type="button" data-action="focus-analysis" data-value="${i}" class="focus-analysis" title="筛选此${left}">${name(r)} ${icon('filter',13)}</button></td>
    <td>${num(r.requests)}<small class="sub">失败 ${num(r.failed)}</small></td>
    <td>${pct(r.successRate,2)}</td><td>${ms(r.ttft)}</td><td>${r.tps==null?'—':num(r.tps,1)}</td>
    <td title="${num(r.tokens)}">${short(r.tokens)}<small class="sub">命中 ${pct(r.cacheRatio)}</small></td>
    <td title="${usd(r.refunded,true)}">${usd(r.refunded)}</td>
    <td title="${usd(r.charged,true)}"><b>${usd(r.charged)}</b>${d.previous?h`<span class="sub" title="前期 ${usd(r.previous,true)}">${r.growth?((r.growth>0?'+':'')+usd(r.growth)):'持平'}</span>`:''}</td>
    ${isAdmin()?h`<td title="已知成本 ${num(r.costSamples)} / ${num(r.requests)} 笔">${usd(r.margin)}</td>`:''}
    <td>${square('inspect-requests','right','查看相关请求',i)}</td></tr>`);
  const head=h`<div class="actions">${tabs('breakdown',dimensions(),d.group)}
    ${select('analysis-sort',sorts,d.sort,'分组排序','small-select')}</div>`;
  return section('分组对比',h`${table([left,'请求量','成功率','平均首字','Token/s','Token','退款','实付'+(d.previous?' / 变化':''),...(isAdmin()?['可核算毛利']:[]),''],rows,'study-groups')}
    <div class="pocket-study">${d.groups.map((r,i)=>h`<article>
      <div>${button('focus-analysis',name(r),'filter','text',i)}
        <strong title="${usd(r.charged,true)}">${usd(r.charged)}</strong></div>
      <small>${num(r.requests)} 笔 · 成功 ${pct(r.successRate,2)} · 首字 ${ms(r.ttft)} · ${seconds(r.tps)} t/s</small>
      <small>${short(r.tokens)} tokens · 命中 ${pct(r.cacheRatio)} · 已退 ${usd(r.refunded)}</small>
      <div><small>${isAdmin()?'可核算毛利 '+usd(r.margin):'失败 '+num(r.failed)+' 笔'}</small>
        ${button('inspect-requests','查请求','right','text',i)}</div>
    </article>`)}</div>
    ${pager(d,d.count)}`,head,'study-card');
}
const seconds=n=>n==null?'—':num(n,2);
function distribution(d){
  const row=(name,k,format)=>{
    const s=d.quality[k];
    return h`<tr><td>${name}</td><td>${num(s.n)}</td>${['p10','p50','p90','p95','p99'].map(x=>h`<td>${format(s[x])}</td>`)}</tr>`;
  };
  const s=d.summary;
  const body=h`<div class="service-summary">
      <span>成功率 <b>${pct(s.successRate,2)}</b></span><span>失败或中断 <b>${num(s.failed)}</b></span>
      <span>主动取消 <b>${num(s.cancelled)}</b></span>
      ${isAdmin()?h`<span>切换后成功 <b>${num(s.rescued)} / ${num(s.switched)}</b></span>`:''}
    </div>
    ${table(['指标','样本','P10','P50','P90','P95','P99'],[row('首字','ttft',ms),row('全程','elapsed',ms),row('Token/s','tps',seconds)],'distribution')}
    <p class="study-foot">成功率仅比较已成功、失败和中断的请求。分位值只统计有效的成功样本。速度来自多段流式输出。</p>`;
  return section('响应质量',body,pill(num(s.streams)+' 笔流式'));
}
function cache(s){
  const types=[['未缓存',s.input-s.cached-s.writes-s.write1h],['读取',s.cached],['短期写入',s.writes],['1 小时写入',s.write1h]];
  let offset=0;
  return section('输入缓存',h`<div class="read-mix"><strong>${pct(s.cacheRatio,2)}</strong><small>命中 Token / 全部输入</small>
    <svg viewBox="0 0 100 5" preserveAspectRatio="none" role="img" aria-label="输入构成">
      ${types.map(([,n],i)=>{
        const x=offset,w=s.input?100*n/s.input:0;offset+=w;
        return h`<rect class="mix-${i}" x="${x}" y="0" width="${w}" height="5"/>`;
      })}</svg>
    <dl>${types.map(([label,n],i)=>def(h`<i class="mix-${i}"></i>${label}`,num(n)))}</dl>
    <small>${num(s.cacheHits)} 笔有读取命中，共 ${num(s.usageSamples)} 笔提供用量。</small>
  </div>`,pill(short(s.input)+' 输入'));
}

function heatmap(d){
  const values=d.traffic,max=Math.max(...values),days=['一','二','三','四','五','六','日'];
  const label=i=>'周'+days[Math.floor(i/24)]+' '+String(i%24).padStart(2,'0')+' 时 · '+num(values[i])+' 笔';
  return section('请求高峰',h`<div class="traffic">
    <div class="hours"><span></span>${values.slice(0,24).map((_,i)=>h`<span>${i%3?'':i}</span>`)}</div>
    ${days.map((name,i)=>h`<div><span>${name}</span>${values.slice(i*24,(i+1)*24).map((v,j)=>{
      const idx=i*24+j;
      return h`<button type="button" class="heat-${max?Math.ceil(v/max*6):0}" data-index="${idx}" tabindex="${idx===0?0:-1}"
        aria-label="${label(idx)}" title="${label(idx)}"></button>`;
    })}</div>`)}
    <output id="traffic-info">${max?'最高 · '+label(values.indexOf(max)):'暂无请求'}</output>
    <small>按账单时区汇总同一星期和小时的请求。可用方向键查看。</small></div>`,pill(d.zone));
}
function errors(d){
  const s=d.summary;
  const body=d.errorCount?h`<div class="issue-groups">${d.errors.map(e=>h`<button type="button" data-action="inspect-error" data-value="${e.code}">
      <span><b>${title[e.code]||e.code}</b><small>${e.code} · 最近 ${time(e.last)}</small></span>
      <b>${num(e.n)}</b>${icon('right',15)}</button>`)}</div>
    <p class="study-foot">按最终错误码汇总，含待核对及取消。列出最常见的 12 类。</p>`:
    empty('check','未记录错误码','该范围内没有带错误码的请求。');
  return section('错误分布',body,s.review?button('inspect-review',num(s.review)+' 笔待核对','alert','text'):pill(num(d.errorCount)+' 笔'));
}
function graph(d){
  const key=Object.fromEntries([['charged','实付费用'],['requests','请求量'],['tokens','Token 用量'],['ttft','平均首字'],['tps','生成速度']])[metric];
  return h`${cards(d,metric)}
    <div class="study-grid">
      ${section(key+'趋势',h`<div class="periods"><small>本期　${span(d)}</small>
        ${d.previous?h`<small>前期　${span(d.previous)}</small>`:''}
        </div>${comparison(d,metric)}`,square('analysis-help','info','查看统计口径'),'trend')}
      ${account(d)}
    </div>`;
}
async function insights(signal){
  const d=await api('insights?'+params(info()),null,signal);
  signal.throwIfAborted();
  data=d;
  return h`${heading('用量分析','',h`${button('go','概览','left','','home')}${button('analysis-refunds','退款流水','audit','', 'posted')}
    ${button('inspect-requests','查看请求','receipt','primary')}`)}
    ${toolbar()}
    <div class="study"><div class="study" id="trend-inspect">${graph(d)}</div>
      ${d.count?breakdown(d):empty('chart','没有符合条件的请求','请尝试扩大时间范围。',button('analysis-reset','重置范围'))}
      ${d.summary.requests?h`<div class="study-grid">${distribution(d)}${cache(d.summary)}</div>
        <div class="study-grid">${heatmap(d)}${errors(d)}</div>`:''}
    </div>`;
}
async function refunds(signal){
  const d=await api('refunds?'+params(info()),null,signal);
  const isOriginal=info().basis==='original';
  const actions=h`${button('analysis-back','用量分析','chart')}${button('credit-csv','导出 CSV','download','primary',params({...common(),basis:info().basis}),!d.n||d.n>10000)}`;
  return h`${heading('退款流水','选择对账日期，按原请求查看完整收据。',actions)}
    ${toolbar(true)}
    <div class="ledger-totals"><span>退款合计 <b>${usd(d.amount,true)}</b></span><span>退款笔数 <b>${num(d.n)}</b></span><span>涉及请求 <b>${num(d.requests)}</b></span></div>
    <section class="panel">${d.rows.length?table(['到账时间','原请求','模型 / 接口','密钥 / 项目',...(isAdmin()?['渠道']:[]),'退回费用',''],d.rows.map(r=>h`
      <tr tabindex="0" data-action="receipt" data-value="${r.request}">
        <td>${time(r.at,'long')}<small class="sub">${r.id}</small></td><td>${time(r.started,'long')}<small class="sub">${r.request}</small></td>
        <td>${r.model}<small class="sub">${endpointLabels[r.endpoint]||r.endpoint}</small></td>
        <td>${r.keyName}<small class="sub">${r.projectName}</small></td>
        ${isAdmin()?h`<td>${r.channelName||'—'}</td>`:''}<td><b>${usd(r.amount,true)}</b></td>
        <td>${square('receipt','right','查看收据',r.request)}</td>
      </tr>`),'credit-table'):empty('receipt','没有符合条件的退款','可以调整日期依据或筛选条件。')}
      <div class="pocket-credits">${d.rows.map(r=>h`<button type="button" data-action="receipt" data-value="${r.request}">
        <span><b>${r.model}</b> <strong>${usd(r.amount,true)}</strong></span>
        <small>到账 ${time(r.at,'long')} · 原请求 ${time(r.started)}</small>
        <small>${r.projectName} · ${r.keyName}${r.channelName?' · '+r.channelName:''}</small>
        <span><code>${r.id}</code> ${icon('right',15)}</span>
      </button>`)}</div>
      ${pager(d,d.n)}
    </section>
    ${note((isOriginal?'统计本期发起的请求对应的历次退款。':'统计本期退回的金额，原请求可以发生在更早的日期。')+
      '原请求实付已扣除退款，请勿再次相减。预留释放不计入退款。'+(d.n>10000?'请缩小范围至一万笔以内再导出。':''))}
  `;
}

function focus(i){
  const r=data?.groups[Number(i)];
  if(i===''||!r)return {};
  return r.id==null?{missingChannel:'1',channel:''}:{[data.group]:r.id,...(data.group==='channel'?{missingChannel:''}:{})};
}
function rows(extra={}){
  return store.logs({project:'',...common(),...extra,page:1});
}
export const views={insights,refunds};
export const actions={
  'open-insights':()=>{defaults();return jump('insights',{range:store.range,group:store.group,project:store.project});},
  'analyze-log':()=>{defaults();return jump('insights',{...store.log,page:1});},
  'open-refunds':basis=>{defaults();return jump('refunds',{...store.log,page:1,basis:basis||'posted'});},
  'analysis-refunds':basis=>jump('refunds',{basis}),
  'analysis-back':()=>jump('insights'),
  'analysis-page':page=>move({page:+page}),
  'analysis-filter':()=>picker(),
  'analysis-reset':()=>{close();defaults();return move();},
  'analysis-clear':k=>move({[k]:''}),
  'analysis-help':()=>dialog('统计口径',h`<div class="dialog-body">
    <p>近 7 天、近 30 天和本月从首日零时到现在。前期使用前一段同样数量的自然日，最后一天仅计算同样的已过时长。近 24 小时对比此前 24 小时。</p>
    <p>曲线把各自时间段均分为 24 份。没有速度与首字样本的区间留空。金额和合计根据当前已结算数据计算，后续核对或退款会更新结果。</p>
    <p>缓存命中率等于读取量除以全部输入量。输入包含缓存读取和写入。生成速度以成功流的每笔持续生成速度作算术平均。</p>
    ${note('请求在通过身份和预算检查、进入转发环节后计入。按最终选中的渠道归类，一次切换仍只算一笔请求。')}
  </div>`),
  'inspect-metric':key=>{
    metric=key;show($('#trend-inspect'),graph(data));bindComparison(data,key);
    $('.measure-strip [aria-pressed=true]').focus({preventScroll:true});
  },
  'focus-analysis':i=>{scrollTo(0,0);return move(focus(i));},
  'inspect-requests':i=>rows(focus(i)),
  'inspect-error':error=>rows({error}),
  'inspect-review':()=>rows({status:'review'}),
  'credit-csv':query=>exportSheet(query,true),
  breakdown:group=>move({group}),
  basis:basis=>move({basis})
};
export function change(el){
  if(el.name==='arange')$('#dates').hidden=el.value!=='custom';
  if(el.name==='analysis-range'){
    if(el.value!=='custom')return move({range:el.value});
    el.value=info().range;picker(true);
  }
  if(el.name==='analysis-sort')return move({sort:el.value});
}
export const forms={
  'analysis-filter':(_,{arange:range,from,to,...filters})=>{
    if(range==='custom'&&(from>to||Date.parse(to)-Date.parse(from)>366*86400000))throw new Error('请选择不超过一年的有效日期范围');
    close();
    const {group,sort,basis}=info();
    store.analysis={group,sort,basis,range,...filters,...(range==='custom'?{from,to}:{})};
    return move();
  }
};
export function mounted(route){
  if(route!=='insights')return;
  bindComparison(data,metric);
  const cells=Array.from(document.querySelectorAll('.traffic button'));
  const shifts={ArrowUp:-24,ArrowDown:24,ArrowLeft:-1,ArrowRight:1};
  let selected=cells[0];
  cells.forEach((el,i)=>{
    el.onpointerenter=el.onfocus=()=>{$('#traffic-info').textContent=el.title;};
    el.onclick=()=>{el.focus();el.onfocus();};
    el.onkeydown=e=>{
      if(!Object.hasOwn(shifts,e.key))return;
      e.preventDefault();
      const next=cells[i+shifts[e.key]];
      if(!next)return;
      selected.tabIndex=-1;selected=next;next.tabIndex=0;next.focus();
    };
  });
}
export function clear(){metric='charged';data=null;delete store.analysis;}
