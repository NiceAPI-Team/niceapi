import { $, $$, h, show, store, icon, brand, role, isAdmin, canEdit, api, pill, note, field, input, button, square, searchBox, dialog, close, form, foot, empty, toast, copy, errorMessage, dataOf, localPreference } from './ui.js';

const nav=[
  ['工作区',[
    ['desk','工作台','house'],['home','用量概览','chart'],['catalog','模型广场','layers'],['play','体验台','terminal'],['keys','访问密钥','key'],['logs','请求记录','receipt']
  ]],
  ['管理',[
    ['channels','上游渠道','network',true],['models','模型与定价','stack',true],['projects','项目与成员','users'],['health','运行健康','pulse',true]
  ]],
  ['个人',[
    ['wallet','钱包','money'],['rewards','邀请与奖励','gift'],
    ['profile','个人中心','user'],['settings','接入与帮助','book'],['audit','审计日志','audit',true]
  ]]
];
const pages=()=>nav.flatMap(([group,items])=>items.map(([route,name,symbol,root])=>({route,name,symbol,root,group}))).filter(p=>(!p.root||isAdmin())&&(p.route!=='rewards'||!store.data||store.data.rewards.visible));
const secondary={monitor:{name:'主动实测',parent:'health',group:'管理',root:true},insights:{name:'用量分析',parent:'home'},refunds:{name:'退款流水',parent:'logs'}};
const page=route=>Object.hasOwn(secondary,route)&&(!secondary[route].root||isAdmin())?{route,group:'工作区',...secondary[route]}:pages().find(p=>p.route===route);
const modules=[],loaded=new Map();
let index,landingModule;
const views={};
const styles=new Map();
function sheet(name) {
  if(styles.has(name))return styles.get(name);
  const ready=new Promise((resolve,reject)=>{
    const el=document.createElement('link');
    el.rel='stylesheet';el.href='/'+name+'.css';
    el.onload=resolve;
    el.onerror=()=>{styles.delete(name);el.remove();reject(new Error('样式加载失败，请刷新重试。'));};
    document.head.append(el);
  });
  styles.set(name,ready);
  return ready;
}
async function register(group){
  if(!group)return;
  if(group.editor&&isAdmin())await register(index.handler('edit-model'));
  if(!loaded.has(group)){
    const job=Promise.all([group.load(),group.style&&sheet(group.style)]).then(([parts])=>{
      for(const mod of parts){
        Object.assign(actions,mod.actions);
        Object.assign(forms,mod.forms);
        Object.assign(views,mod.views);
        if(mod.reminders)store.reminders=mod.reminders;
        modules.push(mod);
      }
    }).catch(err=>{loaded.delete(group);throw err;});
    loaded.set(group,job);
  }
  return loaded.get(group);
}
async function consoleBundle(route){
  const ready=['views','workspace','member'].map(sheet);
  const boot=async()=>{
    index??=await import('./modules.js');
    await Promise.all([register(index.screen('desk')),register(index.screen(route))]);
  };
  await Promise.all([boot(),...ready]);
}
const media=matchMedia('(prefers-color-scheme: dark)');
function appearance(value) {
  const pref=value??store.data?.profile??store.me?.look;
  const device=localPreference('nice-theme')||'system';
  const mode=pref?.version?pref.theme:device;
  store.theme=mode==='dark'||(mode==='system'&&media.matches)?'dark':'light';
  store.themeChoice=mode;
  const root=document.documentElement;
  root.dataset.theme=store.theme;
  root.dataset.motion=pref?.motion===false?'reduce':'auto';
  root.dataset.density=pref?.compact?'compact':'roomy';
  for (const toggle of $$('[data-action=theme].square'))show(toggle,icon(store.theme==='dark'?'sun':'moon'));
  $('meta[name=theme-color]').content=store.theme==='dark'?'#0d1221':'#ffffff';
}
media.addEventListener('change',()=>{if(store.themeChoice==='system')appearance();});
function useProfile(profile,initial=false) {
  const prev=store.data?.profile;
  if(!prev||initial||prev.range!==profile.range){
    store.range=profile.range;
    store.log={...store.log,range:store.range,page:1};
  }
  if(!prev||initial||prev.project!==profile.project)useProject(profile.project);
  store.me.look={theme:profile.theme,motion:profile.motion,compact:profile.compact,version:profile.version};
  if(store.data)store.data.profile=profile;
  appearance(profile);
}
async function savePrefs(change,version=store.data?.profile.version??store.me?.look?.version??0) {
  const user=store.me?.user?.id;
  if(!user)throw new Error('登录状态已变更，请重新登录。');
  if(store.savingProfile)throw new Error('上一项设置正在保存，请稍后重试。');
  const job=Symbol();store.savingProfile=job;
  try {
    const patch=version===0?{theme:store.themeChoice,...change}:change;
    const next=await api('profile',{...patch,version});
    if(store.me?.user?.id!==user)throw new DOMException('','AbortError');
    useProfile(next);
    if($('#content')){
      updateIdentity();
      if(change.hiddenNav)show($('.sidebar nav'),navList(page(store.route)));
    }
    return next;
  } finally {if(store.savingProfile===job)store.savingProfile=null;}
}
async function switchTheme(){
  const value=store.theme==='dark'?'light':'dark';
  if(!store.me?.user){
    localPreference('nice-theme',value);
    appearance({theme:value,version:1});
  } else {
    const prior=store.data?.profile||store.me.look;
    appearance({...prior,theme:value,version:1});
    try{
      await savePrefs({theme:value});
      document.dispatchEvent(new Event('theme-changed'));
    }catch(e){appearance();throw e;}
  }
}
function useProject(project){
  store.project=store.walletProject=store.keyProject=project;
  store.walletBefore=null;
  store.log={range:store.range,project,page:1};
}
function passwordField(label,name,fresh=false) {
  return h`<div class="field"><label for="secret-${name}">${label}</label><div class="password-input">
    <input id="secret-${name}" name="${name}" type="password" required maxlength="256"
      autocomplete="${fresh?'new-password':'current-password'}" ${name==='password'?h`minlength="12"`:''}
      placeholder="${fresh?'至少 12 个字符':'输入'+label}">
    ${square('reveal','eye','显示'+label,label)}
  </div></div>`;
}
function reveal(label,btn){
  const el=btn.previousElementSibling,hidden=el.type==='password';
  el.type=hidden?'text':'password';
  show(btn,icon(hidden?'eyeOff':'eye'));
  btn.title=(hidden?'隐藏':'显示')+label;
  btn.setAttribute('aria-label',btn.title);
}
let controller;
function auth() {
  const {setup}=store.me;
  const join=!!store.invitation;
  const referral=join&&store.invitation.startsWith('nr_');
  const demo=store.me.demo&&!join;
  const title=referral?'申请独立项目':join?'接受项目邀请':setup?'创建管理员账号':demo?'本地体验空间':'登录 NiceAPI';
  document.title=title+' · NiceAPI';store.route='login';scrollTo(0,0);
  show($('#app'),h`<div class="auth"><div class="auth-card">
    <div class="auth-art"><a href="#site">${brand()}</a>
      <svg viewBox="0 0 600 350" fill="none" aria-hidden="true">
        ${Array.from({length:15},(_,i)=>h`<path d="M-30 ${225+i*6} C110 ${170+i*6} 120 ${44+i*6} 211 ${44+i*6} S293 ${281+i*6} 384 ${281+i*6} Q437 ${281+i*6} 508 ${124+i*6}" stroke="white" stroke-opacity="${i===0?.96:.35-i*.022}" stroke-width="${i===0?7:1.15}" stroke-linecap="round"/>`)}
        <circle cx="524" cy="90" r="15" fill="#ff844d"/><circle cx="524" cy="90" r="26" stroke="#ffffff50"/></svg>
      <div><h2>一处接入，灵活调度。</h2><p>让团队共用一套模型接口，随时看清每次调用的服务质量和费用。</p></div>
    </div>
    <div class="auth-form"><a href="#site">${brand()}</a><a href="#site" class="auth-back">${icon('left',15)} 返回首页</a><h1>${title}</h1><p>${referral?'通过好友推荐创建个人账号。项目将在审核通过后启用，双方的密钥、请求和余额相互独立。':join?'设置你的用户名与新密码。接受后此邀请即失效。':setup?'从启动终端取得一次性口令，完成首次设置。':demo?'使用内置模拟上游，重启后清空所有改动。':'欢迎回来，继续管理你的模型与应用。'}</p>
    ${demo?note('请勿在演示环境输入真实凭据或隐私数据。','warn'):''}
    <form data-form="${referral?'enroll':join?'join':setup?'setup':demo?'demo':'login'}">
      ${setup?field('初始化口令',input('token','','终端显示的一次性口令','password',true,h`autocomplete="off"`)):''}
      ${demo?'':h`${field('用户名',input('name','','输入用户名','text',true,h`autocomplete="username" maxlength="48" minlength="2"`))}
      ${passwordField('密码','password',setup||join)}`}
      ${!demo&&!setup&&!join?h`<div id="factor-field" hidden>${field('动态码或恢复码',input('code','','6 位动态码或一次性恢复码','text',false,h`autocomplete="one-time-code" maxlength="40" autocapitalize="off" spellcheck="false"`))}</div>`:''}
      <div class="form-error" role="alert" hidden></div><button class="btn primary large full" type="submit">${referral?'创建账号并申请':join?'创建账号并加入':setup?'完成设置':demo?'进入演示':'登录'} ${icon('forward',17)}</button>
    </form>
    <p class="caption">${setup?'账单时区为 '+store.me.zone+'，首次设置后固定。':demo?'模拟环境仅限本机。':'需要访问权限，请联系工作区管理员。'}</p>${store.me.statusPage?h`<a href="/status">查看服务状态 ${icon('right',15)}</a>`:''}</div>
  </div></div>`);
}
store.navOptions=()=>pages().filter(v=>!['desk','profile'].includes(v.route));
function navList(p) {
  return nav.map(([group])=>{
    const rows=pages().filter(v=>v.group===group&&!store.data.profile.hiddenNav.includes(v.route));
    if (!rows.length) return '';
    return h`<div class="nav-label">${group}</div><div class="nav-list">${rows.map(v=>h`<a href="#${v.route}" class="nav-link ${(p.parent||p.route)===v.route?'on':''}" ${(p.parent||p.route)===v.route?h`aria-current="page"`:''}>${icon(v.symbol,18)}${v.name}</a>`)}</div>`;
  });
}
const label=()=>store.data?.profile.displayName||store.me.user.name;
function avatar(){
  return h`<span aria-hidden="true" class="avatar av-${store.data?.profile.avatar||'iris'}">${[...label()][0]?.toUpperCase()}</span>`;
}
function topBar(p) {
  return h`<div class="breadcrumbs">${square('menu','menu','打开导航','','mobile')}<span>${p.group}</span>${icon('right',14)}<b>${p.name}</b></div>
    <div class="bar-tools">${store.me.demo?pill('本地演示','orange',true):''}
      <button type="button" class="command" data-action="command" aria-label="搜索和快捷操作">${icon('search',16)}<span>搜索操作</span><kbd>Ctrl K</kbd></button><span class="separate"></span>
      ${square('refresh','refresh','刷新当前页面')}${square('theme',store.theme==='dark'?'sun':'moon','切换明暗主题')}
      <button type="button" class="square alert-toggle" data-action="inbox" aria-label="查看提醒" title="查看提醒">${icon('bell')}</button>
      <button type="button" class="account-toggle" data-action="account" aria-label="账户菜单" title="账户菜单"></button>
    </div>`;
}
function updateIdentity(){
  if(!store.data||!store.me.user)return;
  show($('.account-toggle'),avatar());
  show($('.user-btn'),h`${avatar()}<span><b>${label()}</b><small>${role[store.me.user.role]}</small></span>${icon('right',16)}`);
  const count=store.reminders?.().length||0,alert=$('.alert-toggle');
  if(alert){
    alert.classList.toggle('has-alert',!!count);
    alert.setAttribute('aria-label',count?'查看提醒，'+count+' 项':'查看提醒');
  }
}
function shell(p) {
  if (!$('#content')) show($('#app'),h`<div class="layout"><aside class="sidebar" id="site-sidebar">
    <a href="#site" class="brand-home" aria-label="NiceAPI 站点首页" title="返回站点首页">${brand()}${icon('diagonal',15)}</a>
    <nav aria-label="主导航"></nav>
    <div class="sidebar-foot">
      <a href="#profile" class="user-btn" aria-label="查看个人资料" title="个人中心"></a>
    </div></aside><button class="nav-scrim" data-action="menu" aria-label="关闭导航"></button>
    <div class="main"><header class="bar"></header><main id="content" tabindex="-1"></main></div>
    <div class="dock" role="navigation" aria-label="常用导航"></div></div>`);
  show($('.sidebar nav'),navList(p));
  show($('.bar'),topBar(p));
  const dock=[['desk','工作台','house'],['home','用量','chart'],['play','体验台','terminal'],['keys','密钥','key'],['profile','我的','user']];
  show($('.dock'),dock.map(([route,title,symbol])=>h`<a href="#${route}" ${(p.parent||p.route)===route?h`aria-current="page"`:''}>${icon(symbol,20)}${title}</a>`));
  updateIdentity();
  document.title=p.name+' · NiceAPI';
}
function account() {
  const u=store.me.user;
  dialog('个人账户',h`<div class="dialog-body user-pop">
    <div class="with-icon">${avatar()}<div><b>${label()}</b><small class="sub">${role[u.role]} · @${u.name}</small></div></div>
    <div class="account-links">
      ${button('go','个人中心','user','','profile')}
      ${button('go','钱包','money','','wallet')}
      ${store.data.rewards.visible?button('go','邀请与奖励','gift','','rewards'):''}
      ${button('go','站点首页','house','','site')}
      ${store.me.demo?'':h`${button('security','两步验证与登录设备','lock')}${button('password','修改密码','key')}`}
      ${button('logout',store.me.demo?'退出演示':'退出登录','logout','red')}
    </div>
    <small>NiceAPI v${store.me.version}${store.me.version?.includes('-')?' · 测试版':''}</small>
  </div>`,'compact');
}
function changePassword() {
  dialog('修改密码',form('password',h`${passwordField('当前密码','current')}
    ${passwordField('新密码','password',true)}
    ${store.me.twoFactor?field('动态码或恢复码',input('code','','6 位动态码或一次性恢复码','text',true,h`autocomplete="one-time-code" maxlength="40"`)):''}
    ${note('本次修改将退出其他设备上的登录。')}`,foot('保存密码')));
}
function command() {
  const items=pages().map(p=>({title:p.name,category:p.group,action:'go',value:p.route,ico:p.symbol}));
  items.push({title:'站点首页',category:'快速操作',action:'go',value:'site',ico:'globe'});
  items.push({title:'查询密钥用量',category:'快速操作',action:'allowance',ico:'key'});
  if(isAdmin())items.push({title:'编辑站点首页 · 公告与公开模型',category:'系统',action:'site-edit',ico:'edit'});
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

const publicRoute=route=>['','site','guide','directory'].includes(route);
function leave(route) {
  for(const m of modules)m.leave?.(route);
  store.query='';
}
function navError(error){
  show($('#app'),empty('alert','暂时无法加载',error.message,h`<a href="/">重新连接</a>`));
}
async function render(reload=true,reset=false) {
  controller?.abort();controller=new AbortController();
  const {signal}=controller;
  const returned=/^#wallet\/return\/(default|p_[\w-]{16})$/.exec(location.hash);
  const route=returned?'wallet':location.hash.slice(1);
  let timer;
  try{
    if(!store.me)return;
    if(store.invitation)return auth();
    if(publicRoute(route)){
      if($('.site')&&landingModule){
        landingModule.position(route||'site');
        return;
      }
      if ($('#content'))leave(store.route);
      store.route='site';
      const [entry,site]=await Promise.all([import('./landing.js'),api('site',null,signal),sheet('landing')]);
      signal.throwIfAborted();
      landingModule=entry;Object.assign(actions,entry.siteActions);
      document.title=(site.name||'NiceAPI')+' · AI 网关';
      show($('#app'),entry.landing(site));
      entry.position(route||'site',true);
      return;
    }
    if(!store.me.user){
      if(store.me.demo&&route!=='login'){
        const session=await api('demo',{},signal);
        signal.throwIfAborted();
        store.me=session;
      } else return auth();
    }
    const needState=reload||!store.data;
    const main=$('#content');
    const changed=route!==store.route||!main;
    if (main){
      main.setAttribute('aria-busy','true');
      main.inert=changed;
      if(changed)leave(store.route);
    }
    if (changed) timer=setTimeout(()=>{
      if(signal.aborted)return;
      const backdrop=$('#content')||$('#app');
      show(backdrop,h`<div class="loader" role="status" aria-label="正在加载"></div>`);
    },190);
    const [data]=await Promise.all([needState?api('state',null,signal):null,consoleBundle(page(route)?.route)]);
    signal.throwIfAborted();
    if(data) {
      if(data.viewerId!==store.me.user.id){location.reload();return;}
      // A preference save can finish while an earlier state read is in flight.
      if(store.data?.viewerId===data.viewerId&&store.data.profile.version>data.profile.version)data.profile=store.data.profile;
      useProfile(data.profile,!store.data);
      store.data=data;
    }
    if(returned){
      const project=store.data.projects.find(p=>p.id===returned[1]);
      if(project){store.walletProject=project.id;store.walletReturn=true;store.walletBefore=null;}
      history.replaceState(null,'','#wallet');
    }
    const p=page(route)||page(store.data.profile.start)||page('desk');
    if(!views[p.route])await register(index.screen(p.route));
    signal.throwIfAborted();
    if(route!==p.route)history.replaceState(null,'','#'+p.route);
    store.route=p.route;
    if (changed || !main)shell(p);
    else {
      updateIdentity();
      if(data)show($('.sidebar nav'),navList(p));
    }
    const target=$('#content');
    target.setAttribute('aria-busy','true');
    if (reset||changed)window.scrollTo(0,0);
    if (!views[p.route]) throw new Error('页面资源未加载，请刷新重试。');
    const html=await views[p.route](signal);
    signal.throwIfAborted();
    show(target,html);
    target.inert=false;
    target.dataset.page=p.route;
    if(changed){
      target.focus({preventScroll:true});
      if(document.documentElement.dataset.motion!=='reduce'&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        target.animate([{opacity:.3,transform:'translateY(7px)'},{opacity:1,transform:'none'}],{duration:220,easing:'cubic-bezier(.18,.76,.26,1)'});
      }
    }
    for(const m of modules) m.mounted?.(p.route);
  }catch(err){
    if(signal.aborted)return;
    const target=$('#content');
    if(!target||publicRoute(route))navError(err);
    else show(target,h`<div class="panel">${empty('alert','暂时无法加载',err.message,button('refresh','重试','refresh'))}</div>`);
  }finally{
    clearTimeout(timer);
    const target=$('#content');
    if(!signal.aborted&&target){target.inert=false;target.removeAttribute('aria-busy');}
  }
}
function go(route) {
  close();menu(false);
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
Object.assign(store,{render,go,logs,saved,savePrefs,appearance,updateIdentity});
const actions={
  allowance:async()=>{
    const route=store.route,revision=store.dialogRevision;
    const mod=await import('./allowance.js');
    if(store.route!==route||store.dialogRevision!==revision)return;
    forms.allowance=mod.lookup;
    mod.openUsage();
  },
  go,close,reveal,account,command,password:changePassword,refresh:()=>render(true),copy,
  menu:()=>menu(),theme:switchTheme,
  logout:async()=>{await api('logout',{});endSession();},
  range:v=>{store.range=v;return render(false);},
  group:v=>{store.group=v;return render(false);},
  metric:v=>{store.metric=v;return render(false);},
  drill:v=>logs({[store.group]:v}),
  'review-list':()=>logs({status:'review',range:'all',project:''}),
  play:v=>{store.playModel=v;store.playMode=store.data.models.find(m=>m.name===v)?.kind==='chat'?'chat':'lab';go('play');},
};
const forms={
  confirm:()=>store.confirm?.(),
  password:async(f,d)=>{
    const id=store.me.user.id;
    const renewed=await api('password',d);
    if(store.me?.user?.id!==id)return;
    store.me=renewed;
    if(f.isConnected)await saved('密码已更新');
    else {toast('密码已更新');if(store.route==='profile')await render(true);}
  },
};
document.addEventListener('click',async e=>{
  const btn=e.target.closest('[data-action]');
  if (e.target.closest('a[href^="#"]'))menu(false);
  if(!btn || btn.disabled || btn.dataset.busy) return;
  const action=btn.dataset.action;
  if(btn.closest('.command-list')) close();
  btn.dataset.busy='1';
  try {
    if(!Object.hasOwn(actions,action)&&store.me?.user&&index){
      const user=store.me.user.id,route=store.route,revision=store.dialogRevision;
      await register(index.handler(action));
      if(store.me?.user?.id!==user||route!==store.route||revision!==store.dialogRevision)return;
    }
    if(Object.hasOwn(actions,action))await actions[action](btn.dataset.value||'',btn,e);
  }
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
    if (['login','setup','demo','join','enroll'].includes(kind)) {
      store.me=await api(kind,store.invitation?{...d,token:store.invitation}:d);
      if(store.me.user && (kind==='join'||location.hash==='#login'))history.replaceState(null,'','#console');
      store.invitation=null;store.data=null;appearance();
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
    if(el.name==='sample-model')return landingModule?.siteChange(el);
    if(el.name==='home-project'){useProject(el.value);return render(false);}
    if(el.name==='home-metric'){store.metric=el.value;return render(false);}
    for(const m of modules) if(m.change) await m.change(el);
  } catch(err){errorMessage(err);}
});
document.addEventListener('input',e=>{for(const m of modules) m.input?.(e.target);});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&$('.drawer-open')&&!$('#modal').open){menu(false);$('[data-action=menu]')?.focus();}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&store.data&&$('#content')&&!$('#modal').open){e.preventDefault();menu(false);command();}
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
  const referral=/^#ref\/nr_[\w-]{43}$/.test(location.hash);
  if(referral&&store.me?.user){
    history.replaceState(null,'','#desk');
    toast('推荐注册链接仅供新用户使用。');
    return false;
  }
  if(!store.me?.setup && (referral||/^#join\/ni_[\w-]{43}$/.test(location.hash))) {
    store.invitation=location.hash.slice(referral?5:6);
    history.replaceState(null,'','#login');
    return true;
  }
  return false;
}
function menu(open){
  const layout=$('.layout');
  if(!layout)return;
  open??=!layout.classList.contains('drawer-open');
  layout.classList.toggle('drawer-open',open);
  $('.main').inert=open;$('.dock').inert=open;
  if(open)($('.nav-link.on')||$('.nav-link'))?.focus({preventScroll:true});
}
window.addEventListener('hashchange',()=>{
  if(readInvite()){endSession(true);return;}
  store.invitation=null;
  close();menu(false);
  render(true,true);
});
matchMedia('(min-width:921px)').addEventListener('change',e=>{if(e.matches)menu(false);});
function endSession(invited=false) {
  controller?.abort();close();
  for(const m of modules)m.clear?.();
  const {version,zone,demo,statusPage,setup}=store.me||{};
  if(!invited){store.invitation=null;history.replaceState(null,'','#login');}
  store.me={version,zone,demo,statusPage,setup,user:null};
  store.data=null;store.savingProfile=null;store.project='';store.group='model';store.route='login';
  store.walletReturn=false;
  store.log={range:'7d',page:1};store.range='7d';store.metric='requests';
  store.overview=null;store.query='';store.playModel='';store.playToken='';
  show($('#toasts'),'');
  appearance();auth();
}
document.addEventListener('session-end',()=>endSession());
appearance();
try {
  store.me=await api('session');
  if (readInvite())store.me.user=null;
  appearance();
  await render();
} catch(err) {navError(err);}
