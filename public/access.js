import {activeBudget,windowForm,windowFields,keyPolicy,capsText} from './windows.js';
import {$,$$,h,store,show,isAdmin,canEdit,role,periods,icon,pill,button,square,heading,section,empty,table,select,optionMap,byId,field,amount,numeric,input,note,close,dialog,form,foot,confirmAction,def,api,usd,decimal,time,ago,keyStatus,progress,searchBox,toggle,checkOf,choices,copy} from './ui.js';

function keyActions(k) {
  return h`<div class="actions">
    ${square('key-logs','receipt','按密钥查看请求',k.id)}
    ${canEdit()&&!k.revoked?h`${square('edit-key','edit','编辑权限和限额',k.id)}
    ${square('key-more','more','轮换或撤销密钥',k.id)}`:''}</div>`;
}
function list() {
  const q=store.query.toLowerCase().trim(),d=store.data;
  const rows=d.keys.filter(k=>(k.name+' '+k.prefix+' '+byId(d.projects,k.project)?.name).toLowerCase().includes(q)&&(!store.keyProject||k.project===store.keyProject)&&(!k.revoked||store.revoked));
  if (!rows.length) return empty('key','没有匹配的密钥','请调整筛选条件。');
  return table(['名称与前缀','项目','状态','已用 / 预算','调用限制','最后使用','操作'],rows.map(k=>h`<tr>
    <td><b>${k.name}</b><code class="sub">${k.prefix}…</code>${k.grace?pill('轮换过渡中','warn'):''}</td>
    <td>${byId(d.projects,k.project)?.name}</td>
    <td>${pill(keyStatus(k),keyStatus(k)==='可用'?'good':'neutral',true)}<span class="sub">${k.expires?time(k.expires,'date')+' 到期':'长期有效'}</span></td>
    <td>${activeBudget(k)}</td>
    <td>${k.rpm} RPM · ${k.parallel} 并发<small class="sub">${k.models.length?k.models.length+' 个指定模型':'全部可用模型'}</small></td>
    <td title="${time(k.lastUsed,'long')}">${ago(k.lastUsed)}</td>
    <td>${keyActions(k)}</td></tr>`),'key-table');
}
function keys() {
  const d=store.data;
  return h`${heading('访问密钥','每个应用使用独立密钥。轮换后保留原有账单与预算。',canEdit()?button('new-key','创建密钥','plus','primary'):'')}
    <div class="toolbar">${searchBox('key-search','搜索密钥名、前缀或项目',store.query)}
      ${d.projects.length>1?select('key-project',{'':'全部项目',...optionMap(d.projects)},store.keyProject,'密钥所属项目'):''}
      ${toggle('revoked','显示已撤销',store.revoked)}
    </div><div class="panel" id="key-list">${d.keys.length?list():empty('key','还没有访问密钥','指定预算与模型范围，就可以让应用调用网关。',canEdit()?button('new-key','创建密钥','plus','primary'):'')}</div>
    <div class="endpoint-bar"><span>接口地址</span><code>${location.origin}/v1</code>${square('copy','copy','复制接口地址',location.origin+'/v1')}${button('go','接入示例','code','text','settings')}</div>`;
}
function localDate(ms) {
  const d=new Date(ms);
  return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
function editKey(id='',project='') {
  const d=store.data,k=byId(d.keys,id);
  const current=k?.project||project||store.project||d.projects[0]?.id;
  if(!d.projects.some(p=>p.enabled)) throw new Error('请先启用一个项目。');
  const names=[...new Set([...d.models.map(m=>m.name),...(k?.models||[]),...Object.keys(k?.modelCaps||{})])];
  store.editKey=k;
  const caps=k?{...k.windows,[k.period]:k.budget}:{};
  const body=h`<div class="cols">
    ${field('密钥名称',input('name',k?.name,'例如 文档助手','text',true,h`maxlength="80"`))}
    ${field('所属项目',k?input('projectName',byId(d.projects,current)?.name,'','text',false,'readonly'):select('project',optionMap(d.projects.filter(p=>p.enabled)),current))}
    <div class="span-all" id="key-policy">${keyPolicy(byId(d.projects,current))}</div>
    ${field('密钥月预算 · USD',amount('budget',decimal(caps.month)),'留空不限额，填 0 只允许免费调用。')}
    ${field('模型子预算周期',select('period',periods,k?.period||'month'),'周期按 '+d.zone+' 计算。')}
    ${field('每分钟请求上限',numeric('rpm',k?.rpm||60,1,100000))}
    ${field('同时进行的请求上限',numeric('parallel',k?.parallel||8,1,256))}
  </div>
  ${windowFields('key','日、周和累计预算',caps,'extra')}
  ${field('有效期至',input('expires',k?.expires?localDate(k.expires):'','','datetime-local'),'使用此设备本地时间，留空长期有效。')}
  <section class="info-block">
    <div class="split"><h3>可用模型与子预算</h3>${toggle('all','全部模型及以后新增',!k?.models.length)}</div>
    <p>每个模型单独计算子预算。密钥和项目的各项上限仍会生效。</p>
    <div class="scope-list">${names.length?names.map((n,i)=>h`<div class="scope-row">
      <label class="check-row"><input type="checkbox" name="allowed" value="${n}" ${k?.models.includes(n)||!k?.models.length?'checked':''} ${!k?.models.length?'disabled':''}><code>${n}</code></label>
      ${amount('cap'+i,decimal(k?.modelCaps?.[n]),'无子预算')}</div>`):note('当前还没有模型，可先创建密钥，随后配置模型。')}</div>
  </section>${toggle('enabled','启用密钥',k?.enabled??true)}`;
  store.capNames=names;
  dialog(k?'编辑密钥':'创建访问密钥',form('key',body,foot(k?'保存更改':'创建并显示密钥')),'drawer',k?'更改会立即影响新请求。':'密钥原文只在创建后显示一次。');
}
function reveal(token,until) {
  dialog('密钥已生成',h`<div class="dialog-body">${note('请立即保存。关掉此窗口后，只能查看密钥前缀。','warn','alert')}
    <div class="secret"><code id="one-key">${token}</code>${square('copy-once','copy','复制密钥')}</div>
    ${until?note('旧密钥将在 '+time(until,'long')+' 停止接受请求，可在密钥菜单中查看使用情况并提前结束。'):''}
    <p>接口地址 <code>${location.origin}/v1</code></p>
    </div><footer>${button('close','我已保存')}${button('try-once','带到体验台','terminal','primary')}</footer>`,'compact');
}
async function save(f,d) {
  const k=store.editKey;
  const models=checkOf(f,'all')?[]:new FormData(f).getAll('allowed');
  if (!checkOf(f,'all')&&!models.length) throw new Error('请至少选择一个模型，或明确允许全部模型。');
  const caps={};
  for(const [i,n] of store.capNames.entries()) if(d['cap'+i]) caps[n]=d['cap'+i];
  const {[d.period]:budget,...windows}={...windowForm(d,'key'),month:d.budget};
  const out=await api('keys'+(k?'/'+k.id:''),{
    version:k?.version,project:k?.project||d.project,name:d.name,models,budget:budget??null,windows,modelCaps:caps,period:d.period,
    parallel:+d.parallel,rpm:+d.rpm,expires:d.expires?new Date(d.expires).getTime():null,enabled:checkOf(f,'enabled')
  });
  if (out.token) {
    reveal(out.token);
    await store.render(true);
  } else await store.saved();
}
function keyMore(id) {
  const k=byId(store.data.keys,id);
  dialog(k.name,h`<div class="dialog-body"><dl>${def('密钥前缀',k.prefix+'…')}${def('创建于',time(k.created,'long'))}${def('密钥可用范围',k.models.join('、')||'全部模型及以后新增')}</dl>
    ${k.grace?h`<section class="info-block"><h3>轮换过渡期</h3><dl>${def('旧前缀',k.grace.prefix+'…')}${def('旧密钥到期',time(k.grace.expires,'long'))}${def('过渡期调用',k.grace.accepted+' 次')}${def('上次使用',k.grace.lastUsed?time(k.grace.lastUsed,'long'):'无')}</dl>
      ${button('retire-previous','立即停用旧密钥','stop','red',id)}</section>`:''}
    ${button('rotate','轮换密钥','refresh','',id)}
    ${button('revoke','撤销密钥','trash','red',id)}</div>`,'compact');
}
function rotate(id) {
  const k=byId(store.data.keys,id);
  store.rotating=k;
  dialog('轮换密钥',form('rotateKey',h`<p>为「${k.name}」生成新的访问密钥。过渡期间新旧密钥共用现有的权限、额度、限流与账单。</p>
    ${field('当前密钥何时失效',select('graceMinutes',{0:'立即失效',5:'5 分钟后',30:'30 分钟后',60:'1 小时后',360:'6 小时后',1440:'24 小时后'},0))}
    ${note(k.grace?'上一次轮换中的旧密钥将立即失效。如怀疑泄露，请选择立即失效。':'如怀疑密钥泄露，请选择立即失效。新密钥仅显示一次。','warn')}`,foot('确认轮换')),'compact');
}
function secret(id,retire=false) {
  const k=byId(store.data.keys,id);
  confirmAction(retire?'结束过渡期':'撤销密钥',retire?'「'+k.name+'」的旧密钥将立即失效，当前密钥不受影响。':'「'+k.name+'」的新旧密钥都将立即停止接受新调用。此操作不可恢复，原有明细会保留。',retire?'停用旧密钥':'确认撤销',async()=>{
    await api('keys/'+id+'/'+(retire?'retire':'revoke'),{version:k.version});
    await store.saved(retire?'旧密钥已停用':'已撤销密钥');
  },true);
}
function projects() {
  const d=store.data,root=isAdmin();
  const cards=d.projects.map(p=>{
    const count=d.keys.filter(k=>k.project===p.id&&!k.revoked).length;
    return h`<article class="panel project-card"><div class="split"><div class="with-icon">${icon('folder')}<h3>${p.name}</h3></div>${pill(p.enabled?'已启用':'已停用',p.enabled?'good':'neutral',true)}</div>
    <div><small>用量 / 项目预算</small>${activeBudget(p)}<small class="sub">${p.models.length?p.models.length+' 个模型':'全部模型'} · ${p.prepaid?'预付可用 '+usd(p.wallet?.available):'按使用量记录'}${p.expires?' · '+time(p.expires,'date')+' 到期':''}</small></div>
    ${capsText(p.perKey)?h`<small>每个密钥另限 ${capsText(p.perKey)}</small>`:''}
    <div class="split"><span class="sub">${count} 个密钥</span><div class="actions">${square('project-logs','receipt','查看项目请求',p.id)}
      ${canEdit()&&p.enabled?square('project-key','key','为项目创建密钥',p.id):''}${root?square('edit-project','edit','配置项目',p.id):''}</div></div></article>`;
  });
  const members=root?section('工作区成员',table(['账号','角色','项目范围','状态','创建于',''],d.users.map(u=>h`<tr>
    <td><span class="with-icon"><span class="avatar">${u.name.slice(0,1).toUpperCase()}</span><b>${u.name}</b>${u.id===store.me.user.id?pill('我','blue'):''}</span></td>
    <td>${role[u.role]}</td><td>${byId(d.projects,u.project)?.name||'所有项目'}</td><td>${pill(u.enabled?'已启用':'已停用',u.enabled?'good':'neutral')}</td>
    <td>${time(u.created,'date')}</td><td>${u.id!==store.me.user.id?square('edit-user','edit','修改成员',u.id):square('account','sliders','我的账户')}</td></tr>`)),h`<div class="actions">${button('invitations','邀请链接','mail','small')}${button('new-user','添加成员','plus','small')}</div>`):note('你的账号仅可查看所属项目。'+(canEdit()?'项目成员可管理本项目内的所有密钥。':'账号拥有只读权限。'));
  return h`${heading('项目与成员','以项目隔离用量、密钥和预算。成员共享项目的消费上限。',root?button('new-project','新建项目','plus','primary'):'')}<div class="cards">${cards}</div>${members}`;
}
function protection(p) {
  const policy=p?.protection||{};
  const modes={off:'不检查',block:'拒绝发送',mask:'替换后发送'};
  const channels=store.data.channels;
  return h`<details><summary>渠道范围与来源限制 ${policy.channels?.length||policy.networks?.length?'· 已限制':''}</summary>
    ${field('允许的来源 IP 或 CIDR',h`<textarea rows="3" name="networks" placeholder="每行一个，如 192.0.2.0/24">${(policy.networks||[]).join('\n')}</textarea>`,'留空不限。只限制使用密钥的 API 请求。反向代理部署请先配置可信代理。')}
    ${toggle('dedicated','只走指定渠道',!!policy.channels?.length,'自动切换也只能使用勾选的渠道。')}
    <div id="channel-scope" ${policy.channels?.length?'':'hidden'}><div class="scope-list">${channels.map(c=>h`<label class="check-row"><input type="checkbox" name="allowChannel" value="${c.id}" ${policy.channels?.includes(c.id)?'checked':''}>${c.name}${c.enabled?'':' · 已停用'}</label>`)}${!channels.length?'请先添加上游渠道。':''}</div></div>
  </details>
  <details><summary>数据保护 ${policy.batches||policy.stateless||policy.secrets&&policy.secrets!=='off'||policy.contact&&policy.contact!=='off'?'· 已启用':''}</summary>
    ${toggle('stateless','仅允许无状态调用',!!policy.stateless,'关闭此项目的上游会话续接，清除现有的本地续接映射。')}
    ${toggle('batches','允许异步批处理',!!policy.batches,'加密保留输入与结果文件，分别最多保留 24 小时。关闭将取消排队任务，已发出的请求仍会结算。')}
    <div class="cols">${field('常见密钥与 Bearer 令牌',select('secrets',modes,policy.secrets||'off'))}${field('邮箱与中国大陆手机号',select('contact',modes,policy.contact||'off'))}</div>
    ${note('文本检查按固定格式匹配，可能漏判或误判。JSONL 按各行内容检查。开启任一项后，音视频文件、图片和上游会话续接等无法检查的输入会被拒绝。工具参数中的敏感内容会被拒绝，不会被自动修改。')}
  </details>`;
}
function editProject(id) {
  const p=byId(store.data.projects,id);store.editProject=p;
  dialog(p?'配置项目':'创建项目',form('project',h`${field('项目名称',input('name',p?.name,'例如 客服团队','text',true))}
    ${field('共享月预算 · USD',amount('budget',decimal(p?.budget)),'含所有项目密钥的实际支出与未结预留。')}
    ${windowFields('project','共享日、周和累计预算',p?.windows,'extra')}
    ${windowFields('each','限制每个密钥的消费',p?.perKey)}
    ${toggle('prepaid','要求预付余额',p?.prepaid??false,'启用后每次调用需同时满足各项预算和可用余额。先在额度与流水中发放额度。')}
    <div class="cols">${field('项目共享 RPM',numeric('rpm',p?.rpm||0,0,1000000),'填 0 不限。')}${field('项目并发上限',numeric('parallel',p?.parallel||0,0,5000),'填 0 不限。')}</div>
    ${field('服务到期时间',input('expires',p?.expires?localDate(p.expires):'','','datetime-local'),'本机时间，留空长期有效。到期后暂停所有 API 调用。')}
    ${protection(p)}
    <details><summary>指定可用模型 ${p?.models.length?'· 已限制 '+p.models.length+' 个':'· 当前不限'}</summary>
      <p>不勾选时允许全部已启用模型，密钥自身的白名单也会生效。</p>
      <div class="scope-list">${store.data.models.map(m=>h`<label class="check-row"><input type="checkbox" name="model" value="${m.name}" ${p?.models.includes(m.name)?'checked':''}>${m.name}</label>`)}</div>
    </details>
    ${toggle('enabled','启用项目',p?.enabled??true,'停用会阻止本项目全部密钥的新请求。')}`,foot(p?'保存更改':'创建项目')),'drawer');
}
function editUser(id) {
  const u=byId(store.data.users,id);store.editUser=u;
  dialog(u?'修改成员':'添加工作区成员',form('user',h`${field('用户名',input('name',u?.name,'2 至 48 个字符','text',true,u?'readonly':h`autocomplete="off" minlength="2" maxlength="48"`))}
    ${field(u?'重置密码':'初始密码',input('password','',u?'留空不修改':'至少 12 个字符','password',!u,h`autocomplete="new-password" minlength="12" maxlength="256"`))}
    ${field('角色',select('role',role,u?.role||'member'))}
    <div id="member-project" ${u?.role==='admin'?'hidden':''}>${field('可访问项目',select('project',optionMap(store.data.projects),u?.project))}</div>
    ${note('管理员可修改所有设置。项目成员可管理所在项目的全部密钥，只读成员仅能查看用量与配置。授予管理权限前请核对身份。')}
    ${toggle('enabled','允许登录',u?.enabled??true,u?'保存时会结束此成员的所有会话。':'请通过安全渠道单独分享初始密码。')}`,foot(u?'保存更改':'添加成员')));
}
export const views={keys,projects};
export const actions={
  'new-key':()=>editKey(),'edit-key':v=>editKey(v),'key-more':keyMore,rotate,revoke:v=>secret(v),'retire-previous':v=>secret(v,true),
  'copy-once':()=>copy($('#one-key').textContent),
  'try-once':()=>{store.playToken=$('#one-key').textContent;store.go('play');},
  'key-logs':v=>store.logs({key:v,project:'',range:'all'}),'project-logs':v=>store.logs({project:v}),
  'new-project':()=>editProject(),'edit-project':editProject,'project-key':v=>editKey('',v),
  'new-user':()=>editUser(),'edit-user':editUser
};
export const forms={
  key:save,
  rotateKey:async(f,d)=>{
    const k=store.rotating;
    const out=await api('keys/'+k.id+'/rotate',{version:k.version,graceMinutes:+d.graceMinutes});
    reveal(out.token,out.graceUntil);
    await store.render(true);
  },
  project:async(f,d)=>{
    const p=store.editProject;
    const channels=checkOf(f,'dedicated')?new FormData(f).getAll('allowChannel'):[];
    if(checkOf(f,'dedicated')&&!channels.length)throw new Error('请勾选至少一个项目允许的渠道。');
    await api('projects'+(p?'/'+p.id:''),{version:p?.version,name:d.name,budget:d.budget,enabled:checkOf(f,'enabled'),prepaid:checkOf(f,'prepaid'),
      windows:windowForm(d,'project'),perKey:windowForm(d,'each'),
      protection:{channels,networks:d.networks.split(/[\s,，]+/).filter(Boolean),secrets:d.secrets,contact:d.contact,stateless:checkOf(f,'stateless'),batches:checkOf(f,'batches')},
      models:new FormData(f).getAll('model'),rpm:+d.rpm,parallel:+d.parallel,expires:d.expires?new Date(d.expires).getTime():null});
    return store.saved();
  },
  user:async(f,d)=>{
    const u=store.editUser;
    await api('users'+(u?'/'+u.id:''),{...d,enabled:checkOf(f,'enabled')});
    return store.saved(u?'成员已更新':'已创建工作区账号');
  }
};
export function change(el) {
  if(el.name==='project'&&el.closest('[data-form=key]'))show($('#key-policy'),keyPolicy(byId(store.data.projects,el.value)));
  if(el.name==='dedicated')$('#channel-scope').hidden=!el.checked;
  if(el.name==='stateless'&&el.checked)el.form.elements.batches.checked=false;
  if(el.name==='batches'&&el.checked)el.form.elements.stateless.checked=false;
  if(el.name==='key-project'){store.keyProject=el.value;show($('#key-list'),list());}
  if(el.name==='revoked'){store.revoked=el.checked;show($('#key-list'),list());}
  if(el.name==='all'&&el.closest('[data-form=key]')) {
    for(const box of $$('[name=allowed]')){box.checked=el.checked;box.disabled=el.checked;}
  }
  if(el.name==='role' && $('#member-project')) $('#member-project').hidden=el.value==='admin';
}
export function inputChange(el) {
  if(el.name==='key-search'){store.query=el.value;show($('#key-list'),list());}
}
export {inputChange as input};
export function clear(){store.editUser=null;store.editKey=null;store.keyProject='';store.playToken=null;}
