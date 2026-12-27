import {check,choice,flag,integer,json,list,modelName,parse,sha,str,uniq} from './lib.js';
import {saveChannel,current,exists,getModel,batch} from './catalog.js';

// A pool is an editing aid, not a second routing system. Every credential still
// owns its own limits, metrics, epoch, cooldown and async job bindings.
function plan(db,source,data){
  current(source,data);
  const amount=integer(data.amount,'新增账号数',1,15);
  const mode=choice(data.mode,['split','standby','separate'],'账号用途');
  const enabled=flag(data.enabled,false);
  const aliases=mode==='separate'?[]:uniq(list(data.models,200,'需要同步的模型').map(modelName),'模型');
  check(aliases.length||mode==='separate','请至少选择一个模型');
  const root=db.get('SELECT root FROM pool_members WHERE channel=?',source.id)?.root||source.id;
  const start=Math.max(1,db.get('SELECT count(*) n FROM pool_members WHERE root=?',root).n);
  const label=str(data.label||source.name,'账号名称前缀',68);
  const names=Array.from({length:amount},(_,i)=>label+' · '+String(start+i+1).padStart(2,'0'));
  for(const name of names)check(!db.get('SELECT 1 FROM channels WHERE name=? COLLATE NOCASE',name),'渠道名已存在，请更换前缀');
  const changes=aliases.map(name=>{
    const m=exists(getModel(db,name),'模型');
    const lane=m.lanes.find(l=>l.channel===source.id);
    check(lane,'所选模型未绑定模板渠道');
    check(m.lanes.length+amount<=32,'模型 '+name+' 会超过 32 条线路');
    check(lane.weight>0,'请先恢复模板权重，或取消选择 '+name);
    let weights=[],priority;
    if(mode==='split'){
      check(lane.weight>=amount+1,'模型 '+name+' 的权重过小，无法拆分。请提高权重或改为备用');
      const base=Math.floor(lane.weight/(amount+1)),extra=lane.weight%(amount+1);
      weights=Array.from({length:amount+1},(_,i)=>base+(i<extra?1:0));
      priority=lane.priority;
    }else{
      check(m.lanes.every(l=>l.priority<1000),'备用档需要为原有优先级预留一个档位');
      weights=Array(amount+1).fill(lane.weight);priority=1;
    }
    return {name,version:m.version,price:m.priceId,upstream:lane.upstream,priority,weights,oldWeight:lane.weight,attempts:m.attempts};
  });
  const exclusions=db.all("SELECT value FROM config WHERE key LIKE 'policy:%'").map(r=>parse(r.value)).filter(p=>p?.channels?.includes(source.id)).length;
  const result={root,source:source.id,version:source.version,url:source.url,provider:source.provider,amount,mode,enabled,names,changes,exclusions};
  return {...result,revision:sha(json(result))};
}
export function provision(ctx,actor,data,preview){
  const {db}=ctx;
  return db.tx(()=>{
    const source=exists(db.get('SELECT * FROM channels WHERE id=? AND archived=0',str(data.source,'模板渠道')),'渠道');
    const p=plan(db,source,data);
    if(preview)return p;
    check(p.revision===data.revision,'预览后配置发生变化，请重新预览','conflict',409);
    const keys=ctx.demo?Array(p.amount).fill(''):uniq(list(data.credentials,15,'账号凭据').map(k=>str(k,'上游凭据',8192)),'上游凭据');
    check(!ctx.demo||data.credentials==null,'本机演示不能填入凭据');
    check(keys.length===p.amount,'提供的凭据数量不匹配');
    if(!ctx.demo){
      const current=db.all("SELECT id,secret FROM channels WHERE archived=0 AND url=? AND secret!=''",source.url);
      for(const row of current)check(!keys.includes(db.vault.open(row.secret,row.id)),'该服务地址已使用其中一份凭据','duplicate_credential',409);
    }
    const add=keys.map((key,i)=>saveChannel(ctx,actor,{
      name:p.names[i],provider:p.provider,url:p.url,apiKey:key,noKey:ctx.demo,enabled:p.enabled,
      timeout:source.timeout,parallel:source.parallel,limits:parse(source.limits)
    }).id);
    for(const channel of [p.source,...add])db.run('INSERT OR IGNORE INTO pool_members(channel,root) VALUES(?,?)',channel,p.root);
    const models=p.changes.map(change=>{
      const model=getModel(db,change.name);
      const template=model.lanes.find(l=>l.channel===p.source);
      if(p.mode==='split')template.weight=change.weights[0];
      else for(const lane of model.lanes)lane.priority++;
      for(const [i,channel] of add.entries())model.lanes.push({...template,channel,priority:change.priority,weight:change.weights[i+1]});
      return model;
    });
    if(models.length)batch(db,actor,{models,reason:'为 '+source.name+' 增加 '+p.amount+' 个独立账号'});
    db.log(actor,'pool.add',p.root,{source:p.source,channels:add,mode:p.mode,models:p.changes.map(m=>m.name),enabled:p.enabled});
    return {root:p.root,channels:add,models:models.length};
  });
}
