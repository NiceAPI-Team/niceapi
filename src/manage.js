import { check, integer, str, modelName, same, parse, now, Fault, dateKey } from './lib.js';
import { session, who, signIn, logout, users, account, updateSecurity } from './session.js';
import {desk,profile,saveProfile,publicSite,siteConfig,saveSite} from './portal.js';
import { securityInfo, revokeDevice } from './security.js';
import {rewardState,rewards,program,setProgram,signDay,transfer,referralLink,decide,reviews} from './rewards.js';
import {commerce,saveCommerce,orders,manualDeposit,decideDeposit,buyPlan,pendingDeposits} from './commerce.js';
import {startCheckout,syncCheckout} from './checkout.js';
import { plans, savePlan, timeline, assign, endSchedule } from './subscriptions.js';
import { drafts, stage, discard } from './imports.js';
import { admin, projects, saveProject, listKeys, saveKey, changeSecret, retirePrevious } from './access.js';
import {
  exists, current, saveChannel, archiveChannel, listChannels, models, getModel,
  visibleModels, batch, rollback, archiveModel
} from './catalog.js';
import { counts, invoice, sampleModel } from './money.js';
import { preferences } from './preferences.js';
import { simulate } from './simulation.js';
import { inventory,statuses } from './inventory.js';
import { provision } from './pools.js';
import { detail } from './reports.js';
import { reportPaths } from './report-runner.js';
import { reconcile, refund } from './ledger.js';
import { health } from './operations.js';
import {statusSettings,statusChange,hasPage} from './status.js';
import { projectKey, invitations, invite, revokeInvite, vouchers, issueCodes, revokeVoucher, redeem, adjust } from './teams.js';

function state(ctx,user) {
  const { db } = ctx;
  const root = user.role === 'admin';
  const catalogStatus=root?statuses(db):null;
  const available=(root?models(db):visibleModels(db,projectKey(db,user))).map(m=>{
    const routingPreferences=preferences(m);
    if(root)return {...m,routingPreferences};
    const {name,kind,rate,maxOutput,priceId,tuning}=m;
    return {name,kind,rate,maxOutput,priceId,enabled:true,nativeCount:tuning.allowCount,routingPreferences};
  });
  return {
    clock:now(),statusPage:hasPage(db), date:dateKey(now(),db.zone), zone:db.zone, demo:ctx.demo,maxBody:ctx.maxBody,
    viewerId:user.id,profile:profile(db,user,available), rewards:rewardState(db,user),
    depositQueue:root?pendingDeposits(db):0,
    hasReview:!!(root?db.get("SELECT 1 FROM requests WHERE status='review' LIMIT 1"):
      db.get("SELECT 1 FROM requests WHERE status='review' AND project=? LIMIT 1",user.project)),
    projects:projects(db,user), keys:listKeys(db,user), models:available,
    hasRequests:!!(root?db.get('SELECT id FROM requests LIMIT 1'):db.get('SELECT id FROM requests WHERE project=? LIMIT 1',user.project)),
    ...(root ? { channels:listChannels(ctx).map(c=>({...c,inventory:catalogStatus.get(c.id)})), users:users(db,user), draftCount:db.get('SELECT count(*) n FROM model_drafts').n, demoOrigin:ctx.demo?[...ctx.allow][0]:undefined } : {})
  };
}
function audit(db,q) {
  const before = integer(Number(q.get('before') || Number.MAX_SAFE_INTEGER),'翻页',1,Number.MAX_SAFE_INTEGER);
  const subject = q.get('subject');
  const rows = db.all('SELECT * FROM audit WHERE id<?'+(subject?' AND subject=?':'')+' ORDER BY id DESC LIMIT 101',before,...(subject?[str(subject,'对象',160)]:[]));
  return { rows:rows.slice(0,100).map(x=>({...x,detail:parse(x.detail)})),more:rows.length>100 };
}

