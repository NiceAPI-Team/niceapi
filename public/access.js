import {$,$$,h,store,show,isAdmin,canEdit,role,periods,icon,pill,button,square,heading,section,empty,table,select,optionMap,byId,field,amount,numeric,input,note,close,dialog,form,foot,confirmAction,def,api,usd,decimal,time,ago,keyStatus,budgetText,progress,searchBox,toggle,checkOf,choices,copy} from './ui.js';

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
    <td><b>${k.name}</b><code class="sub">${k.prefix}…</code></td>
    <td>${byId(d.projects,k.project)?.name}</td>
    <td>${pill(keyStatus(k),keyStatus(k)==='可用'?'good':'neutral',true)}<span class="sub">${k.expires?time(k.expires,'date')+' 到期':'长期有效'}</span></td>
    <td>${budgetText(k)}<small class="sub">${periods[k.period]}</small></td>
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
  const body=h`<div class="cols">
    ${field('密钥名称',input('name',k?.name,'例如 文档助手','text',true,h`maxlength="80"`))}
    ${field('所属项目',k?input('projectName',byId(d.projects,current)?.name,'','text',false,'readonly'):select('project',optionMap(d.projects.filter(p=>p.enabled)),current))}
    ${field('密钥预算 · USD',amount('budget',decimal(k?.budget)),'留空不限额，填 0 只允许免费调用。')}
    ${field('预算周期',select('period',periods,k?.period||'month'),'周期按 '+d.zone+' 计算。')}
    ${field('每分钟请求上限',numeric('rpm',k?.rpm||60,1,100000))}
    ${field('同时进行的请求上限',numeric('parallel',k?.parallel||8,1,256))}
  </div>
  ${field('有效期至',input('expires',k?.expires?localDate(k.expires):'','','datetime-local'),'使用此设备本地时间，留空长期有效。')}
  <section class="info-block">
    <div class="split"><h3>可用模型与子预算</h3>${toggle('all','全部模型及以后新增',!k?.models.length)}</div>
    <p>子预算和密钥共用同一周期。总额与子预算同时生效。</p>
    <div class="scope-list">${names.length?names.map((n,i)=>h`<div class="scope-row">
      <label class="check-row"><input type="checkbox" name="allowed" value="${n}" ${k?.models.includes(n)||!k?.models.length?'checked':''} ${!k?.models.length?'disabled':''}><code>${n}</code></label>
      ${amount('cap'+i,decimal(k?.modelCaps?.[n]),'无子预算')}</div>`):note('当前还没有模型，可先创建密钥，随后配置模型。')}</div>
  </section>${toggle('enabled','启用密钥',k?.enabled??true)}`;
  store.capNames=names;
  dialog(k?'编辑密钥':'创建访问密钥',form('key',body,foot(k?'保存更改':'创建并显示密钥')),'drawer',k?'更改会立即影响新请求。':'密钥原文只在创建后显示一次。');
}
function reveal(token) {
  dialog('密钥已生成',h`<div class="dialog-body">${note('请立即保存。关掉此窗口后，只能查看密钥前缀。','warn','alert')}
    <div class="secret"><code id="one-key">${token}</code>${square('copy-once','copy','复制密钥')}</div>
    <p>接口地址 <code>${location.origin}/v1</code></p>
    </div><footer>${button('close','我已保存')}${button('try-once','带到体验台','terminal','primary')}</footer>`,'compact');
}
async function save(f,d) {
  const k=store.editKey;
  const models=checkOf(f,'all')?[]:new FormData(f).getAll('allowed');
  if (!checkOf(f,'all')&&!models.length) throw new Error('请至少选择一个模型，或明确允许全部模型。');
  const caps={};
  for(const [i,n] of store.capNames.entries()) if(d['cap'+i]) caps[n]=d['cap'+i];
  const out=await api('keys'+(k?'/'+k.id:''),{
    version:k?.version,project:k?.project||d.project,name:d.name,models,budget:d.budget,modelCaps:caps,period:d.period,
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
    ${button('rotate','轮换密钥','refresh','',id)}
    ${button('revoke','撤销密钥','trash','red',id)}</div>`,'compact');
}
function secret(id,rotate) {
  const k=byId(store.data.keys,id);
  confirmAction(rotate?'轮换密钥':'撤销密钥','「'+k.name+'」的现有密钥将立即停止接受新调用。'+(rotate?'新密钥只显示一次，预算和使用记录延续。':'此操作不可恢复，原有明细会保留。'),rotate?'确认轮换':'确认撤销',async()=>{
    const out=await api('keys/'+id+'/'+(rotate?'rotate':'revoke'),{version:k.version});
    if(out.token){reveal(out.token);await store.render(true);}
    else await store.saved('已撤销密钥');
  },true);
}
function projects() {
  const d=store.data,root=isAdmin();
  const cards=d.projects.map(p=>{
    const count=d.keys.filter(k=>k.project===p.id&&!k.revoked).length;
    return h`<article class="panel project-card"><div class="split"><div class="with-icon">${icon('folder')}<h3>${p.name}</h3></div>${pill(p.enabled?'已启用':'已停用',p.enabled?'good':'neutral',true)}</div>
    <div><small>本月使用 / 项目预算</small>${budgetText(p)}<small class="sub">${p.models.length?p.models.length+' 个模型':'全部模型'} · ${p.prepaid?'预付可用 '+usd(p.wallet?.available):'按使用量记录'}${p.expires?' · '+time(p.expires,'date')+' 到期':''}</small></div>
    <div class="split"><span class="sub">${count} 个密钥</span><div class="actions">${square('project-logs','receipt','查看项目请求',p.id)}
      ${canEdit()&&p.enabled?square('project-key','key','为项目创建密钥',p.id):''}${root?square('edit-project','edit','配置项目',p.id):''}</div></div></article>`;
  });
  const members=root?section('工作区成员',table(['账号','角色','项目范围','状态','创建于',''],d.users.map(u=>h`<tr>
    <td><span class="with-icon"><span class="avatar">${u.name.slice(0,1).toUpperCase()}</span><b>${u.name}</b>${u.id===store.me.user.id?pill('我','blue'):''}</span></td>
    <td>${role[u.role]}</td><td>${byId(d.projects,u.project)?.name||'所有项目'}</td><td>${pill(u.enabled?'已启用':'已停用',u.enabled?'good':'neutral')}</td>
    <td>${time(u.created,'date')}</td><td>${u.id!==store.me.user.id?square('edit-user','edit','修改成员',u.id):square('account','sliders','我的账户')}</td></tr>`)),h`<div class="actions">${button('invitations','邀请链接','mail','small')}${button('new-user','添加成员','plus','small')}</div>`):note('你的账号仅可查看所属项目。'+(canEdit()?'项目成员可管理本项目内的所有密钥。':'账号拥有只读权限。'));
  return h`${heading('项目与成员','以项目隔离用量、密钥和预算。成员共享项目的月度上限。',root?button('new-project','新建项目','plus','primary'):'')}<div class="cards">${cards}</div>${members}`;
}
function editProject(id) {
  const p=byId(store.data.projects,id);store.editProject=p;
  dialog(p?'配置项目':'创建项目',form('project',h`${field('项目名称',input('name',p?.name,'例如 客服团队','text',true))}
    ${field('共享月预算 · USD',amount('budget',decimal(p?.budget)),'含所有项目密钥的实际支出与未结预留。')}
    ${toggle('prepaid','要求预付余额',p?.prepaid??false,'启用后每次调用需同时满足月预算和可用余额。先在额度与流水中发放额度。')}
    <div class="cols">${field('项目共享 RPM',numeric('rpm',p?.rpm||0,0,1000000),'填 0 不限。')}${field('项目并发上限',numeric('parallel',p?.parallel||0,0,5000),'填 0 不限。')}</div>
    ${field('服务到期时间',input('expires',p?.expires?localDate(p.expires):'','','datetime-local'),'本机时间，留空长期有效。到期后暂停所有 API 调用。')}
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
  'new-key':()=>editKey(),'edit-key':v=>editKey(v),'key-more':keyMore,rotate:v=>secret(v,true),revoke:v=>secret(v,false),
  'copy-once':()=>copy($('#one-key').textContent),
  'try-once':()=>{store.playToken=$('#one-key').textContent;store.go('play');},
  'key-logs':v=>store.logs({key:v,project:'',range:'all'}),'project-logs':v=>store.logs({project:v}),
  'new-project':()=>editProject(),'edit-project':editProject,'project-key':v=>editKey('',v),
  'new-user':()=>editUser(),'edit-user':editUser
};
export const forms={
  key:save,
  project:async(f,d)=>{
    const p=store.editProject;
    await api('projects'+(p?'/'+p.id:''),{version:p?.version,name:d.name,budget:d.budget,enabled:checkOf(f,'enabled'),prepaid:checkOf(f,'prepaid'),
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
