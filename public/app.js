import { $, $$, h, show, store, icon, brand, role, isAdmin, canEdit, api, pill, note, field, input, submit, button, square, searchBox, dialog, close, form, foot, empty, toast, copy, errorMessage, dataOf, params, modelByName } from './ui.js';
import { home, bindChart } from './overview.js';
import { modules } from './modules.js';

const nav=[
  ['工作区',[
    ['home','用量概览','home'],['catalog','模型广场','layers'],['play','体验台','terminal'],['keys','访问密钥','key'],['logs','请求记录','receipt']
  ]],
  ['管理',[
    ['channels','上游渠道','network',true],['models','模型与定价','stack',true],['projects','项目与成员','users'],['wallet','额度与流水','money'],['health','运行健康','pulse',true]
  ]],
  ['系统',[
    ['audit','审计日志','audit',true],['settings','使用与设置','sliders']
  ]]
];
const pages=()=>nav.flatMap(([group,items])=>items.map(([route,name,symbol,root])=>({route,name,symbol,root,group}))).filter(p=>!p.root||isAdmin());
const secondary={monitor:{name:'主动实测',parent:'health',group:'管理',root:true},insights:{name:'用量分析',parent:'home'},refunds:{name:'退款流水',parent:'logs'}};
const page=route=>Object.hasOwn(secondary,route)&&(!secondary[route].root||isAdmin())?{route,group:'工作区',...secondary[route]}:pages().find(p=>p.route===route);
const merge=name=>Object.assign({},...modules.map(m=>m[name]));
const views={home,...merge('views')};
let controller;
function theme(value) {
  store.theme=value==='dark'?'dark':'light';
  document.documentElement.dataset.theme=store.theme;
  localStorage.setItem('nice-theme',store.theme);
}
function auth() {
  const {setup}=store.me;
  const join=!!store.invitation;
  const demo=store.me.demo&&!join;
  const title=join?'接受项目邀请':setup?'创建管理员账号':demo?'本地体验空间':'登录 NiceAPI';
  document.title=title;
  show($('#app'),h`<div class="auth"><div class="auth-card">
    <div class="auth-art">${brand()}
      <svg viewBox="0 0 600 350" fill="none" aria-hidden="true">
        ${Array.from({length:15},(_,i)=>h`<path d="M-30 ${225+i*6} C110 ${170+i*6} 120 ${44+i*6} 211 ${44+i*6} S293 ${281+i*6} 384 ${281+i*6} Q437 ${281+i*6} 508 ${124+i*6}" stroke="white" stroke-opacity="${i===0?.96:.35-i*.022}" stroke-width="${i===0?7:1.15}" stroke-linecap="round"/>`)}
        <circle cx="524" cy="90" r="15" fill="#ff844d"/><circle cx="524" cy="90" r="26" stroke="#ffffff50"/></svg>
      <div><h2>一处接入，灵活调度。</h2><p>让团队共用一套模型接口，随时看清每次调用的服务质量和费用。</p></div>
    </div>
    <div class="auth-form">${brand()}<h1>${title}</h1><p>${join?'设置你的用户名与新密码。接受后此邀请即失效。':setup?'从启动终端取得一次性口令，完成首次设置。':demo?'使用内置模拟上游，重启后清空所有改动。':'欢迎回来，继续管理你的模型与应用。'}</p>
    ${demo?note('请勿在演示环境输入真实凭据或隐私数据。','warn'):''}
    <form data-form="${join?'join':setup?'setup':demo?'demo':'login'}">
      ${setup?field('初始化口令',input('token','','终端显示的一次性口令','password',true,h`autocomplete="off"`)):''}
      ${demo?'':h`${field('用户名',input('name','','输入用户名','text',true,h`autocomplete="username" maxlength="48" minlength="2"`))}
      ${field('密码',input('password','','至少 12 个字符','password',true,h`minlength="12" maxlength="256" autocomplete="${setup||join?'new-password':'current-password'}"`))}`}
      ${!demo&&!setup&&!join?h`<div id="factor-field" hidden>${field('动态码或恢复码',input('code','','6 位动态码或一次性恢复码','text',false,h`autocomplete="one-time-code" maxlength="40" autocapitalize="off" spellcheck="false"`))}</div>`:''}
      <div class="form-error" role="alert" hidden></div><button class="btn primary large full" type="submit">${join?'创建账号并加入':setup?'完成设置':demo?'进入演示':'登录'} ${icon('forward',17)}</button>
      ${join?h`<a href="/">返回工作区</a>`:''}
    </form>
    <p class="caption">${setup?'账单时区为 '+store.me.zone+'，首次设置后固定。':demo?'模拟环境仅限本机。':'需要访问权限，请联系工作区管理员。'}</p>${store.me.statusPage?h`<a href="/status">查看服务状态 ${icon('right',15)}</a>`:''}</div>
  </div></div>`);
}
function navList(p) {
  return nav.map(([group])=>{
    const rows=pages().filter(v=>v.group===group);
    if (!rows.length) return '';
    return h`<div class="nav-label">${group}</div><div class="nav-list">${rows.map(v=>h`<a href="#${v.route}" class="nav-link ${(p.parent||p.route)===v.route?'on':''}" ${(p.parent||p.route)===v.route?h`aria-current="page"`:''}>${icon(v.symbol,18)}${v.name}</a>`)}</div>`;
  });
}
function topBar(p) {
  return h`<div class="breadcrumbs">${square('menu','menu','打开导航','','mobile')}<span>${p.group}</span>${icon('right',14)}<b>${p.name}</b></div>
    <div class="bar-tools">${store.me.demo?pill('本地演示','orange',true):''}
      <button type="button" class="command" data-action="command" aria-label="搜索和快捷操作">${icon('search',16)}<span>搜索操作</span><kbd>Ctrl K</kbd></button><span class="separate"></span>
      ${square('refresh','refresh','刷新当前页面')}${square('theme',store.theme==='dark'?'sun':'moon','切换明暗主题')}${square('account','users','账户菜单','','mobile')}
    </div>`;
}
function shell(p) {
  const u=store.me.user;
  if (!$('#content')) show($('#app'),h`<div class="layout"><aside class="sidebar">
    <a href="#home" aria-label="NiceAPI 首页">${brand()}</a><nav aria-label="主导航"></nav>
    <div class="sidebar-foot">
      <button class="user-btn" data-action="account" title="个人账户"><span class="avatar">${u.name.slice(0,1).toUpperCase()}</span>
        <span><b>${u.name}</b><small>${role[u.role]}</small></span>${icon('more',16)}</button>
    </div></aside><button class="nav-scrim" data-action="menu" aria-label="关闭导航"></button>
    <div class="main"><header class="bar"></header><main id="content"></main></div></div>`);
  show($('.sidebar nav'),navList(p));show($('.bar'),topBar(p));
  document.title=p.name+' · NiceAPI';
}
function account() {
  const u=store.me.user;
  dialog('个人账户',h`<div class="dialog-body"><div class="with-icon"><span class="avatar">${u.name[0].toUpperCase()}</span><div><b>${u.name}</b><small class="sub">${role[u.role]}</small></div></div>
    ${store.me.demo?note('所有请求均发送到本地模拟服务，关闭进程后数据消失。','warn'):h`${button('security','两步验证与登录设备','lock')}${button('password','修改密码','key')}`}
    <small>NiceAPI v${store.me.version}${store.me.version?.includes('-')?' · 测试版':''}</small>
    ${button('logout','退出登录','logout','red')}</div>`,'compact');
}
function changePassword() {
  dialog('修改密码',form('password',h`${field('当前密码',input('current','','当前密码','password',true,h`autocomplete="current-password"`))}
    ${field('新密码',input('password','','至少 12 个字符','password',true,h`minlength="12" autocomplete="new-password"`))}
    ${store.me.twoFactor?field('动态码或恢复码',input('code','','6 位动态码或一次性恢复码','text',true,h`autocomplete="one-time-code" maxlength="40"`)):''}
    ${note('本次修改将退出其他设备上的登录。')}`,foot('保存密码')));
}
function command() {
  const items=pages().map(p=>({title:p.name,category:p.group,action:'go',value:p.route,ico:p.symbol}));
  items.push({title:'用量分析 · 费用与延迟',category:'工作区',action:'go',value:'insights',ico:'chart'},
    {title:'退款流水',category:'工作区',action:'go',value:'refunds',ico:'audit'});
  if (canEdit()) items.unshift({title:'创建访问密钥',category:'快速操作',action:'new-key',ico:'key'});
  if (isAdmin()) items.push({title:'添加上游渠道',category:'快速操作',action:'new-channel',ico:'network'},{title:'创建模型',category:'快速操作',action:'new-model',ico:'stack'});
  if(isAdmin())items.push({title:'定价台 · 批量调价',category:'快速操作',action:'bulk-price',ico:'tag'},{title:'定价发布记录',category:'快速操作',action:'price-history',ico:'calendar'});
  if(isAdmin())items.push({title:'访客状态页 · 服务公告',category:'快速操作',action:'status-console',ico:'layers'});
  if(isAdmin())items.push({title:'主动实测 · 低流量线路',category:'管理',action:'go',value:'monitor',ico:'pulse'});
  for(const m of store.data.models) if(m.enabled) items.push({title:m.name,category:'试用模型',action:'play',value:m.name,ico:'play'});
  dialog('搜索操作',h`<div class="command-input">${searchBox('command','搜索页面、操作或模型')}</div><div class="command-list"></div>`);
  const field=$('[name=command]'),list=$('.command-list');
  let index=0;
  const render=()=>{
    const q=field.value.toLowerCase().trim();
    const found=items.filter(p=>(p.title+' '+p.category+' '+(p.value||'')).toLowerCase().includes(q)).slice(0,40);
    show(list,found.length?found.map((p,i)=>h`<button type="button" class="${i===0?'active':''}" data-action="${p.action}" data-value="${p.value||''}">${icon(p.ico,17)}${p.title}<small>${p.category}</small></button>`):empty('search','没有匹配项','请换个关键词。'));
    index=0;
  };
  field.oninput=render;
  field.onkeydown=e=>{
    const rows=$$('button',list);
    if(!rows.length)return;
    if(e.key==='Enter') {e.preventDefault();rows[index].click();return;}
    if(!['ArrowUp','ArrowDown'].includes(e.key)) return;
    e.preventDefault();rows[index].classList.remove('active');index=(index+(e.key==='ArrowUp'?-1:1)+rows.length)%rows.length;
    rows[index].classList.add('active');rows[index].scrollIntoView({block:'nearest'});
  };
  render();field.focus();
}