// req.body is parsed only after the size and JSON content-type checks in app.js.
export async function manage(ctx,req,res,url,data) {
  const { db } = ctx;
  const path = url.pathname.slice(5);
  const q = url.searchParams;
  const read = req.method === 'GET';
  const s = session(ctx,req);
  if (read && path==='session') return who(ctx,s);
  if (read && path==='site') return publicSite(db);
  if (!read && ['demo','login','setup','join','enroll'].includes(path)) return signIn(ctx,req,res,path,data);
  check(s,'请先登录','unauthorized',401);
  if (!read) check(same(req.headers['x-csrf-token'],s.csrf),'会话令牌已变动，请刷新页面','bad_csrf',403);
  const { user } = s;
  const [group,item,action,extra] = path.split('/');
  check(extra === undefined,'路径无效','not_found',404);
  if (read) {
    if (path==='state') return state(ctx,user);
    if (path==='profile') return profile(db,user);
    if (path==='desk') return desk(db,user,q.get('project')?str(q.get('project'),'项目',128):'');
    if (path==='rewards')return rewards(db,user,q);
    if (path==='security') return securityInfo(db,s);
    if (path==='subscriptions') return timeline(db,user,str(q.get('project'),'项目'));
    if (reportPaths.has(path)) {
      const reply=await ctx.reports.run(path,q,user,res);
      if(res.destroyed)return;
      check(session(ctx,req)?.user.id===user.id,'登录已失效，请重新登录','unauthorized',401);
      if(!path.endsWith('.csv'))return reply;
      db.log(user.name,'report.export',reply.kind,{count:reply.count});
      res.writeHead(200,{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="niceapi-'+reply.filename+'.csv"'});
      res.end(reply.body);
      return;
    }
    if (path==='commerce')return commerce(db,user,str(q.get('project'),'项目'),ctx.checkout?.mode);
    if (path==='deposits')return orders(db,user,q);
    if (group==='logs' && item && !action) return detail(db,user,item);
    admin(user);
    if (path==='audit') return audit(db,q);
    if (path==='plans') return plans(db);
    if (path==='imports') return drafts(db);
    if (path==='health') return health(ctx);
    if (path==='monitor') return ctx.monitor.status(q.get('id'));
    if(path==='status-page')return statusSettings(db);
    if(path==='homepage')return siteConfig(db);
    if (path==='reward-program')return program(db);
    if (path==='referrals')return reviews(db,user);
    if (path==='alerts') return ctx.alerts.history(q);
    if (group==='pricing'&&!action)return ctx.calendar.read(item,q);
    if (group==='alerts'&&item&&!action) return ctx.alerts.detail(item);
    if(path==='inventory')return inventory(db,q.get('channel'));
    if (path==='invitations') return invitations(db);
    if (path==='vouchers') return vouchers(db);
    if (path==='models/versions') {
      const name=modelName(q.get('name'));
      return db.all('SELECT * FROM model_versions WHERE model=? ORDER BY revision DESC LIMIT 100',name).map(x=>({...x,spec:parse(x.spec)}));
    }
    if (path==='models/history') {
      const name = modelName(q.get('name'));
      return db.all('SELECT * FROM prices WHERE model=? ORDER BY id DESC LIMIT 500',name).map(x=>({...x,rate:parse(x.rate)}));
    }
  } else {
    if (path==='logout') { logout(ctx,res,s); return { ok:true }; }
    if (path==='password') return account(ctx,res,s,data,user.id,req);
    if (path==='profile') return saveProfile(db,user,data);
    if (path==='security/logout') return revokeDevice(db,s,data);
    if (group==='security' && !action) return updateSecurity(ctx,req,res,s,item,data);
    if (path==='compare') {
      const sample=counts(data.sample);
      const kind=str(data.kind,'模型类型');
      return visibleModels(db,projectKey(db,user)).filter(m=>m.kind===kind).map(m=>{
        if(m.rate.mode==='variants'&&(!data.sample?.spec||!Object.hasOwn(m.rate.values,data.sample.spec)))return {name:m.name,mode:m.rate.mode,amount:null};
        const quote=invoice(sampleModel(m,data.sample).rate,sample);
        return {name:m.name,mode:m.rate.mode,tier:quote.tier,amount:quote.amount};
      }).sort((a,b)=>(a.amount??Infinity)-(b.amount??Infinity));
    }
    if (path==='quote') {
      const model = exists(getModel(db,modelName(data.name)),'模型');
      check(user.role==='admin'||visibleModels(db,projectKey(db,user)).some(m=>m.name===model.name),'模型不可用','model_not_found',404);
      const offer=sampleModel(model,data.sample);
      return { ...invoice(offer.rate,counts(data.sample)), rate:offer.rate, priceId:model.priceId };
    }
    if (group==='keys') {
      if (!action) return saveKey(db,user,data,item);
      if(item&&action==='retire')return retirePrevious(db,user,item,data);
      if (item && ['rotate','revoke'].includes(action)) return changeSecret(db,user,item,data,action==='rotate');
    }
    if (path==='redeem') return redeem(db,user,data);
    if (path==='rewards/daily')return signDay(db,user,data);
    if (path==='rewards/transfer')return transfer(db,user,data);
    if (path==='referrals/link')return referralLink(db,user,data);
    if (path==='deposits')return manualDeposit(db,user,data);
    if (path==='deposits/decide')return decideDeposit(db,user,data);
    if (path==='purchase/preview'||path==='purchase/confirm')return buyPlan(db,user,data,item==='preview');
    if (path==='checkout/start')return startCheckout(ctx,user,data);
    if (path==='checkout/sync')return syncCheckout(ctx,user,data);
    admin(user);
    if (path==='homepage')return saveSite(db,user,data);
    if (path==='reward-program')return setProgram(db,user,data);
    if (path==='referrals/decide')return decide(db,user,data);
    if (path==='alerts/change')return ctx.alerts.change(user.name,data);
    if(path==='status-page/preview'||path==='status-page/publish')return statusChange(ctx,user.name,data,item==='preview');
    if (group==='pricing'&&item&&!action)return ctx.calendar.write(item,user.name,data);
    if (path==='adjust') return adjust(db,user.name,data);
    if(path==='commerce')return saveCommerce(db,user,data,ctx.checkout?.mode);
    if (group==='plans' && !action) return savePlan(db,user.name,data,item);
    if (path==='subscriptions/preview') return assign(db,user.name,data,true);
    if (path==='subscriptions/assign') return assign(db,user.name,data);
    if (path==='subscriptions/stop') return endSchedule(db,user.name,data);
    if (path==='imports/preview'||path==='imports/stage') return stage(ctx,user.name,data,item==='preview');
    if (path==='imports/discard') return discard(db,user.name,data);
    if (path==='invitations') return invite(db,user.name,data);
    if (group==='invitations'&&item&&action==='revoke')return revokeInvite(db,user.name,item);
    if (path==='vouchers') return issueCodes(db,user.name,data);
    if (group==='vouchers'&&item&&action==='revoke')return revokeVoucher(db,user.name,item);
    if (group==='projects' && !action) return saveProject(db,user,data,item);
    if (group==='users' && !action) {
      check(item !== user.id,'自己的密码请通过个人设置修改');
      return account(ctx,res,s,data,item);
    }
    if(path==='pools/preview'||path==='pools/provision')return provision(ctx,user.name,data,item==='preview');
    if(path==='inventory/check')return ctx.checks.batch(user.name,data);
    if(path==='inventory/configure')return ctx.checks.configure(user.name,data);
    if(path==='monitor/preview'||path==='monitor/configure')return ctx.monitor.configure(user.name,data,item==='preview');
    if(path==='monitor/pause')return ctx.monitor.pause(user.name,data);
    if(path==='monitor/ack')return ctx.monitor.keepPaused(user.name,data);
    if(path==='monitor/run')return ctx.monitor.run(user.name,data);
    if (group==='channels') {
      if (!action) return saveChannel(ctx,user.name,data,item);
      if (item && action==='archive') { archiveChannel(db,user.name,item,data);return {ok:true}; }
      if (item && action==='discover') {
        const channel = exists(db.get('SELECT * FROM channels WHERE id=? AND archived=0',item),'渠道');
        check(channel.secret,'迁入渠道需要先核对认证方式','credential_required');
        current(channel,data);
        return ctx.checks.check(channel,user.name);
      }
    }
    if (path==='models/simulate') return simulate(ctx,data);
    if (path==='models/preview' || path==='models/publish') return batch(db,user.name,data,item==='preview');
    if (path==='models/rollback') return rollback(db,user.name,data);
    if (path==='models/archive') { archiveModel(db,user.name,data);return {ok:true}; }
    if (group==='logs' && item && action==='review') return reconcile(db,user.name,item,data);
    if (group==='logs' && item && action==='refund') return refund(db,user.name,item,data);
  }
  throw new Fault(404,'not_found','未找到接口');
}
