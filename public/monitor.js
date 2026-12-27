import {$,h,show,store,api,input as control,icon,time,num,usd,decimal,ms,button,heading,empty,
  dialog,form,field,select,choices,numeric,amount,toggle,def,foot,note,pill,checkOf,confirmAction,progress,
  modelByName,channelById,byId,providers,tabs} from './ui.js';

const reasons={
  manual:'管理员暂停',backup:'从备份恢复，需重新确认',model_changed:'模型配置已变化',channel_changed:'渠道配置已变化',
  overrun:'采购成本超出预估',interrupted:'上次实测被重启中断',check_budget:'当日次数或预算已用完',occupied:'上次线路忙碌或冷却中',
  recent:'近期有成功请求，已跳过',storage_error:'存储错误'
};
const modes={idle:'近期没有成功调用时',always:'每次到期时'};
const states={running:'执行中',ok:'成功',cancelled:'已中止',failed:'失败',interrupted:'已中断'};
const speed=n=>n==null?'—':num(n,2)+' t/s';
const label=r=>pill(states[r.status]||r.status,({running:'blue',ok:'good',failed:'bad',interrupted:'warn'})[r.status],true);
const kind=p=>p.options.minutes?'每 '+p.options.minutes+' 分钟':'仅手动';
const runtime=p=>p.enabled?(p.options.minutes?'定时':'手动'):'已暂停';
let view='all',dataset,review=null,pendingFocus;
const record=id=>byId(dataset.plans,id);
const matched=(model,channel)=>dataset.plans.find(p=>p.model===model&&p.channel===channel);
const action=(p)=>p.enabled?button('pause-check','暂停','pause','text small',p.id):p.reason!=='manual'?button('ack-check','保持暂停','','text small',p.id):'';
function candidates(){
  return store.data.models.filter(m=>m.enabled&&m.kind==='chat'&&m.lanes.some(l=>l.weight&&channelById(l.channel)?.enabled));
}
function card(p){
  const s=p.stats,r=p.history[0],o=p.options,busy=dataset.active===p.id;
  const limited=s.runs>=o.dailyRuns||s.accounted+o.planned>o.dailyBudget;
  const signal=reasons[p.reason]||'';
  return h`<article class="panel monitor-plan" tabindex="-1" data-plan="${p.id}">
    <header><span class="monitor-symbol">${icon('pulse',20)}</span>
      <div><h2>${p.model}</h2><small>${p.name} · ${o.upstream}</small></div>
      ${pill(busy?'执行中':runtime(p),busy?'blue':p.enabled?'good':'neutral',true)}</header>
    <div class="monitor-tags">${pill(o.stream?'流式':'非流式')}${pill(o.participate?'补充选路样本':'只观察',o.participate?'blue':'neutral')}
      ${o.minutes?pill(kind(p)+' · '+(o.when==='idle'?'空闲时':'定时')):''}</div>
    <div class="monitor-last">
      <div>${r?label(r):pill('待首次实测')}<small>${r?time(r.started,'long'):''}</small></div>
      <div class="monitor-values">
        ${[['首字',ms(r?.ttft)],['生成速度',speed(r?.tps)],['总耗时',ms(r?.elapsed)]].map(([k,v])=>h`<span><small>${k}</small><b>${v}</b></span>`)}
      </div>
      ${r?.error?h`<small class="monitor-fault">${r.error}${p.failures?' · 连续 '+p.failures+' 次失败':''}</small>`:''}
      ${r&&p.enabled&&r.version!==p.version?h`<small>此结果来自上一个计划版本</small>`:''}
    </div>
    <div class="monitor-day">
      <div><span>今日占用</span><b>${usd(s.accounted,true)} / ${usd(o.dailyBudget,true)}</b></div>
      ${progress(s.accounted,o.dailyBudget||null)}
      <div><small>${s.runs} / ${o.dailyRuns} 次${s.unknown?' · 含 '+s.unknown+' 笔预估':''}</small>
        <small>${p.enabled&&p.due?'下次检查 '+time(p.due):''}</small></div>
    </div>
    ${signal?h`<p class="monitor-signal">${icon('info',14)}${signal}</p>`:''}
    <footer>${button('check-log','记录','history','text small',p.id)}${action(p)}
      ${button('edit-check',p.enabled?'编辑':'复核启用','edit','small',p.id,busy)}
      ${p.enabled?button('send-check','测一次','play','small primary',p.id,!!dataset.active||limited||dataset.failed):''}</footer>
  </article>`;
}
async function monitor(signal){
  const d=await api('monitor',null,signal);
  signal.throwIfAborted();dataset=d;
  const active=d.plans.filter(p=>p.enabled);
  const plans=d.plans.filter(p=>view==='all'||(view==='active'?p.enabled:!p.enabled));
  const total=d.plans.reduce((sum,p)=>sum+p.stats.accounted,0);
  const available=!!candidates().length;
  const create=button('new-check','新建计划','plus','primary','',!available||d.failed);
  return h`${heading('主动实测','验证备用线路，单独控制每条线路的上游支出。',h`${button('go','运行健康','pulse','','health')}${create}`)}
    ${d.failed?note('实测已停止，请检查数据存储。修复后重启服务。','warn'):''}
    <div class="toolbar monitor-bar">${tabs('monitor-view',{all:'全部 '+d.plans.length,active:'已启用 '+active.length,paused:'暂停 '+(d.plans.length-active.length)},view)}
      <div class="end actions">${pill('今日占用 '+usd(total,true),'blue')}${button('monitor-guide','工作原理','info','text small')}</div></div>
    ${plans.length?h`<div class="monitor-grid">${plans.map(card)}</div>`:
      h`<div class="panel">${empty('pulse',d.plans.length?'此分类暂无计划':'还没有主动实测计划',
        available?'选择对话模型和线路，确认固定测试内容与采购预算。新计划默认仅手动执行。':'请先启用对话模型和渠道，并为候选线路设置采购价。',
        !available?button('go','模型与定价','stack','','models'):d.plans.length?button('monitor-view','查看全部','','','all'):button('new-check','选择线路','forward','','',d.failed))}</div>`}
    <p class="caption">每次实测会向上游发起真实请求。费用不进入用户账单。未收到完整用量时，按预估金额占用计划预算。</p>`;
}

