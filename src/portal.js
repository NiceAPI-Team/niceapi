import {check,choice,integer,flag,list,str,modelName,record,uniq,now} from './lib.js';
import {getModel,visibleModels} from './catalog.js';
import {projectKey} from './teams.js';
import {protect} from './policy.js';
import {scope} from './access.js';
import {budget,usd} from './money.js';

const common=['home','catalog','play','keys','logs','wallet','projects','settings','insights'];
const elevated=['channels','models','health','audit','monitor'];
const defaultLinks=['keys','play','catalog','logs'];
const options=user=>user.role==='admin'?[...common,...elevated]:common;
const fields=['displayName','avatar','start','project','range','theme','motion','compact','shortcuts','favorites','budgetAlert','expiryDays','review','balanceAlert','planDays','hiddenNav'];
const initial={
  displayName:'',avatar:'iris',start:'desk',project:'',range:'7d',theme:'system',
  motion:true,compact:false,shortcuts:defaultLinks,favorites:[],budgetAlert:80,expiryDays:7,review:true,
  balanceAlert:'0',planDays:3,hiddenNav:[]
};
const key=user=>'profile:'+user.id;
function text(value,label,limit) {
  const s=str(value,label,limit,0);
  check(s.isWellFormed()&&!/[\u202a-\u202e\u2066-\u2069\ufffe\uffff]/.test(s),label+' 含不支持的字符');
  protect({rules:{protection:{secrets:'block',contact:'off'}}},'profile',{text:s});
  return s;
}
function revision(prior,data) {
  check(integer(data.version,'版本号',0,2147483646)===prior.version,'其他页面已更新设置，请刷新后重试','conflict',409);
  return prior.version+1;
}
function allowedModels(db,user) {
  return user.role==='admin'?db.all('SELECT name FROM models WHERE enabled=1 AND archived=0'):visibleModels(db,projectKey(db,user));
}

// A preference is never an authorization grant. Re-evaluate it after role,
// project and catalogue changes even when it was saved by an administrator.
export function profile(db,user,available) {
  const p={...initial,version:0,...db.setting(key(user))};
  const allowed=options(user);
  if (p.start!=='desk'&&!allowed.includes(p.start)) p.start='desk';
  p.shortcuts=p.shortcuts.filter(k=>allowed.includes(k));
  p.hiddenNav=p.hiddenNav.filter(k=>k==='rewards'||allowed.includes(k));
  if (!p.shortcuts.length)p.shortcuts=[...defaultLinks];
  if (user.role!=='admin')p.project=user.project||'';
  else if (p.project&&!db.get('SELECT 1 FROM projects WHERE id=?',p.project))p.project='';
  if (p.favorites.length) {
    const names=new Set((available??allowedModels(db,user)).filter(m=>m.enabled!==false).map(m=>m.name));
    p.favorites=p.favorites.filter(name=>names.has(name));
  }
  return p;
}

export function saveProfile(db,user,data) {
  record(data);
  const changed=Object.keys(data).filter(k=>k!=='version');
  check(changed.length&&changed.every(k=>fields.includes(k)),'请选择有效的个人设置');
  return db.tx(()=>{
    const prior=profile(db,user);
    const version=revision(prior,data);
    const p={...prior,...data};
    const allowed=options(user);
    const project=str(p.project,'项目',128,0);
    if (project) {
      scope(user,project);
      check(db.get('SELECT 1 FROM projects WHERE id=?',project),'项目不可用');
    }
    const shortcuts=uniq(list(p.shortcuts,6,'常用入口').map(k=>choice(k,allowed,'常用入口')),'常用入口');
    const hiddenNav=uniq(list(p.hiddenNav,20,'侧栏设置').map(k=>choice(k,[...allowed,'rewards'],'侧栏页面')),'侧栏页面');
    const balanceAlert=usd(budget(p.balanceAlert)||0);
    check(shortcuts.length>0,'请至少保留一个常用入口');
    const favorites=uniq(list(p.favorites,12,'收藏的模型').map(modelName),'收藏的模型');
    if (favorites.length) {
      const allowedNames=new Set(allowedModels(db,user).map(m=>m.name));
      check(favorites.every(name=>allowedNames.has(name)),'请先移除已不可用的模型');
    }
    const next={
      version,displayName:text(p.displayName,'显示名称',32),
      avatar:choice(p.avatar,['iris','sea','plum','coral','ink','leaf'],'头像颜色'),
      start:choice(p.start,['desk',...allowed],'默认页面'),range:choice(p.range,['today','7d','30d','month'],'用量范围'),
      project:user.role==='admin'?project:user.project||'',
      theme:choice(p.theme,['light','dark','system'],'外观'),motion:flag(p.motion),compact:flag(p.compact,false),
      hiddenNav,balanceAlert,planDays:choice(p.planDays,[0,1,3,7,14,30],'套餐到期提醒'),
      shortcuts,favorites,budgetAlert:choice(p.budgetAlert,[0,50,60,70,75,80,85,90,95,100],'月预算提醒'),
      expiryDays:choice(p.expiryDays,[0,1,3,7,14,30],'密钥到期提醒'),review:flag(p.review)
    };
    db.set(key(user),next);
    db.log(user.name,'profile.update',user.id,{fields:changed,version});
    return next;
  });
}

// Only return the last few projected fields. The dashboard must not run
// an unbounded aggregation or send admin-only request details to members.
export function desk(db,user,project) {
  const target=user.role==='admin'?project||'':user.project;
  if (project)scope(user,project);
  if (user.role!=='admin')scope(user,target);
  const filter=target?' WHERE project=?':'';
  const args=target?[target]:[];
  const recent=db.all('SELECT id,started,project,model,status,charged,ttft FROM requests'+filter+' ORDER BY started DESC LIMIT 5',...args);
  return {recent};
}

const blank={version:0,published:false,name:'',intro:'',notice:'',models:[]};
export const siteConfig=db=>db.setting('landingPage')??structuredClone(blank);

export function saveSite(db,user,data) {
  record(data);
  return db.tx(()=>{
    const version=revision(siteConfig(db),data);
    const published=flag(data.published,false);
    const models=uniq(list(data.models??[],9,'公开模型').map(modelName),'公开模型');
    for (const name of models) {
      if(published)check(getModel(db,name)?.enabled,'只可展示已启用的模型');
      text(name,'模型名',150);
    }
    const config={version,published,name:text(data.name??'','站点名称',24),intro:text(data.intro??'','首页说明',110),
      notice:text(data.notice??'','首页公告',140),models,updated:now()};
    db.set('landingPage',config);
    db.log(user.name,published?'homepage.publish':'homepage.hide','landingPage',{version,count:models.length});
    return config;
  });
}

// No private upstream, price history, traffic, credentials or customer data.
// Publication is opt-in. A disabled/archived model disappears immediately.
export function publicSite(db) {
  const s=siteConfig(db);
  const page=s.published?s:blank;
  const models=[];
  for(const name of page.models){
    const m=getModel(db,name);
    if(!m?.enabled)continue;
    const {mode,input,output,each,tier}=m.rate;
    const price=mode==='tokens'?{mode,input,output,tiered:!!tier}:mode==='request'?{mode,each}:{mode};
    models.push({name,kind:m.kind,price});
  }
  return {name:page.name,intro:page.intro,notice:page.notice,models};
}
