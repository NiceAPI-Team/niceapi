import {capsText,windowFields,windowForm,windowBars} from './windows.js';
import {$,h,store,show,api,isAdmin,button,field,select,numeric,amount,input,toggle,note,pill,form,dialog,foot,table,empty,optionMap,byId,time,usd,decimal,params,def,progress,checkOf,submit} from './ui.js';

const cycles={term:'整期共用',day:'每天零点',week:'每周一零点',month:'每月 1 日',hours:'每隔指定小时'};
const expiry={pause:'暂停新增调用',base:'恢复项目原有规则'};
const reset=t=>t.cycle==='hours'?'每 '+t.hours+' 小时':cycles[t.cycle];
const term=t=>t.length+(t.unit==='months'?' 个月':' 天');
const overage=t=>t.overage==='wallet'?'允许预付余额补差':'额度不足时暂停';
const current=()=>byId(store.data.projects,store.walletProject)??store.data.projects[0];
export const terms=t=>h`${term(t)} · ${reset(t)} · ${usd(t.quota,true)} · ${overage(t)}${capsText(t.windows,true)?' · 消费上限 '+capsText(t.windows,true):''}`;
let panel,reading;

export function subscriptionCard(p) {
  const s=p.subscription;
  if(!s&&!isAdmin())return '';
  return h`<section class="panel plan-summary">
    <div class="split">
      <div class="with-icon"><h2>${s?.active?s.name:'项目套餐'}</h2>
        ${s?.active?pill('使用中','good',true):s?.paused?pill('服务暂停','bad',true):pill('未启用')}</div>
      <div class="actions">
        ${isAdmin()?button('templates','套餐模板','stack','small'):''}
        ${s?button('term-list','周期与续期记录','audit','small',p.id):''}
        ${isAdmin()?button('assign-plan',s?.active?'续期或换套餐':'发放套餐','plus','small primary',p.id):''}
      </div>
    </div>
    ${s?.active?h`<div class="plan-grid">
      <div><small>本期待用额度</small><h2>${usd(s.available,true)} <small>/ ${usd(s.terms.quota,true)}</small></h2>
        ${progress(s.charged+s.held,s.terms.quota)}<small>已用 ${usd(s.charged,true)} · 预留 ${usd(s.held,true)}</small></div>
      <div><small>当前额度周期 · ${reset(s.terms)}</small><b>${time(s.start)} — ${time(s.end)}</b>
        <small>订单结束于 ${time(s.ends,'long')}</small></div>
      <div><small>结算顺序</small><b>${!p.prepaid?'先使用套餐额度':({auto:'优先套餐',plan:'仅用套餐',wallet:'仅用余额',prefer_wallet:'余额充足时优先用余额'})[p.billing||'auto']}</b>
        <small>${p.prepaid&&p.billing==='wallet'?(s.terms.overage==='wallet'?'套餐不抵扣，仍执行所有消费上限':'套餐禁止余额补差，当前暂停调用'):s.terms.overage==='wallet'&&p.prepaid&&p.billing!=='plan'?'套餐允许使用预付余额':'不足时暂停调用，不扣余额'}</small></div></div>${windowBars(s.windows)}`:
      h`<p>${s?.paused?'套餐到期或已终止，当前项目暂停新增调用。请续期，或在周期记录中恢复项目原有规则。':
        '可以为项目发放定期重置的内部额度，保留原有预算与授权。续期会自动接在已排定的套餐之后。'}</p>`}
  </section>`;
}
async function load(project,templates=false) {
  const ref=Symbol(),revision=store.dialogRevision,route=store.route;reading=ref;
  const [history,list]=await Promise.all([api('subscriptions?'+params({project})),templates&&isAdmin()?api('plans'):[]]);
  if (revision!==store.dialogRevision||route!==store.route||ref!==reading||!store.me?.user)return;
  panel={...history,project,list,p:byId(store.data.projects,project)};
  return panel;
}
async function templates() {
  const d=await load(current().id,true);
  if(!d)return;
  dialog('套餐模板',h`<div class="dialog-body">
    ${d.list.length?d.list.map(p=>h`<div class="revision"><div class="split"><div class="with-icon"><b>${p.name}</b>${pill(p.enabled?'可发放':'已停用',p.enabled?'good':'neutral')}</div>
      ${button('edit-plan','编辑','edit','small',p.id)}</div><p>${terms(p.terms)}${p.terms.price?' · 售价 '+usd(p.terms.price,true):''}</p></div>`):empty('stack','还没有套餐','按小时、自然日、自然周、自然月或整期发放项目共享额度。')}
    ${note('修改模板只影响后续发放。已发放和等待生效的订单继续使用原条款。')}
    </div><footer>${button('close','返回')}${button('edit-plan','新建模板','plus','primary')}</footer>`,'','模板定义有效期、每期额度和用尽后的处理方式。');
}
function editPlan(id) {
  const prev=byId(panel.list,id),t=prev?.terms||{};
  dialog(prev?'编辑套餐模板':'新建套餐模板',form('plan',h`<input type="hidden" name="id" value="${id}">
    ${field('套餐名称',input('name',prev?.name,'例如 开发团队月包','text',true))}
    <div class="cols">${field('有效期',numeric('length',t.length||1,1,3650))}
      ${field('单位',select('unit',{months:'日历月',days:'天 · 每天 24 小时'},t.unit||'months'))}</div>
    <div class="cols">${field('每期额度 · USD',amount('quota',decimal(t.quota),'例如 30',true))}
      ${field('重置方式',select('cycle',cycles,t.cycle||'term'))}</div>
    <div id="hour-window" ${t.cycle==='hours'?'':'hidden'}>${field('间隔小时',numeric('hours',t.hours||5,1,8760),'从生效时刻开始，每到间隔重置。')}</div>
    ${windowFields('plan','设置套餐消费上限',t.windows,'term')}
    ${field('额度不足时',select('overage',{stop:'暂停调用',wallet:'优先套餐，再用预付余额补差'},t.overage||'stop'),'补差仅在项目已启用预付余额时可用。')}
    ${field('自助购买价格 · USD',amount('price',decimal(t.price),'留空仅供管理员发放'),'从项目可用余额扣除。需要另外在对应项目的钱包设置中开放成员购买。')}
    ${toggle('enabled','开放发放',prev?.enabled??true)}
    ${note('项目预算、密钥和模型的限额依然生效。剩余额度不跨期累积，发放套餐不会自动扣取外部资金。')}
    `,foot('保存模板')),'','自然日和自然月使用 '+store.me.zone+' 时区。');
}
async function savePlan(f,d) {
  const prev=byId(panel.list,d.id);
  await api('plans'+(prev?'/'+prev.id:''),{...d,windows:windowForm(d,'plan'),length:+d.length,hours:+d.hours,enabled:checkOf(f,'enabled'),version:prev?.version??0});
  return store.saved('已保存套餐模板',templates);
}
async function assign(project) {
  const d=await load(project,true);
  if(!d)return;
  const enabled=d.list.filter(v=>v.enabled);
  if(!enabled.length)return dialog('发放套餐',h`<div class="dialog-body">${note('先创建或启用一个套餐模板，随后可在多个项目重复使用。')}</div>
    <footer>${button('close','关闭')}${button('templates','配置套餐模板','stack','primary')}</footer>`,'compact');
  const next=d.terms.find(r=>!r.cancelled && r.ends>store.data.clock);
  dialog('发放套餐',form('grant-plan',h`
    ${next?note('当前排期到 '+time(next.ends,'long')+'，将从该时刻起顺延。') : note('确认发放时立即开始第一个周期。')}
    ${field('套餐模板',select('plan',optionMap(enabled),enabled[0].id))}
    <div id="terms-selected"></div>
    ${field('最后一份套餐到期后',select('fallback',expiry,d.version?d.fallback:'pause'),'恢复原规则后，未启用预付的项目只受原有预算、限流和权限约束。')}
    ${field('发放依据',input('note','','例如 内部工单编号','text',true,h`minlength="2" maxlength="240"`))}
    <div id="order-preview"></div>
    `,foot('预览排期')),'',d.p.name+' · 适用于项目下所有密钥');
  renderSelection(enabled[0].id);
}
function renderSelection(id) {
  const t=byId(panel.list,id).terms;
  show($('#terms-selected'),h`<div class="pricing-box">${terms(t)}</div>
    ${t.overage==='wallet'&&!panel.p.prepaid?note('该项目未开启预付，套餐用尽将暂停调用。','warn'):''}`);
}
async function grant(f,d) {
  const row=byId(panel.list,d.plan);
  const data={...d,project:panel.project,version:panel.version,planVersion:row.version};
  const signature=JSON.stringify(data);
  if(panel.preview===signature) {
    await api('subscriptions/assign',data);
    const project=panel.project;
    return store.saved('已发放套餐',()=>showTerms(project));
  }
  const result=await api('subscriptions/preview',data);
  if(!f.isConnected)return;
  panel.preview=signature;
  show($('#order-preview',f),h`<div class="info-block"><h3>${result.name} · ${result.queued?'排队生效':'立即生效'}</h3>
    <dl>${def('预计开始',time(result.starts,'long'))}${def('首个周期结束',time(result.end,'long'))}${def('订单结束',time(result.ends,'long'))}
    ${def('每期额度',usd(result.terms.quota,true))}${capsText(result.terms.windows,true)?def('消费上限',capsText(result.terms.windows,true)):''}${def('最后到期后',expiry[result.fallback])}</dl></div>`);
  show($('footer',f),h`${button('close','取消')}${submit('确认发放','check')}`);
  $('#order-preview',f).scrollIntoView({block:'center'});
}
async function showTerms(project) {
  const d=await load(project);
  if (!d)return;
  const status=r=>r.cancelled?pill('已终止'):r.starts>Date.now()?pill('待生效','blue'):r.ends<=Date.now()?pill('已到期'):pill('使用中','good',true);
  const active=d.current?.active;
  dialog('套餐周期与续期记录',h`<div class="dialog-body">
    ${note('最后一份套餐到期后将'+expiry[d.fallback]+'。每次调用归入发起时所在的周期，退款也退回同一周期。')}
    <h3>套餐排期</h3>
    ${d.terms.length?d.terms.map(r=>h`<div class="revision"><div class="split"><b>${r.name} · v${r.revision}</b>${status(r)}</div>
      <p>${time(r.starts,'long')} — ${time(r.ends,'long')}</p>
      <small>${terms(r.terms)}</small>
      ${r.cancelled?h`<small>终止于 ${time(r.cancelled,'long')}</small>`:''}
      ${r.note?h`<small>${r.actor} · ${r.note}</small>`:''}</div>`):empty('stack','无套餐排期','等待管理员发放。')}
    <h3>使用过的额度周期</h3>
    ${d.cycles.length?table(['套餐 / 起始时间','周期额度','已用','预留'],d.cycles.map(c=>h`<tr><td>${c.name}<span class="sub">${time(c.start,'long')}</span></td><td>${usd(c.quota,true)}</td><td>${usd(c.charged,true)}</td><td>${usd(c.held,true)}</td></tr>`)):note('还没有套餐调用。')}
    </div><footer>${isAdmin()&&d.version?button('end-plan',active?'终止排期':'更改到期策略','','red'):''}${button('close','关闭')}
    ${isAdmin()?button('assign-plan','发放套餐','plus','primary',project):''}</footer>`,'drawer',d.p.name+' · 最近 100 份排期和 60 个用量周期');
}
function end() {
  const count=panel.terms.filter(r=>!r.cancelled&&r.ends>Date.now()).length;
  dialog(count?'终止套餐排期':'更改到期策略',form('end-plan',h`
    ${note(count?'将立即终止该项目所有生效中及待生效的套餐。已开始的请求按原有规则结算。':'修改套餐结束后该项目的调用规则。','warn')}
    ${field('生效方式',select('fallback',expiry,panel.fallback))}
    ${field('调整依据',input('note','','请输入调整原因','text',true,h`minlength="2" maxlength="240"`))}
    `,foot('确认调整')),'compact',panel.p.name);
}
export const forms={plan:savePlan,'grant-plan':grant,'end-plan':async(f,d)=>{
  await api('subscriptions/stop',{...d,project:panel.project,version:panel.version});
  return store.saved('已更新项目套餐规则');
}};
export const actions={templates,'edit-plan':editPlan,'assign-plan':assign,'term-list':showTerms,'end-plan':end};
function dirty(el) {
  const f=el.closest('[data-form="grant-plan"]');
  if (!f || !panel?.preview)return;
  panel.preview=null;
  show($('#order-preview'),'');
  show($('footer',f),foot('预览排期'));
}
export {dirty as input};
export function change(el) {
  if (el.closest('[data-form=plan]')&&el.name==='cycle')$('#hour-window').hidden=el.value!=='hours';
  if (el.closest('[data-form=grant-plan]')&&el.name==='plan')renderSelection(el.value);
  dirty(el);
}
export function clear(){panel=null;reading=null;}
export function closed(){reading=null;}
