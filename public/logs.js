import { $, h, store, show, role, isAdmin, icon, pill, badge, button, square, heading, section, empty, table, select, optionMap, ranges, status, num, pct, short, usd, decimal, time, ms, api, params, field, amount, numeric, input, note, dataOf, close, dialog, form, foot, confirmAction, rateNames, def, searchBox, submit, reason, policy } from './ui.js';

import {taskPill} from './tasks.js';
export const endpointLabels={chat:'Chat',messages:'Messages',generate:'Gemini',responses:'Responses',embedContent:'Gemini 向量',batchEmbedContents:'Gemini 批量向量',embedding:'向量',speech:'语音',image:'图像',rerank:'重排',
  completion:'文本补全',moderation:'内容审核',video:'视频任务',imageEdit:'图像编辑',transcription:'语音转写',translation:'语音翻译',countResponses:'Responses 计数',countMessages:'Messages 计数',countGenerate:'Gemini 计数'};
export const logStates=Object.fromEntries(['ok','failed','partial','pending','review','cancelled','confirmed','released'].map(k=>[k,status[k]]));
export const title={first_content_timeout:'首字等待超时',empty_response:'仅返回空事件',missing_usage:'上游缺少完整用量',upstream_timeout:'上游超时',upstream_429:'上游限流',upstream_503:'服务不可用',client_cancelled:'客户端主动取消',stream_error:'流式会话中断',truncated_stream:'流式响应未完整结束',restart_unknown:'进程重启后结果未知',upstream_io:'上游连接中断',error_envelope:'上游返回错误对象',bad_response:'上游响应不匹配',connection_failed:'无法连接上游'};
export function unitPrice(rate,k) {
  const unit=rate?.[k];
  return unit==null?'—':'$'+unit;
}
export function usageFields(values={},prefix='u') {
  return h`<div class="usage-inputs">${['input','read','write','write1h','output'].map(k=>field(rateNames[k],numeric(prefix+k,values[k]||0,0,100000000)))}</div>`;
}
export const usageFrom=(d,prefix='u')=>Object.fromEntries(['input','read','write','write1h','output'].map(k=>[k,Number(d[prefix+k]||0)]));
export function receiptLines(bill) {
  if(!bill)return '';
  const lines=bill.lines||[];
  return h`${bill.tier?note('本次按长上下文档位计费。'):''}
    ${table(['计费项目','数量','单价 · USD','小计'],lines.map(l=>h`<tr><td>${l.spec||rateNames[l.kind]||l.kind}</td><td>${num(l.quantity)}</td><td>$${l.unit}${l.kind==='second'?' / 秒':l.kind==='image'?' / 张':['request','free'].includes(l.kind)?' / 次':' / 1M'}</td><td>${usd(l.amount,true)}</td></tr>`),'receipt-lines')}
    ${bill.uncovered?def('超出预留上限，平台承担',usd(bill.uncovered,true)):''}
    ${(bill.credits||[]).map(c=>def('已退回 · '+time(c.at),'−'+usd(c.amount,true)+(c.note?' · '+c.note:'')))}`;
}
function logRow(r) {
  return h`<tr tabindex="0" data-action="receipt" data-value="${r.id}">
    <td><b>${r.model}</b><span class="sub">${time(r.started)} · ${endpointLabels[r.endpoint]||r.endpoint}${r.stream?' 流式':''}</span></td>
    <td>${badge(r.status)}${r.error?h`<span class="sub">${title[r.error]||r.error}</span>`:''}</td>
    <td>${r.keyName}<span class="sub">${r.projectName}</span></td>
    ${isAdmin()?h`<td>${r.channelName||'—'}<span class="sub">${r.upstream}</span></td>`:''}
    <td>${num(r.input)} / ${num(r.output)}<span class="sub">命中 ${num(r.cached)}</span></td>
    <td>${ms(r.ttft)}<span class="sub">总计 ${ms(r.elapsed)}</span></td>
    <td><b>${usd(r.charged,true)}</b><span class="sub">${r.refunded?'已退 '+usd(r.refunded,true):r.hold?'预留 '+usd(r.hold,true):'价表 #'+r.price}</span></td>
    <td>${square('receipt','right','查看用量明细',r.id)}</td></tr>`;
}
function compactRow(r) {
  return h`<button type="button" class="mobile-record" data-action="receipt" data-value="${r.id}">
    <span><b>${r.model}</b> ${badge(r.status)}<strong>${usd(r.charged,true)}</strong></span>
    <small>${time(r.started)} · ${r.keyName} · ${short(r.input+r.output)} tokens${r.refunded?' · 已退 '+usd(r.refunded,true):''}</small></button>`;
}
async function logs(signal) {
  const d=store.data,f=store.log;
  const list=await api('logs?'+params(f),null,signal);
  const countPages=Math.max(1,Math.ceil(list.count/list.limit));
  const projects=optionMap(d.projects);
  const query=params({...f,page:'',limit:''});
  const stateOptions={'':'所有状态',...logStates};
  const unique=Object.fromEntries(d.keys.map(k=>[k.id,k.name+' · '+k.prefix]));
  const interval=h`${select('range',ranges,f.range,'统计范围')}
    <div class="actions" id="custom-period" ${f.range==='custom'?'':'hidden'}>${input('from',f.from||d.date,'','date',false,h`aria-label="开始日期"`)}
    <span>至</span>${input('to',f.to||d.date,'','date',false,h`aria-label="结束日期"`)}</div>`;
  const filters=h`<form class="toolbar filter-panel" data-form="filter">
    ${searchBox('q','模型、密钥名、请求编号或错误码',f.q)}${interval}
    ${select('status',stateOptions,f.status,'请求状态')}
    ${select('charge',chargeOptions,f.charge,'账单条件')}
    ${select('stream',streamOptions,f.stream,'输出模式')}
    ${f.error?h`<label class="actions">错误码 ${input('error',f.error,'错误码')}</label>`:''}
    ${f.missingChannel?h`<label><input type="checkbox" name="missingChannel" value="1" checked>无渠道</label>`:''}
    ${select('model',{'':'所有模型',...optionMap(d.models,'name')},f.model,'模型筛选')}
    ${d.projects.length>1?select('project',{'':'全部项目',...projects},f.project,'筛选项目'):''}
    ${select('key',{'':'所有密钥',...unique},f.key,'筛选密钥')}
    ${isAdmin()?select('channel',{'':'全部渠道',...optionMap(d.channels)},f.channel,'筛选渠道'):''}
    ${select('endpoint',{'':'所有接口',...endpointLabels},f.endpoint,'接口类型')}
    ${submit('查询','search')}${button('clear-log','重置','','ghost')}
  </form>`;
  const exportAction=button('export','导出 CSV','download','',query,!list.count||list.count>10000);
  const total=list.totals;
  return h`${heading('请求记录','按实际响应与结算状态逐笔核对。',h`${button('analyze-log','用量分析','chart')}${button('open-refunds','退款流水','audit')}${exportAction}`)}
    ${filters}<div class="ledger-totals" aria-label="筛选汇总">
      <span>原计费 <b>${usd(total.charged+total.refunded,true)}</b></span>
      <button type="button" data-action="open-refunds" data-value="original">累计退款 <b>${usd(total.refunded,true)}</b> ${icon('right',13)}</button>
      <span>实付 <b>${usd(total.charged,true)}</b></span><span>预留 <b>${usd(total.held,true)}</b></span>
    </div><div class="panel">
    ${list.rows.length?h`${table(['请求','状态','密钥与项目',...(isAdmin()?['上游渠道']:[]),'输入 / 输出','首字时间','实付费用',''],list.rows.map(logRow),'logs-table')}
      <div class="mobile-records">${list.rows.map(compactRow)}</div>`:empty('receipt','没有符合条件的记录','调整筛选条件，或者发起一次新的调用。',button('clear-log','清除筛选'))}
    <div class="pager"><small>共 ${num(list.count)} 笔${list.count>10000?' · 请缩小范围至一万条以内再导出':''}</small>
      <div class="actions">${button('log-page','上一页','left','small',list.page-1,list.page===1)}<small>${list.page} / ${countPages}</small>
      ${button('log-page','下一页','','small',list.page+1,list.page>=countPages)}</div></div>
    </div>${note('时间使用 '+store.me.zone+'。缓存命中量已包含在输入内。日志不保存提示词和回答正文。')}`;
}
const block=(title,body)=>h`<section class="info-block"><h3>${title}</h3>${body}</section>`;
function attempts(r) {
  return h`<div class="trace">${r.trail.map((a,i)=>h`<div class="trace-item">
    <span class="trace-index">${i+1}</span><div><div class="split"><b>${a.name}</b>${pill(({ok:'完成',retry:'切换备用',cancelled:'取消',stop:'停止'})[a.outcome]||a.outcome,a.outcome==='ok'?'good':a.outcome==='retry'?'warn':'bad')}</div>
    <p>${a.upstream} · ${policy[a.policy]||a.policy}${a.preference&&a.preference!=='default'?' · 应用指定':''}${a.bridge?' · 转为 '+(a.bridge==='responses'?'Responses':'Chat Completions'):''} · 优先级 ${a.priority}${a.exploring?' · 探索流量':''}</p>
    ${a.retiring?pill('使用过渡期密钥','warn'):''}
    ${a.firstLimit?pill('首字上限 '+ms(a.firstLimit)):''}${a.uncertainCost?pill('可能产生额外上游费用','warn'):''}
    ${a.redactions?pill('已替换 '+Object.values(a.redactions).reduce((n,v)=>n+v,0)+' 处敏感信息','blue'):''}
    <small>HTTP ${a.http||'—'} · ${ms(a.elapsed)}${a.ttft!=null?' · 首字 '+ms(a.ttft):''}${a.tps!=null?' · '+num(a.tps,2)+' t/s':''}${a.error?' · '+(title[a.error]||a.error):''}</small>
    ${a.flags?.length?h`<p>${a.flags.map(f=>pill(reason[f],'warn'))}</p>`:''}
    </div></div>`)}</div>`;
}
async function receipt(id) {
  const r=await api('logs/'+id);
  store.receipt=r;
  const bill=h`<div class="split"><div class="price-result"><small>计费总额 · USD</small><strong>${usd(r.charged,true)}</strong></div>
    <div>${badge(r.status)} ${r.outcome && r.status!==r.outcome?pill('请求'+(status[r.outcome]||r.outcome)):''}</div></div>
    ${r.error?note((title[r.error]||r.error)+' · '+r.error,r.status==='review'?'warn':'neutral','info'):''}
    ${r.receipt?.legacy?note('历史请求只有实付总额，旧数据未记录逐项费用。','warn'):''}
    ${r.task?block('异步任务',h`<dl>${def('任务状态',taskPill(r.task.phase))}${def('任务编号',r.task.id)}
      ${def('下单规格',r.task.spec.resolution+' · '+r.task.spec.duration+' 秒 · '+(r.task.spec.generate_audio?'有声':'无声'))}${def('状态更新',time(r.task.updated,'long'))}</dl>
      ${note('原密钥持有者可在体验台的接口调试中查看结果。此处仅展示状态和费用。')}`):''}
    ${r.status==='review'?note('已保留 '+usd(r.hold,true)+'，未按估算扣费。'+(isAdmin()?'请根据供应商明细补录或释放。':'需要管理员核实用量。'),'warn','alert'):''}
    ${r.funding?.subscription||r.funding?.wallet||r.funding?.walletHeld?block('结算来源',h`<dl>
      ${r.funding.name?def('套餐',r.funding.name+' · '+time(r.funding.cycle,'long')):''}
      ${r.funding.name?def('套餐抵扣',usd(r.funding.covered,true)):''}
      ${def('预付余额扣款',usd(r.funding.wallet,true))}
      ${r.funding.planHeld?def('套餐预留',usd(r.funding.planHeld,true)):''}
      ${r.funding.walletHeld?def('余额预留',usd(r.funding.walletHeld,true)):''}</dl>`):''}
    ${block('计费明细 · 价表 #'+r.price,h`${receiptLines(r.receipt)}
      <dl>${def('请求时预留上限',usd(r.reserved,true))}${def('剩余预留',usd(r.hold,true))}
      ${isAdmin()?def('采购成本',r.cost==null?'未确认':usd(r.cost,true)):''}
      ${r.note?def('核对说明',r.note):''}</dl>`)}
    ${block('请求信息',h`<dl>${def('请求编号',h`<code>${r.id}</code> ${square('copy','copy','复制请求编号',r.id)}`)}
      ${def('发起时间',time(r.started,'long'))}${def('项目 / 密钥',r.projectName+' / '+r.keyName)}
      ${def('对外模型',r.model)}${isAdmin()?h`${def('上游请求模型',r.upstream||'—')}${def('上游返回模型',r.returned||'—')}`:''}
      ${def('接口',(endpointLabels[r.endpoint]||r.endpoint)+(r.stream?' · 流式':' · 非流式'))}${def('首字 / 总耗时',ms(r.ttft)+' / '+ms(r.elapsed))}
      ${def('输入 / 输出',num(r.input)+' / '+num(r.output))}${def('其中缓存命中',num(r.cached))}</dl>`)}
    ${r.trail?.length?block('实际选路',attempts(r)):''}
    <details><summary>查看冻结的价格快照</summary><pre class="code-block">${JSON.stringify(r.rate,null,2)}</pre></details>`;
  dialog('用量收据',h`<div class="dialog-body">${bill}</div><footer>
    ${isAdmin() && r.status==='review'?button('review','核对用量','check','primary'):''}
    ${isAdmin() && r.charged>0?button('refund','退回费用','audit'):''}
    ${button('close','关闭')}</footer>`,'drawer',r.model+' · '+time(r.started));
}
function review() {
  const r=store.receipt;
  dialog('核对用量',form('review',h`${note('当前预留 '+usd(r.hold,true)+'。补录时使用请求发起时的价格版本 #'+r.price+'，实付不会超过原预留。')}
    ${field('处理方式',select('action',{release:'释放预留，不收费',confirm:'按上游凭据确认用量'},'release'))}
    <div id="usage-review" hidden>${r.rate.mode==='tokens'?h`<p>各输入项互不重叠，普通输入请扣除缓存部分。</p>${usageFields()}`:note('按次费率将按原价确认。')}</div>
    ${field('核对依据',input('note','','例如供应商对账编号或免单原因','text',true,h`minlength="2" maxlength="260"`))}
    `,foot('确认处理')),'wide',r.id);
}
function refund() {
  const r=store.receipt;
  dialog('退回费用',form('refund',h`${note('退回金额会恢复原周期的可用预算，并写入此笔收据及审计记录。')}
    ${field('退回金额 · USD',amount('amount',decimal(r.charged),'',true),'最多可退 '+usd(r.charged,true))}
    ${field('原因',input('note','','例如供应商重复记账','text',true,h`minlength="2" maxlength="260"`))}`,foot('确认退回')),'compact',r.id);
}
async function settle(kind,data) {
  const r=store.receipt;
  await api('logs/'+r.id+'/'+kind,data);
  return store.saved('已更新账单',()=>receipt(r.id));
}
export const chargeOptions={'':'所有账单',charged:'有实付',refunded:'有退款',held:'有预留',uncovered:'超出预留',error:'有错误码'};
export const streamOptions={'':'全部输出',1:'仅流式',0:'仅非流式'};
export async function exportSheet(query,credits=false){
  const res=await fetch('/api/'+(credits?'refunds':'export')+'.csv?'+query);
  if (!res.ok) throw new Error((await res.json()).error?.message||'导出失败');
  const a=document.createElement('a');a.href=URL.createObjectURL(await res.blob());a.download='NiceAPI-'+(credits?'refunds-':'')+store.data.date+'.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
export const views={logs};
export const actions={
  receipt,review,refund,
  'log-page':v=>{store.log.page=+v;scrollTo(0,0);return store.render(false);},
  'clear-log':()=>{store.log={range:'all',page:1};return store.render(false);},
  export:query=>exportSheet(query)
};
export const forms={
  filter:(f,d)=>{store.log={...d,page:1};return store.render(false);},
  review:(_,d)=>settle('review',{action:d.action,note:d.note,usage:usageFrom(d)}),
  refund:(_,d)=>settle('refund',{...d,expected:store.receipt.charged})
};
export function change(el) {
  if(el.name==='range'&&$('#custom-period')) $('#custom-period').hidden=el.value!=='custom';
  if(el.name==='action'&&$('#usage-review')) $('#usage-review').hidden=el.value!=='confirm';
}
export function clear(){store.receipt=null;}
