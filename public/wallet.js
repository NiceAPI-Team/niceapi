import { $, h, store, show, api, isAdmin, canEdit, role, button, square, heading, section, empty, table, select, field, input, numeric, amount, form, foot, dialog, note, pill, def, params, optionMap, byId, time, num, usd, copy, confirmAction, budgetText, toast, submit } from './ui.js';
import {subscriptionCard} from './subscriptions.js';
const names={credit:'管理员发放',debit:'管理员扣回',voucher:'兑换入账',usage:'调用扣费',refund:'用量退款'};
function current() {
  return byId(store.data.projects,store.walletProject)||store.data.projects.find(p=>p.prepaid)||store.data.projects[0];
}
async function wallet(signal) {
  const d=store.data,p=current();store.walletProject=p.id;
  const result=await api('movements?'+params({project:p.id,before:store.walletBefore}),null,signal);
  const w=result.wallet;
  const active=!!p.prepaid;
  const cards=h`<div class="cards"><div class="panel project-card">
      <h3>${p.name}</h3><div><small>本月用量与项目上限</small>${budgetText(p)}</div>
      ${button('project-logs','查看项目用量','receipt','small',p.id)}</div>
    <div class="panel project-card"><div class="split"><h3>预付余额</h3>${pill(active?'生效中':'未启用',active?'good':'neutral')}</div>
      ${w?h`<dl>${def('余额',usd(w.balance,true))}${def('其中已预留',usd(w.held,true))}${def('可用额度',usd(w.available,true))}</dl>`:h`<p>未启用预付。仍受项目套餐、权限和各级预算约束。</p>`}
      <div class="actions">${isAdmin()&&active?button('adjust','调整余额','sliders','small'):''}${isAdmin()?button('edit-project','配置项目','edit','small',p.id):''}</div></div>
    <div class="panel project-card"><h3>使用规则</h3>
      <dl>${def('模型范围',p.models.length?p.models.length+' 个指定模型':'全部可用模型')}${def('每分钟请求数',p.rpm||'不限')}${def('最大并发',p.parallel||'不限')}${def('服务到期',p.expires?time(p.expires,'long'):'长期有效')}</dl></div>
    </div>`;
  const rows=result.rows.map(r=>h`<tr><td>${time(r.at,'long')}</td><td>${names[r.kind]||r.kind}</td>
    <td>${pill((r.amount>0?'+':'')+usd(r.amount,true),r.amount>0?'good':'neutral')}</td><td><b>${usd(r.balance,true)}</b></td>
    <td>${r.ref.startsWith('req_')?button('receipt','原始账单','receipt','text',r.ref):r.note||r.ref}</td></tr>`);
  return h`${heading('额度与流水','项目共用一份余额，使用美元记账。这里记录内部额度，不处理真实资金。',h`
    ${d.projects.length>1?select('wallet-project',optionMap(d.projects),p.id,'额度项目'):''}
    ${isAdmin()?button('vouchers','兑换码管理','gift'):''}
    ${canEdit()?button('redeem','兑换额度','plus','primary','',!active):''}`)}
    ${p.subscription?.active||p.subscription?.paused?subscriptionCard(p):''}
    ${cards}
    ${!p.subscription?.active&&!p.subscription?.paused?subscriptionCard(p):''}
    ${!active?note('预付余额关闭时，不会从余额中扣费。已发起的预付请求仍按原规则结算，旧订单退款仍退回原余额。'):''}
    ${section('余额流水',rows.length?h`${table(['时间','类型','变动','变动后余额','依据'],rows,'movement-table')}
      <div class="pager"><small>按入账顺序显示</small><div class="actions">${button('wallet-page','最新流水','','small','',!store.walletBefore)}${button('wallet-page','更早记录','','small',result.rows.at(-1)?.id,!result.more)}</div></div>`:empty('money','暂无余额变动','启用预付后，发放、兑换、消费和退回都会出现在这里。'))}`;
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
  'wallet-page':v=>{store.walletBefore=v;return store.render(false);}
};
export const forms={
  redeem:async(_,d)=>{await api('redeem',{...d,project:current().id});await store.saved('兑换成功');},
  adjust:async(_,d)=>{const p=current();await api('adjust',{...d,project:p.id,version:p.wallet.version});await store.saved('余额已更新');},
  'issue-code':async(_,d)=>{const r=await api('vouchers',{...d,count:+d.count,days:+d.days});reveal('兑换码已生成',r.codes.map(c=>c.token),r.expires);},
  invite:async(_,d)=>{const r=await api('invitations',{...d,hours:+d.hours});reveal('邀请链接已生成',[location.origin+'/#join/'+r.token],r.expires);}
};
export function change(el) {
  if(el.name==='wallet-project'){store.walletProject=el.value;store.walletBefore=null;return store.render(false);}
}
export function clear(){store.walletProject=null;store.walletBefore=null;}
