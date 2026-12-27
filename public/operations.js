import {$,$$,h,store,show,isAdmin,role,icon,pill,badge,button,square,heading,section,empty,table,select,optionMap,byId,field,input,note,dialog,form,foot,confirmAction,def,api,params,usd,time,ago,num,pct,ms,searchBox,policy,reason,toast,submit} from './ui.js';
import {reference} from './reference.js';
import { findings } from './incidents.js';

const activity={
  'status.settings':'更新状态页','status.post':'发布公告','status.update':'更新公告','status.remove':'撤下公告',
  'batch.file':'上传批处理输入','batch.file.deleted':'删除批处理文件','batch.created':'创建批次','batch.completed':'完成批次',
  'batch.failed':'批次失败','batch.cancelled':'取消批次','batch.expired':'批次过期','batch.interrupted':'批次中断',
  'pricing.applied':'整批调价','pricing.scheduled':'计划调价','pricing.conflict':'调价冲突','pricing.cancel':'取消调价','pricing.ack':'知悉调价冲突',
  'alert.ack':'认领告警','alert.mute':'暂时静默','alert.resume':'重新提醒',
  'monitor.configure':'启用主动实测','monitor.pause':'暂停主动实测','monitor.ack':'确认暂停实测','monitor.start':'发起实测','monitor.finish':'完成实测','monitor.interrupt':'实测中断',
  'pool.add':'扩充上游账号','channel.monitor':'更新目录检查','key.retire':'调整密钥过渡期',
  'wallet.credit':'发放余额','wallet.debit':'扣回余额','wallet.voucher':'兑换入账','voucher.issue':'生成兑换码','voucher.revoke':'撤销兑换码',
  'invite.create':'邀请加入','invite.accept':'接受邀请','invite.revoke':'撤销邀请','backup.restore':'恢复备份',
  'model.create':'创建模型','model.archive':'归档模型','model.update':'更新模型','channel.create':'连接渠道','channel.update':'调整渠道','channel.discover':'检测渠道','channel.archive':'归档渠道',
  'session.login':'账号登录','key.create':'创建密钥','key.rotate':'轮换密钥','key.revoke':'撤销密钥','key.update':'更新密钥','project.create':'创建项目','project.update':'调整项目',
  'user.create':'添加成员','user.update':'调整权限','user.password':'修改密码','setup':'完成初始化','review.confirm':'确认用量','review.release':'释放预留','request.refund':'费用退回',
  'security.confirm':'启用两步验证','security.disable':'关闭两步验证','security.regenerate':'重置恢复码','security.recovery':'使用恢复码','security.logout':'退出登录设备',
  'plan.create':'创建套餐模板','plan.update':'更新套餐模板','subscription.assign':'发放套餐','subscription.stop':'调整套餐排期',
  'import.stage':'迁入渠道和草稿','import.discard':'丢弃迁入草稿',
  'report.export':'导出报表',recover:'恢复在途请求'
};
const resolveSubject=r=>{
  const list=[...store.data.channels,...store.data.keys,...store.data.projects,...store.data.users];
  return byId(list,r.subject)?.name||r.detail?.name||r.subject;
};
function auditRows(rows) {
  return rows.map(r=>h`<tr>
    <td>${time(r.at,'long')}</td><td>${r.actor}</td><td>${activity[r.action]||r.action}</td>
    <td><b>${resolveSubject(r)}</b></td>
    <td>${button('audit-detail','详情','','text',r.id)}</td></tr>`);
}
async function audit(signal) {
  const data=await api('audit?'+params({subject:store.auditSubject,before:store.auditBefore}),null,signal);
  store.auditPage=data;
  return h`${heading('审计日志','跟踪成员变更、密钥轮换、价格发布、费用退回和数据导出。')}
    <form class="toolbar" data-form="audit-filter">${searchBox('subject','按对象标识或请求编号筛选',store.auditSubject)}
    ${submit('筛选')}${button('audit-latest','全部事件','refresh','ghost')}</form>
    <section class="panel">${data.rows.length?table(['时间','操作人','操作','对象',''],auditRows(data.rows)):empty('audit','没有匹配的事件','核对对象标识，或重置筛选。')}
      <div class="pager"><small>已显示 ${data.rows.length} 条</small><div class="actions">
      ${button('audit-first','最近事件','','small','',!store.auditBefore)}${button('audit-next','更早事件','','small',data.rows.at(-1)?.id,!data.more)}</div></div>
    </section>`;
}
function auditDetail(id) {
  const r=store.auditPage.rows.find(row=>row.id===+id);
  dialog(activity[r.action]||r.action,h`<div class="dialog-body"><dl>${def('操作人',r.actor)}${def('发生时间',time(r.at,'long'))}
    ${def('事件标识',r.action)}${def('对象标识',h`<code>${r.subject}</code>${square('copy','copy','复制对象标识',r.subject)}`)}</dl>
    <pre class="code-block">${JSON.stringify(r.detail,null,2)}</pre>
    </div><footer>${r.subject.startsWith('req_')?button('receipt','打开原始收据','receipt','',r.subject):''}${button('audit-object','查看此对象全部事件','audit','primary',r.subject)}</footer>`);
}
const stat=(label,n,symbol)=>h`<div class="panel op-stat"><small>${icon(symbol,17)}${label}</small><strong>${n}</strong></div>`;
function performance(d) {
  const rows=d.lines.map(r=>{
    const p=r.metrics;
    return h`<tr><td><b>${r.model}</b><small class="sub">${r.name}</small></td>
      <td>${policy[r.policy]}<small class="sub">${r.upstream}</small>${r.example?h`<small class="sub">样例 ${r.example.spec} · ${r.example.quantity}${r.example.unit==='image'?' 张':' 秒'}</small>`:''}</td>
      <td>${ms(p.p90)}</td><td>${p.p10==null?'—':num(p.p10,1)+' t/s'}</td><td>${p.errorRate==null?'—':p.errorRate+'%'}</td>
      <td>${p.count}<small class="sub">${r.window/60} 分钟内${p.synthetic?' · 含 '+p.synthetic+' 笔主动实测':''}</small></td>
      <td>${r.reason?pill(reason[r.reason],'warn'):r.flags.length?r.flags.map(s=>pill(reason[s],'warn')):r.cold?pill('待观测'):pill('达标','good')}</td>
      <td>${square('simulate','network','模拟调度',r.model)}</td></tr>`;
  });
  return rows.length?table(['模型 / 渠道','策略 / 上游','首字 P90','速度 P10','错误率','样本','目标',''],rows):empty('pulse','没有启用的线路','发布模型后即可观察各条线路的服务质量。');
}
async function health(signal) {
  const d=await api('health',null,signal);
  const s=d.summary,r=d.runtime;
  return h`${heading('运行健康','过去 24 小时的请求和当前线路观测 · '+time(d.at,'clock')+' 更新',h`${button('status-console','访客状态页','layers')}${button('refresh','刷新数据','refresh')}`)}
    <div class="stats">${stat('已完成请求',num(s.successes+s.failed),'network')}${stat('经切换恢复',num(s.rescued)+' / '+num(s.switched),'spark')}
    ${stat('用户取消',num(s.cancelled),'pause')}${stat('占用内存',num(r.memory/1048576,1)+' MiB','database')}</div>
    <div class="flow">
      ${findings(d)}
      ${section('线路表现',performance(d),h`<div class="actions">${button('go','主动实测','pulse','small','monitor')}
        ${button('simulate','路由模拟','network','text','',!store.data.models.length)}</div>`)}
      <p class="caption">每条线路最多取窗口内最近 40 次。P90 首字延迟越低越好，P10 持续速度越高越好。速度估算依赖上游最终 Token 数和有效片段间隔。没有样本时留空。</p>
      <div class="cols">
        ${section('常见失败',d.errors.length?table(['错误码','模型','次数',''],d.errors.map(e=>h`<tr><td>${e.error}</td><td>${e.model}</td><td>${e.n}</td>
          <td>${square('error-logs','right','查看错误',e.model+'|'+e.error)}</td></tr>`)):empty('check','未记录失败','过去 24 小时没有已入账的失败调用。'))}
        ${section('本机运行信息',h`<dl class="panel-body">${def('NiceAPI','v'+store.me.version)}${def('Node.js',r.node)}${def('进程运行时间',num(r.uptime/3600,2)+' 小时')}
          ${def('SQLite 占用',num(r.bytes/1048576,2)+' MiB')}${def('最大请求体',num(r.maxBody/1048576)+' MiB')}
          ${def('Prometheus 指标',r.prometheus?'已开启':'未开启')}${def('存活检查','/healthz')}</dl>`)}
      </div>
    </div>`;
}
async function settings(signal) {
  const {user,zone,expires,demo}=store.me;
  const d=store.data,base=location.origin+'/v1';
  const index=await reference(signal);
  return h`${heading('接入与帮助','接口地址、使用示例与常见问题。',isAdmin()?button('site-edit','编辑站点首页','edit'):'')}
    <div class="flow">
      ${demo?note('这是本地演示，所有数据仅保存在内存中。请使用正式服务接入生产上游。','warn','alert'):''}
      <div class="cols"><div class="panel access-box"><h2>接入应用</h2><div><small>OpenAI SDK · Base URL</small>
        <div class="secret"><code>${base}</code>${square('copy','copy','复制 Base URL',base)}</div></div>
        <div class="actions">${button('snippet','接入代码','code','primary','',!d.models.some(m=>m.enabled))}${button('go','访问密钥','key','','keys')}${button('allowance','查密钥用量','search')}${d.statusPage?h`<a class="btn" href="/status" target="_blank" rel="noopener">服务状态 ${icon('right',16)}</a>`:''}</div>
        <p>使用 NiceAPI 签发的访问密钥。服务商的原始密钥仅保存在上游渠道中。</p></div>
        <div class="panel access-box"><h2>工作区信息</h2><dl>${def('登录名',user.name)}${def('权限',role[user.role])}${def('账单时区',zone)}${def('当前版本','v'+store.me.version)}</dl>
          <div class="actions">${button('go','个人中心','user','','profile')}${button('go','站点首页','globe','','site')}</div></div></div>
      ${index}
      <div class="panel access-box"><h2>请求和账单</h2>
        <details><summary>为什么预留金额可能高于最终费用？</summary><p>系统用请求字节、消息开销和输出上限估算预留。请求完成后按供应商报告的用量和发起时冻结的价格结算，释放差额。凭据不完整时进入待核对。预留不会直接转成扣费。</p></details>
        <details><summary>怎样防止同一个操作发两次？</summary><p>发送 Idempotency-Key 请求头。相同访问密钥再次使用同一标识会得到 409 和原请求编号。可用相同请求头调用 GET /v1/requests/by-idempotency-key 查回收据。普通调用不保存完整响应，无法重放原文。批处理会单独加密保留输入与结果文件，并提供建批幂等查询。已输出的流不会拼接其他服务商的回答。</p></details>
        <details><summary>在哪里查看错误原因？</summary><p>响应头 x-request-id 可在请求记录中查询。日志不保存请求和回答正文。入账前的认证、请求格式和预算错误直接返回错误码。</p></details>
        ${isAdmin()?h`<details><summary>如何连接内网服务和监控系统？</summary><p>通过环境变量 NICEAPI_ALLOW_ORIGINS 精确指定受信任的来源。NICEAPI_METRICS_TOKEN 设为至少 24 个字符的独立随机令牌后，可通过 Bearer 认证读取 /metrics。服务环境发生变化时需重启。</p></details>`:''}
      </div>
    </div>`;
}
function object(v) {
  store.auditSubject=v;store.auditBefore=null;store.go('audit');
}
export const views={audit,health,settings};
export const actions={
  'audit-detail':auditDetail,'audit-object':object,'audit-latest':()=>object(''),
  'audit-first':()=>{store.auditBefore=null;return store.render(false);},
  'audit-next':v=>{store.auditBefore=v;return store.render(false,true);},
  'error-logs':v=>{const [model,q]=v.split('|');store.logs({model,q,range:'24h',project:''});}
};
export const forms={'audit-filter':(_,d)=>object(d.subject)};
export function clear(){store.auditPage=null;store.auditSubject='';store.auditBefore=null;}