function laneOptions(name){
  return Object.fromEntries((modelByName(name)?.lanes||[]).filter(l=>l.weight&&channelById(l.channel)?.enabled).map(l=>[
    l.channel,channelById(l.channel).name+' / '+l.upstream+(l.cost?'':' · 待填采购价')]));
}
function editCheck(id,draft){
  const old=id&&record(id),options=old?.options;
  const models=candidates();
  const model=draft?.model||old?.model||models[0]?.name;
  const channel=draft?.channel||old?.channel||Object.keys(laneOptions(model))[0];
  if(!model||old&&!Object.hasOwn(laneOptions(model),channel)){
    dialog('线路不可用',h`<div class="dialog-body">${note('请确认模型和渠道已启用、对应线路已关联，并且权重大于零。重新启用前需要重新核对采购价。','warn')}</div>
      <footer>${button('close','关闭')}${button('go','模型与定价','stack','primary','models')}</footer>`);
    return;
  }
  const v=draft||{minutes:options?.minutes??0,stream:options?.stream??true,participate:options?.participate??false,
    timeout:options?.timeout??15,dailyRuns:options?.dailyRuns??8,dailyBudget:decimal(options?.dailyBudget??100000000),when:options?.when||'idle'};
  const content=h`<div class="monitor-fields">
    ${old?h`<div class="monitor-pair">${field('对外模型',h`<b>${model}</b>`)}${field('渠道',h`<b>${old.name}</b>`)}
      ${control('monitorModel',model,'','hidden')}${control('monitorChannel',channel,'','hidden')}</div>`:
    h`${field('对外模型',select('monitorModel',Object.fromEntries(models.map(m=>[m.name,m.name])),model,'对外模型'))}
       ${field('渠道与上游',select('monitorChannel',laneOptions(model),channel,'渠道与上游'))}`}
    ${field('间隔 · 分钟',numeric('minutes',v.minutes,0,1440),'填 0 表示仅手动执行')}
    ${field('超时 · 秒',numeric('timeout',v.timeout,2,90),'受渠道超时上限约束')}
    ${field('每天最多次数',numeric('dailyRuns',v.dailyRuns,1,1440),'含手动执行和失败')}
    ${field('本线路每日预算 · USD',amount('dailyBudget',v.dailyBudget,'必须填写',true),'当天用过的额度保留')}
    </div>
    <div id="check-frequency" ${+v.minutes?'':'hidden'}>${field('何时实测',select('when',modes,v.when,'触发条件'),'有用户请求在途或处于冷却期时自动跳过。')}</div>
    ${toggle('stream','流式输出',v.stream,'测量首字和持续速度。关闭后只测全部响应耗时。')}
    ${toggle('participate','样本不足时参与选路',v.participate,'只补同一模型、渠道和输出模式。关闭时仅记录结果。')}
    ${note('这里只生成预览。保存后，只有间隔大于 0 的计划会定时向上游发起请求。')}`;
  dialog(old?'调整实测计划':'新建实测计划',form('monitor-preview',content,foot('预览内容与支出')),'drawer');
}
async function preview(f,d){
  const {monitorModel:model,monitorChannel:channel}=d;
  const old=matched(model,channel);
  const input={model,channel,version:old?.version||0,stream:checkOf(f,'stream'),participate:checkOf(f,'participate'),
    minutes:+d.minutes,when:d.when,timeout:+d.timeout,dailyRuns:+d.dailyRuns,dailyBudget:d.dailyBudget};
  const r=await api('monitor/preview',input);
  if(!f.isConnected||!$('#modal').open)return;
  review={input,revision:r.revision,id:r.id};
  const o=r.options;
  const notice=o.minutes&&o.participate&&o.minutes*60*r.minSamples>r.window;
  dialog('确认实测计划',form('monitor-save',h`
    <div class="monitor-preview"><b>${r.model} → ${r.name}</b><small>${providers[r.provider]} · ${r.upstream} · ${o.stream?'流式':'非流式'}</small>
      <code>${r.prompt}</code>
      <small>固定输入 · 最多输出 ${r.output} Token · ${r.timeout} 秒超时</small>
    </div>
    ${old?note('将替换同一条线路上的旧计划。保留今日支出和历史，选路样本重新积累。','warn'):''}
    <dl class="monitor-summary">
      ${def('执行频率',kind(r)+(o.minutes?' · '+modes[o.when]:''))}
      ${def('调度用途',o.participate?'不足时参与选路':'只观察')}
      ${def('每次预估占用',usd(r.planned,true))}
      ${def('当日限制',o.dailyRuns+' 次 / '+usd(o.dailyBudget,true))}
      ${def('今日已用',r.stats.runs+' 次 / '+usd(r.stats.accounted,true))}
      ${def('当前预算可覆盖',r.remaining+' 次预估请求')}
    </dl>
    ${notice?note('单靠定时实测，当前间隔可能不足以在 '+r.window+' 秒窗口内积累 '+r.minSamples+' 个样本。','warn'):''}
    ${note('实测使用已保存的上游凭据，可能产生真实采购费用。预算基于本地采购价和估计 Token，无法限制供应商的实际扣费。缺少用量按预估占用，超出预估会暂停计划。','warn')}
    ${toggle('confirmMonitor','我已核对线路与支出，同意此计划发送上述内容',false)}`,
    h`${button('check-back','返回编辑','left','push')}${foot(o.minutes?'启用定时实测':'保存手动计划')}`),'drawer');
}

