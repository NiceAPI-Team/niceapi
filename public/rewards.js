import {$,h,store,api,icon,button,square,heading,section,pill,params,usd,time,byId,decimal,amount,field,select,
  optionMap,form,foot,note,dialog,def,close,confirmAction,copy,empty,isAdmin,checkOf,toggle,numeric,progress} from './ui.js';

let month,before,program,records,request,move,queue;
const state=()=>store.data.rewards;
const eligible=()=>store.data.projects.filter(p=>p.prepaid&&p.enabled&&(!p.expires||p.expires>store.data.clock));
const types={daily:'每日签到',invite:'邀请奖励',welcome:'注册奖励',transfer:'转入项目'};
const months=(key,n)=>{
  const [y,m]=key.split('-').map(Number);
  return new Date(Date.UTC(y,m-1+n,1)).toISOString().slice(0,7);
};
function calendar(r){
  const [year,mm]=r.month.split('-').map(Number);
  const offset=(new Date(Date.UTC(year,mm-1,1)).getUTCDay()+6)%7;
  const last=new Date(Date.UTC(year,mm,0)).getUTCDate();
  const total=r.days.reduce((sum,d)=>sum+d.amount,0);
  const enabled=r.daily&&!r.signed&&r.fundable;
  return h`<section class="panel check-calendar">
    <header><h2>每日签到</h2>${r.daily?pill('每天 +'+usd(r.daily,true),'orange'):pill('已暂停')}</header>
    <div class="month-switch">${square('reward-month','left','上个月',months(r.month,-1))}
    <b>${year} 年 ${mm} 月</b>
    ${r.month<r.today.slice(0,7)?square('reward-month','right','下个月',months(r.month,1)):h`<button class="square" disabled aria-label="下个月">${icon('right')}</button>`}</div>
    <div class="days" aria-label="签到日历">${[...'一二三四五六日'].map(d=>h`<small>${d}</small>`)}
      ${Array.from({length:offset},()=>h`<i aria-hidden="true"></i>`)}
      ${Array.from({length:last},(_,i)=>{
        const day=r.month+'-'+String(i+1).padStart(2,'0');
        const earned=r.days.find(d=>d.day===day);
        const tip=day+(earned?' · 已领取 '+usd(earned.amount,true):day===r.today?' · 今天':day>r.today?'':' · 未签到');
        return h`<span title="${tip}" aria-label="${tip}" class="${earned?'collected ':''}${day===r.today?'present':day>r.today?'later':''}">${i+1}${earned?icon('check',11):''}</span>`;
      })}
    </div>
    <div class="month-gain">已签到 ${r.days.length} 天 <b>+${usd(total,true)}</b></div>
    ${r.daily?button('reward-check',r.signed?'今天已签到':r.fundable?'签到领取 '+usd(r.daily,true):'本月奖励池余额不足',r.signed?'check':'calendar','primary large full','',!enabled):''}
    <small>按 ${store.me.zone} 每天零点更新，奖励先进入个人账户。</small>
  </section>`;
}
function gift(){
  return h`<svg class="parcel" viewBox="0 0 210 165" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="box-face" x1=".2" y1="0" x2=".8" y2="1"><stop stop-color="#ffb15d"/><stop offset="1" stop-color="#ff7947"/></linearGradient>
      <linearGradient id="box-lid" x1=".2" y1="0" x2=".8" y2="1"><stop stop-color="#ffe2a4"/><stop offset="1" stop-color="#ff9e60"/></linearGradient>
    </defs>
    <ellipse cx="112" cy="141" rx="76" ry="13" fill="#922900" opacity=".09"/>
    <g class="package">
    <path d="M48 71L110 95V153L48 128Z" fill="url(#box-face)"/><path d="M110 95L171 68V125L110 153Z" fill="#ef572e"/>
    <path d="M75 76L88 81V144L75 139Z M133 77L146 71V137L133 143Z" fill="#fff1d2"/>
    <g class="gift-top">
      <path d="M41 53L109 26L178 51L110 82Z" fill="url(#box-lid)"/>
      <path d="M41 53L110 82V102L41 74Z" fill="#ff9348"/><path d="M110 82L178 51V72L110 102Z" fill="#e45c30"/>
      <path d="M69 42L83 36L150 63V85L136 91V69Z" fill="#fff4d8"/>
      <path d="M70 65L138 37L152 42L84 71V92L70 86Z" fill="#fff9e8"/>
      <path d="M109 53C35 51 61 2 91 25Q103 34 109 53ZM110 53C127 -11 170 7 148 34Q140 45 110 53Z" stroke="#fff8dd" stroke-width="9" stroke-linejoin="round"/>
      <circle cx="110" cy="51" r="10" fill="#fff2ca"/>
    </g></g>
    <path d="M26 22q0 11 11 11-11 0-11 11 0-11-11-11 11 0 11-11 M184 100q0 12 12 12-12 0-12 12 0-12-12-12 12 0 12-12Z" fill="#ff9e41"/>
    <path d="m27 98-6 8M178 22l6-7" stroke="#485af6" stroke-width="6" stroke-linecap="round"/>
  </svg>`;
}
function available(r) {
  return h`<section class="panel reward-summary">
    <div><h2>可转入项目的奖励</h2>
      <strong>${usd(r.balance,true)}</strong>
      <div class="reward-totals"><span>累计获得 <b>${usd(r.earned,true)}</b></span><span>已转入 <b>${usd(r.earned-r.balance,true)}</b></span></div>
      <div class="actions">${button('reward-transfer','转入钱包','money','primary','',!r.balance||!eligible().length||!r.canTransfer)}
        ${button('go','查看钱包','forward','ghost','wallet')}</div>
      <small>${!eligible().length?'需要一个已启用预付余额的项目。':'转入后项目成员可共用。奖励仅限站内使用，不可提现。'}</small>
    </div>${gift()}
  </section>`;
}
function invite(r) {
  const applied=r.stats.total;
  if(!r.referrals&&!applied)return '';
  const labels={approved:'已通过',pending:'待审核',declined:'未通过'};
  return h`<section class="panel friend-card">
    <header><h2>邀请好友</h2>${r.referrals?pill('剩余 '+r.left+' 个名额','blue'):pill('已暂停')}</header>
    ${r.referrals?h`<p>通过审核后，你获得 <b>${usd(r.bonus,true)}</b>，好友获得 <b>${usd(r.gift,true)}</b>。好友拥有独立项目，无法访问你的数据。</p>`:''}
    <div class="friend-count">${[['申请人数',applied],['审核中',r.stats.pending],['已通过',r.stats.approved]].map(([name,num])=>h`<div><small>${name}</small><b>${num}</b></div>`)}</div>
    <div class="actions">${r.referrals?h`${button('reward-link',r.hasLink?'查看邀请链接':'生成邀请链接','users','primary','show',!r.left)}
      ${r.hasLink?button('reward-link-stop','停用链接','','ghost'):''}`:''}
      ${applied?button('reward-history','邀请记录','clock','ghost'):''}</div>
    ${applied?h`<small>最近一份申请 · ${time(r.history[0].created)} · ${labels[r.history[0].status]}</small>`:''}
  </section>`;
}
function journal(r){
  return section('奖励明细',r.rows.length?h`<div class="rewards-ledger">
    ${r.rows.map(row=>h`<div class="reward-item"><span class="mini-ico ${row.amount>0?'orange':'blue'}">${icon(row.kind==='daily'?'calendar':row.amount>0?'gift':'money',17)}</span>
      <div><b>${types[row.kind]} ${row.project?byId(store.data.projects,row.project)?.name:''}</b>
      <small>${time(row.at,'long')} ${row.ref?h`· <code>${row.ref}</code>`:''}</small></div>
      <div><b class="${row.amount>0?'positive':''}">${row.amount>0?'+':''}${usd(row.amount,true)}</b><small>剩余 ${usd(row.balance,true)}</small></div></div>`)}
      ${r.more||before?h`<div class="actions">${button('reward-page','最新','','small','',!before)}${button('reward-page','更早','','small',r.rows.at(-1)?.id,!r.more)}</div>`:''}
    </div>`:empty('gift','暂无奖励记录','签到和邀请获得的奖励、转入项目的额度都会记录在这里。'));
}
async function page(signal){
  const r=await api('rewards?'+params({month,before}),null,signal);
  signal.throwIfAborted();
  records=r;
  const campaign=r.daily||r.referrals;
  return h`<div class="rewards-page">${heading('邀请与奖励','',isAdmin()?h`${button('reward-reviews','审核邀请'+(r.pending?' · '+r.pending:''),'users')}
    ${button('reward-edit','活动设置','sliders')}`:'')}
    ${r.signup==='pending'?note('新项目等待审核，通过后会发放注册奖励。','blue','clock'):r.signup==='declined'?note('当前申请未通过，请联系站点管理员。','warn'):''}
    ${!campaign&&isAdmin()?note('活动已暂停。在活动设置中配置签到或邀请奖励，已发放的额度仍可转入钱包。'):''}
    <div class="rewards-layout">
    <div class="rewards-main">${available(r)}${invite(r)}</div>
    ${r.daily||r.days.length?calendar(r):''}
    </div>
    ${journal(r)}
  </div>`;
}
async function checkIn(){
  const current=store.route==='rewards'?records:state();
  const user=store.me.user.id;
  const result=await api('rewards/daily',{day:current.today,expected:current.daily});
  if(store.me?.user?.id!==user)return;
  month=before=null;
  await store.saved('签到成功，个人奖励 +'+usd(result.amount,true));
}
function startMove(){
  const targets=eligible();
  if(!targets.length)throw new Error('没有可划入的预付项目。');
  dialog('转入项目钱包',form('reward-transfer',h`
    ${field('接收项目',select('project',optionMap(targets),store.walletProject||store.project||targets[0].id))}
    ${field('转入额度 · USD',amount('amount',decimal(records.balance),'输入金额',true),'个人奖励可用 '+usd(records.balance,true))}
    ${note('转入后将成为项目共用额度，无法转回个人账户。','warn','alert')}
  `,foot('核对划转')),'compact');
}
function previewMove(_,d){
  const target=byId(eligible(),d.project);
  if(!target||!/^(0|[1-9]\d{0,6})(\.\d{1,9})?$/.test(d.amount))throw new Error('请输入有效的转入金额，最多 9 位小数。');
  const [whole,tail='']=d.amount.split('.');
  const n=Number(whole)*1e9+Number(tail.padEnd(9,'0'));
  if(n<=0||n>records.balance)throw new Error('转入金额应大于零且不超过个人可用奖励。');
  move={project:target.id,amount:d.amount,version:records.version};
  dialog('确认划转',form('reward-confirm',h`<dl>${def('接收项目',target.name)}${def('本次转入',usd(n,true))}
    ${def('转后个人奖励',usd(records.balance-n,true))}</dl>
    ${note('确认后额度将由该项目共用。','warn','alert')}`,foot('确认转入',button('reward-transfer','返回'))),'compact');
}
async function commit(f){
  const result=await api('rewards/transfer',move);
  if(!f.isConnected)return;
  store.walletProject=move.project;store.walletBefore=before=null;
  await store.saved('已转入项目，当前可用 '+usd(result.available,true));
}
async function live(path,data){
  const job=Symbol(),route=store.route,rev=store.dialogRevision;request=job;
  const reply=await api(path,data);
  return request===job&&route===store.route&&rev===store.dialogRevision&&store.me?.user?reply:null;
}
async function link(action){
  const res=await live('referrals/link',{action});
  if(!res)return;
  if(action==='disable')return store.saved('邀请链接已停用');
  if(!records.hasLink){records.hasLink=true;const el=$('[data-action=reward-link]');if(el?.lastChild)el.lastChild.textContent='查看邀请链接';}
  const url=location.origin+'/#ref/'+res.token;
  dialog('好友邀请链接',h`<div class="dialog-body">
    <p>可重复分享，剩余 ${records.left} 个名额。新账号申请需要管理员审核。</p>
    <div class="secret"><code id="friend-link">${url}</code>${square('copy','copy','复制邀请链接',url)}</div>
    <div class="invite-code">
      ${button('reward-code','显示邀请二维码','grid','small')}
      <canvas id="invite-code" role="img" aria-label="好友邀请二维码" hidden></canvas>
    </div>
    ${note('仅用于推荐新账号。要让同事访问现有项目，请通过项目与成员邀请。')}
    ${store.me.demo||['127.0.0.1','localhost','[::1]'].includes(location.hostname)?note('这是本机地址，其他设备扫码无法访问。请在同一台电脑上用另一个浏览器会话试用。','warn'):''}
    </div><footer>${button('reward-link-stop','停用链接','','red')}${button('reward-rotate','换一条链接','refresh')}${button('close','完成','','primary')}</footer>`);
}
async function showCode(_,button){
  const canvas=$('#invite-code'),url=$('#friend-link').textContent;
  if(!canvas.hidden){
    canvas.hidden=true;button.textContent='显示邀请二维码';return;
  }
  const {drawCode}=await import('./draw-code.js');
  if(!canvas.isConnected)return;
  drawCode(canvas,url);
  canvas.hidden=false;button.textContent='收起邀请二维码';
  canvas.scrollIntoView({block:'nearest'});
}
function history(){
  dialog('邀请记录',h`<div class="dialog-body">
    ${records.history.map(r=>h`<div class="split"><span>${time(r.created,'long')}</span>${r.status==='approved'?pill('通过 · +'+usd(r.bonus,true),'good'):r.status==='declined'?pill('未通过'):pill('审核中','orange')}</div>`)}
    <small>仅列出最近 15 份申请。为保护隐私，不显示好友账号。</small></div><footer>${button('close','关闭')}</footer>`,'compact');
}
async function edit(){
  const p=await live('reward-program');
  if(!p)return;
  program=p;
  const available=store.data.models.filter(m=>m.enabled);
  dialog('活动设置',form('reward-settings',h`
    <div class="split"><b>本月已发放</b><span>${usd(p.used,true)} / ${usd(p.cap,true)}</span></div>${progress(p.used,p.cap)}
    ${field('全站每月奖励上限 · USD',amount('cap',decimal(p.cap),'例如 100'),'签到及双方邀请奖励共用。余额不足时整笔暂停发放。')}
    ${field('每人每天签到奖励 · USD',amount('daily',decimal(p.daily),'0 表示关闭'),'按站点账单时区每人每天仅可领取一次。')}
    <hr>
    ${toggle('referrals','开启好友推荐',p.referrals,'关闭会作废当前全部推荐链接。项目成员邀请不受影响。')}
    <div id="ref-options" class="form-stack" ${p.referrals?'':'hidden'}>
      <div class="cols">${field('邀请人奖励 · USD',amount('bonus',decimal(p.bonus)))}
        ${field('新用户奖励 · USD',amount('gift',decimal(p.gift)))}</div>
      <div class="cols">${field('每人邀请上限',numeric('limit',p.limit,1,500))}${field('站点总名额',numeric('capacity',p.capacity,1,10000))}</div>
      <small>共收到 ${p.registered} 份申请。未通过或待审核也占用名额。新金额只影响之后的申请。</small>
      ${field('新项目每月预算 · USD',amount('monthly',decimal(p.monthly)),'独立预付余额，每分钟最多 30 个请求，并发上限 2。')}
      <h3>新项目允许使用的模型</h3>
      ${available.length?h`<div class="showcase-list">${available.map(m=>h`<label><input type="checkbox" name="rewardModel" value="${m.name}" ${p.models.includes(m.name)?'checked':''}><span>${m.name}</span></label>`)}</div>`:note('请先启用至少一个模型。','warn')}
      ${toggle('confirmed','确认任何持有链接的人均可申请新账号',false,'管理员通过后才会启用独立项目并发放奖励。')}
    </div>`,foot('保存活动设置')),'drawer');
}
async function save(f,d){
  const config={version:program.version,daily:d.daily||'0',cap:d.cap||'0',referrals:checkOf(f,'referrals'),confirmed:checkOf(f,'confirmed'),
    bonus:d.bonus||'0',gift:d.gift||'0',monthly:d.monthly||'0',limit:+d.limit,capacity:+d.capacity,models:new FormData(f).getAll('rewardModel')};
  await api('reward-program',config);
  if(f.isConnected)await store.saved('活动设置已更新');
}
async function reviews(){
  const rows=await live('referrals');
  if(!rows)return;
  queue=rows;
  dialog('审核好友邀请',h`<div class="dialog-body">${rows.length?rows.map(r=>h`<div class="revision">
    <div class="split"><h3>${r.entrant}</h3><small>${time(r.created,'long')}</small></div>
    <p>由 ${r.inviter} 推荐。通过后双方分别获得 ${usd(r.bonus,true)} 和 ${usd(r.gift,true)}。</p>
    <small>${r.project} · 每月 ${usd(r.budget,true)} · ${r.models.join('、')}</small>
    <div class="actions">${button('reward-no','拒绝','','red small',r.id)}${button('reward-yes','核对并通过','check','primary small',r.id)}</div>
    </div>`):empty('users','没有待审核的邀请','有新用户申请时，提醒会出现在工作台。')}</div><footer>${button('close','完成')}</footer>`,'drawer','仅管理员可见，按申请时间显示前 100 条');
}
function decide(id,approve){
  const r=byId(queue,id);
  confirmAction(approve?'启用新项目':'拒绝申请',approve?'为 '+r.entrant+' 开通独立项目并向双方发放 '+usd(r.gift+r.bonus,true)+'，确认继续？':
    '拒绝 '+r.entrant+' 的申请。项目保持停用，双方均不会收到奖励。',approve?'确认通过':'拒绝',async()=>{
    const reply=await live('referrals/decide',{id,status:approve?'approved':'declined'});
    if(reply)await store.saved(approve?'已开通并发放奖励':'已拒绝申请',reviews);
  },!approve);
}
export const views={rewards:page};
export const actions={
  'reward-month':v=>{month=v;return store.render(false);},'reward-page':v=>{before=v;return store.render(false);},
  'reward-code':showCode,
  'reward-edit':edit,'reward-check':checkIn,'reward-link':link,'reward-transfer':startMove,'reward-reviews':reviews,'reward-history':history,
  'reward-link-stop':()=>confirmAction('停用邀请链接','已有的分享将无法继续注册，不影响已提交的申请。','确认停用',()=>link('disable'),true),
  'reward-rotate':()=>confirmAction('更换邀请链接','生成后旧的链接将立即失效。','更换',()=>link('rotate')),
  'reward-no':id=>decide(id,false),'reward-yes':id=>decide(id,true)
};
export const forms={'reward-transfer':previewMove,'reward-confirm':commit,'reward-settings':save};
export function change(el){if(el.name==='referrals')$('#ref-options').hidden=!el.checked;}
export function leave(route){request=null;if(route==='rewards')month=before=records=null;}
export function clear(){leave('rewards');program=move=queue=null;}
