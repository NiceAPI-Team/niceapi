import { $, $$, h, show, store, api, button, square, icon, pill, heading, table, numeric, select, input, field, amount, toggle, note, choices, kinds, policy, optionMap, modelByName, checkOf, dataOf, dialog, close, form, foot, submit, toast, asJSON, saveFile, decimal, usd, num, rateNames, def, confirmAction } from './ui.js';
import {usageFields, usageFrom, receiptLines} from './logs.js';

import {features} from './ui.js';
import {variantEditor,addSpec,changeKind,readVariants,specName} from './variants.js';
const autoPolicies=['adaptive','latency','throughput','economy'];
const descriptions={
  adaptive:'综合首字耗时、预计生成时间、负载和失败率，自动选择最合适的线路。',
  latency:'偏好更快开始回答的线路，适合交互对话。非流式请求使用总响应时间。',
  throughput:'偏好持续输出更快的线路，适合长文本。只使用具备完整用量的流式样本估算速度。',
  weighted:'同优先级按权重随机分配。权重为零的线路永不参与请求。',
  balanced:'综合权重、近期延迟、并发与失败次数，让不同容量的渠道共同承载。',
  cost:'使用本次输入估计和输出上限计算采购费用，同优先级优先选择低成本线路。',
  economy:'先排除首字、速度和错误率不达标的线路，再按优先级选择采购成本低的线路。每条可用线路均需填写成本。',
  sticky:'同一访问密钥和 X-NiceAPI-Session 会话尽量命中同一线路，故障时允许切换。'
};
const fields=['input','output','read','write','write1h'];
function rateValues(prefix,rate={}) {
  return h`<div class="rate-fields">
    ${fields.map((k,i)=>field(rateNames[k],amount(prefix+k,rate[k]??'',i<2?'必填':i===4?'继承写入':'继承输入')))}
  </div>`;
}
function rateEditor(prefix,rate,wholesale=false) {
  const mode=rate?.mode || (wholesale?'none':'tokens');
  const modes={...(wholesale?{none:'暂不记录'}:{}),tokens:'按 Token',request:'按请求',variants:'按规格',free:'明确免费'};
  return h`<div class="rate-editor" data-prefix="${prefix}">
    <div class="split"><b>${wholesale?'采购成本':'对外售价'}</b>${select(prefix+'mode',modes,mode,wholesale?'采购计费方式':'售价计费方式')}</div>
    <div class="rate-tokens flow" ${mode==='tokens'?'':'hidden'}>
      <small>美元 / 100 万 Token。缓存字段留空继承对应单价，填 0 表示该项免费。</small>
      ${rateValues(prefix,rate)}
      <details class="tier-fold" ${rate?.tier?'open':''}><summary>长上下文价格</summary>
        ${toggle(prefix+'tier','启用第二档',!!rate?.tier)}
        <div class="tier-fields" ${rate?.tier?'':'hidden'}>
          ${field('总输入超过此 Token 数，整笔使用第二档',numeric(prefix+'above',rate?.tier?.above??200000,1,10000000))}
          ${rateValues(prefix+'high',rate?.tier)}
        </div>
      </details>
    </div>
    <div class="rate-request" ${mode==='request'?'':'hidden'}>${field('美元 / 次',amount(prefix+'each',rate?.each??'','必填'))}</div>
    ${variantEditor(prefix,store.variantKind,rate)}
    <div class="rate-free" ${mode==='free'?'':'hidden'}>${note(wholesale?'此线路采购成本记为零。':'该模型以零元结算。免费请求仍计入请求数和并发。','warn')}</div>
  </div>`;
}
function getRate(d,p) {
  const mode=d[p+'mode'];
  if(mode==='none')return null;
  if(mode==='free')return {mode};
  if(mode==='variants')return readVariants(p);
  if(mode==='request')return {mode,each:d[p+'each']};
  const card=prefix=>Object.fromEntries(fields.filter(k=>d[prefix+k]?.trim()).map(k=>[k,d[prefix+k].trim()]));
  const out={mode,...card(p)};
  if (d[p+'tier']) out.tier={above:+d[p+'above'],...card(p+'high')};
  if(!out.input||!out.output||out.tier&&(!out.tier.input||!out.tier.output)) throw new Error('按 Token 计价时必须明确填写输入和输出单价，免费项目请填 0。');
  return out;
}
const canAdapt=(channel,kind)=>kind==='chat'&&store.data.channels.find(c=>c.id===channel)?.provider==='openai';
function laneEditor(lane={},i) {
  const prefix='l'+i;
  const channel=lane.channel||store.data.channels[0]?.id||'';
  const opts=Object.fromEntries(store.data.channels.map(c=>[c.id,c.name+(c.enabled?'':' · 暂停')]));
  return h`<div class="lane-editor" data-lane="${prefix}">
    <div class="lane-top"><span>${icon('network',16)} 线路</span>${square('remove-lane','trash','移除此线路',prefix,'red')}</div>
    <div class="lane-fields">
      ${field('上游渠道',select(prefix+'channel',opts,channel))}
      ${field('上游模型名',input(prefix+'upstream',lane.upstream,'供应商模型标识','text',true))}
      ${field('优先级 ↑',numeric(prefix+'priority',lane.priority??1,1,1000))}
      ${field('权重',numeric(prefix+'weight',lane.weight??100,0,10000))}
    </div>
    <div data-dialect ${canAdapt(channel,store.variantKind)?'':'hidden'}>
      ${field('上游对话接口',select(prefix+'dialect',{native:'保持客户端协议',chat:'仅 Chat Completions',responses:'仅 Responses'},lane.dialect||'native'),
        '线路只支持一种接口时自动转换文本、函数工具与流式事件。需要保存会话等无法转换的请求会跳过这条线路。')}
    </div>
    <details><summary>能力与长度限制 ${lane.constraints?.context||lane.constraints?.output||lane.constraints?.exclude?.length?'· 已设置':'· 可选'}</summary>
      <div class="cols">
        ${field('最大上下文 · Token',numeric(prefix+'context',lane.constraints?.context??0,0,100000000))}
        ${field('最大输出 · Token',numeric(prefix+'outputLimit',lane.constraints?.output??0,0,1000000))}
      </div>
      <small>0 表示不额外限制。上下文按输入估计加输出上限计算。勾选本线路不支持的能力。</small>
      <div class="actions exclusions">${Object.entries(features).map(([key,label])=>h`<label class="check-row"><input type="checkbox" name="${prefix}exclude" value="${key}" ${lane.constraints?.exclude?.includes(key)?'checked':''}>${label}</label>`)}</div>
    </details>
    <details><summary>采购成本 ${lane.cost?'· 已设置':'· 可选'}</summary>${rateEditor(prefix+'cost',lane.cost,true)}</details></div>`;
}
function strategy(m) {
  const p=m.policy||'adaptive',t=m.tuning||{};
  return h`<div class="cols">${field('选路策略',select('policy',policy,p))}${field('每次请求最多尝试几条线路',numeric('attempts',m.attempts??2,1,8))}</div>
    <p id="policy-description">${descriptions[p]}</p>
    <div id="first-wait" ${(m.kind||'chat')==='chat'?'':'hidden'}>
    ${field('首字等待上限 · 毫秒',numeric('firstContentMs',t.firstContentMs??0,0,120000),'0 关闭，可设 100 至 120000。仅限有备用线路的纯文本流式 Chat。首条线路超时或只返回空事件时，取消原连接再尝试备用。上游仍可能计费，采购成本将标为未知。')}
    </div>
    <details id="auto-options" ${autoPolicies.includes(p)?'':'hidden'}><summary>调度目标与降级规则</summary>
      <div class="trio">
        ${field('首字 P90 上限 · ms',numeric('maxLatency',t.maxLatency??1800,25,600000))}
        ${field('速度 P10 下限 · t/s',numeric('minSpeed',t.minSpeed??20,0,100000))}
        ${field('最高错误率 · %',numeric('maxError',t.maxError??15,0,100))}
        ${field('最少观测次数',numeric('minSamples',t.minSamples??3,1,40))}
        ${field('采样窗口 · 秒',numeric('window',t.window??900,60,86400))}
        ${field('探索流量 · %',numeric('explore',t.explore??3,0,25))}
      </div>
      ${field('所有已观测线路均未达标时',select('fallback',{best:'在可用线路中择优',strict:'排除未达标线路'},t.fallback||'best'))}
      <small>每条线路按上游模型独立采样，最多保留窗口内最后 40 次。以少量流量持续观测同档候选。样本不足时按权重启动。首字与生成速度目标仅适用于流式请求。</small>
      ${toggle('allowPreference','允许应用指定本次调度偏好',t.allowPreference??false,'可在智能、低延迟和生成速度之间切换。采购价齐全时也可选达标后低价。保留质量要求、项目授权与售价。')}
    </details>`;
}
function editorValue(f,d) {
  const prev=store.editModel;
  return {
    name:prev?.name||d.name,version:prev?.version,kind:prev?.kind||d.kind,policy:d.policy,
    enabled:checkOf(f,'enabled'),maxOutput:+d.maxOutput,attempts:+d.attempts,
    rate:getRate(d,'sell'),
    tuning:{maxLatency:+d.maxLatency,minSpeed:+d.minSpeed,maxError:+d.maxError,minSamples:+d.minSamples,window:+d.window,explore:+d.explore,fallback:d.fallback,
      allowPreference:autoPolicies.includes(d.policy)&&checkOf(f,'allowPreference'),
      firstContentMs:(prev?.kind||d.kind||'chat')==='chat'?+d.firstContentMs:0,
      allowCount:['chat','responses'].includes(prev?.kind||d.kind)&&checkOf(f,'allowCount'),
      vectorSize:(prev?.kind||d.kind)==='embedding'?+d.vectorSize:0,
      continuationHours:['chat','responses'].includes(prev?.kind||d.kind)?+d.continuationHours:0},
    lanes:$$('[data-lane]',f).map(el=>{
      const p=el.dataset.lane;
      return {channel:d[p+'channel'],upstream:d[p+'upstream'],priority:+d[p+'priority'],weight:+d[p+'weight'],cost:getRate(d,p+'cost'),
        dialect:canAdapt(d[p+'channel'],prev?.kind||d.kind||'chat')?d[p+'dialect']:'native',
        constraints:{context:+d[p+'context'],output:+d[p+'outputLimit'],exclude:$$('input:checked[name="'+p+'exclude"]',el).map(x=>x.value)}};
    })
  };
}
function openModel(name,id,upstream='',template) {
  if(!store.data.channels.length) {
    return dialog('请先添加上游',h`<div class="dialog-body">${note('模型通过渠道连接服务商。先连接一个上游，再绑定模型。')}</div><footer>${button('close','返回')}${button('new-channel','添加渠道','plus','primary')}</footer>`,'compact');
  }
  const old=modelByName(name);
  const m=template||old||{name:upstream,lanes:[{channel:id,upstream}]};
  store.editModel=old;
  store.variantKind=m.kind||'chat';
  store.laneSeq=m.lanes.length;
  store.preview=null;
  const content=h`${m.importing?note('请核对模型类型、额度换算、缓存与输出倍率。旧站的内置规则无法完整推断。当前默认暂停调用，核对后可手动启用。','warn'):''}
    <div class="cols">${field('对外模型名',input('name',m.name,'例如 product-chat','text',true,old||m.importing?'readonly':''),'接入方仅需记住这个名称。')}
    ${field('模型类型',old?input('kindTitle',kinds[old.kind],'','text',false,'readonly'):select('kind',kinds,m.kind||'chat'))}
    ${field('单次最大输出 · Token',numeric('maxOutput',m.maxOutput||4096,1,1000000))}
    ${toggle('enabled','允许调用',m.enabled??true,'暂停后不会接收新请求。')}
    </div><section class="info-block">${rateEditor('sell',m.rate)}
    <div id="vector-config" ${m.kind==='embedding'?'':'hidden'}>
      ${field('固定向量维度',numeric('vectorSize',m.tuning?.vectorSize||0,0,65536),'0 跟随调用方。固定后自动补充维度，拒绝不匹配的输入和返回值。')}
      ${note('支持 OpenAI 兼容和 Gemini 原生渠道。同一路由的线路务必提供相同模型与向量空间，维度相同也可能无法混用。')}
    </div>
    <div id="count-config" ${['chat','responses'].includes(m.kind||'chat')?'':'hidden'}>${toggle('allowCount','开放厂商 Token 计数',m.tuning?.allowCount??false,'仅对支持此接口的上游生效。计数会发送输入给厂商，计入限流，对调用方免费。请先确认上游费用。')}
      ${field('Responses 续接有效期 · 小时',numeric('continuationHours',m.tuning?.continuationHours??0,0,720),'0 表示关闭。启用后调用方仍需显式传 store: true。上游会保存对话，网关只保留加密标识和用量。关闭将清除已有续接标识。')}</div></section>
    <section class="info-block"><h3>智能调度</h3>${strategy(m)}</section>
    <div class="split"><h3>上游线路</h3>${button('add-lane','添加线路','plus','small')}</div>
    <small>优先级越高越先选。同档按策略分配，权重 0 暂停。已开始输出的请求不会切换服务商。</small>
    <div id="lanes">${m.lanes.map(laneEditor)}</div>
    ${field('变更说明',input('reason','','写入审计和版本历史，例如 调整缓存价格','text',false,h`maxlength="140"`))}
    <details><summary>自定义计费样例</summary>${usageFields({input:1000,output:300})}</details>
    <div id="preview-result"></div>`;
  dialog(old?'编辑模型':'创建模型',form('model',content,h`${button('close','取消')}${submit('预览变更','forward')}`),'drawer large',old?'当前配置 v'+old.version+' · 生效价表 #'+old.priceId:'定义外部名称、价格和候选线路。');
  syncChoices();
}
function syncChoices(){
  const kind=store.variantKind;
  for(const mode of $$('.rate-editor .split select')){
    const option=mode.querySelector('[value=variants]');
    option.hidden=option.disabled=!['image','imageEdit','video'].includes(kind);
    const tokens=mode.querySelector('[value=tokens]');
    tokens.hidden=tokens.disabled=['image','imageEdit','video','speech','translation','transcription','rerank','moderation'].includes(kind);
    if(tokens.disabled&&mode.value==='tokens'){mode.value='request';change(mode);}
  }
}
store.openModel=openModel;

