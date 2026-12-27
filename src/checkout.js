import {createHmac,timingSafeEqual} from 'node:crypto';
import {check,Fault,now,str,day} from './lib.js';
import {projectRules,wallet,post,commercePolicy} from './teams.js';
import {createDeposit} from './commerce.js';

const resource='https://api.stripe.com/v1/checkout/sessions';
const events=['checkout.session.completed','checkout.session.expired','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed'];
const sessionId=s=>typeof s==='string'&&/^cs_(?:live|test)_[a-zA-Z0-9_]{8,240}$/.test(s);
const method=mode=>mode==='live'?'stripe':'test';
const settled=status=>['settled','test','expired'].includes(status);

export function checkoutProvider(opts,origin,send=fetch) {
  const {stripeKey:key,stripeSecret:secret,stripeMode:mode}=opts;
  if(!key&&!secret&&!mode)return null;
  check(!opts.demo&&origin?.startsWith('https://'),'Stripe 需要独立站点和 HTTPS 公开地址');
  check(['test','live'].includes(mode),'请明确设置 NICEAPI_STRIPE_MODE 为 test 或 live');
  check(typeof key==='string'&&key.startsWith('sk_'+mode+'_')&&key.length>20,'Stripe 密钥与支付环境不符');
  check(typeof secret==='string'&&/^whsec_[a-zA-Z0-9_-]{16,}$/.test(secret),'需要 Stripe Webhook 签名密钥');
  async function request(suffix,body,oid){
    try{
      const res=await send(resource+suffix,{
        method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(12000),body,
        headers:{authorization:'Bearer '+key,...(body?{'idempotency-key':'niceapi-'+oid,'content-type':'application/x-www-form-urlencoded'}:{})}
      });
      if(res.ok)return await res.json();
    }catch{}
    throw new Fault(502,'checkout_unavailable','支付平台暂不可用，请从充值记录核对原订单，避免重复提交。');
  }
  return {
    mode,
    create(o){
      const back=origin+'/#wallet/return/'+encodeURIComponent(o.project);
      const body=new URLSearchParams({
        mode:'payment','payment_method_types[0]':'card',client_reference_id:o.id,
        'metadata[niceapi_order]':o.id,'line_items[0][price_data][currency]':'usd',
        'line_items[0][price_data][unit_amount]':String(o.amount/1e7),
        'line_items[0][price_data][product_data][name]':'NiceAPI project credits',
        'line_items[0][quantity]':'1',success_url:back,cancel_url:back
      });
      return request('',body,o.id);
    },
    read(id){
      check(sessionId(id),'支付凭据无效');
      return request('/'+id);
    },
    verify(bytes,header){
      const items=typeof header==='string'?header.split(',').map(v=>v.trim()):[];
      const stamp=items.find(e=>/^t=\d{1,12}$/.test(e))?.slice(2);
      const expected=createHmac('sha256',secret).update((stamp||'')+'.').update(bytes).digest();
      const valid=items.filter(v=>/^v1=[a-f0-9]{64}$/i.test(v)).some(v=>timingSafeEqual(expected,Buffer.from(v.slice(3),'hex')));
      check(stamp&&valid&&Math.abs(now()/1000-Number(stamp))<=300,'支付通知签名或时间无效','invalid_notification',400);
      try {return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));}
      catch {throw new Fault(400,'invalid_notification','通知格式错误');}
    }
  };
}
function active(ctx){
  check(ctx.checkout,'在线支付未启用','not_found',404);
  return ctx.checkout;
}
function receipt(db,order,status,reason=''){
  db.run('UPDATE deposits SET status=?,updated=?,decision=? WHERE id=?',status,now(),reason,order.id);
  db.log('checkout','checkout.'+status,order.id,{project:order.project});
  return {status};
}
// The redirect is never proof of payment. The server checks order identity,
// mode, currency, exact cents and final status in one ledger transaction.
function apply(ctx,id,session,failed=false){
  const {db,checkout}=ctx;
  return db.tx(()=>{
    const order=db.get('SELECT * FROM deposits WHERE id=?',id);
    check(order&&order.method===method(checkout.mode),'订单与当前支付环境不符','wrong_environment',409);
    check(session&&sessionId(session.id)&&session.livemode===(checkout.mode==='live')&&session.mode==='payment'&&
      session.client_reference_id===id&&session.metadata?.niceapi_order===id&&(!order.remote||order.remote===session.id)&&
      session.currency==='usd'&&Number.isSafeInteger(session.amount_total)&&session.amount_total===order.amount/1e7,
      '支付凭据与订单不一致，未变更余额','checkout_mismatch',409);
    if(settled(order.status))return {status:order.status};
    if(!order.remote)db.run('UPDATE deposits SET remote=? WHERE id=?',session.id,order.id);
    if(session.status==='complete'&&session.payment_status==='paid'){
      if(checkout.mode==='test')return receipt(db,order,'test','测试订单，不增加余额');
      const r=projectRules(db,order.project),w=wallet(db,order.project);
      if(!w||!r.prepaid||w.balance+order.amount>1e15||r.expires&&r.expires<=now()||
        !db.get('SELECT 1 FROM projects WHERE id=? AND enabled=1',order.project)){
        if(order.status==='review')return {status:'review'};
        return receipt(db,order,'review','已支付。项目停用、余额上限或服务过期，请管理员处理后重新核对。');
      }
      post(db,'checkout',order.project,'deposit',order.amount,order.id,'Stripe 充值');
      return receipt(db,order,'settled');
    }
    if(order.status==='review')return {status:'review'};
    if(session.status==='expired'||failed)return receipt(db,order,'expired','支付已失效');
    const url=session.url;
    const result={status:'checkout'};
    if(session.status==='open'&&typeof url==='string'){
      let valid=false;
      try{const parsed=new URL(url);valid=parsed.origin==='https://checkout.stripe.com'&&!parsed.username&&!parsed.password;}catch{}
      if(valid)result.url=url;
    }
    return result;
  });
}
async function resolve(ctx,order){
  const provider=active(ctx);
  check(order.method===method(provider.mode),'请联系管理员核对原支付环境','wrong_environment',409);
  if(settled(order.status))return {status:order.status};
  if(!order.remote){
    // Never mint a replacement session outside the processor's retry window
    // or after the operator has disabled this payment environment.
    check(order.created&&order.created+day-3600000>=now(),'支付页创建超时，请联系管理员核对原订单。','manual_review',409);
    const policy=commercePolicy(ctx.db,order.project),rules=projectRules(ctx.db,order.project);
    check(policy.checkout&&policy.provider===provider.mode&&rules.prepaid&&(!rules.expires||rules.expires>now())&&
      ctx.db.get('SELECT 1 FROM projects WHERE id=? AND enabled=1',order.project),'项目已暂停收款，请联系管理员核对原订单。','inactive',409);
  }
  const session=order.remote?await provider.read(order.remote):await provider.create(order);
  return apply(ctx,order.id,session);
}
export async function startCheckout(ctx,user,data){
  const provider=active(ctx);
  check(data.provider===provider.mode,'支付环境已变化，请刷新确认','wrong_environment',409);
  const order=createDeposit(ctx.db,user,data,method(provider.mode));
  return resolve(ctx,order);
}
export async function syncCheckout(ctx,user,data){
  active(ctx);
  const order=ctx.db.get('SELECT * FROM deposits WHERE id=?',str(data.id,'订单号'));
  check(order&&(user.role==='admin'||user.id===order.applicant&&user.project===order.project),'无权查看此订单','forbidden',403);
  const result=await resolve(ctx,order);
  if(user.id!==order.applicant)delete result.url;
  return result;
}
export function notifyCheckout(ctx,raw,header) {
  const p=active(ctx),event=p.verify(raw,header);
  check(event&&typeof event==='object','支付通知无效','invalid_notification',400);
  if(!events.includes(event.type))return {received:true};
  const session=event.data?.object;
  const oid=session?.metadata?.niceapi_order;
  if(typeof oid!=='string'||!oid.startsWith('nco_'))return {received:true};
  const order=ctx.db.get('SELECT id FROM deposits WHERE id=?',oid);
  if(!order)return {received:true};
  apply(ctx,oid,session,event.type==='checkout.session.async_payment_failed');
  return {received:true};
}