async function log(id){
  const [p]=(await api('monitor?id='+encodeURIComponent(id))).plans;
  if(!p)return;
  const body=h`<div class="dialog-body">
    <div class="monitor-preview"><b>${p.model} · ${p.name}</b><small>${kind(p)} · ${p.options.participate?'补充选路样本':'只观察'}</small>
      <dl class="monitor-summary">${def('今日已知成本',usd(p.stats.known,true))}${def('用量待确认',p.stats.unknown+' 笔')}
      ${def('预算已占用',usd(p.stats.accounted,true))}</dl>
    </div>
    ${p.history.length?h`<div class="monitor-history">${p.history.map(r=>h`<section>
      <div>${label(r)}<b>${time(r.started,'long')}</b><small>${r.manual?'手动':'定时'} · v${r.version}</small></div>
      <div><span>${r.upstream} · ${r.stream?'流式':'非流式'}</span><small>${r.http?'HTTP '+r.http:''} ${r.error}</small></div>
      <div><span>首字 ${ms(r.ttft)} · ${speed(r.tps)} · 总计 ${ms(r.elapsed)}</span>
        <b>${r.cost==null?'预估 ':'采购 '}${usd(r.accounted,true)}</b></div>
      ${r.input!=null?h`<small>输入 ${num(r.input)} · 输出 ${num(r.output)} Token</small>`:''}
    </section>`)}</div><small>仅展示最近 60 笔，实测数据按 30 天清理。不保存模型回答。</small>`:
    empty('history','暂无实测记录','可手动发起一次，或等待定时检查。')}
    </div>`;
  dialog('实测记录',h`${body}<footer>${button('close','关闭')}${button('simulate','查看路由模拟','network','primary',p.model,!modelByName(p.model))}</footer>`,'drawer');
}
function guide(){
  dialog('主动实测如何工作',h`<div class="dialog-body">
    <section><h3>先观察，再选择是否参与调度</h3><p>被动观测使用用户请求。主动实测额外向指定上游发送一条固定消息，只测这一条线路，不重试，不占用项目钱包和用户预算。</p></section>
    <section><h3>限制空闲线路的测试量</h3><p>启用定时后，每个间隔到期才检查。「近期没有成功调用时」会跳过上一个间隔内已有同模式成功调用的线路。所有计划共用一个实测并发位，也受渠道并发、RPM、TPM 和冷却保护。</p></section>
    <section><h3>避免样本挤占</h3><p>只有启用补充选路时，缺少的样本才由近期实测补足。真实样本达标后，实测不再影响评分。参与选路的 429 可以触发渠道冷却，冷却结束后的成功实测可以恢复渠道。</p></section>
    ${note('线路或模型版本变化、超额和备份恢复会暂停相关计划。停止后不会自动恢复。发送给上游的在途请求仍可能计费。','warn')}
  </div>`);
}
function send(id){
  const p=record(id);
  confirmAction('立即实测一次','将对「'+p.model+' · '+p.name+'」发送固定消息。单次预估占用 '+usd(p.options.planned,true)+'，计入今日上游采购预算。','发送一次',async()=>{
    const revision=store.dialogRevision;
    const r=await api('monitor/run',{id,version:p.version,latest:p.history[0]?.id??null,confirmed:true});
    if(store.route!=='monitor'||store.dialogRevision!==revision||!$('#modal').open)return;
    await store.saved(r.over?'超出预估，计划已暂停':r.status==='ok'?'实测完成 · '+ms(r.elapsed):'实测未成功 · '+(r.error||r.status),()=>log(id));
  });
}
function pause(id){
  const p=record(id);
  confirmAction('暂停主动实测','停止本线路的主动实测并撤下已补充的样本。已经发出的上游请求仍可能产生费用。','暂停',async()=>{
    await api('monitor/pause',{id,version:p.version});
    await store.saved('已暂停，恢复前需重新确认');
  });
}
export const views={monitor};
export const actions={
  'ack-check':id=>{
    const p=record(id);
    confirmAction('保持暂停','关闭对应实测提醒并保留全部历史。计划不会自动恢复。','保持暂停',async()=>{
      await api('monitor/ack',{id,version:p.version});await store.saved('已确认暂停');
    });
  },
  'lane-monitor':id=>{view='all';pendingFocus=id;return store.go('monitor');},
  'new-check':()=>editCheck(),
  'edit-check':id=>editCheck(id),
  'check-back':()=>editCheck(review.id,review.input),
  'check-log':log,'pause-check':pause,'send-check':send,
  'monitor-view':v=>{view=v;return store.render(false);},
  'monitor-guide':guide
};
export const forms={
  'monitor-preview':preview,
  'monitor-save':async f=>{
    if(!checkOf(f,'confirmMonitor'))throw new Error('请先核对计划并确认允许实测');
    const {input,revision}=review;
    const res=await api('monitor/configure',{...input,revision,confirmed:true});
    pendingFocus=res.id;view='all';review=null;
    await store.saved(input.minutes?'定时实测已启用':'已保存，可手动发起实测');
  }
};
export function change(el){
  if(el.name==='monitorModel')show(el.form.elements.monitorChannel,choices(laneOptions(el.value),''));
}
export function input(el){
  if(el.form?.dataset.form==='monitor-preview'&&el.name==='minutes')$('#check-frequency').hidden=!Number(el.value);
}
export function mounted(route){
  if(route!=='monitor'||!pendingFocus)return;
  const card=[...document.querySelectorAll('[data-plan]')].find(el=>el.dataset.plan===pendingFocus);
  pendingFocus=null;
  if(card){card.focus({preventScroll:true});card.scrollIntoView({block:'nearest'});}
}
export function clear(){dataset=null;view='all';pendingFocus=null;review=null;}
