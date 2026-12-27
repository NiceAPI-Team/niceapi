import { $, $$, h, store, show, icon, pill, badge, button, square, heading, section, empty, table, input, select, field, numeric, optionMap, channelById, modelByName, note, dialog, form, foot, confirmAction, def, api, time, ago, num, pct, short, usd, ms, searchBox, toggle, checkOf, choices, policy, reason, kinds, logoText, toast, rateNames, isAdmin, dataOf, submit, saveFile, params, copy, progress } from './ui.js';
import {usageFields, usageFrom, receiptLines} from './logs.js';
import {features} from './ui.js';
import {variantDetails,variantFields,compareFields,unitLabel,sampleTerms} from './variants.js';
const modes={tokens:'按用量',request:'按请求',free:'免费',variants:'按规格'};
function priceSummary(r) {
  if (r.mode==='free')return pill('免费','good');
  if(r.mode==='variants'){
    const values=Object.values(r.values).sort((a,b)=>Number(a)-Number(b));
    return h`<div><b>$${values[0]}</b> / ${unitLabel(r)}起<small class="sub">${values.length} 种规格</small></div>`;
  }
  if(r.mode==='request')return h`<b>$${r.each}</b> / 次`;
  return h`<b>$${r.input}</b> / <b>$${r.output}</b><small class="sub">输入 / 输出 · 每百万</small>`;
}
function channels(m) {
  return m.lanes.map(l=>channelById(l.channel)).filter(Boolean);
}
function modelList(admin) {
  const {models}=store.data;
  const q=store.query.trim().toLowerCase();
  const list=models.filter(m=>(m.name+' '+kinds[m.kind]+(admin?' '+channels(m).map(x=>x.name).join(' ')+' '+m.lanes.map(x=>x.upstream).join(' '):'')).toLowerCase().includes(q) && (!store.kind || store.kind===m.kind));
  if(!list.length)return h`<div class="panel">${empty('stack',models.length?'没有匹配的模型':'尚未配置模型',models.length?'请调整模型类型或关键词。':'先连接渠道，再定义对外模型名称与价格。',isAdmin()?button('new-model','创建模型','plus','primary'):'')}</div>`;
  if(!admin)return h`<div class="cards">${list.map((m,i)=>h`<article class="panel model-card">
    <div class="split"><div class="with-icon">${logoText(m.name,i)}<h3>${m.name}</h3></div>${square('copy','copy','复制模型名',m.name)}</div>
    <div class="actions">${pill(kinds[m.kind],'blue')}${pill(modes[m.rate.mode])}${m.rate.tier?pill('长上下文分档','orange'):''}${!m.enabled?pill('已暂停','warn'):''}</div>
    <div class="pricing-box">${m.rate.mode==='tokens'?h`<div><small>输入 / 1M</small><b>$${m.rate.input}</b></div><div><small>输出 / 1M</small><b>$${m.rate.output}</b></div><div><small>读取缓存 / 1M</small><b>$${m.rate.read}</b></div>`:priceSummary(m.rate)}</div>
    <div class="split">${button('quote','价格明细与试算','tag','text',m.name)}
    ${button('play','试用','play','small',m.name,!m.enabled)}</div>
  </article>`)}</div>`;
  return h`<div class="panel">${table(['对外模型','售价 · USD','路由策略','上游线路','状态','操作'],list.map((m,i)=>{
    const active=m.lanes.filter(l=>l.weight&&channelById(l.channel)?.enabled);
    return h`<tr><td><div class="with-icon">${logoText(m.name,i)}<div><b>${m.name}</b><span class="sub">${kinds[m.kind]} · v${m.version}</span></div></div></td>
      <td>${priceSummary(m.rate)}</td>
      <td>${policy[m.policy]}<span class="sub">尝试上限 ${m.attempts} 条</span></td>
      <td>${button('simulate',active.length+' / '+m.lanes.length+' 已启用','network','text',m.name)}</td>
      <td>${!m.enabled?pill('暂停中'):active.length?pill('已发布','good',true):pill('线路不可用','bad',true)}</td>
      <td><div class="actions">${button('edit-model','编辑','','small',m.name)}${square('model-menu','more','模型操作',m.name)}</div></td></tr>`;
  }),'model-table')}</div>`;
}
function modelPage(admin) {
  const controls=admin?h`${button('bulk-price','批量调价','sliders','','',!store.data.models.length)}${button('new-model','创建模型','plus','primary')}`:button('compare','费用对比','chart','','',!store.data.models.length);
  return h`${heading(admin?'模型与定价':'模型广场',admin?'一个对外模型使用一份生效价表。上游线路可独立按延迟、速度或成本调度。':'使用对外模型名调用。支持精确到缓存读写和长上下文的费用试算。',controls)}
    <div class="toolbar">${searchBox('model-search',admin?'搜索模型、渠道或上游标识':'搜索模型',store.query)}${select('model-kind',{'':'所有类型',...kinds},store.kind,'模型类型')}
    <div class="end">${admin?button('simulate','路由模拟','network','text','',!store.data.models.length):button('go','接入指南','book','text','settings')}</div></div>
    ${admin&&store.data.draftCount?note(h`有 ${store.data.draftCount} 个迁入草稿待核对。 ${button('draft-list','查看迁入草稿','stack','text')}`):''}
    <div id="model-list">${modelList(admin)}</div>`;
}
function menu(name) {
  const m=modelByName(name);
  dialog(name,h`<div class="dialog-body"><dl>${def('模型类型',kinds[m.kind])}${def('当前价表','#'+m.priceId)}${def('线路',channels(m).map(c=>c.name).join('、')||'无')}</dl>
    <div class="cols">
      ${button('simulate','模拟路由','network','',name)}${button('quote','价格试算','tag','',name)}
      ${button('versions','版本与恢复','audit','',name)}${button('model-logs','查看请求','receipt','',name)}
      ${button('clone-model','复制配置','copy','',name)}${button('snippet','接入代码','code','',name)}
      ${button('model-toggle',m.enabled?'暂停模型':'恢复模型',m.enabled?'pause':'play','',name)}${button('model-archive','归档模型','trash','red',name)}
    </div></div>`,'compact');
}
function rateDetails(rate) {
  if(rate.mode==='variants')return variantDetails(rate);
  const rows=card=>['input','output','read','write','write1h'].map(k=>def(rateNames[k],'$'+card[k]));
  return rate.mode!=='tokens'?priceSummary(rate):h`<div class="cols"><div><h3>基础单价 · USD / 1M</h3><dl>${rows(rate)}</dl></div>
    ${rate.tier?h`<div><h3>输入超过 ${num(rate.tier.above)} 时</h3><dl>${rows(rate.tier)}</dl></div>`:note('普通输入不含已单列的缓存。单笔费用汇总后统一结算至十亿分之一美元。')}</div>`;
}
function quote(name) {
  const m=modelByName(name);
  dialog('费用试算',form('quote',h`<div class="split"><h3>${name}</h3>${pill('价表 #'+m.priceId,'blue')}</div>
    ${rateDetails(m.rate)}
    <input type="hidden" name="name" value="${name}">
    ${m.rate.mode==='tokens'?usageFields({input:1000,output:300}):variantFields(m.rate)}
    <div id="quote-result"></div>`,foot('计算费用')),'wide');
  $('[data-form=quote]').requestSubmit();
}
async function quoteCalc(f,d) {
  const res=await api('quote',{name:d.name,sample:{...usageFrom(d),...sampleTerms(d)}});
  if(!f.isConnected)return;
  show($('#quote-result',f),h`<div class="info-block"><div class="price-result"><small>这次用量预计花费 · 价表 #${res.priceId}</small><strong>${usd(res.amount,true)}</strong></div>${receiptLines(res)}</div>`);
}
function compare() {
  const options=store.data.models.filter(m=>m.enabled);
  if(!options.length)throw new Error('暂无启用的模型。');
  const type=store.kind||options[0].kind;
  dialog('同类模型费用对比',form('compare',h`${field('接口类型',select('type',kinds,type))}
    <div id="compare-fields">${compareFields(type)||usageFields({input:1000,read:500,output:300})}</div>
    <p>并列展示相同用量下的售价。计费方式不同的模型以单次请求为准。</p>
    <div id="comparison"></div>`,foot('重新比较')),'wide');
  $('[data-form=compare]').requestSubmit();
}
async function compareCalc(f,d) {
  const rows=await api('compare',{kind:d.type,sample:{...usageFrom(d),...sampleTerms(d)}});
  if(!f.isConnected)return;
  show($('#comparison',f),rows.length?table(['模型','计费方式','预计费用',''],rows.map(r=>h`<tr><td>${r.name}</td>
    <td>${modes[r.mode]}${r.tier?' · 长上下文':''}</td><td><b>${r.amount==null?'未配置该规格':usd(r.amount,true)}</b></td><td>${button('quote','明细','','text',r.name)}</td></tr>`)):note('没有此类型的可用模型。'));
}
async function versions(name) {
  const [revs,prices]=await Promise.all([api('models/versions?'+params({name})),api('models/history?'+params({name}))]);
  const model=modelByName(name);
  store.history={model,revs,prices};
  const rows=revs.map(r=>h`<div class="revision"><div class="split"><h3>配置 v${r.revision}　${r.reason}</h3>
    ${r.revision===model.version?pill('当前','good'):button('restore-spec','核对并恢复','audit','small',r.revision)}</div>
    <small>${r.actor} · ${time(r.at,'long')}</small>
    <div class="split"><span>${policy[r.spec.policy]} · ${r.spec.lanes.length} 条线路</span>${priceSummary(r.spec.rate)}</div></div>`);
  const priceRows=prices.map(p=>h`<tr><td>#${p.id}<small class="sub">${time(p.at)}</small></td><td>${priceSummary(p.rate)}</td>
    <td>${p.id===model.priceId?pill('当前','good'):button('restore-price','仅恢复价格','','small',p.id)}</td></tr>`);
  dialog('版本与恢复',h`<div class="dialog-body">${note('恢复操作会生成新版本，不会改写旧账单。也可以只恢复费率并保留当前路由。')}
    <h3>价格历史</h3>${table(['版本','价格',''],priceRows)}
    <h3>完整模型配置</h3>${rows}
    </div><footer>${button('close','关闭')}</footer>`,'drawer',name);
}
function restorePrice(id) {
  const {model,prices}=store.history;
  const p=prices.find(row=>row.id===+id);
  store.openModel(model.name,null,'',{...model,rate:p.rate});
  $('[data-form=model] [name=reason]').value='仅恢复价格 #'+p.id;
}
function restoreSpec(rev) {
  const {model,revs}=store.history;
  const old=revs.find(row=>row.revision===+rev);
  if(old.spec.lanes.some(l=>!channelById(l.channel))) throw new Error('历史配置包含已归档渠道，请改用仅恢复价格。');
  store.openModel(model.name,null,'',old.spec);
  $('[data-form=model] [name=reason]').value='恢复模型配置 v'+rev;
}
function deactivate(name,archive) {
  const m=modelByName(name);
  const verb=archive?'归档':m.enabled?'暂停':'恢复';
  confirmAction(verb+'模型',archive?'「'+name+'」归档后不可重新使用此名称，历史明细保留。':'确定'+verb+'「'+name+'」的新调用？',verb+'模型',async()=>{
    if(archive) await api('models/archive',{name,version:m.version});
    else await api('models/publish',{models:[{...m,enabled:!m.enabled}],reason:verb+'模型'});
    return store.saved('模型已'+verb);
  },archive);
}
function endpoints(m) {
  return m.kind==='chat'?{chat:'Chat · 跨协议',responses:'Responses',messages:'Messages',generate:'Gemini'}:{[m.kind]:kinds[m.kind]};
}
function simOptions(m) {
  return h`<div class="cols">
    ${field('请求接口',select('endpoint',endpoints(m),m.kind))}
    ${field('模拟模式',select('stream',{yes:'流式响应',no:'非流式响应'},['chat','responses','completion'].includes(m.kind)?'yes':'no'))}
    </div>
    ${variantFields(m.rate)}
    <div class="split">${pill(policy[m.policy],'blue')}<small>尝试上限 ${m.attempts} · 观测窗口 ${m.tuning.window} 秒</small></div>
    ${['chat','responses'].includes(m.kind)?h`<div><small>本次调用需要的能力</small><div class="actions exclusions">${Object.entries(features).filter(([key])=>key!=='stream').map(([key,label])=>h`<label class="check-row"><input type="checkbox" name="feature" value="${key}">${label}</label>`)}</div></div>`:''}
    ${m.policy==='sticky'?h`<div class="cols">${field('密钥',select('key',optionMap(store.data.keys.filter(k=>!k.revoked))))}${field('会话标识',input('session','','X-NiceAPI-Session'))}</div>`:''}
    <div><small>勾选以模拟渠道不可用，不会更改配置</small><div class="actions exclusions">${channels(m).map(c=>h`<label class="check-row"><input type="checkbox" name="exclude" value="${c.id}">${c.name}</label>`)}</div></div>`;
}
function simulate(name) {
  const models=store.data.models,m=modelByName(name)||models[0];
  if(!m)throw new Error('请先创建模型。');
  dialog('路由模拟',form('simulate',h`<div class="trio">
    ${field('对外模型',select('route-name',optionMap(models,'name'),m.name))}
    ${field('估计输入',numeric('input',1000,0,100000000))}
    ${field('输出上限',numeric('output',Math.min(300,m.maxOutput),0,1000000))}</div>
    <div id="sim-options" class="flow">${simOptions(m)}</div>
    <div id="sim-plan"></div>`,foot('重新模拟')),'drawer large','使用调度器的实时观测值，不向上游发起请求，不占用预算。');
  $('[data-form=simulate]').requestSubmit();
}
function simPlan(res) {
  const available=res.plan.filter(p=>!p.reason);
  const allowed=available.slice(0,res.attempts);
  const best=allowed[0];
  return h`<section class="route-plan">
    <div class="route-hero"><div><small>${best&&res.enabled?'最可能首选':'未命中线路'}</small>
      <h2>${!res.enabled?'模型暂停中':best?channelById(best.channel)?.name:'没有符合策略的渠道'}</h2></div>
      <div><small>样例售价</small><b>${usd(res.receipt.amount,true)}</b></div>
    </div>
    <div class="route-lines">${res.plan.map((p,i)=>{
      const eligible=allowed.includes(p);
      const summary=p.reason?reason[p.reason]:eligible?i===0?'首选候选':'候选 '+(i+1):'超出尝试上限';
      return h`<div class="route-line ${p.reason?'excluded':''}">
        <div class="split"><div class="with-icon"><b>${channelById(p.channel)?.name}</b>${pill(summary,p.reason?'neutral':i===0?'blue':'neutral')}</div>
          <strong>${pct(p.share,2)}</strong></div>
        <small>${p.upstream} · 优先级 ${p.priority} · 权重 ${p.weight} · 预估采购 ${usd(p.estimate,true)}</small>
        ${progress(p.share,1)}
        <div class="route-metrics">
          ${[['首字 P90',ms(p.metrics.p90)],['速度 P10',p.metrics.p10==null?'—':num(p.metrics.p10,1)+' t/s'],['错误率',p.metrics.errorRate==null?'—':p.metrics.errorRate+'%'],['在途',p.inFlight],['样本',p.metrics.count]].map(([label,n])=>h`<span><small>${label}</small><b>${n}</b></span>`)}
        </div><div class="actions">${p.flags.map(x=>pill(reason[x],'warn'))}${p.cold?pill('样本不足') :''}</div>
      </div>`;
    })}</div>
    <small>百分比为首选概率。以实时数据为准，按权重分流及探索流量的实际顺序会变化。已输出内容后不拼接另一条线路。</small>
  </section>`;
}
async function calcSimulation(f,d) {
  const stamp=Symbol();store.sim=stamp;
  const data={name:d['route-name'],endpoint:d.endpoint,stream:d.stream==='yes',key:d.key,session:d.session,
    sample:{input:+d.input,output:+d.output,...sampleTerms(d)},exclude:new FormData(f).getAll('exclude'),required:new FormData(f).getAll('feature')};
  const res=await api('models/simulate',data);
  if(f.isConnected && store.sim===stamp)show($('#sim-plan',f),simPlan(res));
}
export const views={models:()=>modelPage(true),catalog:()=>modelPage(false)};
export const actions={
  quote,compare,simulate,versions,'model-menu':menu,'restore-price':restorePrice,'restore-spec':restoreSpec,
  'model-logs':name=>store.logs({model:name,project:''}),
  'model-archive':name=>deactivate(name,true),'model-toggle':name=>deactivate(name,false)
};
export const forms={quote:quoteCalc,compare:compareCalc,simulate:calcSimulation};
export async function change(el) {
  if(el.name==='model-kind'){store.kind=el.value;show($('#model-list'),modelList(store.route==='models'));}
  const f=el.closest('[data-form=simulate]');
  if(el.closest('[data-form=compare]')&&el.name==='type'){
    show($('#compare-fields'),compareFields(el.value)||usageFields({input:1000,read:500,output:300}));
    show($('#comparison'),'');
  }
  if(f) {
    if(el.name==='route-name') show($('#sim-options'),simOptions(modelByName(el.value)));
    if(f.checkValidity())await calcSimulation(f,dataOf(f));
  }
}
function onInput(el) {
  if(el.name==='model-search'){store.query=el.value;show($('#model-list'),modelList(store.route==='models'));}
}
export {onInput as input};
export function clear(){store.kind='';store.history=null;store.sim=null;}
