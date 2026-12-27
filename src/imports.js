import {check,flag,str,choice,integer,modelName,record,list,uniq,parse,json,now} from './lib.js';
import {price} from './money.js';
import {baseURL} from './transport.js';
import {saveChannel} from './catalog.js';

export const importSchema=`CREATE TABLE IF NOT EXISTS model_drafts (
  name TEXT PRIMARY KEY, spec TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL
) STRICT;`;
function allowed(item,names) {
  check(Object.keys(record(item)).every(key=>names.includes(key)),'清单包含多余字段。只接受离线工具生成的文件，禁止提交原始密钥');
  return item;
}
export function drafts(db) {
  return db.all('SELECT * FROM model_drafts ORDER BY at DESC,name').map(row=>({...row,spec:parse(row.spec)}));
}
export function discard(db,actor,data) {
  const names=uniq(list(data.names,500,'待移除草稿').map(modelName),'模型');
  return db.tx(()=>{
    for(const name of names)check(db.run('DELETE FROM model_drafts WHERE name=?',name).changes,'部分草稿已有变化，请刷新后再试','conflict',409);
    db.log(actor,'import.discard','drafts',{names});
    return {count:names.length};
  });
}

export function stage(ctx,actor,input,preview) {
  const {db}=ctx;
  check(!ctx.demo,'演示环境不接收外部站点配置','demo_only',403);
  const data=allowed(input.draft,['format','group','channels','models','warnings','filtered','skipped']);
  check(data.format==='niceapi-draft-1','清单版本不支持');
  const source=str(data.group,'来源分组',64);
  const prefix=input.prefix?str(input.prefix,'名称前缀',24):'';
  check(!prefix || /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(prefix),'前缀只能包含字母、数字和 _ -');
  const conflicts=[],blocked=[];
  const channels=list(data.channels,200,'渠道').map(c=>{
    allowed(c,['ref','name','provider','url','wasEnabled','multi']);
    const ref=str(c.ref,'来源编号',20);
    check(/^[1-9]\d*$/.test(ref),'来源编号不合法');
    const provider=choice(c.provider,['openai','anthropic','gemini'],'上游协议');
    const name=str(prefix+str(c.name,'渠道名称'),'渠道名称');
    if (db.get('SELECT 1 FROM channels WHERE name=?',name))conflicts.push('同名渠道 · '+name);
    let url;
    try {url=baseURL(c.url,ctx.allow);}catch {blocked.push('请核对地址或服务端允许来源 · '+name);}
    return {ref,name,provider,url,wasEnabled:flag(c.wasEnabled,false),multi:flag(c.multi,false)};
  });
  check(channels.length,'没有可迁入的渠道');
  uniq(channels.map(c=>c.name.toLowerCase()),'渠道名称');
  uniq(channels.map(c=>c.ref),'来源编号');
  const map=new Map(channels.map(c=>[c.ref,c]));
  const models=list(data.models,500,'模型').map(m=>{
    allowed(m,['name','kind','rate','warning','lanes']);
    const name=modelName(prefix+modelName(m.name));
    if(db.get('SELECT 1 FROM models WHERE name=?',name)||db.get('SELECT 1 FROM model_drafts WHERE name=?',name))conflicts.push('同名模型或草稿 · '+name);
    const kind=choice(m.kind,['chat','embedding','responses','speech','rerank','image'],'模型类型');
    const lanes=list(m.lanes,32,'路由').map(l=>{
      allowed(l,['ref','upstream','priority','weight']);
      const c=map.get(l.ref);
      check(c,'清单中缺少渠道引用');
      return {ref:c.ref,upstream:modelName(l.upstream),priority:integer(l.priority,'优先级',1,1000),
        weight:c.wasEnabled?integer(l.weight,'权重',0,10000):0};
    });
    uniq(lanes.map(l=>l.ref),'同一模型的渠道');
    check(lanes.length,'模型需要至少一条候选线路');
    const rate=m.rate==null?null:price(m.rate);
    return {name,kind,lanes,rate,enabled:false};
  });
  uniq(models.map(m=>m.name),'模型');
  const result={source,channels,models,conflicts,blocked,proposed:models.filter(m=>m.rate).length};
  if (preview)return result;
  check(!blocked.length,'有未授权的来源，请先处理','unsafe_url',400);
  check(!conflicts.length,'存在重名项目，请使用前缀或重新预览','conflict',409);
  return db.tx(()=>{
    const ids=new Map();
    for(const c of channels) {
      const ch=saveChannel(ctx,actor,{name:c.name,url:c.url,provider:c.provider,noKey:true,enabled:false});
      // A missing secret differs from an explicit "no authentication".
      db.run("UPDATE channels SET secret='' WHERE id=?",ch.id);
      ids.set(c.ref,ch.id);
    }
    for(const m of models) {
      const lanes=m.lanes.map(({ref,...rest})=>({...rest,channel:ids.get(ref)}));
      db.run('INSERT INTO model_drafts VALUES(?,?,?,?)',m.name,json({...m,lanes}),source,now());
    }
    db.log(actor,'import.stage','new-api',{source,channels:ids.size,drafts:models.length});
    return {channels:ids.size,drafts:models.length};
  });
}
