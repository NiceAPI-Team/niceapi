import {$,h,show,button,pill,note,def,store,copy,time,dialog,close,table,num} from './ui.js';

export const phases={queued:'排队中',running:'生成中',succeeded:'已完成',failed:'生成失败',expired:'上游超时',cancelled:'已取消',review:'待核对'};
const issue={task_spec_changed:'厂商返回的规格与下单时不同，请核对结果和费用。',result_expired:'本地链接已清理，不能再从网关提取结果。',
  task_poll_unresolved:'连续获取状态失败，已转入核对。',task_account_changed:'上游账号有变化，请联系管理员核对。',task_timeout:'超过等待时限，请核对厂商账单。'};
let timer,control,link,revision=0;
export function clearTask(){
  clearTimeout(timer);control?.abort();link=null;revision++;
}
function auth(f){
  const token=f.elements.token.value.trim();
  if(!/^nk_[\w-]{30,90}$/.test(token))throw new Error('请填写提交该任务的密钥。');
  return {Authorization:'Bearer '+token};
}
async function read(path,f,signal){
  const r=await fetch('/v1/video/tasks'+path,{headers:auth(f),signal});
  const data=await r.json();
  if(!r.ok)throw new Error(data.error?.message||'读取任务失败');
  return data;
}
export const taskPill=status=>pill(phases[status]||status,status==='succeeded'?'good':['running','queued'].includes(status)?'blue':'warn',true);
function card(job){
  const live=job.status==='queued'||job.status==='running';
  const billing=job.billing;
  const review=billing.status==='review';
  const paid=Number(billing.charged)>0;
  const status=review?'待核对':live?'预留中':paid?'已结算':Number(billing.reserved)===0?'免费':'已释放';
  const done=job.status==='succeeded';
  const progress=live?(job.status==='running'?1:0):2;
  const stages=['任务受理','上游生成',done?'结果就绪':'结束','费用核对'];
  const info=job.notice?issue[job.notice]||'正在重新获取状态，不会重复提交。':live?'网关会继续查询。离开页面后，可用相同密钥查看最近任务。':'';
  return h`<section class="panel response task-view">
    <div class="split"><h2>${job.model}</h2>${taskPill(job.status)}</div>
    <div class="task-steps">${stages.map((label,i)=>h`<span class="${i<progress||!live&&i<=progress||!live&&!review?'done':i===progress?'current':''}"><i></i>${label}</span>`)}</div>
    ${info?note(info,review?'warn':'neutral'):''}
    <div class="task-price"><div><small>${status} · USD</small><strong>$${live||review?billing.held:billing.charged}</strong></div><div><small>成交价表</small><b>#${billing.version}</b></div></div>
    <dl>${def('视频规格',job.resolution+' · '+job.duration+' 秒 · '+(job.generate_audio?'有声':'无声'))}${def('提交时间',time(job.created_at*1000,'long'))}
    ${def('状态更新',time(job.updated_at*1000,'long'))}${job.usage?.completion_tokens?def('上游输出',num(job.usage.completion_tokens)+' Token'):''}
    ${def('任务编号',h`<code>${job.id}</code>`)}${def('请求编号',job.request_id)}</dl>
    ${job.content?.video_url?note(store.me.demo?'演示环境返回模拟地址，没有生成实际视频。':'结果链接可能带有临时访问权限，请及时保存并妥善保管。页面不会自动访问链接。'):''}
    <div class="actions">
      ${job.content?.video_url?button('task-link','复制结果地址','copy','primary'):''}
      ${button('receipt','查看用量收据','receipt','small',job.request_id)}
      ${button('task-open','刷新状态','refresh','small',job.id)}
    </div></section>`;
}
export async function watchTask(id,f=$('[data-form=lab]')){
  clearTask();
  const stamp=revision;
  const target=$('#play-results');
  const ctl=control=new AbortController();
  const tick=async()=>{
    if(!f?.isConnected||!target?.isConnected||revision!==stamp)return;
    try{
      const data=await read('/'+encodeURIComponent(id),f,ctl.signal);
      if(!f.isConnected||stamp!==revision)return;
      link=data.content?.video_url;
      show(target,card(data));
      if(['queued','running'].includes(data.status))timer=setTimeout(tick,Math.min(15000,Math.max(900,(data.poll_after_ms||2000)+200)));
    }catch(e){
      if(!f.isConnected||stamp!==revision||ctl.signal.aborted)return;
      show(target,h`<div class="panel access-box">${note(e.message,'warn')}<dl>${def('任务编号',id)}</dl>${button('task-open','重新查询','refresh','',id)}</div>`);
    }
  };
  await tick();
}
async function recent(){
  const f=$('[data-form=lab]');
  const stamp=revision;
  const rows=await read('?page_size=50',f);
  if(!f.isConnected||stamp!==revision)return;
  dialog('当前密钥的视频任务',h`<div class="dialog-body">${rows.items.length?table(['模型与编号','状态','提交时间',''],rows.items.map(r=>h`<tr><td>${r.model}<small class="sub">${r.id}</small></td><td>${taskPill(r.status)}</td><td>${time(r.created_at*1000)}</td><td>${button('task-open','查看','right','small',r.id)}</td></tr>`)):note('当前密钥还未提交视频任务。')}
    <small>共 ${num(rows.total)} 项，显示最新 50 项。仅密钥持有者能获取结果。</small></div><footer>${button('close','关闭')}</footer>`,'wide');
}
export const taskActions={
  'task-open':id=>{close();return watchTask(id);},
  'task-link':()=>link&&copy(link),
  'recent-tasks':recent
};
