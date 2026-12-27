import {$,$$,h,store,show,icon,pill,badge,button,square,heading,section,empty,select,field,input,toggle,amount,
  isAdmin,canEdit,dialog,close,api,params,usd,ago,time,role,def,progress,byId,optionMap,keyStatus,toast,note,submit,
  ranges,filterOptions,logoText,kinds,checkOf} from './ui.js';
import {welcome} from './overview.js';

const links={
  keys:['访问密钥','key','管理应用凭证'],play:['体验台','terminal','对比模型回答'],catalog:['模型广场','layers','浏览模型与价格'],logs:['请求记录','receipt','查询调用收据'],
  home:['用量概览','chart','追踪调用趋势'],insights:['用量分析','pulse','费用与服务质量'],wallet:['钱包','money','查看余额与套餐'],
  projects:['项目与成员','users','项目权限与额度'],settings:['接入与帮助','book','查看接口示例']
};
const adminLinks={
  channels:['上游渠道','network','管理服务商'],models:['模型与定价','stack','配置模型和价格'],
  health:['运行健康','pulse','查看告警与状态'],monitor:['主动实测','clock','管理线路检查'],audit:['审计日志','audit','查询管理操作']
};
const choices=()=>isAdmin()?{...links,...adminLinks}:links;
const colors={iris:'靛蓝',sea:'湖青',plum:'紫罗兰',coral:'珊瑚',ink:'墨色',leaf:'森林绿'};
const profile=()=>store.data.profile;
const display=()=>profile().displayName||store.me.user.name;
const activeProject=p=>p.enabled&&(!p.expires||p.expires>Date.now());
const displayedProjects=()=>store.data.projects.filter(p=>!store.project||store.project===p.id);
const hasBudget=p=>p.budget!=null;
const activeKeyCount=projects=>{
  const allowed=new Set(projects.filter(activeProject).map(p=>p.id));
  return store.data.keys.filter(k=>allowed.has(k.project)&&keyStatus(k)==='可用').length;
};
function greet(){
  const date=new Date(store.data.clock);
  const opts={timeZone:store.me.zone};
  const hour=Number(date.toLocaleString('en-US',{...opts,hour:'numeric',hourCycle:'h23'}));
  const greeting=hour<5?'夜深了':hour<11?'早上好':hour<14?'中午好':hour<18?'下午好':'晚上好';
  const day=date.toLocaleDateString('zh-CN',{...opts,month:'long',day:'numeric',weekday:'long'});
  const night=hour<6||hour>=19;
  return h`<section class="member-hero ${night?'night':''}">
    <svg class="sky-art" viewBox="0 0 675 210" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="sun" x1="0" x2=".14" y1="0" y2="1"><stop stop-color="#ff8546"/><stop offset="1" stop-color="#ffbf75"/></linearGradient>
        <linearGradient id="ridge"><stop stop-color="#8498ff"/><stop offset="1" stop-color="#4058f3"/></linearGradient>
        <linearGradient id="near-ridge"><stop stop-color="#6678ff"/><stop offset="1" stop-color="#2139dd"/></linearGradient>
        <radialGradient id="dawn"><stop stop-color="#ffedcf" stop-opacity=".9"/><stop offset="1" stop-color="#ffdec4" stop-opacity="0"/></radialGradient>
      </defs>
      ${night?h`<g class="sunrise">
        <circle cx="467" cy="77" r="62" fill="none" stroke="#d6dfff" stroke-opacity=".55"/>
        <path d="M480 35A45 45 0 1 0 510 88A42 42 0 0 1 480 35Z" fill="#ffe6ac"/>
        <path d="M564 14l2.7 9 8 2.5-8 2.5-2.7 9-2.7-9-8-2.5 8-2.5ZM370 46l2 7 6 2-6 2-2-7-6-2 6-2Z" fill="#fff5ce"/>
        <g fill="#f5f6ff"><circle cx="625" cy="37" r="2.5"/><circle cx="536" cy="61" r="2"/><circle cx="499" cy="42" r="2.4"/><circle cx="407" cy="28" r="2.6"/><circle cx="395" cy="102" r="2.1"/><circle cx="312" cy="91" r="3.5"/></g>
      </g>`:h`<circle cx="467" cy="87" r="159" fill="url(#dawn)"/>
      <circle cx="467" cy="87" r="63" stroke="#ffab72" fill="none" opacity=".45"/>
      <circle cx="467" cy="87" r="48" fill="url(#sun)" class="sunrise"/>`}
      <path d="M-4 210Q105 156 227 164C347 171 360 74 463 108S594 46 680 65V214H-4Z" fill="#acbcff"/>
      <path d="M-4 212Q184 112 333 162C464 206 546 46 680 97V214H-4Z" fill="url(#ridge)"/>
      <path d="M77 213C212 185 241 146 372 150S528 202 678 120V213Z" fill="url(#near-ridge)"/>
      <path d="M56 201C188 189 229 127 334 137S493 202 563 113Q600 62 665 49" stroke="#fff" stroke-opacity=".85" stroke-width="1.7" fill="none"/>
      <path class="sky-signal" d="M56 201C188 189 229 127 334 137S493 202 563 113Q600 62 665 49" stroke="#fff" stroke-width="4" stroke-dasharray="6 106" pathLength="100" stroke-linecap="round" fill="none"/>
      <g stroke="#fff" stroke-width="2.6"><circle cx="334" cy="137" r="5.3" fill="#4a5dff"/><circle cx="564" cy="112" r="6.5" fill="#ff8849"/></g>
      ${night?'':h`<path d="M273 70q12 -2 15 6 6 -10 17 -11 M305 49q8 -1 12 5 4 -7 12 -7" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2.5"/>`}
    </svg>
    <div class="salute"><div class="today">${icon('calendar',15)} ${day} <span class="salute-zone">· ${store.me.zone}</span></div>
      <h1>${greeting}，<span title="${display()}">${display()}</span></h1>
      <div class="actions">
      ${!store.data.models.some(m=>m.enabled)?button('go','查看接入指南','book','primary','settings'):button('go','打开体验台','play','primary','play')}
      ${canEdit()&&store.data.models.length?button('new-key','创建密钥','plus'):button('go','查看用量','chart','','home')}
      </div>
    </div>
  </section>`;
}

export function reminders() {
  if(!store.data)return [];
  const p=profile(),d=store.data,items=[];
  if(d.depositQueue)items.push({icon:'money',title:d.depositQueue+' 笔充值待处理',body:'核对申请项目和额度后再入账。',action:'deposit-queue'});
  if(d.rewards.pending)items.push({icon:'users',title:d.rewards.pending+' 份好友邀请待审核',body:'审核通过才会启用独立项目并发放奖励。',action:'reward-reviews'});
  if(d.rewards.signup==='pending')items.push({icon:'clock',title:'新项目审核中',body:'审核通过后会在个人账户发放活动奖励。',action:'go',value:'rewards'});
  const projects=new Map(d.projects.map(t=>[t.id,t]));
  const threshold=Math.round(Number(p.balanceAlert)*1e9);
  for(const project of d.projects){
    if(!activeProject(project))continue;
    if(threshold&&project.prepaid&&project.wallet?.available<=threshold){
      items.push({icon:'money',title:project.name+' · 可用余额较低',
        body:'可用 '+usd(project.wallet.available,true)+'，已扣除预留部分。',action:'show-wallet',value:project.id});
    }
    const plan=project.subscription;
    if(p.planDays&&plan?.active&&plan.ends<=d.clock+p.planDays*86400000){
      items.push({icon:'calendar',title:project.name+' · 当前套餐临近结束',
        body:plan.name+' 将于 '+time(plan.ends,'long')+' 结束，查看后续排期。',action:'show-wallet',value:project.id});
    }
  }
  if(p.review&&d.hasReview)items.push({icon:'receipt',title:'有请求待核对',body:'部分调用缺少最终用量，预留金额尚未结算。',action:'review-list'});
  if(p.budgetAlert)for(const x of d.projects) {
    if(!activeProject(x)||!hasBudget(x))continue;
    const occupied=x.spent+x.held;
    if(occupied<x.budget*p.budgetAlert/100)continue;
    items.push({icon:'money',title:x.name+' · '+(occupied>=x.budget?'已达月预算':'月预算即将用完'),
      body:'本月实付和预留共 '+usd(occupied,true)+'，上限 '+usd(x.budget,true)+'。',action:'show-wallet',value:x.id});
  }
  if(p.expiryDays){
    const now=Date.now();
    for(const k of d.keys) {
      const project=projects.get(k.project);
      if(!project||!activeProject(project)||!k.enabled||k.revoked||!k.expires||k.expires<=now||k.expires>now+p.expiryDays*86400000)continue;
      items.push({icon:'clock',title:k.name+' · 密钥即将到期',body:project.name+' · '+time(k.expires,'long')+' 到期。',action:'keys-for',value:k.project});
    }
  }
  return items;
}
function inbox(){
  const items=reminders();
  dialog('站内提醒',h`<div class="dialog-body member-inbox">
    ${items.length?items.slice(0,30).map(i=>h`<button class="member-alert" data-action="${i.action}" data-value="${i.value||''}">
      <span class="mini-ico orange">${icon(i.icon,18)}</span><span><b>${i.title}</b><small>${i.body}</small></span>${icon('right',15)}
      </button>`):empty('bell','暂无提醒','当前没有触发已开启的提醒规则。')}
    <small>${items.length>30?'显示前 30 项。':''}基于你可见的项目，刷新工作区时更新。</small>
  </div><footer>${button('profile-open','提醒设置','sliders','','notify')}${button('close','知道了','','primary')}</footer>`);
}
function quickLinks(){
  const items=choices();
  return h`<div class="member-section quick-head"><h2>常用入口</h2>${button('profile-open','自定义','sliders','ghost','general')}</div>
    <div class="quick-list count-${profile().shortcuts.length}">${profile().shortcuts.map((k,i)=>{
      const [label,symbol,hint]=items[k];
      return h`<a href="#${k}" class="quick-entry"><span class="mini-ico ${['blue','orange','plum','green'][i%4]}">${icon(symbol,20)}</span>
        <span><b>${label}</b><small>${hint}</small></span>${icon('diagonal',16)}</a>`;
    })}</div>`;
}
function budget(p){
  const room=p.budget==null?null:Math.max(0,p.budget-p.spent-p.held);
  const meter=hasBudget(p)?progress(p.spent+p.held,p.budget):'';
  return h`<button class="project-balance" type="button" data-action="show-wallet" data-value="${p.id}">
    <span class="member-line"><b>${p.name}</b><span>${!activeProject(p)?pill('不可用','warn'):hasBudget(p)?'月剩余 '+usd(room):'月预算不限'} ${icon('right',14)}</span></span>
    ${meter}
    <span class="balance-facts"><span>实付 ${usd(p.spent)}</span>${p.held?h`<span>已预留 ${usd(p.held)}</span>`:''}${p.prepaid&&p.wallet?h`<span>可用余额 ${usd(p.wallet.available)}</span>`:''}</span>
  </button>`;
}
function projectCard(projects) {
  return section('本月项目额度',h`<div class="project-balances">${projects.slice(0,3).map(budget)}
    ${projects.length>3?button('go','查看全部 '+projects.length+' 个项目','forward','text','projects'):''}
    </div>`,button('go','钱包','diagonal','ghost','wallet'),'desk-block');
}
function starred(){
  const {models}=store.data;
  const chosen=profile().favorites.map(f=>models.find(m=>m.name===f&&m.enabled)).filter(Boolean);
  if(!chosen.length)return empty('star','还没有收藏','在模型广场点亮星标，可在这里直接试用。',button('go','浏览模型','layers','small','catalog'));
  return h`<div class="desk-stars">${chosen.map(m=>h`<div class="fav-row">${logoText(m.name)}
    <div><b>${m.name}</b><small>${kinds[m.kind]}</small></div>
    ${square('quote','tag','查看 '+m.name+' 的价格',m.name)}
    ${square('play','play','试用 '+m.name,m.name,'blue-play')}
    ${favoriteButton(m)}
  </div>`)}</div>`;
}
export function favoriteButton(m) {
  if(!m.enabled)return '';
  const saved=profile().favorites.includes(m.name);
  const name=(saved?'取消收藏 ':'收藏 ')+m.name;
  return h`<button data-action="favorite-model" data-value="${m.name}" class="square star-button" aria-pressed="${String(saved)}" title="${name}" aria-label="${name}">${icon('star',17)}</button>`;
}
async function toggleFavorite(name,el) {
  const p=profile();
  const saved=p.favorites.includes(name);
  const favorites=saved?p.favorites.filter(k=>k!==name):[...p.favorites,name];
  if(favorites.length>12)throw new Error('最多收藏 12 个模型，请先移除一个收藏。');
  await store.savePrefs({favorites});
  if(!el.isConnected)return;
  if(store.route==='desk')show($('#desk-saved'),starred());
  else {
    el.setAttribute('aria-pressed',String(!saved));
    el.title=(saved?'收藏 ':'取消收藏 ')+name;
    el.setAttribute('aria-label',el.title);
  }
  toast(saved?'已取消收藏':'已收藏到工作台');
}
function activity(rows){
  return section('最近请求',rows.length?h`<div class="recent-list">${rows.map(r=>h`<button class="recent-row" data-action="receipt" data-value="${r.id}">
    ${logoText(r.model)}<span class="recent-what"><b>${r.model}</b><small>${byId(store.data.projects,r.project)?.name} · ${ago(r.started)}</small></span>
    ${badge(r.status)}<span class="recent-charge" title="${usd(r.charged,true)}">${usd(r.charged)}</span>${icon('right',15)}</button>`)}</div>`:
    empty('receipt','暂无请求','从体验台发送第一条消息后，可在这里打开收据。',button('go','进入体验台','play','small','play')),
    button('desk-logs','查看全部','diagonal','ghost'),'desk-block recent-block');
}
async function desk(signal){
  const d=store.data,projects=displayedProjects();
  const {recent}=await api('desk?'+params({project:store.project}),null,signal);
  const needsSetup=isAdmin()&&(!d.channels.length||!d.models.length||!d.keys.some(k=>!k.revoked)||!d.hasRequests);
  const summary=projects.reduce((n,p)=>n+p.spent,0);
  const alerts=reminders();
  const projectFilter=d.projects.length>1?select('home-project',{'':'全部项目',...optionMap(d.projects)},store.project,'筛选项目','small-select'):'';
  return h`<div class="desk-page">${greet()}
    ${needsSetup?welcome():''}
    ${d.rewards.signup==='pending'?note('你的独立项目正在等待管理员审核。通过后即可使用获批模型，在「邀请与奖励」查看个人奖励。','blue','clock'):''}
    ${d.rewards.signup==='declined'?note('独立项目申请未通过，请联系站点管理员。','warn','alert'):''}
    ${quickLinks()}
    <div class="member-section desk-scope"><div class="scope-label">${projectFilter||h`<h2>${projects[0]?.name||'我的项目'}</h2>`}
      <span>本月实付 <b>${usd(summary)}</b></span><span>有效密钥 <b>${activeKeyCount(projects)}</b></span></div>
      ${alerts.length?button('inbox',alerts.length+' 项提醒','bell','text bell-link'):button('go','用量概览','chart','text','home')}</div>
    <div class="desk-grid">
      <div>${activity(recent)}</div>
      <div>${projectCard(projects)}
        ${section('我的收藏',h`<div id="desk-saved">${starred()}</div>`,button('go','模型广场','diagonal','ghost','catalog'),'desk-block favorites-card')}
      </div>
    </div>
  </div>`;
}
const sections={identity:'个人资料',general:'界面偏好',notify:'站内提醒',security:'登录安全'};
const radio=(name,value,current)=>h`<input type="radio" name="${name}" value="${value}" ${value===current?'checked':''}>`;
const formActions=()=>h`<div class="form-error" role="alert" hidden></div>
  <div class="save-row"><small class="save-message" role="status" aria-live="polite"></small>
  <button type="reset" class="btn">还原</button>${submit('保存更改','check')}</div>`;
function identity(p){
  const routes={desk:'工作台',...Object.fromEntries(Object.entries(choices()).map(([k,[title]])=>[k,title]))};
  const {projects}=store.data;
  return h`<form class="personal-form" data-form="identity">
    <div class="profile-heading"><h2>个人资料</h2><p>设置工作区里的称呼和登录后打开的页面。</p></div>
    ${field('显示名称',input('displayName',p.displayName,store.me.user.name,'text',false,h`maxlength="32" autocomplete="nickname"`),'仅用于自己的工作区。留空时使用登录名，不影响登录和审计记录。')}
    <fieldset class="avatar-picker"><legend>头像颜色</legend>
      <div>${Object.entries(colors).map(([k,title])=>h`<label title="${title}">${radio('avatar',k,p.avatar)}
        <span class="color-option av-${k}">${icon('check',17)}<span class="reader-only">${title}</span></span></label>`)}</div>
    </fieldset>
    <hr>
    <div class="cols">
      ${field('登录后打开',select('start',routes,p.start,'登录后打开'),'直接打开的页面链接优先。')}
      ${field('默认用量范围',select('range',filterOptions(ranges,['today','7d','30d','month']),p.range,'默认用量范围'),'用于用量概览和请求记录。')}
      ${isAdmin()?field('默认项目',select('project',{'':'全部项目',...optionMap(projects)},p.project,'默认项目'),'作为工作台和用量概览的初始筛选。','full-row'):''}
    </div>${formActions()}
  </form>`;
}
function general(p){
  return h`<form class="personal-form" data-form="general">
    <div class="profile-heading"><h2>界面偏好</h2><p>保存在当前账号，下次登录会继续使用。</p></div>
    <fieldset class="look-picker"><legend>外观</legend>
      <div>${Object.entries({system:'跟随系统',light:'浅色',dark:'深色'}).map(([k,title])=>h`<label>
        ${radio('theme',k,store.themeChoice)}
        <span><span class="look-demo look-${k}"><i></i><i></i><i></i></span>
        <span>${icon(k==='light'?'sun':k==='dark'?'moon':'monitor',15)}${title}</span></span>
      </label>`)}</div>
    </fieldset>
    ${toggle('motion','界面动效',p.motion,'系统开启减少动态效果时，页面也会自动停用动效。')}
    ${toggle('compact','紧凑布局',p.compact,'缩小桌面端表格与导航间距，便于浏览更多记录。')}
    <hr>
    <fieldset class="links-picker"><legend>工作台常用入口 <span class="chosen-total"></span></legend>
      <div>${Object.entries(choices()).map(([k,[title,symbol]])=>h`<label>
        <input type="checkbox" name="shortcut" value="${k}" ${p.shortcuts.includes(k)?'checked':''}>
        <span>${icon(symbol,16)}${title}${icon('check',14)}</span>
      </label>`)}</div>
      <small>选择 1 至 6 项。未选中的页面仍可从导航访问。</small>
    </fieldset>
    <details class="nav-prefs">
      <summary>自定义侧栏 <span>${icon('down',17)}</span></summary>
      <p>勾选想在侧栏保留的页面。隐藏的页面仍可通过搜索和快捷入口访问。</p>
      <div>${store.navOptions().map(({route,name,symbol})=>h`<label>
        <input type="checkbox" name="navItem" value="${route}" ${p.hiddenNav.includes(route)?'':'checked'}>${icon(symbol,16)}${name}</label>`)}</div>
      ${button('nav-restore','显示所有页面','refresh','text small')}
    </details>${formActions()}
  </form>`;
}
function notifications(p){
  return h`<form class="personal-form" data-form="reminders">
    <div class="profile-heading"><h2>站内提醒</h2><p>在顶部铃铛里查看需要留意的事项。提醒随工作区刷新，不发送站外消息。</p></div>
    ${field('项目月预算',select('budgetAlert',{0:'不提醒',...Object.fromEntries([50,60,70,75,80,85,90,95,100].map(n=>[n,'达到 '+n+'% 时提醒']))},p.budgetAlert,'项目月预算提醒'),'按实付与预留合计计算，不会修改项目的实际支出上限。')}
    ${field('钱包低余额提醒 · USD',amount('balanceAlert',p.balanceAlert,'0 表示不提醒'),'项目预付可用余额低于或等于该值时提醒，0 表示关闭。')}
    ${field('当前套餐即将结束',select('planDays',{0:'不提醒',1:'提前 1 天',3:'提前 3 天',7:'提前 7 天',14:'提前 14 天',30:'提前 30 天'},p.planDays,'套餐到期提醒'),'提醒你检查下一份套餐的生效时间。')}
    ${field('访问密钥即将到期',select('expiryDays',{0:'不提醒',1:'提前 1 天',3:'提前 3 天',7:'提前 7 天',14:'提前 14 天',30:'提前 30 天'},p.expiryDays,'密钥到期提醒'),'只提醒有效且设置了到期日期的密钥。')}
    ${toggle('review','有待核对请求时提醒',p.review,'帮助你及时发现上游缺失用量或结算未完成的请求。')}
    ${formActions()}
  </form>`;
}
function security(data){
  const current=data.devices.find(d=>d.current);
  return h`<div class="personal-form">
    <div class="profile-heading"><h2>登录安全</h2><p>管理登录凭据与已登录设备，应用访问密钥单独管理。</p></div>
    ${store.me.demo?note('演示账号不支持修改密码和绑定验证器。请勿在演示中使用真实凭据。','warn'):''}
    <div class="security-row"><span class="mini-ico blue">${icon('lock')}</span><div><h3>登录密码</h3><small>更改密码会退出其他设备。</small></div>
      ${store.me.demo?pill('演示模式'):button('password','修改密码','','small')}</div>
    <div class="security-row"><span class="mini-ico green">${icon('shield')}</span><div><h3>两步验证 ${data.enabled?pill('已启用','good',true):pill('未启用')}</h3>
      <small>${data.enabled?'可用恢复码还剩 '+data.remaining+' 组。':'在密码之外，使用验证器生成的动态码。'}</small></div>
      ${store.me.demo?'':data.enabled?button('security','管理验证','','small'):button('mfa-action','绑定验证器','','small','enroll')}</div>
    <div class="security-row"><span class="mini-ico plum">${icon('monitor')}</span><div><h3>登录设备 · ${data.devices.length}</h3><small>当前会话 ${current?.device||'本设备'} · ${time(store.me.expires,'long')} 到期</small></div>
      ${data.devices.length>1?button('end-device','退出其他设备','','small','others'):''}</div>
    ${data.devices.filter(d=>!d.current).map(d=>h`<div class="member-line device-mini"><span>${d.device}<small>${time(d.started,'long')} 登录</small></span>${button('end-device','退出','logout','small',d.id)}</div>`)}
    <small>设备名称依据浏览器声明推测。同一设备的多个登录会话会分开列出。</small>
    <hr><div>${button('logout',store.me.demo?'退出演示':'退出登录','logout','red')}</div>
  </div>`;
}
function personCard(){
  const u=store.me.user,p=profile();
  return h`<div class="portrait-top">
    <span class="avatar profile-avatar av-${p.avatar}">${[...display()][0].toUpperCase()}</span>
    <h2>${display()}</h2><span>@${u.name}</span>${pill(role[u.role],'blue')}
  </div>
  <dl class="account-details">
    ${def('账号 ID',h`<button type="button" class="copy-account" data-action="copy" data-value="${u.id}" title="${u.id}" aria-label="复制账号 ID">${u.id.slice(0,8)}… ${icon('copy',14)}</button>`)}
    ${def('加入时间',time(u.created,'date'))}${def('账单时区',store.me.zone)}
    ${def('项目',u.project?byId(store.data.projects,u.project)?.name:store.data.projects.length+' 个可见项目')}
  </dl>`;
}
let tab='identity',focusTab=false;
async function center(signal){
  const sec=await api('security',null,signal);
  const p=profile();
  const rows={identity:identity(p),general:general(p),notify:notifications(p),security:security(sec)};
  return h`<div class="profile-page">
    ${heading('个人中心','',h`${button('go','工作台','house','ghost','desk')}${button('logout',store.me.demo?'退出演示':'退出登录','logout')}`)}
    <div class="profile-columns">
      <div class="profile-aside">
        <section class="panel identity-card">${personCard()}</section>
        <section class="panel account-counts">
          <a href="#keys"><span>${icon('key',16)}有效密钥</span><b>${activeKeyCount(store.data.projects)} ${icon('right',14)}</b></a>
          <a href="#desk"><span>${icon('star',16)}收藏模型</span><b>${p.favorites.length} ${icon('right',14)}</b></a>
          <a href="#wallet"><span>${icon('money',16)}钱包</span>${icon('right',14)}</a>
        </section>
        ${store.data.rewards.visible?h`<section class="panel personal-rewards"><a href="#rewards">${icon('gift',17)} 个人奖励 <b>${usd(store.data.rewards.balance,true)}</b> ${icon('right',14)}</a>
          ${store.data.rewards.daily?button('reward-check',store.data.rewards.signed?'今日已签到':'签到 +'+usd(store.data.rewards.daily,true),store.data.rewards.signed?'check':'calendar','small','',store.data.rewards.signed):''}
        </section>`:''}
      </div>
      <section class="panel personal-settings">
        <div class="personal-tabs" role="tablist" aria-label="个人设置">
          ${Object.entries(sections).map(([id,name])=>h`<button id="tab-${id}" type="button" role="tab" aria-selected="${String(tab===id)}" aria-controls="pane-${id}" tabindex="${tab===id?0:-1}" data-action="profile-tab" data-value="${id}">${name}</button>`)}
        </div>
        ${Object.entries(rows).map(([id,body])=>h`<div id="pane-${id}" role="tabpanel" aria-labelledby="tab-${id}" ${tab===id?'':'hidden'}>${body}</div>`)}
      </section>
    </div></div>`;
}
function selectTab(value){
  tab=value;
  for(const btn of $$('.personal-tabs button')){
    const on=btn.dataset.value===value;
    btn.setAttribute('aria-selected',String(on));
    btn.tabIndex=on?0:-1;
    $('#'+btn.getAttribute('aria-controls')).hidden=!on;
    if(on)btn.focus({preventScroll:true});
  }
}
function countLinks(){
  const total=$('.chosen-total');
  if(!total)return;
  const n=$$('[name=shortcut]:checked').length;
  total.textContent=n+' / 6';
  total.classList.toggle('invalid',n<1||n>6);
}
// Keep only changed profile controls in memory while moving between views.
// A login boundary drops all drafts. Reloaded server values win conflicts.
const drafts=new Map();
function controls(f){
  return $$('input,select',f).map(el=>{
    const check=['checkbox','radio'].includes(el.type);
    const base=el.tagName==='SELECT'?[...el.options].find(o=>o.defaultSelected)?.value??el.options[0]?.value:
      check?el.defaultChecked:el.defaultValue;
    return {el,key:check?el.name+':'+el.value:el.name,base,value:check?el.checked:el.value};
  });
}
function restoreDraft(f){
  const draft=drafts.get(f.dataset.form);
  if(!draft||draft.user!==store.me.user.id)return;
  const fields=controls(f);
  const conflicts=new Set();
  for(const {key,base,el} of fields){
    const saved=draft.edits.get(key);
    if(saved&&saved.base!==base)conflicts.add(el.name);
  }
  for(const {key,el} of fields){
    const saved=draft.edits.get(key);
    if(!saved||conflicts.has(el.name))continue;
    if(typeof saved.value==='boolean')el.checked=saved.value;
    else if(el.tagName!=='SELECT'||[...el.options].some(o=>o.value===saved.value))el.value=saved.value;
  }
  describe(f);
  if(conflicts.size)toast('其他页面已更新部分设置，冲突项采用已保存的值。');
}
function describe(f,done=''){
  const edits=new Map(controls(f).filter(c=>c.value!==c.base).map(({key,base,value})=>[key,{base,value}]));
  const changed=edits.size>0;
  if(changed)drafts.set(f.dataset.form,{user:store.me.user.id,edits});
  else drafts.delete(f.dataset.form);
  $('.save-message',f).textContent=changed?'有未保存的更改':done;
  const panel=f.closest('[role=tabpanel]');
  $('#'+panel.getAttribute('aria-labelledby')).classList.toggle('unsaved',changed);
}
function setThemeInput(){
  for(const el of $$('.look-picker input'))el.defaultChecked=el.checked=el.value===store.themeChoice;
  const form=$('[data-form=general]');
  if(form)describe(form);
}
export function mounted(route) {
  if(route!=='profile')return;
  if(focusTab){focusTab=false;$('#tab-'+tab)?.focus({preventScroll:true});}
  $('.personal-tabs').onkeydown=e=>{
    const all=Object.keys(sections),idx=all.indexOf(tab);
    const target={ArrowLeft:(idx+all.length-1)%all.length,ArrowRight:(idx+1)%all.length,Home:0,End:all.length-1}[e.key];
    if(Number.isInteger(target)){e.preventDefault();selectTab(all[target]);}
  };
  for(const f of $$('form.personal-form')){
    restoreDraft(f);
    f.oninput=()=>describe(f);
    f.onreset=()=>{
      drafts.delete(f.dataset.form);
      // Native reset applies default values after dispatching the event.
      setTimeout(()=>{if(f.isConnected){countLinks();describe(f);$('.form-error',f).hidden=true;}},0);
    };
  }
  countLinks();
  document.addEventListener('theme-changed',setThemeInput);
}
async function save(f,patch){
  const job=await store.savePrefs(patch);
  if(!f.isConnected)return;
  // The user can keep editing during a slow save. Only the version
  // acknowledged by the server becomes the new Reset destination.
  if(f.elements.displayName&&f.elements.displayName.value===patch.displayName)f.elements.displayName.value=job.displayName;
  for(const el of f.querySelectorAll('input,select')){
    const value=job[el.name];
    if(el.tagName==='SELECT'){
      const current=el.value;
      for(const opt of el.options)opt.defaultSelected=opt.value===String(value);
      el.value=current;
    } else if(el.type==='radio')el.defaultChecked=el.value===value;
    else if(el.type==='checkbox')el.defaultChecked=el.name==='shortcut'?job.shortcuts.includes(el.value):el.name==='navItem'?!job.hiddenNav.includes(el.value):value;
    else {if(el.value===String(patch[el.name]))el.value=value;el.defaultValue=value;}
  }
  show($('.identity-card'),personCard());
  describe(f,'已保存');
  toast('个人设置已更新');
}
export const views={desk,profile:center};
export const actions={
  'nav-restore':()=>{
    const form=$('form[data-form=general]');
    for(const el of $$('[name=navItem]',form))el.checked=true;
    describe(form);
  },
  inbox,'favorite-model':toggleFavorite,'profile-tab':selectTab,
  'profile-open':id=>{tab=id;close();if(store.route==='profile')selectTab(id);else {focusTab=true;store.go('profile');}},
  'show-wallet':id=>{store.walletProject=id;store.walletBefore=null;store.go('wallet');},
  'keys-for':id=>{store.keyProject=id;store.query='';store.go('keys');},
  'desk-logs':()=>store.logs({range:'all'})
};
export const forms={
  identity:(f,d)=>save(f,{displayName:d.displayName,avatar:d.avatar,start:d.start,range:d.range,...(d.project!==undefined?{project:d.project}:{})}),
  general:(f,d)=>{
    const shortcuts=new FormData(f).getAll('shortcut');
    if(!shortcuts.length||shortcuts.length>6)throw new Error('请选择 1 至 6 项常用入口。');
    const hiddenNav=$$('[name=navItem]:not(:checked)',f).map(el=>el.value);
    return save(f,{hiddenNav,shortcuts,theme:d.theme,motion:checkOf(f,'motion'),compact:checkOf(f,'compact')});
  },
  reminders:(f,d)=>save(f,{budgetAlert:+d.budgetAlert,balanceAlert:d.balanceAlert.trim()||'0',planDays:+d.planDays,expiryDays:+d.expiryDays,review:checkOf(f,'review')})
};
export function change(el){if(el.name==='shortcut')countLinks();}
export function leave(route){
  if(route==='profile'){
    tab='identity';focusTab=false;
    document.removeEventListener('theme-changed',setThemeInput);
  }
}
export function clear(){drafts.clear();leave('profile');}
