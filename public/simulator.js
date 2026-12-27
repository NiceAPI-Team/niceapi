import {$,$$,h,show,store,icon,pill,button,field,numeric,select,input,optionMap,channelById,modelByName,note,dialog,form,foot,policy,reason,features,kinds,dataOf,api,ms,pct,num,usd,time,progress} from './ui.js';
import {variantFields,sampleTerms} from './variants.js';

const controls=['maxLatency','minSpeed','maxError','minSamples','window','explore'];
const automatic=['adaptive','latency','throughput','economy'];
const label=id=>channelById(id)?.name||'—';
const speed=t=>t==null?'—':num(t,1)+' t/s';
const percent=t=>t==null?'—':num(t,1)+'%';
const text=m=>['chat','responses','completion'].includes(m.kind);
let last,request;
function options(m){
  const t=m.tuning;
  const endpoints=m.kind==='chat'?{chat:'Chat · 自动转换',responses:'Responses',messages:'Messages',generate:'Gemini'}:{[m.kind]:kinds[m.kind]};
  if(m.kind==='embedding')Object.assign(endpoints,{embedContent:'Gemini · 单条向量',batchEmbedContents:'Gemini · 批量向量'});
  const rated=m.lanes.every(l=>!l.weight||l.cost);
  const available=Object.fromEntries(Object.entries(policy).filter(([id])=>rated||!['cost','economy'].includes(id)));
  const projects=store.data.projects;
  const choices={'':'不限定项目',...Object.fromEntries(projects.map(p=>['project/'+p.id,'项目 · '+p.name])),
    ...Object.fromEntries(store.data.keys.filter(k=>!k.revoked).map(k=>['key/'+k.id,'密钥 · '+k.name+' / '+k.prefix]))};
  return h`<div class="cols">
    ${field('请求接口',select('endpoint',endpoints,m.kind))}
    ${field('响应方式',select('stream',text(m)?{yes:'流式响应',no:'非流式响应'}:{no:'非流式响应'},text(m)?'yes':'no'))}
    ${field('估计输入',numeric('input',1000,0,100000000))}
    ${text(m)?field('输出上限',numeric('output',Math.min(300,m.maxOutput),0,1000000)):''}
  </div>
  ${variantFields(m.rate)}
  ${field('授权范围',select('scope',choices,''))}
  ${['chat','responses'].includes(m.kind)?h`<div><small>所需能力</small>
    <div class="actions exclusions">${Object.entries(features).filter(([key])=>key!=='stream').map(([key,name])=>h`<label class="check-row"><input type="checkbox" name="feature" value="${key}">${name}</label>`)}</div></div>`:''}
  <div class="split sim-group"><h3>调度策略</h3>${pill('线上 · '+policy[m.policy],'blue')}</div>
  ${field('试用策略',select('trial',available,m.policy))}
  <div id="sim-session" ${m.policy==='sticky'?'':'hidden'}>${field('会话标识',input('session','','X-NiceAPI-Session'),'选择密钥可重现该密钥的会话亲和。')}</div>
  <details id="sim-tuning" ${automatic.includes(m.policy)?'':'hidden'}><summary>试调性能目标</summary>
    <div class="cols">
      ${field('首字 P90 · ms',numeric('maxLatency',t.maxLatency,25,600000))}
      ${field('速度 P10 · t/s',numeric('minSpeed',t.minSpeed,0,100000))}
      ${field('最高错误率 · %',numeric('maxError',t.maxError,0,100))}
      ${field('最少样本',numeric('minSamples',t.minSamples,1,40))}
      ${field('窗口 · 秒',numeric('window',t.window,60,86400))}
      ${field('探索流量 · %',numeric('explore',t.explore,0,25))}
    </div>${field('没有达标线路时',select('fallback',{best:'可用线路中择优',strict:'排除未达标线路'},t.fallback))}</details>
  <div><div class="split"><b>模拟停用</b>${button('sim-reset','全部恢复','','text small')}</div>
    <div class="actions exclusions">${m.lanes.map(l=>h`<label class="check-row"><input type="checkbox" name="exclude" value="${l.channel}">${label(l.channel)}</label>`)}</div></div>
  <small>只检查静态授权、协议和线路状态。实际调用还需通过来源、预算、限流和完整参数校验。</small>`;
}
function open(name) {
  const models=store.data.models,m=modelByName(name)||models.filter(m=>m.enabled).sort((a,b)=>b.lanes.length-a.lanes.length)[0]||models[0];
  if(!m)throw new Error('请先创建模型。');
  last=null;
  dialog('路由模拟',form('simulate',h`<div class="sim-fields">
    ${field('对外模型',select('route-name',optionMap(models,'name'),m.name))}
    <div id="sim-options">${options(m)}</div></div>
    <div id="sim-plan" aria-live="polite"><div class="loader"></div></div>`,
    foot('刷新实测数据',button('sim-use','带入模型编辑','edit','push','',true))),'simulator','比较同一时刻的策略，演练故障切换。全程不访问上游，也不会更改配置。');
  $('[data-form=simulate]').requestSubmit();
}
function rationale(res,best) {
  if(!best)return '检查下方的排除原因，或恢复部分被模拟停用的渠道。';
  if(automatic.includes(res.policy)){
    if(best.breach)return '可用候选均未达标，按设定从中择优。';
    if(best.cold)return '当前同档候选缺少足够的观测，先按权重分配。';
    if(res.policy==='economy')return '优先选择达标且预计采购成本更低的线路。';
    if(!res.stream)return '非流式按总耗时、在途负载和失败率评估。';
    if(res.policy==='latency')return '优先缩短等待首字的时间，同时考虑负载和失败率。';
    if(res.policy==='throughput')return '优先持续生成更快的线路，同时考虑负载和失败率。';
    return '综合首字、生成速度、预计输出量、负载和错误率选择。';
  }
  return {balanced:'按负载、近期响应速度和权重动态分流。',weighted:'同优先级按权重分配首选概率。',
    cost:'在同一优先级选择预计采购成本更低的线路。',sticky:'将密钥和会话标识共同用于固定首选。未指定时仅显示分布。'}[res.policy];
}
function scorecard(res){
  return h`<div class="sim-choices">${res.compare.map(p=>{
    const name=p.disabled?reason[p.disabled]:p.first?label(p.first):'没有可用线路';
    return h`<button type="button" data-action="sim-try" data-value="${p.policy}" title="${name}" aria-pressed="${p.policy===res.policy}" ${p.disabled?'disabled':''}>
      <small>${policy[p.policy]}${p.policy===res.policy?icon('check',14):''}</small><b>${name}</b></button>`;
  })}</div>`;
}
function planView(res) {
  const allowed=res.plan.filter(p=>!p.reason).slice(0,res.attempts);
  const best=allowed[0];
  return h`<section class="route-plan">
    <div class="route-hero"><div><small>${policy[res.policy]} · ${best?'最可能首选':'未命中线路'}</small>
      <h2>${!res.enabled?'模型暂停中':best?label(best.channel):'没有符合策略的渠道'}</h2></div>
      <div><small>样例售价</small><b>${usd(res.receipt.amount,true)}</b></div></div>
    <div class="sim-why"><span>${rationale(res,best)}</span>
      ${best?button('sim-cut','模拟首选故障','pulse','small',best.channel):''}</div>
    ${allowed.length?h`<div class="sim-chain">${allowed.map((p,i)=>h`${i?icon('right',14):''}<span><i>${i+1}</i>${label(p.channel)}</span>`)}</div>`:''}
    <div class="split"><h3>各策略的首选</h3><small>${time(res.at,'clock')} 采样</small></div>
    ${scorecard(res)}
    <div class="split"><h3>逐条判断</h3><small>尝试上限 ${res.attempts} 条 · 窗口 ${res.tuning.window} 秒</small></div>
    <div class="route-lines">${res.plan.map((p,i)=>{
      const reasonText=p.reason?reason[p.reason]:allowed.includes(p)?i===0?'首选候选':'候选 '+(i+1):'超出尝试上限';
      const m=p.metrics;
      const details=res.stream?[['首字 P90',ms(m.p90)],['速度 P10',speed(m.p10)]]:[['总耗时中位数',ms(m.response)],['非流式样本',m.responses]];
      return h`<div class="route-line ${p.reason?'excluded':''}">
        <div class="split"><div class="with-icon"><b>${label(p.channel)}</b>${pill(reasonText,p.reason?'neutral':i===0?'blue':'neutral')}</div><strong>${pct(p.share,2)}</strong></div>
        <small>${p.upstream}${p.dialect?' · 仅 '+(p.dialect==='responses'?'Responses':'Chat'):''} · 优先级 ${p.priority} · 权重 ${p.weight} · 预计采购 ${usd(p.estimate,true)}</small>
        ${progress(p.share,1)}
        <div class="route-metrics">${[...details,['错误率',percent(m.errorRate)],['在途',p.inFlight],['样本',m.count]].map(([name,n])=>h`<span><small>${name}</small><b>${n}</b></span>`)}</div>
        <div class="actions">${m.synthetic?pill(m.synthetic+' 个主动实测样本','blue'):''}${p.flags.map(x=>pill(reason[x],'warn'))}${p.cold?pill('样本不足'):''}</div>
      </div>`;
    })}</div>
    ${res.network?note('该项目启用了来源限制，实际请求还需通过 IP 检查。'):''}
    <small>百分比是首选概率。示例顺序会受实时负载、加权分流与探索采样影响。首字和持续速度仅来自流式内容，已经输出时不切换。</small>
  </section>`;
}
function read(f){
  const d=dataOf(f),m=modelByName(d['route-name']);
  const [type,id]=d.scope.split('/');
  return {name:m.name,version:m.version,endpoint:d.endpoint,stream:d.stream==='yes',session:d.session,
    ...(id?{[type]:id}:{}),policy:d.trial,tuning:{fallback:d.fallback,...Object.fromEntries(controls.map(key=>[key,+d[key]]))},
    sample:{input:+d.input,output:+d.output||0,...sampleTerms(d)},exclude:new FormData(f).getAll('exclude'),required:new FormData(f).getAll('feature')};
}
function invalidate(f){
  request?.abort();request=null;last=null;
  $('[data-action=sim-use]',f).disabled=true;
  $('#sim-plan',f).setAttribute('aria-busy','true');
}
async function calculate(f) {
  invalidate(f);
  if(!f.checkValidity())return;
  const controller=request=new AbortController();
  $('.form-error',f).hidden=true;
  const data=read(f);
  const res=await api('models/simulate',data,controller.signal);
  if(!f.isConnected||request!==controller)return;
  last={data,res};
  const result=$('#sim-plan',f);
  show(result,planView(res));result.removeAttribute('aria-busy');
  $('[data-action=sim-use]',f).disabled=false;
}
function useTrial(_,el){
  if(!last||JSON.stringify(last.data)!==JSON.stringify(read(el.form)))throw new Error('试算条件有变化，请刷新实测数据。');
  const {data,res}=last,m=modelByName(data.name);
  if(m.version!==res.version)throw new Error('线上版本已更新，请重新模拟。');
  store.openModel(m.name,null,'',{...m,policy:res.policy,tuning:automatic.includes(res.policy)?res.tuning:m.tuning});
  const details=$('#auto-options');
  if(!details.hidden)details.open=true;
  $('#policy-description').scrollIntoView({block:'center'});
}
export const actions={
  simulate:open,'sim-use':useTrial,
  'sim-try':(value,el)=>{const trial=el.form.elements.trial;trial.value=value;return change(trial);},
  'sim-cut':(id,el)=>{const f=el.form;$$('[name=exclude]',f).find(x=>x.value===id).checked=true;return calculate(f);},
  'sim-reset':(_,el)=>{const f=el.form;for(const x of $$('[name=exclude]',f))x.checked=false;return calculate(f);}
};
export const forms={simulate:calculate};
export function change(el) {
  const f=el.closest('[data-form=simulate]');
  if(!f)return;
  if(el.name==='route-name')show($('#sim-options',f),options(modelByName(el.value)));
  if(el.name==='trial'){
    $('#sim-session',f).hidden=el.value!=='sticky';
    $('#sim-tuning',f).hidden=!automatic.includes(el.value);
  }
  return calculate(f);
}
function onInput(el){
  if(el.closest('[data-form=simulate]'))invalidate(el.form);
}
export {onInput as input};
export function clear(){request?.abort();last=request=null;}
export function closed(){if(!$('#modal').open)clear();}
