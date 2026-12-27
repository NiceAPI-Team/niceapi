import {$,h,store,api,isAdmin,icon,button,square,empty,select,field,input,amount,form,foot,dialog,note,pill,def,params,byId,time,usd,toggle,checkOf,submit,errorMessage} from './ui.js';
import {terms} from './subscriptions.js';

export const priorities={auto:'套餐优先',prefer_wallet:'余额优先',plan:'仅用套餐',wallet:'仅用余额'};
const descriptions={
  auto:'先使用本期套餐，只有套餐允许时才用余额补差。无套餐按项目规则执行。',
  prefer_wallet:'余额足以预留整笔请求且允许补差时，优先扣余额。否则先用套餐。',
  plan:'不动用项目余额。套餐用完或无生效套餐时暂停调用。',
  wallet:'不使用套餐额度。生效中的套餐禁止补差时，暂停调用。'
};
const labels={pending:'待审核',settled:'已入账',cancelled:'已撤销',declined:'未通过',checkout:'等待支付',expired:'已失效',review:'待核对',test:'测试完成'};
const idempotency=()=>[...crypto.getRandomValues(new Uint8Array(18))].map(n=>n.toString(16).padStart(2,'0')).join('');
const current=()=>byId(store.data.projects,store.commerce.project);
let job,draft,buy,entries,decision,configuration;
async function fetchLive(path,data){
  const ticket=Symbol(),route=store.route,revision=store.dialogRevision;
  job=ticket;
  const response=await api(path,data);
  return ticket===job&&store.route===route&&revision===store.dialogRevision&&store.me?.user?response:null;
}
export function offers(b){
  if(!b.offers.length)return '';
  return h`<section class="offer-section">
    <header><h2>可购套餐</h2><small>使用项目余额，不自动续费</small></header>
    <div class="offer-grid">${b.offers.map(p=>h`<article class="panel offer">
      <div><span class="mini-ico blue">${icon('stack',18)}</span><h3>${p.name}</h3><strong>${usd(p.terms.price,true)}</strong></div>
      <p>${terms(p.terms)}</p>
      ${b.policy.billing==='wallet'?h`<small>当前仅用余额，套餐无法抵扣。${isAdmin()?'请先调整钱包设置。':'请联系管理员调整扣费顺序。'}</small>`:button('buy-plan','查看并购买','right','small',p.id)}
    </article>`)}</div>
  </section>`;
}
async function purchase(id){
  const b=store.commerce,p=current(),plan=byId(b.offers,id);
  const q=await fetchLive('purchase/preview',{project:b.project,plan:id,planVersion:plan.version});
  if(!q)return;
  const {terms:t,...rest}=q,ok=q.amount<=q.available;
  buy={...rest,queued:t.queued,intent:idempotency()};
  dialog('核对套餐订单',form('purchase-plan',h`
    <div class="order-quote"><span>${t.name}</span><strong>${usd(q.amount,true)}</strong><small>${terms(t.terms)}</small></div>
    <dl>${def('扣款项目',p.name)}${def('当前可用',usd(q.available,true))}
    ${ok?def('购买后可用',usd(q.available-q.amount,true)):def('还差',usd(q.amount-q.available,true))}
    ${def('生效时间',t.queued?time(t.starts,'long')+' · 顺延':'确认后立即生效')}
    ${def('预计结束',time(t.ends,'long'))}${def('到期后',t.fallback==='pause'?'暂停新增调用':'恢复项目原有规则')}</dl>
    ${b.policy.billing==='prefer_wallet'&&t.terms.overage==='wallet'?note('当前余额优先。余额足够预留整笔请求时，新套餐不会抵扣该笔调用。','warn'):''}
    ${b.policy.billing==='plan'?note('项目仅用套餐。最后一期结束后没有新套餐将暂停调用。'):''}
    ${!ok?note('可用余额不足，不会扣款或创建排期。','warn'):
      h`${note('本次为一次性扣款，不自动续费。若管理员提前停用套餐，需人工处理退款。','warn','alert')}
         ${toggle('confirmed','确认从项目共用余额扣除 '+usd(q.amount,true))}`}`,
    h`${button('close','返回')}${ok?submit('确认购买','check'):''}`),'','当前扣费顺序 · '+priorities[b.policy.billing]);
}
async function purchasePlan(f){
  if(!checkOf(f,'confirmed'))throw new Error('请先核对项目和扣费金额。');
  const result=await api('purchase/confirm',{...buy,confirmed:true});
  if(!f.isConnected)return;
  store.walletBefore=null;
  await store.saved(result.repeated?'订单已处理，无重复扣款':'已购买套餐，扣除 '+usd(result.amount,true));
}
function configure(){
  const b=store.commerce,p=current(),s=b.policy;
  configuration={project:p.id,version:s.version,provider:b.provider};
  dialog('钱包设置',form('wallet-options',h`
    ${field('项目扣费顺序',select('billing',priorities,s.billing,'扣费顺序'))}
    <p id="priority-note">${descriptions[s.billing]}</p>
    ${note('只影响新请求，不会变更已发起的请求和原有退款路径。到期暂停、预算和模型权限始终优先。')}
    ${toggle('requests','允许申请充值',s.requests,'成员可发起站内额度申请，由管理员核对后入账。')}
    ${toggle('plans','允许项目成员购买套餐',s.plans,'所有可编辑成员都可花费项目共用余额。只读成员无法购买。')}
    ${b.provider?toggle('checkout','开放 Stripe 托管支付'+(b.provider==='test'?' · 测试':''),
      s.checkout,b.provider==='test'?'仅验证测试流程，测试支付不会增加项目余额。':'用户完成支付后，将由服务器核验订单并入账。'):''}
  `,foot('保存钱包设置')),'',p.name);
}
async function saveOptions(f,d){
  await api('commerce',{...configuration,billing:d.billing,requests:checkOf(f,'requests'),plans:checkOf(f,'plans'),checkout:checkOf(f,'checkout')});
  if(f.isConnected)await store.saved('钱包设置已更新');
}
function topUp(method){
  const p=current(),manual=method==='manual',test=store.commerce.provider==='test';
  draft={project:p.id,intent:idempotency(),method,provider:store.commerce.provider};
  dialog(manual?'申请充值':test?'Stripe 测试充值':'在线充值',form('top-up',h`
    ${note(manual?'提交后由管理员审核。此操作仅申请站内共用额度，不会产生外部扣款。':test?
      '测试环境，仅使用支付平台的测试数据。完成后不会增加项目余额。':'将跳转到 Stripe 结账，按美元支付。到账后项目成员可共同使用额度。',manual?'blue':'warn')}
    ${field('金额 · USD',amount('amount','','1 至 10000',true),'最多两位小数')}
    <div class="value-pick">${[5,10,20,50,100].map(n=>button('deposit-value','$'+n,'','small',n))}</div>
    ${manual?field('用途或申请依据',input('note','','例如 个人开发项目本月追加','text',true,h`minlength="2" maxlength="100"`),'请勿填写任何密码、卡号或密钥。'):''}
  `,foot(manual?'提交申请':'前往 Stripe')),'compact','接收项目 · '+p.name);
}
async function send(f,d){
  const manual=draft.method==='manual';
  const r=await api(manual?'deposits':'checkout/start',{...draft,...d});
  if(!f.isConnected)return;
  if(!manual&&r.url){
    if(new URL(r.url).origin!=='https://checkout.stripe.com')throw new Error('支付链接无效。');
    location.assign(r.url);
    return;
  }
  await store.saved(manual?'已提交，等待审核':'订单状态已更新',()=>list());
}
async function list(queue=false,before=''){
  const project=queue?undefined:store.commerce.project;
  const reply=await fetchLive('deposits?'+params({project,queue:queue?1:0,before}));
  if(!reply)return;
  entries={...reply,queue,project};
  const title=queue?'待处理充值':'充值记录';
  dialog(title,h`<div class="dialog-body">
    ${reply.rows.length?reply.rows.map(o=>h`<section class="revision order-row">
      <div class="split"><h3>${usd(o.amount,true)} · ${o.projectName}</h3>
        ${pill(labels[o.status],o.status==='settled'?'good':['pending','review','checkout'].includes(o.status)?'orange':'neutral')}</div>
      <p>${o.method==='manual'?'额度申请':o.method==='test'?'Stripe 测试':'Stripe'} ${o.applicant?' · '+o.applicant:''} · ${time(o.created,'long')}</p>
      <small><code>${o.id}</code> ${square('copy','copy','复制订单号',o.id)}</small>
      ${o.note?h`<p>申请依据 · ${o.note}</p>`:''}${o.decision?h`<p>处理结果 · ${o.decision}</p>`:''}
      <div class="actions">
      ${o.status==='pending'?h`${o.own?button('deposit-handle','撤销申请','','small','cancelled:'+o.id):''}
        ${isAdmin()?h`${button('deposit-handle','拒绝','','small red','declined:'+o.id)}${button('deposit-handle','核对入账','check','small primary','settled:'+o.id)}`:''}`:''}
      ${o.status==='checkout'||o.status==='review'?button('deposit-sync','核对支付状态','refresh','small',o.id):''}</div>
    </section>`):empty('receipt',queue?'暂无待办':'暂无充值记录',queue?'新申请会显示在顶部提醒里。':'申请的进度、结果和订单号会保留在这里。')}
    </div><footer>${before?button('deposit-page','最新订单'):''}${reply.more?button('deposit-page','更早记录','','',reply.rows.at(-1).cursor):''}
    ${button('close','完成','','primary')}</footer>`,'drawer',queue?'所有项目 · 入账前请核对项目及金额':current().name+' · '+(isAdmin()?'项目所有记录':'我的申请'));
}
function decide(value){
  const [status,id]=value.split(':'),row=byId(entries.rows,id);
  decision={id,status,project:row.project,expected:row.amount};
  const label={settled:'确认入账',declined:'拒绝申请',cancelled:'撤销申请'}[status];
  dialog(label,form('handle-deposit',h`<dl>
    ${def('接收项目',row.projectName)}${def('额度',usd(row.amount,true))}${def('用途',row.note)}</dl>
    ${status==='cancelled'?note('撤销后本订单将失效。','warn'):h`${status==='settled'?note('入账后项目成员可立即使用。这是人工发放站内额度，不会向申请人扣取外部资金。','warn'):''}
      ${field('处理说明',input('decision','','申请人可见','text',true,h`minlength="2" maxlength="100"`),'请勿填写内部敏感信息。')}`}`,foot(label)),'compact');
}
async function update(f,d){
  const queue=entries.queue;
  const result=await api('deposits/decide',{...decision,decision:d.decision});
  if(!f.isConnected)return;
  store.walletBefore=null;
  await store.saved(labels[result.status],()=>list(queue));
}
async function sync(id){
  const queue=entries.queue;
  const result=await fetchLive('checkout/sync',{id});
  if(!result)return;
  if(result.url&&new URL(result.url).origin==='https://checkout.stripe.com'){
    dialog('订单尚未支付',h`<div class="dialog-body">${note('可以继续完成这笔订单，或等待原订单过期。请避免重复提交。')}</div>
      <footer>${button('close','返回')}<a class="btn primary" href="${result.url}">继续前往 Stripe</a></footer>`,'compact');return;
  }
  await store.saved(labels[result.status]||'已核对',()=>list(queue));
}
export const actions={
  'wallet-config':configure,'buy-plan':purchase,'deposit-start':topUp,'deposit-value':v=>{const el=$('[data-form=top-up] [name=amount]');el.value=v;el.focus();},
  'deposit-list':()=>list(),'deposit-queue':()=>list(true),'deposit-page':v=>list(entries.queue,v),
  'deposit-handle':decide,'deposit-sync':sync
};
export const forms={'top-up':send,'wallet-options':saveOptions,'purchase-plan':purchasePlan,'handle-deposit':update};
export function change(el){if(el.name==='billing'&&$('#priority-note'))$('#priority-note').textContent=descriptions[el.value];}
export function mounted(route){
  if(route==='wallet'&&store.walletReturn){store.walletReturn=false;list().catch(err=>errorMessage(err));}
}
export function leave(){job=null;}
export function clear(){job=draft=entries=buy=decision=configuration=null;}
