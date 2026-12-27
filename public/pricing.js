import {$,$$,h,show,store,api,button,square,icon,searchBox,pill,table,select,optionMap,tabs,note,empty,dialog,form,foot,field,input,submit,params,
  toggle,checkOf,confirmAction,time,num,modelByName,kinds,toast,usd,def} from './ui.js';
import {micro,printed,analyse,adjust,cells,readCell,setCell} from './price-rules.js';

const tabsList={tokens:'按 Token',request:'按次',variants:'按规格',free:'免费'};
const filters={'':'全部模型',changed:'已改价',risk:'成本需核对',selected:'已勾选'};
const releaseStates={scheduled:'待生效',applied:'已生效',conflict:'待核对',cancelled:'已取消'};
const badges={scheduled:'blue',applied:'good',conflict:'warn',cancelled:'neutral'};
const calendarTime=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
const pageSize=24;
let board,confirmation,lastQuery,release,serial=0;
const amounts=value=>{
  const v=BigInt(value),d=(v<0n?-v:v).toString().padStart(10,'0');
  return (v<0n?'−':'')+'$'+(d.slice(0,-9)+'.'+d.slice(-9)).replace(/\.?0+$/,'');
};
const dirty=()=>board.rows.filter(r=>r.dirty);
const selected=()=>board.rows.filter(r=>r.selected&&r.rate.mode===board.mode);
function refresh(row){
  row.stats=analyse(row.model,row.rate);
  row.dirty=row.stats.some(c=>micro(c.unitPrice)!==micro(readCell(row.model.rate,c)));
  row.error=row.stats.some(c=>c.invalid);
  row.loss=row.stats.some(c=>c.loss);
  row.unknown=row.stats.some(c=>c.unknown);
  row.margin=row.stats.reduce((p,c)=>c.margin==null?p:p==null?c.margin:Math.min(c.margin,p),null);
  return row;
}
function fresh(){
  const rows=store.data.models.map((model,i)=>refresh({model,i,rate:structuredClone(model.rate),selected:false}));
  const mode=Object.keys(tabsList).find(t=>rows.some(r=>r.rate.mode===t))||'tokens';
  return {rows,mode,reason:'',q:'',filter:'',page:1,when:'now',scheduled:'',action:'adjust',percent:'10',undo:null};
}
function filtered(){
  const {q,filter,mode}=board;
  return board.rows.filter(r=>r.rate.mode===mode&&r.model.name.toLowerCase().includes(q.toLowerCase().trim())&&
    (!filter||filter==='selected'&&r.selected||filter==='risk'&&(r.loss||r.unknown)||filter==='changed'&&r.dirty));
}
function badge(row){
  if(row.error)return pill('单价值无效','bad');
  if(row.loss)return pill('有倒挂','bad');
  if(row.unknown)return pill('成本未齐','warn');
  return row.margin==null?pill('无成本'):pill('最低 '+num(row.margin,2)+'%','good');
}
function subline(cell){
  if(cell.invalid)return '请核对单价';
  if(cell.unknown)return cell.cost==null?'成本未知':'已知最高 $'+cell.cost;
  return '成本 $'+cell.cost;
}
function priceCell(row,cell,i){
  const origin=readCell(row.model.rate,cell);
  return h`<label class="sheet-cell ${cell.invalid||cell.loss?'negative':''} ${micro(origin)!==micro(cell.unitPrice)?'changed':''}">
    <span class="sheet-label">${cell.label}</span><input data-row="${row.i}" data-dim="${i}" inputmode="decimal" value="${cell.unitPrice}"
      aria-label="${row.model.name+' '+cell.label}" autocomplete="off" spellcheck="false" title="原价 $${origin} / ${cell.unit}">
    <small>${subline(cell)}</small></label>`;
}
function indexCell(row){
  const m=row.model;
  return h`<label class="sheet-name"><input type="checkbox" aria-label="勾选 ${m.name}" data-check-price="${row.i}" ${row.selected?'checked':''}>
    <span><b>${m.name}</b><small class="sub">${kinds[m.kind]} · #${m.priceId}${m.enabled?'':' · 已暂停'}</small></span></label>`;
}
function riskCell(row){
  return h`<div class="sheet-status" id="sheet-status-${row.i}">${badge(row)}
    ${row.dirty?button('sheet-revert','恢复原价','','small text',row.i):''}</div>`;
}
function dataRows(row){
  const {rate,stats,model}=row;
  if(rate.mode==='free')return h`<tr><td><b>${model.name}</b></td><td>${kinds[model.kind]}</td><td>${pill('免费','good')}</td>
    <td>${button('edit-model','编辑模型','edit','small',model.name)}</td></tr>`;
  if(rate.mode==='tokens')return h`<tr><td>${indexCell(row)}</td>
    ${stats.slice(0,5).map((c,i)=>h`<td>${priceCell(row,c,i)}</td>`)}<td>${riskCell(row)}</td></tr>
    ${rate.tier?h`<tr class="extra-price"><td><small>输入超过 ${num(rate.tier.above)}</small></td>${stats.slice(5).map((c,i)=>h`<td>${priceCell(row,c,i+5)}</td>`)}<td>${pill('长上下文')}</td></tr>`:''}`;
  if(rate.mode==='request')return h`<tr><td>${indexCell(row)}</td><td>${priceCell(row,stats[0],0)}</td>
    <td>${kinds[model.kind]}</td><td>${riskCell(row)}</td></tr>`;
  return stats.map((c,i)=>h`<tr class="${i?'extra-price':''}"><td>${i?h`<small>${model.name}</small>`:indexCell(row)}</td>
    <td><code>${c.key}</code></td><td>${priceCell(row,c,i)}</td><td>${'USD / '+c.unit}</td><td>${i?'':riskCell(row)}</td></tr>`);
}
function grid(){
  const list=filtered(),pages=Math.max(1,Math.ceil(list.length/pageSize));
  board.page=Math.max(1,Math.min(board.page,pages));
  const part=list.slice((board.page-1)*pageSize,board.page*pageSize);
  const headers={tokens:['模型与价表','普通输入','输出','缓存读取','缓存写入','1 小时写入','毛利检查'],
    request:['模型与价表','单次售价','模型类型','毛利检查'],variants:['模型与价表','计费规格','单价','单位','毛利检查'],free:['模型','类型','费用','操作']};
  return h`${part.length?table(headers[board.mode],part.map(dataRows),'pricing-table price-'+board.mode):empty('search','没有匹配的模型','试试其他类别和搜索条件。')}
    ${pages>1?h`<div class="actions sheet-pager">${button('sheet-page','上一页','back','small',-1,board.page<=1)}<small>${board.page} / ${pages} · ${list.length} 个模型</small>
      ${button('sheet-page','下一页','right','small',1,board.page>=pages)}</div>`:''}`;
}
function counters(){
  const f=$('[data-form=priceBoard]');if(!f)return;
  const touched=dirty(),count=selected().length;
  const changed=touched.length,risks=touched.filter(r=>r.unknown||r.loss).length;
  const invalid=touched.filter(r=>r.error).length;
  show($('#sheet-count',f),h`<b>${changed} 个模型待发布</b>${invalid?pill(invalid+' 项无效','bad'):risks?pill(risks+' 项成本需核对','warn'):''}`);
  const all=filtered(),hidden=count-all.filter(r=>r.selected).length;
  show($('#sheet-selected',f),h`本类勾选 ${count} 个${hidden?'（含筛选外 '+hidden+' 个）':''}`);
  show($('#sheet-pick',f),button('sheet-select',all.length&&all.every(r=>r.selected)?'取消当前筛选':'勾选当前筛选','','text small','',!all.length));
  const run=$('[data-action=sheet-apply]',f);if(run)run.disabled=!count;
  $('footer [type=submit]',f).disabled=!changed||!!invalid;
  const legacy=$('[data-action=bulk-json]',f);
  if(legacy)legacy.disabled=!!changed;
  const undo=$('[data-action=sheet-undo]',f);if(undo)undo.disabled=!board.undo;
}
function update(){
  show($('#sheet-grid'),grid());
  counters();
}
function present(){
  const free=board.mode==='free';
  const list=Object.fromEntries(Object.entries(tabsList).map(([k,v])=>[k,v+' '+board.rows.filter(r=>r.rate.mode===k).length]));
  dialog('定价台',form('priceBoard',h`<div class="sheet-head">
    ${tabs('sheet-mode',list,board.mode)}
    <div class="actions">${button('price-history','发布记录','calendar','small')}${button('bulk-json','高级 JSON','code','small')}</div></div>
    <div class="sheet-filter">${searchBox('sheet-search','搜索模型名',board.q)}${select('sheet-filter',filters,board.filter,'筛选定价状态')}
      <span class="end"><b>${{tokens:'USD / 100 万 Token',request:'USD / 次',variants:'USD / 张或秒',free:'不收费'}[board.mode]}</b></span></div>
    ${free?note('免费模型不会参与调价。要开始收费，请单独编辑模型并确认计价方式。'):h`<div class="sheet-bulk">
      <div class="actions"><span id="sheet-pick"></span><small id="sheet-selected"></small></div>
      <div class="actions">${select('adjust-rule',{adjust:'按当前售价调幅',margin:'按采购价算目标毛利'},board.action,'调价方式')}
        <label class="sheet-percent"><input aria-label="调价百分数" inputmode="decimal" name="percent" value="${board.percent}">%</label>
        ${button('sheet-apply','应用到勾选项','','small')}${button('sheet-undo','撤销上步','','small ghost')}</div>
      </div>`}
    <div id="sheet-grid">${grid()}</div>
    <small id="sheet-hint">${explanation()}</small>
    <div class="release-options">${field('变更说明',input('reason',board.reason,'说明调价原因','text',true,h`maxlength="140"`))}
      ${field('生效方式',select('when',{now:'确认后立即生效',later:'指定时间生效'},board.when))}
      <div id="sheet-date" ${board.when==='later'?'':'hidden'}>${field('本地时间 · '+calendarTime(),input('scheduled',board.scheduled,'','datetime-local'))}</div>
    </div>`,h`<div class="actions push" id="sheet-count"></div>${button('close','稍后继续')}${submit('预览全部变更','forward')}`),
    'prices','直接编辑单价，或勾选一组模型统一调整。草稿保留在当前标签页，只有确认发布才会更改价格。');
  counters();
}
function explanation(){
  const base='成本取非零权重线路的最高可比单价，包含待启用线路。毛利按单价计算，实际结果受用量和结算舍入影响。';
  return board.mode==='free'?'免费与付费之间不会通过批量操作切换。':board.action==='margin'?
    '目标毛利按成本 ÷ (1 − 毛利率) 计算，向上保留六位小数。'+base:'正数涨价，负数降价，同时调整长上下文和缓存价。只保存最终单价。'+base;
}
function start(){
  const stale=board&&(board.rows.length!==store.data.models.length||board.rows.some(r=>r.model.version!==modelByName(r.model.name)?.version));
  if(!board||!dirty().length)board=fresh();
  if(stale&&dirty().length)return dialog('定价草稿依据已过期',h`<div class="dialog-body">
    ${note('部分模型已更新，为避免覆盖新价，请先核对并重新开始。','warn')}
    ${dirty().map(r=>h`<details><summary>${r.model.name}</summary><pre class="code-block">${JSON.stringify(r.rate,null,2)}</pre></details>`)}
    </div><footer>${button('close','返回')}${button('sheet-new','放弃草稿并重载','','primary')}</footer>`);
  present();
}
function selectAll(){
  const rows=filtered(),next=!rows.every(r=>r.selected);
  for(const r of rows)r.selected=next;
  update();
}
function inputEdit(el){
  if(el.form?.dataset.form!=='priceBoard')return;
  if(el.name==='sheet-search'){board.q=el.value;board.page=1;update();return;}
  if(['percent','reason','scheduled'].includes(el.name)){board[el.name]=el.value;return;}
  if(el.dataset.row==null)return;
  const row=board.rows[+el.dataset.row],i=+el.dataset.dim;
  setCell(row.rate,row.stats[i],el.value.trim());
  refresh(row);
  const cell=row.stats[i],wrapper=el.closest('label');
  wrapper.classList.toggle('negative',cell.invalid||cell.loss);
  wrapper.classList.toggle('changed',micro(cell.unitPrice)!==micro(readCell(row.model.rate,cell)));
  $('small',wrapper).textContent=subline(cell);
  show($('#sheet-status-'+row.i),h`${badge(row)}${row.dirty?button('sheet-revert','恢复原价','','small text',row.i):''}`);
  board.undo=null;counters();
}
export {inputEdit as input};
export function change(el){
  if(el.name==='release-filter')return history(el.value);
  if(el.form?.dataset.form!=='priceBoard')return;
  if(el.dataset.checkPrice!=null){board.rows[+el.dataset.checkPrice].selected=el.checked;counters();}
  if(el.name==='sheet-filter'){board.page=1;board.filter=el.value;update();}
  if(el.name==='adjust-rule'){board.action=el.value;$('#sheet-hint').textContent=explanation();}
  if(el.name==='when'){board.when=el.value;$('#sheet-date').hidden=board.when!=='later';}
}
function apply(){
  const list=selected();
  if(!list.length||list.length>200)throw new Error('每次可以调整 1 至 200 个模型。');
  const items=list.map(r=>adjust(r.model,r.rate,board.action,board.percent));
  board.undo=list.map(r=>[r.i,r.rate]);
  for(const [i,r] of list.entries()){r.rate=items[i];refresh(r);}
  update();
  toast('已调整 '+list.length+' 个模型的草稿');
}
function undo(){
  if(!board.undo)return;
  for(const [i,rate] of board.undo){board.rows[i].rate=rate;refresh(board.rows[i]);}
  board.undo=null;update();
}
function revert(value){
  const r=board.rows[+value];board.undo=[[r.i,r.rate]];
  r.rate=structuredClone(r.model.rate);refresh(r);
  update();
}
function ready(){
  const next=++serial,head=$('#dialog-title');
  return ()=>serial===next&&head===$('#dialog-title')&&$('#modal').open;
}
function rowsForReview(items){
  return items.map(item=>{
    const issues=item.losses.length||item.unknown;
    return h`<details class="review-price" ${issues||items.length<=3?'open':''}>
      <summary><b>${item.name}</b> · ${item.changes.length} 项变化 ${issues?pill('需核对','warn'):pill('成本已覆盖','good')}</summary>
      ${item.losses.length?note('这些单价低于已知最高采购成本。'+item.losses.join('、'),'warn','alert'):''}
      ${item.unknown?note('有 '+item.unknown+' 项缺少部分采购成本或计费单位不同。','warn'):''}
      ${table(['项目','原单价','新单价','计量单位'],item.changes.map(c=>h`<tr><td>${c.label}</td><td>$${c.before}</td><td><b>$${c.after}</b></td><td>${c.unit}</td></tr>`))}
      ${item.history?h`<p>近 7 天回放 · ${item.history.matched} 笔 · ${usd(item.history.before,true)} → ${usd(item.history.after,true)}</p>`:''}
      ${item.warnings?.map(w=>note(w,'warn'))}
    </details>`;
  });
}
async function preview(data){
  const valid=ready();
  const plan=await api('pricing/preview',data);
  if(!valid())return;
  confirmation={...data,revision:plan.revision};
  const i=plan.impact;
  dialog(plan.undo?'核对整批撤回':'核对定价变更',form('releasePrices',h`
    <div class="split"><h3>${plan.items.length} 个模型 · ${plan.items.reduce((n,r)=>n+r.changes.length,0)} 项调整</h3>
      ${pill(plan.scheduled?time(plan.scheduled,'long')+' · '+store.me.zone:'确认后立即生效','blue')}</div>
    <p>${plan.reason}</p>
    <div class="impact-box">
      <div class="split"><b>近 7 天用量回放</b><small>${num(i.matched)} 笔可比请求</small></div>
      <div class="impact-metrics">${[['按现行价格',amounts(i.before)],['按新价格',amounts(i.after)],['预计变化',amounts(i.delta)],['已知成本部分毛利',i.withCosts?amounts(i.profit):'—']].map(([label,v])=>h`<span><small>${label}</small><strong>${v}</strong></span>`)}</div>
      <small>${i.withCosts} 笔有采购记录，跳过 ${i.skipped} 笔无法比较的用量。${i.more?'已截取最近的部分样本。':''}按原请求规模和规格试算，未计入退款和预留上限。实际收入可能不同。</small>
    </div>
    ${rowsForReview(plan.items)}
    ${plan.needsReview?toggle('confirmed','我已核对成本未知或倒挂的项目',false,'确认后按新价格收费，可能产生亏损。'):''}
    ${note(plan.scheduled?'生效前会再次核对全部模型版本，任一个发生变化则整批停止并告警。':'只影响今后受理的请求。在途请求和历史收据保留原价。')}
    `,foot(plan.scheduled?'确认排期':plan.undo?'确认整批撤回':'确认发布',button(plan.undo?'price-release':'sheet-back','返回核对','back','push',plan.undo||''))),'wide');
}
async function draft(f,d){
  const rows=dirty();
  if(rows.length>200)throw new Error('一次最多发布 200 个模型。');
  const bad=rows.find(r=>r.error);
  if(bad)throw new Error('请修正 '+bad.model.name+' 的单价。');
  const scheduled=d.when==='later'?new Date(d.scheduled).getTime():null;
  if(d.when==='later'&&(!Number.isFinite(scheduled)||scheduled<Date.now()+1000||scheduled>Date.now()+180*86400000))
    throw new Error('请选择未来 180 天内的生效时间。');
  const entries=rows.map(r=>({name:r.model.name,version:r.model.version,rate:r.rate}));
  return preview({entries,reason:d.reason,scheduled});
}
async function save(f){
  const valid=ready(),current=confirmation,basis=board;
  const result=await api('pricing/submit',{...current,confirmed:!!f.elements.confirmed?.checked});
  if(!current.undo&&board===basis)board=null;
  if(confirmation===current)confirmation=null;
  await store.render(true);
  if(valid())await detail(result.id);
}
async function history(state='all',page=1){
  const current=++serial,previous=$('#dialog-title');
  const r=await api('pricing?'+params({state,page}));
  if(serial!==current||previous!==$('#dialog-title'))return;
  lastQuery={state,page};
  dialog('定价发布记录',h`<div class="dialog-body">
    <div class="split"><div>${select('release-filter',{all:'全部批次',...releaseStates},state,'按批次状态筛选')}</div><small>共 ${r.total} 批 · ${store.me.zone}</small></div>
    ${r.items.length?table(['状态','调价说明','涉及模型','计划或实际时间',''],r.items.map(row=>h`<tr>
      <td>${row.acknowledged?pill('冲突已核对','neutral'):pill(releaseStates[row.status],badges[row.status])}</td>
      <td><b>${row.reason}</b><small class="sub">${row.actor}${row.undo?' · 撤回操作':''}</small></td>
      <td>${row.count}</td><td>${time(row.finished||row.scheduled,'long')}</td>
      <td>${square('price-release','right','查看批次',row.id)}</td></tr>`)):empty('calendar','暂无发布记录','在定价台统一调价或预约生效后，会在这里保留每次的改动。')}
    <small>此处保留定价台的整体发布记录。单个模型的所有修改在「模型操作 → 版本与恢复」中查看。</small>
    </div><footer>${button('bulk-price','定价台','tag','push')}${button('release-page','上一页','back','',-1,r.page<=1)}
      <small>${r.page} / ${r.pages}</small>${button('release-page','下一页','right','',1,r.page>=r.pages)}${button('close','完成')}</footer>`,'wide');
}
async function detail(id){
  const current=++serial,previous=$('#dialog-title');
  const r=await api('pricing/'+encodeURIComponent(id));
  if(current!==serial||previous!==$('#dialog-title'))return;
  release=r;
  dialog('定价批次详情',h`<div class="dialog-body"><div class="split"><h3>${r.reason}</h3>${r.acknowledged?pill('冲突已核对','neutral'):pill(releaseStates[r.status],badges[r.status])}</div>
    <dl>${def('创建人',r.actor)}${def('创建时间',time(r.created,'long'))}${r.scheduled?def('计划时间',time(r.scheduled,'long')):''}
      ${r.finished?def('处理时间',time(r.finished,'long')):''}${r.undo?def('原批次',r.undo):''}</dl>
    ${r.issue?note(r.issue+'。本次没有更改任何模型的价格。','warn'):''}
    ${r.status==='applied'&&!r.canUndo?note('部分价格已再次变更。如需恢复，请核对对应模型的历史。'):''}
    ${rowsForReview(r.items)}
    </div><footer>${button('release-list','发布记录','history','push')}${button('close','完成')}
      ${r.status==='scheduled'?button('release-cancel','取消排期','','red',r.id):''}
      ${r.status==='conflict'&&!r.acknowledged?button('release-ack','我已核对','check','primary',r.id):''}
      ${r.canUndo?button('release-reverse','预览整批撤回','back','',r.id):''}</footer>`,'wide');
}
async function reverse(id){
  if(release?.id!==id||!release.canUndo)throw new Error('原批次已变更。');
  const entries=release.items.map(r=>({name:r.name,version:r.liveVersion,rate:r.from}));
  return preview({entries,reason:'撤回批次 '+id,undo:id});
}
async function action(id,verb){
  const valid=ready();
  await api('pricing/'+verb,{id});
  await store.render(true);
  if(valid())await detail(id);
}
export const forms={priceBoard:draft,releasePrices:save};
export const actions={
  'bulk-price':start,'sheet-new':()=>{board=fresh();present();},'sheet-back':present,
  'sheet-mode':mode=>{board.mode=mode;board.page=1;board.filter=board.q='';present();},
  'sheet-page':delta=>{board.page+=+delta;update();},'sheet-select':selectAll,'sheet-apply':apply,'sheet-revert':revert,'sheet-undo':undo,
  'price-history':()=>history(),'price-release':detail,
  'release-list':()=>history(lastQuery?.state||'all',lastQuery?.page||1),'release-page':delta=>history(lastQuery.state,lastQuery.page+(+delta)),
  'release-ack':id=>action(id,'ack'),'release-reverse':reverse,
  'release-cancel':id=>confirmAction('取消排期','取消后现行价表保持不变。','取消排期',()=>action(id,'cancel'))
};
export function closed(){if(!$('#modal').open){serial++;release=confirmation=lastQuery=null;}}
export function clear(){serial++;board=release=confirmation=lastQuery=null;}
