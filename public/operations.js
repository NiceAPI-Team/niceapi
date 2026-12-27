import {$,$$,h,store,show,isAdmin,role,icon,pill,badge,button,square,heading,section,empty,table,select,optionMap,byId,field,input,note,dialog,form,foot,confirmAction,def,api,params,usd,time,ago,num,pct,ms,searchBox,policy,reason,toast,submit} from './ui.js';

const activity={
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
const actionLabel={'inventory':'查看目录','review-list':'去核对','simulate':'模拟路由','edit-channel':'配置渠道','edit-model':'编辑模型','project-logs':'查看用量','edit-key':'编辑密钥','channel-logs':'查看异常','key-logs':'查看用量'};
function findings(d) {
  if (!d.count) return h`<div class="panel-body">${note('暂未发现需要处理的问题。样本不足时仍需要主动验证上游。','good','check')}</div>`;
  return h`<div class="signal-list">${d.signals.map(s=>h`<div class="signal-row ${s.level}"><div class="stat-icon">${icon(s.level==='neutral'?'info':'alert',16)}</div>
    <div><b>${s.title}</b><p>${s.hint}</p></div>${button(s.action,actionLabel[s.action]||'查看','','small',s.value)}</div>`)}
    ${d.signals.length<d.count?note('本次仅显示优先级最高的 100 项。'):''}</div>`;
}
function performance(d) {
  const rows=d.lines.map(r=>{
    const p=r.metrics;
    return h`<tr><td><b>${r.model}</b><small class="sub">${r.name}</small></td>
      <td>${policy[r.policy]}<small class="sub">${r.upstream}</small>${r.example?h`<small class="sub">样例 ${r.example.spec} · ${r.example.quantity}${r.example.unit==='image'?' 张':' 秒'}</small>`:''}</td>
      <td>${ms(p.p90)}</td><td>${p.p10==null?'—':num(p.p10,1)+' t/s'}</td><td>${p.errorRate==null?'—':p.errorRate+'%'}</td>
      <td>${p.count}<small class="sub">${r.window/60} 分钟内</small></td>
      <td>${r.reason?pill(reason[r.reason],'warn'):r.flags.length?r.flags.map(s=>pill(reason[s],'warn')):r.cold?pill('待观测'):pill('达标','good')}</td>
      <td>${square('simulate','network','模拟调度',r.model)}</td></tr>`;
  });
  return rows.length?table(['模型 / 渠道','策略 / 上游','首字 P90','速度 P10','错误率','样本','目标',''],rows):empty('pulse','没有启用的线路','发布模型后即可观察各条线路的服务质量。');
}
async function health(signal) {
  const d=await api('health',null,signal);
  const s=d.summary,r=d.runtime;
  return h`${heading('运行健康','过去 24 小时的请求和当前线路观测 · '+time(d.at,'clock')+' 更新',button('refresh','刷新数据','refresh'))}
    <div class="stats">${stat('已完成请求',num(s.successes+s.failed),'network')}${stat('经切换恢复',num(s.rescued)+' / '+num(s.switched),'spark')}
    ${stat('用户取消',num(s.cancelled),'pause')}${stat('占用内存',num(r.memory/1048576,1)+' MiB','database')}</div>
    <div class="flow">
      ${section('检查建议',findings(d),pill(d.count+' 项',d.count?'warn':'good'))}
      ${section('线路实测',performance(d),button('simulate','路由模拟','network','text','',!store.data.models.length))}
      <p class="caption">每条线路最多取窗口内最近 40 次。P90 首字延迟越低越好，P10 持续速度越高越好。速度估算依赖上游最终 Token 数和有效片段间隔。没有样本时留空。</p>
      <div class="cols">
        ${section('常见失败',d.errors.length?table(['错误码','模型','次数',''],d.errors.map(e=>h`<tr><td>${e.error}</td><td>${e.model}</td><td>${e.n}</td>
          <td>${square('error-logs','right','查看错误',e.model+'|'+e.error)}</td></tr>`)):empty('check','未记录失败','过去 24 小时没有已入账的失败调用。'))}
        ${section('本机运行信息',h`<dl class="panel-body">${def('Node.js',r.node)}${def('进程运行时间',num(r.uptime/3600,2)+' 小时')}
          ${def('SQLite 占用',num(r.bytes/1048576,2)+' MiB')}${def('最大请求体',num(r.maxBody/1048576)+' MiB')}
          ${def('Prometheus 指标',r.prometheus?'已开启':'未开启')}${def('存活检查','/healthz')}</dl>`)}
      </div>
    </div>`;
}
function settings() {
  const {user,zone,expires,demo}=store.me;
  const d=store.data,base=location.origin+'/v1';
  const paths=[
    ['/v1/chat/completions','对话与流式聊天，可跨协议转换'],['/v1/messages','Anthropic 原生消息'],['/v1beta/models/{model}:generateContent','Gemini 原生生成，也支持 streamGenerateContent'],
    ['/v1/responses','Responses 原生接口'],['/v1/embeddings','文本向量'],['/v1/rerank','重排序'],['/v1/images/generations','图像生成'],['/v1/audio/speech','文本转语音'],
    ['/v1/images/edits','图像编辑 · 表单上传'],['/v1/audio/transcriptions','语音转写 · 表单上传'],['/v1/audio/translations','语音翻译 · 表单上传'],
    ['/v1/moderations','内容审核'],['/v1/completions','文本补全'],
    ['/v1/video/tasks','提交视频任务 · 方舟'],['/v1/video/tasks/{id}','查询视频任务 · GET'],
    ['/v1/messages/count_tokens','Messages 输入计数'],['/v1/responses/input_tokens','Responses 输入计数'],['/v1beta/models/{model}:countTokens','Gemini 输入计数'],
    ['/v1/models','查询当前密钥可用模型与价格'],['/v1/usage','查询密钥预算与预留'],['/v1/estimate','预检单次请求的预留上限']
  ];
  return h`${heading('使用与设置','接入地址、账户安全、使用规则和部署信息。')}
    <div class="flow">
      ${demo?note('这是本地演示，所有数据仅保存在内存中。请使用正式服务接入生产上游。','warn','alert'):''}
      <div class="cols"><div class="panel access-box"><h2>接入应用</h2><div><small>OpenAI SDK · Base URL</small>
        <div class="secret"><code>${base}</code>${square('copy','copy','复制 Base URL',base)}</div></div>
        <div class="actions">${button('snippet','接入代码','code','primary','',!d.models.some(m=>m.enabled))}${button('go','访问密钥','key','','keys')}</div>
        <p>使用 NiceAPI 签发的访问密钥。服务商的原始密钥仅保存在上游渠道中。</p></div>
        <div class="panel access-box"><h2>个人账户</h2><dl>${def('用户名',user.name)}${def('权限',role[user.role])}${def('会话到期',time(expires,'long'))}${def('账单时区',zone)}</dl>
          <div class="actions">${button('theme','切换主题','moon')}${demo?'':h`${button('security','账号安全','lock')}${button('password','修改密码','key')}`}${button('logout','退出登录','logout','ghost')}</div></div></div>
      ${section('接口索引',table(['路径','调用方式','用途'],paths.map(([url,label])=>h`<tr><td><code>${url}</code>${square('copy','copy','复制接口地址',location.origin+url)}</td>
        <td>${pill(url==='/v1/usage'||url==='/v1/models'?'GET':'POST','blue')}</td><td>${label}</td></tr>`)))}
      <div class="panel access-box"><h2>请求和账单</h2>
        <details><summary>为什么预留金额可能高于最终费用？</summary><p>系统用请求字节、消息开销和输出上限估算预留。请求完成后按供应商报告的用量和发起时冻结的价格结算，释放差额。凭据不完整时进入待核对。预留不会直接转成扣费。</p></details>
        <details><summary>怎样防止同一个操作发两次？</summary><p>发送 Idempotency-Key 请求头。相同访问密钥再次使用同一标识会得到 409 和原请求编号。网关不保存完整响应，无法重放原文。已输出的流不会拼接其他服务商的回答。</p></details>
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