function previewRows(preview) {
  const rows=preview.changes;
  const sample=preview.sample;
  return h`<div class="info-block preview"><h3>发布前核对</h3>${rows.some(r=>r.lines[0]?.spec)?h`<p>规格价表示例按首个规格的一张图片或 5 秒视频试算。其他规格可在费用试算中切换。</p>`:h`<p>按 ${num(sample.input)} 普通输入、${num(sample.read+sample.write+sample.write1h)} 缓存、${num(sample.output)} 输出试算。</p>`}
    ${table(['模型','当前价格','变更后','差额'],rows.map(c=>h`<tr><td>${c.name}${c.lines[0]?.spec?h`<small class="sub">${specName(c.lines[0].spec)}</small>`:''}</td><td>${usd(c.before,true)}</td><td>${usd(c.after,true)}</td><td>${c.delta==null?'—':(c.delta>0?'+':'')+usd(c.delta,true)}</td></tr>`),'receipt-lines')}
    ${rows.length===1?receiptLines(rows[0]):''}
    ${rows.map(c=>h`${c.history?.matched?note(h`<b>${c.name} · 近 7 天用量回放</b><br>按最近 ${c.history.matched} 笔相同用量，当前价 ${usd(c.history.before,true)}，新价 ${usd(c.history.after,true)}。${c.history.more?'仅取最近样本。':''}未含退款和预留封顶，历史账单保持不变。`):''}
      ${c.warnings.map(w=>note(c.name+' · '+w,'warn','alert'))}`)}
    ${!rows.some(r=>r.priceChanged)?note('本次未调整价格，原价格版本不变。'):''}
  </div>`;
}
async function previewOrPublish(f,data) {
  const signature=JSON.stringify(data);
  if(store.preview===signature) {
    const result=await api('models/publish',data);
    store.preview=null;
    return store.saved('已发布 '+result.changes.length+' 个模型');
  }
  const result=await api('models/preview',data);
  if(!f.isConnected)return;
  store.preview=signature;
  show($('#preview-result',f),previewRows(result));
  show($('footer',f),h`${button('close','取消')}${submit('确认发布','check')}`);
  $('#preview-result',f).scrollIntoView({block:'center'});
}
function invalidate(f) {
  if(!store.preview||!f||!$('#preview-result',f))return;
  store.preview=null;
  show($('#preview-result',f),'');
  show($('footer',f),h`${button('close','取消')}${submit('预览变更','forward')}`);
}
function addLane() {
  const f=$('[data-form=model]');
  invalidate(f);
  const used=$$('[data-lane]',f).map(e=>$('select',e).value);
  if(used.length>=32)throw new Error('每个模型支持最多 32 条线路。');
  const next=store.data.channels.find(c=>!used.includes(c.id));
  if(!next)throw new Error('每个渠道只能参与一次。请先添加其他渠道。');
  const temp=document.createElement('div');
  show(temp,laneEditor({channel:next.id,upstream:f.elements.name.value},store.laneSeq++));
  $('#lanes').append(temp.firstElementChild);
  syncChoices();
  $('#lanes').lastElementChild.scrollIntoView({block:'center'});
}
function removeLane(prefix,el) {
  const lane=el.closest('[data-lane]');
  invalidate(lane.closest('form'));
  lane.remove();
}
function editBatch() {
  const rows=store.data.models.map(({name,version,rate})=>({name,version,rate}));
  store.preview=null;
  dialog('批量编辑价表',form('bulk',h`${note('每一行仅更新对应模型的价格。可以删除不想改动的行。任一模型冲突或配置有误，整批均不会发布。')}
    ${field('模型与费率 · JSON',h`<textarea name="entries" class="mono" rows="13" spellcheck="false" required>${JSON.stringify(rows,null,2)}</textarea>`)}
    ${field('变更说明',input('reason','','本次统一调价原因','text',true))}
    ${usageFields({input:1000,output:300})}<div id="preview-result"></div>`,foot('预览变更')),'wide');
}
async function bulk(f,d) {
  const entries=asJSON(d.entries);
  if (!Array.isArray(entries)||!entries.length || entries.length>200)throw new Error('请提供 1 至 200 条模型价表。');
  const models=entries.map(x=>{
    const m=modelByName(x?.name);
    if (!m) throw new Error('未知模型 '+(x?.name||''));
    return {...m,version:x.version,rate:x.rate};
  });
  await previewOrPublish(f,{models,reason:d.reason,sample:usageFrom(d)});
}
export const actions={
  'new-model':()=>openModel(),'edit-model':v=>openModel(v),
  'add-lane':addLane,'remove-lane':removeLane,
  'add-variant':(p,el)=>{invalidate(el.form);addSpec(p,el);},
  'remove-variant':(_,el)=>{invalidate(el.form);el.closest('[data-variant]').remove();},
  'bulk-json':editBatch,
  'clone-model':v=>{const m=modelByName(v);openModel('',null,'',{...m,name:m.name+'-copy',enabled:false});}
};
export const forms={
  model:(f,d)=>previewOrPublish(f,{models:[editorValue(f,d)],reason:d.reason||'更新模型配置',sample:usageFrom(d)}),bulk
};
export function change(el) {
  const f=el.closest('[data-form=model]');
  if(!f)return;
  invalidate(f);
  if(el.name==='policy'){
    $('#policy-description').textContent=descriptions[el.value];
    $('#auto-options').hidden=!autoPolicies.includes(el.value);
  }
  if(el.name==='kind'&&$('#count-config'))$('#count-config').hidden=!['chat','responses'].includes(el.value);
  if(el.name==='kind'&&$('#vector-config'))$('#vector-config').hidden=el.value!=='embedding';
  if(el.name==='kind'&&$('#first-wait'))$('#first-wait').hidden=el.value!=='chat';
  if(el.name==='kind'){changeKind(f,el.value);syncChoices();}
  if(el.name==='kind'||el.name.endsWith('channel')){
    const kind=store.editModel?.kind||f.elements.kind?.value||'chat';
    for(const row of $$('[data-lane]',f))$('[data-dialect]',row).hidden=!canAdapt(f.elements[row.dataset.lane+'channel'].value,kind);
  }
  const r=el.closest('.rate-editor');
  if(!r)return;
  if(el.name===r.dataset.prefix+'mode') {
    for(const key of ['tokens','request','free','variants'])$('.rate-'+key,r).hidden=key!==el.value;
  }
  if(el.name===r.dataset.prefix+'tier')$('.tier-fields',r).hidden=!el.checked;
}
function dirty(el){invalidate(el.closest('form'));}
export {dirty as input};
export function clear(){store.editModel=null;store.preview=null;}
