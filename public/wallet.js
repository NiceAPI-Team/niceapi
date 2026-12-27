import { $, h, store, api, isAdmin, canEdit, role, button, square, heading, section, empty, table, select, field, input, numeric, amount, form, foot, dialog, note, pill, def, params, optionMap, byId, time, num, usd, copy, confirmAction, icon, progress, localPreference, saveFile, close } from './ui.js';
import {subscriptionCard} from './subscriptions.js';
import {offers,priorities} from './storefront.js';
const names={credit:'管理员发放',debit:'管理员扣回',voucher:'兑换入账',usage:'调用扣费',refund:'用量退款',reward:'奖励划入',deposit:'充值入账',purchase:'购买套餐'};
let range='all',kind='',hidden=localPreference('mask-wallet')==='yes';
let custom;
const presets={all:'全部时间',today:'今天','7d':'近 7 天',month:'本月',previous:'上月','30d':'近 30 天',custom:'自选日期'};
const query=()=>({project:current().id,kind,range,...(range==='custom'?custom:{})});
const visible=(n,exact=false)=>hidden?'••••••':usd(n,exact);
function current() {
  return byId(store.data.projects,store.walletProject)||store.data.projects.find(p=>p.prepaid)||store.data.projects[0];
}
function credit(p,w,b){
  const personal=store.data.rewards;
  return h`<div class="wallet-top">
    <section class="panel credit-card">
      <svg class="card-art" viewBox="0 0 395 272" preserveAspectRatio="xMaxYMid slice" fill="none" aria-hidden="true">
        ${Array.from({length:17},(_,i)=>h`<path d="M12 ${295-i*3} C168 ${315-i*3} ${128+5*i} ${110-i*4} ${258+i*5} ${124-i*5} S402 ${77-i*5} 412 ${-48-i*6}" stroke="white" stroke-opacity="${i===5?.89:.24-i*.01}" stroke-width="${i===5?1.5:.9}"/>`)}
        <circle cx="283" cy="99" r="16" stroke="#ffffff66"/><circle cx="283" cy="99" r="8" fill="#ff9c61"/>
      </svg>
      <div class="wallet-label">${icon('money',18)} 项目可用余额 · USD
        ${square('wallet-mask',hidden?'eyeOff':'eye',hidden?'显示钱包余额':'隐藏钱包余额')}</div>
      <strong>${w?visible(w.available):'未启用预付'}</strong>
      <div class="wallet-meta">${w?h`<span>总余额 <b>${visible(w.balance,true)}</b></span><span>已预留 <b>${visible(w.held,true)}</b></span>`:
        h`<span>适用项目和密钥预算，开通预付后可按余额扣费。</span>`}</div>
      <div class="actions">
        ${b.checkout?button('deposit-start','在线充值','plus','solid','stripe'):''}
        ${b.requests?button('deposit-start','申请充值',b.checkout?'receipt':'plus',b.checkout?'glass':'solid','manual'):''}
        ${canEdit()&&b.active?button('redeem','兑换码','gift',b.requests||b.checkout?'glass':'solid'):''}
        ${!p.prepaid&&isAdmin()?button('edit-project','配置预付','sliders','solid',p.id):''}
        ${personal.visible?button('go','个人奖励'+(personal.balance&&!hidden?' '+visible(personal.balance,true):''),'spark','glass','rewards'):''}
      </div>
      <small>${w?'余额由项目成员共用，预留部分在请求结算后更新。':p.name}</small>
    </section>
    <section class="panel cash-summary">
      <header><h2>本月钱包收支</h2>${button('project-logs','项目用量','diagonal','ghost',p.id)}</header>
      <dl>
        ${def('入账',visible(b.tally.incoming,true))}
        ${def('调用净支出',visible(b.tally.net,true))}
        ${def('购买套餐',visible(b.tally.purchases,true))}
        ${b.tally.deductions?def('管理员扣回',visible(b.tally.deductions,true)):''}
      </dl>
      <div class="wallet-limit"><span>月预算</span><b>${visible(p.spent+p.held)} / ${p.budget==null?'不限':visible(p.budget)}</b></div>
      ${p.budget!=null?progress(p.spent+p.held,p.budget):''}
      <small>预算按项目全部调用和预留计算，含套餐抵扣。</small>
    </section></div>`;
}
function movements(result){
  const rows=result.rows.map(r=>h`<tr><td>${time(r.at,'long')}</td><td>${names[r.kind]||r.kind}</td>
    <td>${pill((r.amount>0&&!hidden?'+':'')+visible(r.amount,true),r.amount>0?'good':'neutral')}</td><td><b>${visible(r.balance,true)}</b></td>
    <td>${r.ref.startsWith('req_')?button('receipt','原始账单','receipt','text',r.ref):h`<span class="movement-ref">${r.note||r.ref} ${square('copy','copy','复制流水依据',r.ref)}</span>`}</td></tr>`);
  const tools=h`<div class="actions">${select('movement-kind',{'':'全部类型',...names},kind,'流水类型','small-select')}
    ${select('movement-range',presets,range,'流水时间','small-select')}
    ${button('wallet-export','导出 CSV','download','small','',hidden||!result.rows.length)}</div>`;
  const detail=range==='custom'?h`<div class="statement-range">${button('wallet-period',custom.from+' 至 '+custom.to,'calendar','small')}
    ${button('wallet-clear','清除筛选','','ghost small')}</div>`:'';
  return section('余额流水',rows.length?h`${detail}${table(['时间','类型','变动','变动后余额','依据'],rows,'movement-table')}
    <div class="pager"><small>${hidden?'显示金额后可导出流水':'按入账顺序显示，导出包含当前筛选的全部记录'}</small><div class="actions">${button('wallet-page','最新流水','','small','',!store.walletBefore)}${button('wallet-page','更早记录','','small',result.rows.at(-1)?.id,!result.more)}</div></div>`:
    h`${detail}${empty('money','暂无匹配的流水',kind||range!=='all'?'换一个日期范围或流水类型。':'兑换、奖励划入、消费和退款会显示在这里。',
      !detail&&(kind||range!=='all')?button('wallet-clear','清除筛选','refresh','small'):'')}`,tools,'wallet-history');
}
function chooseDates(){
  const date=store.data.date;
  dialog('选择流水日期',form('wallet-period',h`
    ${field('开始日期',input('from',custom?.from||date.slice(0,7)+'-01','','date',true,h`max="${date}"`))}
    ${field('结束日期',input('to',custom?.to||date,'','date',true,h`max="${date}"`),'含首尾两天，最长一年。按账单时区 '+store.me.zone+' 计算。')}
  `,foot('应用筛选')),'compact');
}
async function download(){
  if(hidden)throw new Error('显示金额后再导出流水。');
  const choice=params(query()),user=store.me.user.id;
  const r=await fetch('/api/movements.csv?'+choice,{cache:'no-store',redirect:'error'});
  if(!r.ok)throw new Error((await r.json()).error?.message||'导出失败');
  const file=await r.blob();
  if(user!==store.me?.user?.id||store.route!=='wallet'||hidden||choice!==params(query()))return;
  saveFile('NiceAPI-wallet-'+current().id+'-'+store.data.date+'.csv',file,'text/csv;charset=utf-8');
}
async function wallet(signal) {
  const d=store.data,p=current();store.walletProject=p.id;
  const [result,b]=await Promise.all([
    api('movements?'+params({...query(),before:store.walletBefore}),null,signal),
    api('commerce?'+params({project:p.id}),null,signal)
  ]);
  signal.throwIfAborted();
  store.commerce={...b,project:p.id};
  return h`<div class="wallet-page">
    ${heading('钱包','',h`${d.projects.length>1?select('wallet-project',optionMap(d.projects),p.id,'额度项目'):h`<b>${p.name}</b>`}
      ${button('deposit-list','充值记录'+(b.count?' · '+b.count:''),'clock')}
      ${isAdmin()&&d.depositQueue?button('deposit-queue','待处理 '+d.depositQueue,'check'):''}
      ${isAdmin()&&p.prepaid?button('wallet-config','钱包设置','sliders'):''}`)}
    ${credit(p,result.wallet,b)}
    <section class="wallet-policy"><span>${icon('layers',16)} ${b.active?priorities[b.policy.billing]:p.prepaid?'项目已暂停':'未启用预付'}
      <small>· ${p.models.length?p.models.length+' 个指定模型':'全部可用模型'} · ${p.expires?time(p.expires,'date')+' 到期':'长期有效'}</small></span>
      ${isAdmin()?h`<div class="actions">${p.prepaid?button('adjust','调整余额','sliders','ghost'):''}
        ${button('vouchers','兑换码管理','gift','ghost')}${button('edit-project','配置项目','edit','ghost',p.id)}</div>`:''}
    </section>
    ${!p.prepaid&&result.wallet?note('预付已关闭。历史余额保留，进行中的请求按原规则结算。'):''}
    ${p.prepaid&&b.policy.billing==='plan'&&!p.subscription?.active?note('仅用套餐模式下，需要有生效的套餐才能调用。','warn'):''}
    ${p.prepaid&&b.policy.billing==='wallet'&&p.subscription?.active&&p.subscription.terms.overage!=='wallet'?note('该套餐禁止余额补差，当前仅用余额会暂停调用。请调整扣费顺序。','warn'):''}
    ${subscriptionCard(p)}
    ${offers(b)}
    ${movements(result)}
  </div>`;
}
function adjust() {
  const p=current();
  dialog('调整项目余额',form('adjust',h`${note('当前可用 '+usd(p.wallet.available,true)+'。请核对方向和金额。所有操作会写入审计记录。','warn','alert')}
    ${field('调整方向',select('direction',{credit:'增加余额',debit:'扣回余额'},'credit'))}
    ${field('金额 · USD',amount('amount','','输入金额',true))}
    ${field('调整依据',input('note','','例如 支持工单编号','text',true,h`minlength="2" maxlength="240"`))}
    `,foot('确认调整')),'compact',p.name);
}
function redeem() {
  dialog('兑换额度',form('redeem',h`${field('兑换码',input('token','','nc_…','text',true,h`autocomplete="off" spellcheck="false"`))}
    ${note('兑换成功后，额度将进入整个项目共用的余额。')}`,foot('兑换到本项目')),'compact',current().name);
}
function expired(row) {return row.revoked?'已撤销':row.used||row.claimed?'已使用':row.expires<=Date.now()?'已过期':'待使用';}
async function vouchers() {
  const rows=await api('vouchers');
  const choices=store.data.projects.filter(p=>p.prepaid);
  dialog('兑换码管理',h`<div class="dialog-body">
    ${!choices.length?note('请先在项目设置中启用预付余额。','warn'):''}
    ${rows.length?table(['前缀','金额 · USD','可用项目','失效时间','状态',''],rows.map(r=>h`<tr><td><code>${r.prefix}…</code></td><td>${usd(r.amount,true)}</td>
      <td>${byId(store.data.projects,r.target||r.project)?.name||'任意预付项目'}</td>
      <td>${time(r.expires,'date')}</td><td>${pill(expired(r),expired(r)==='待使用'?'blue':'neutral')}</td>
      <td>${expired(r)==='待使用'?button('voucher-revoke','撤销','','text red',r.id):''}</td></tr>`)):
      empty('gift','还没有生成兑换码','每个兑换码只能入账一次，可以限定使用项目。')}
    </div><footer>${button('close','关闭')}${button('issue-code','生成兑换码','plus','primary','',!choices.length)}</footer>`,'wide','只显示最近 500 条和密钥前缀。');
}
function issueCode() {
  const projects=store.data.projects.filter(p=>p.prepaid);
  dialog('生成兑换码',form('issue-code',h`
    ${field('限定项目',select('project',{'':'任意已启用预付的项目',...optionMap(projects)},current()?.prepaid?current().id:projects[0]?.id))}
    ${field('每张可兑金额 · USD',amount('amount','','例如 5',true))}
    <div class="cols">${field('生成数量',numeric('count',1,1,100))}${field('有效天数',numeric('days',30,1,365))}</div>
    ${note('原文只显示一次，未使用的兑换码可以撤销。请通过安全渠道单独交付。','warn')}
    `,foot('确认生成')),'compact');
}
async function invitations() {
  const rows=await api('invitations');
  const projects=store.data.projects.filter(p=>p.enabled);
  dialog('项目邀请链接',h`<div class="dialog-body">${rows.length?table(['目标项目','角色','失效时间','状态',''],rows.map(r=>h`<tr>
    <td>${byId(store.data.projects,r.project)?.name}</td><td>${role[r.role]}</td><td>${time(r.expires,'long')}</td>
    <td>${pill(expired(r),expired(r)==='待使用'?'blue':'neutral')}</td><td>${expired(r)==='待使用'?button('invite-revoke','撤销','','text red',r.id):''}</td>
    </tr>`)):empty('mail','邀请同事加入项目','对方通过一次性链接自行设置登录密码，无需传递临时密码。')}</div>
    <footer>${button('close','关闭')}${button('invite-create','生成邀请','plus','primary','',!projects.length)}</footer>`,'wide','每条邀请仅能注册一个账号，最多显示最近 200 条。');
}
function invite() {
  dialog('生成项目邀请',form('invite',h`
    ${field('所属项目',select('project',optionMap(store.data.projects.filter(p=>p.enabled))))}
    ${field('权限',select('role',{viewer:'只读成员',member:'项目成员'},'viewer'),'项目成员可以管理该项目下所有密钥。')}
    ${field('有效期 · 小时',numeric('hours',48,1,168))}`,foot('生成链接')),'compact');
}
function reveal(title,values,expires) {
  dialog(title,h`<div class="dialog-body">${note('原文只显示一次，有效至 '+time(expires,'long')+'。','warn','alert')}
    <pre class="code-block" id="issued">${values.join('\n')}</pre></div>
    <footer>${button('close','我已保存')}${button('copy-issued','复制','copy','primary')}</footer>`);
}
function revoke(id,type) {
  const invitationsMode=type==='invitations';
  confirmAction('撤销'+(invitationsMode?'邀请':'兑换码'),'撤销后无法继续使用，请确认。','撤销',async()=>{
    await api(type+'/'+id+'/revoke',{});
    await (invitationsMode?invitations():vouchers());
  },true);
}
export const views={wallet};
export const actions={
  redeem,adjust,vouchers,invitations,'invite-create':invite,'issue-code':issueCode,
  'copy-issued':()=>copy($('#issued').textContent),
  'invite-revoke':v=>revoke(v,'invitations'),'voucher-revoke':v=>revoke(v,'vouchers'),
  'wallet-mask':()=>{hidden=!hidden;localPreference('mask-wallet',hidden?'yes':'no');return store.render(false);},
  'wallet-period':chooseDates,'wallet-export':download,
  'wallet-clear':()=>{kind='';range='all';store.walletBefore=null;return store.render(false);},
  'wallet-page':v=>{store.walletBefore=v;return store.render(false);}
};
export const forms={
  'wallet-period':async(_,{from,to})=>{
    if(!from||!to||from>to||Date.parse(to)-Date.parse(from)>365*86400000)throw new Error('请选择顺序正确且不超过一年的日期。');
    range='custom';custom={from,to};store.walletBefore=null;close();await store.render(false);
  },
  redeem:async(_,d)=>{await api('redeem',{...d,project:current().id});store.walletBefore=null;await store.saved('兑换成功');},
  adjust:async(_,d)=>{const p=current();await api('adjust',{...d,project:p.id,version:p.wallet.version});await store.saved('余额已更新');},
  'issue-code':async(_,d)=>{const r=await api('vouchers',{...d,count:+d.count,days:+d.days});reveal('兑换码已生成',r.codes.map(c=>c.token),r.expires);},
  invite:async(_,d)=>{const r=await api('invitations',{...d,hours:+d.hours});reveal('邀请链接已生成',[location.origin+'/#join/'+r.token],r.expires);}
};
export function change(el) {
  if(el.name==='movement-kind'||el.name==='movement-range'){
    if(el.name==='movement-range'&&el.value==='custom'){el.value=range;return chooseDates();}
    if(el.name==='movement-kind')kind=el.value;else range=el.value;
    store.walletBefore=null;return store.render(false);
  }
  if(el.name==='wallet-project'){store.walletProject=el.value;store.walletBefore=null;return store.render(false);}
}
export function leave(route){if(route==='wallet'){store.commerce=null;store.walletBefore=null;range='all';kind='';custom=null;}}
export function clear(){leave('wallet');store.walletProject=null;}
