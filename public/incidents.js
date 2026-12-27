import {$,h,store,api,section,button,square,pill,dialog,table,icon,empty,note,time,ago,params,select,def} from './ui.js';
const labels={'inventory':'查看目录','review-list':'去核对',simulate:'模拟路由','edit-channel':'配置渠道','edit-model':'编辑模型','project-logs':'查看用量',
  'edit-key':'编辑密钥','channel-logs':'查看异常','key-logs':'查看用量','single-lanes':'查看模型','term-list':'查看套餐','edit-project':'编辑项目',go:'查看余额'};
const states={open:'待处理',muted:'静默中',ack:'已认领',resolved:'已恢复'};
const filters={all:'全部事件',open:'待处理',quiet:'已认领或静默',resolved:'已恢复',failed:'通知失败'};
const eventNames={opened:'发现异常',acknowledged:'认领处理',muted:'暂时静默',resumed:'静默到期',reopened:'重新提醒',resolved:'问题已恢复'};
const delivery={done:'已送达',waiting:'等待发送',failed:'投递失败',skipped:'已跳过',local:'仅站内'};
const target=s=>button(s.action,labels[s.action]||'查看','','small',s.value);
const stateLabel=s=>pill(states[s.state],s.state==='resolved'?'good':s.state==='open'?s.level:'neutral',true);
let single=[],serial=0,query;
export function findings(d){
  const r=d.tracking;
  single=d.single||[];
  const alerts=d.signals.filter(s=>!s.state||s.state==='open');
  const actions=h`<div class="actions">${pill(r.active+' 项待处理',r.active?'warn':'good')}
    ${button('incidents','事件记录','history','small')}</div>`;
  return section('运行告警',h`<div class="signal-list">
    ${r.delivery.failed?note(h`有 ${r.delivery.failed} 条签名通知发送失败。${button('incident-filter','检查投递','','text','failed')}`,'warn'):''}
    ${!r.active?h`<div class="calm">${icon('check',17)} 当前没有待处理的告警</div>`:''}
    ${alerts.map(s=>h`<div class="signal-row ${s.level}">
      <div class="stat-icon">${icon(s.level==='neutral'?'info':'alert',16)}</div>
      <div><b>${s.title}</b><p>${s.hint}</p>${s.id?h`<small>首次发现于 ${ago(s.opened)}</small>`:''}</div>
      <div class="actions">${target(s)}${s.id?button('incident','处理','bell','small',s.id):''}</div></div>`)}
    ${d.count>d.signals.length?note('仅列出前 100 项，请在事件记录中查看其余告警。'):''}
    <div class="alert-caption"><span>${r.signed?'已启用签名通知':'仅在站内记录'} · 每分钟检查</span>
      ${r.quiet?button('incident-filter',r.quiet+' 项已认领或静默','clock','text small','quiet'):''}</div></div>`,actions);
}
function singleList(){
  dialog('单线路模型',h`<div class="dialog-body">
    ${note('这些模型当前只有一个候选。可以增加冗余，或检查是否有其他线路因健康、容量和能力限制被排除。')}
    ${single.map(name=>h`<div class="split"><b>${name}</b><div class="actions">${button('simulate','模拟路由','network','small',name)}${button('edit-model','编辑','','small',name)}</div></div>`)}
    </div><footer>${button('close','完成')}</footer>`);
}
function startRead(){
  const marker=++serial,head=$('#modal[open] header');
  return ()=>marker===serial&&head===$('#modal[open] header');
}
async function history(state='all',page=1){
  const current=startRead();
  const r=await api('alerts?'+params({state,page}));
  if(!current())return;
  query={state,page:r.page};
  const pages=Math.max(1,Math.ceil(r.total/r.size));
  dialog('告警事件记录',h`<div class="dialog-body">
    <div class="split"><div>${select('incident-view',filters,r.state,'选择事件状态')}</div>
      <small>${r.total} 条事件 · 最近检查 ${r.sampled?time(r.sampled,'clock'):'未检查'}</small></div>
    ${r.failure?note('最近的定时检查发生异常，请检查服务运行状态。','warn'):''}
    ${r.items.length?table(['状态','事件','首次出现',''],r.items.map(s=>h`<tr>
      <td>${stateLabel(s)}</td><td><b>${s.title}</b><small class="sub">${s.resolved?'恢复于 '+time(s.resolved,'long'):s.muted?'静默至 '+time(s.muted,'long'):s.owner?'认领人 '+s.owner:s.code}</small></td>
      <td>${time(s.opened,'long')}</td><td>${square('incident','right','查看事件',s.id)}</td></tr>`)):empty('bell','暂无对应的告警','当前筛选下没有事件。')}
    <div class="split"><small>${r.signed?'已启用签名通知，等待投递 '+r.delivery.waiting+' 条':'未配置外部通知，仅保存在站内'}</small><small>恢复后保留 30 天</small></div>
    </div><footer>${button('close','关闭','','push')}${button('incident-page','上一页','back','',r.page-1,r.page<=1)}<small>${r.page} / ${pages}</small>${button('incident-page','下一页','right','',r.page+1,r.page>=pages)}</footer>`,'wide');
}