async function render(reload=true,reset=false) {
  if (!store.me?.user) return auth();
  controller?.abort();controller=new AbortController();
  const signal=controller.signal;
  const p=page(location.hash.slice(1))||page('home');
  const changed=store.route!==p.route;
  if (changed) {for(const m of modules) m.leave?.(store.route);store.query='';}
  store.route=p.route;
  shell(p);
  const main=$('#content');
  if (changed||!store.data) show(main,h`<div class="loader" aria-label="正在加载"></div>`);
  if (reset || changed) scrollTo(0,0);
  main.setAttribute('aria-busy','true');
  try {
    if (reload || !store.data) store.data=await api('state',null,signal);
    signal.throwIfAborted();
    if (!views[p.route]) throw new Error('页面资源未加载，请刷新重试。');
    const html=await views[p.route](signal);
    signal.throwIfAborted();
    show(main,html);
    if(p.route==='home') bindChart();
    for(const m of modules) m.mounted?.(p.route);
  } catch(err) {
    if (signal.aborted||!store.me?.user) return;
    show(main,h`<div class="panel">${empty('alert','暂时无法加载',err.message,button('refresh','重试','refresh'))}</div>`);
  } finally { if(!signal.aborted)main.removeAttribute('aria-busy'); }
}
function go(route) {
  close();$('.layout')?.classList.remove('drawer-open');
  if(location.hash==='#'+route) return render(true,true);
  location.hash=route;
}
function logs(query={}) {
  store.log={range:store.range,project:store.project,page:1,...query};
  go('logs');
}
async function saved(message='已保存',fn) {
  const route=store.route,revision=store.dialogRevision;
  close();
  await render(true);
  if(!store.me?.user||store.route!==route||revision!==store.dialogRevision)return;
  if(message)toast(message);
  if(fn)await fn();
}
Object.assign(store,{render,go,logs,saved});
const actions={
  go,close,account,command,password:changePassword,refresh:()=>render(true),copy,
  menu:()=>$('.layout').classList.toggle('drawer-open'),
  theme:()=>{theme(store.theme==='dark'?'light':'dark');show($('.bar'),topBar(page(store.route)));},
  logout:async()=>{await api('logout',{});endSession();},
  range:v=>{store.range=v;return render(false);},
  group:v=>{store.group=v;return render(false);},
  metric:v=>{store.metric=v;return render(false);},
  drill:v=>logs({[store.group]:v}),
  'review-list':()=>logs({status:'review',range:'all',project:''}),
  play:v=>{store.playModel=v;store.playMode=store.data.models.find(m=>m.name===v)?.kind==='chat'?'chat':'lab';go('play');},
  ...merge('actions')
};
const forms={
  confirm:()=>store.confirm?.(),
  password:async(f,d)=>{store.me=await api('password',d);await saved('密码已更新');},
  ...merge('forms')
};
document.addEventListener('click',async e=>{
  const btn=e.target.closest('[data-action]');
  if (e.target.closest('.nav-link')) $('.layout')?.classList.remove('drawer-open');
  if(!btn || btn.disabled || btn.dataset.busy) return;
  if(btn.closest('.command-list')) close();
  const fn=actions[btn.dataset.action];
  if (!fn) return;
  btn.dataset.busy='1';
  try { await fn(btn.dataset.value||'',btn,e); }
  catch(err) {errorMessage(err);}
  finally { delete btn.dataset.busy; }
});
document.addEventListener('submit',async e=>{
  e.preventDefault();
  const f=e.target,kind=f.dataset.form;
  const submit=e.submitter;
  if(f.dataset.busy)return;
  f.dataset.busy='1';
  const alert=$('.form-error',f);if(alert)alert.hidden=true;
  const d=dataOf(f);
  if(submit)submit.disabled=true;
  try {
    if (['login','setup','demo','join'].includes(kind)) {
      store.me=await api(kind,kind==='join'?{...d,token:store.invitation}:d);
      store.invitation=null;
      return await render(true,true);
    }
    if (forms[kind]) await forms[kind](f,d,e);
  } catch(err) {
    if (kind==='login' && f.isConnected && ['factor_required','invalid_factor'].includes(err.code)) {
      $('#factor-field',f).hidden=false;
      f.elements.code.required=true;
      f.elements.code.focus();f.elements.code.select();
    }
    errorMessage(err,f.isConnected?alert:null);
  }
  finally {delete f.dataset.busy;if(submit)submit.disabled=false;}
});
document.addEventListener('change',async e=>{
  const el=e.target;
  try {
    if(el.name==='home-project'){store.project=el.value;return render(false);}
    if(el.name==='home-metric'){store.metric=el.value;return render(false);}
    for(const m of modules) if(m.change) await m.change(el);
  } catch(err){errorMessage(err);}
});
document.addEventListener('input',e=>{for(const m of modules) m.input?.(e.target);});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape') $('.layout')?.classList.remove('drawer-open');
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k' && store.data && !$('#modal').open){e.preventDefault();command();}
  if(e.key==='Enter' && e.target.matches('tr[data-action]')) e.target.click();
});
function dialogClosed(){
  const el=$('#modal');
  if(el.open||!el.hasChildNodes())return;
  show(el,'');store.confirm=null;
  for(const m of modules)m.closed?.();
}
store.dialogClosed=dialogClosed;
$('#modal').addEventListener('close',dialogClosed);
function readInvite() {
  if(!store.me?.setup && /^#join\/ni_[\w-]{43}$/.test(location.hash)) {
    store.invitation=location.hash.slice(6);
    history.replaceState(null,'','/');
    return true;
  }
  return false;
}
window.addEventListener('hashchange',()=>{
  if (readInvite()) {endSession();return;}
  close();$('.layout')?.classList.remove('drawer-open');render(true,true);
});
function endSession() {
  controller?.abort();close();
  for(const m of modules) m.clear?.();
  store.me={...store.me,user:null,csrf:null};store.data=null;store.project='';store.group='model';store.log={range:'7d',page:1};
  store.overview=null;store.query='';auth();
}
document.addEventListener('session-end',endSession);
theme(store.theme);
try {
  store.me=await api('session');
  if (readInvite()) store.me.user=null;
  if(store.me.demo&&!store.me.user&&!store.invitation) store.me=await api('demo',{});
  await render();
} catch(err) {show($('#app'),empty('alert','无法连接 NiceAPI',err.message,h`<a href="/">重新连接</a>`));}