function render(s){
  const done=s.state==='resolved',quiet=!!s.owner;
  store.incident=s;
  dialog('告警详情',h`<div class="dialog-body"><div class="split"><h3>${s.title}</h3>${stateLabel(s)}</div>
    <div class="info-block"><p>${s.hint}</p>${done?'':h`<div class="actions">${target(s)}</div>`}</div>
    <dl>${def('事件编号',h`<span class="with-icon"><code>${s.id}</code>${square('copy','copy','复制编号',s.id)}</span>`)}
      ${def('首次出现',time(s.opened,'long'))}${s.owner?def('处理人',s.owner):''}
      ${s.resolved?def('恢复时间',time(s.resolved,'long')):s.muted?def('静默至',time(s.muted,'long')):''}</dl>
    ${done?'':h`<div class="alert-tools">
      ${s.state!=='ack'?button('incident-set','认领处理','check','small primary','ack'):''}
      ${quiet?button('incident-set','重新提醒','bell','small','resume'):''}
      ${select('silence',{60:'1 小时',480:'8 小时',1440:'24 小时'},60,'静默时长')}
      ${button('incident-set','静默','clock','small','mute')}</div>
      <small>认领和静默只影响提醒。系统仍会持续检查，恢复后自动结束事件。</small>`}
    <h3>处理时间线</h3>
    <div class="alert-events">${s.events.map(e=>h`<div><i></i><div><b>${eventNames[e.event]||e.event}${e.minutes?' · '+e.minutes/60+' 小时':''}</b>
      <small class="sub">${e.actor||'系统'} · ${time(e.at,'long')}</small>
      ${e.attempts||e.due?h`<small class="sub">${e.attempts} 次投递${e.code?' · HTTP '+e.code:''}${e.due?' · 计划 '+time(e.due,'long'):''}</small>`:''}
      </div>${pill(delivery[e.delivery],e.delivery==='failed'?'bad':e.delivery==='done'?'good':'neutral')}</div>`)}</div></div>
    <footer>${button('incident-return','事件记录','history','push')}${button('close','关闭')}</footer>`);
}
async function detail(id){
  const current=startRead();
  const result=await api('alerts/'+encodeURIComponent(id));
  if(current())render(result);
}
async function update(action){
  const current=startRead();
  const {id,version}=store.incident;
  const result=await api('alerts/change',{id,version,action,minutes:+$('[name=silence]').value});
  if(current())render(result);
  if(store.route==='health')await store.render(true);
}
export const actions={'single-lanes':singleList,incidents:()=>history(),incident:detail,'incident-set':update,'incident-page':p=>history(query.state,+p),
  'incident-filter':state=>history(state),'incident-return':()=>history(query?.state||'all',query?.page||1)};
export function change(el){if(el.name==='incident-view')return history(el.value);}
export function closed(){if(!$('#modal').open){serial++;store.incident=null;query=null;}}
export function clear(){serial++;store.incident=null;query=null;single=[];}
