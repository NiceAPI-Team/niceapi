import {check,integer,str,modelName,choice,flag,periodStart,now,json,sha,parse} from './lib.js';
import {getModel,expandLanes,current,exists} from './catalog.js';
import {prepare,outgoing} from './protocol.js';
import {constraintReason} from './capabilities.js';
import {budget,ceiling} from './money.js';

// A saved monitor is explicit permission to make a narrowly defined request
// against ONE lane. Pause immediately on changes to either pinned configuration.
export const monitorSchema=`
CREATE TABLE IF NOT EXISTS monitors (
  id TEXT PRIMARY KEY,model TEXT NOT NULL REFERENCES models(name),channel TEXT NOT NULL REFERENCES channels(id),
  modelVersion INTEGER NOT NULL,channelVersion INTEGER NOT NULL,config TEXT NOT NULL,
  enabled INTEGER NOT NULL,version INTEGER NOT NULL,updated INTEGER NOT NULL,due INTEGER,reason TEXT,
  failures INTEGER NOT NULL DEFAULT 0,UNIQUE(model,channel)
) STRICT;
CREATE INDEX IF NOT EXISTS monitor_due ON monitors(due) WHERE enabled=1;
CREATE INDEX IF NOT EXISTS monitor_channel ON monitors(channel);
CREATE TABLE IF NOT EXISTS measurements (
  id TEXT PRIMARY KEY,monitor TEXT NOT NULL REFERENCES monitors(id),version INTEGER NOT NULL,
  started INTEGER NOT NULL,ended INTEGER,manual INTEGER NOT NULL,stream INTEGER NOT NULL,
  upstream TEXT NOT NULL,status TEXT NOT NULL,error TEXT,http INTEGER,ttft INTEGER,tps REAL,elapsed INTEGER,
  planned INTEGER NOT NULL,cost INTEGER,accounted INTEGER NOT NULL,input INTEGER,output INTEGER,
  CHECK(accounted>=0 AND planned>=0)
) STRICT;
CREATE INDEX IF NOT EXISTS measurement_time ON measurements(started);
CREATE INDEX IF NOT EXISTS measurement_monitor ON measurements(monitor,started DESC);
CREATE UNIQUE INDEX IF NOT EXISTS measurement_active ON measurements(monitor) WHERE ended IS NULL;
CREATE TRIGGER IF NOT EXISTS monitor_channel_change AFTER UPDATE OF version ON channels WHEN NEW.version!=OLD.version BEGIN
  UPDATE monitors SET enabled=0,due=NULL,reason='channel_changed',version=version+1 WHERE channel=NEW.id AND enabled=1;
END;
CREATE TRIGGER IF NOT EXISTS monitor_model_change AFTER UPDATE OF version ON models WHEN NEW.version!=OLD.version BEGIN
  UPDATE monitors SET enabled=0,due=NULL,reason='model_changed',version=version+1 WHERE model=NEW.name AND enabled=1;
END;`;
export const prompt='Reply only with the integers 1 to 20 in order, separated by spaces.';
export function accessLane(db,model,channel,options){
  const m=exists(getModel(db,model),'模型');
  check(m.enabled&&m.kind==='chat','主动实测需要已启用的对话模型');
  const lane=expandLanes(db,m).find(l=>l.channel===channel);
  check(lane?.target?.enabled&&lane.target.secret&&lane.weight,'此线路缺少凭据、已暂停或权重为零','lane_disabled');
  check(lane.cost,'请先填写线路采购价，以便控制上游实测支出','cost_required');
  const req=prepare({...m,maxOutput:Math.min(m.maxOutput,64)},'chat',{
    model,stream:options.stream,messages:[{role:'user',content:prompt}]
  });
  check(!constraintReason(lane,req.stream?['stream']:[],req.input,req.output),'此线路不支持所选输出模式或长度','unsupported_check');
  const target=outgoing(req,lane);
  req.input=Math.max(req.input,Buffer.byteLength(json(target.body))+160);
  check(!constraintReason(lane,[],req.input,req.output),'此线路的上下文过短','unsupported_check');
  const planned=ceiling(lane.cost,req.input,req.output);
  return {m,lane,req,target,planned};
}
export function exposure(db,monitor){
  if(!monitor)return {runs:0,accounted:0,unknown:0,known:0};
  const since=periodStart(now(),db.zone,'day');
  return db.get(`SELECT count(*) runs,coalesce(sum(accounted),0) accounted,coalesce(sum(cost IS NULL),0) unknown,
    coalesce(sum(cost),0) known FROM measurements WHERE monitor=? AND started>=?`,monitor,since);
}
export function configuration(db,input){
  const model=modelName(input.model),channel=str(input.channel,'渠道');
  const old=db.get('SELECT * FROM monitors WHERE model=? AND channel=?',model,channel);
  current(old,input);
  const minutes=integer(input.minutes??0,'间隔分钟数',0,1440);
  const options={
    minutes,stream:flag(input.stream,true),participate:flag(input.participate,false),
    when:choice(input.when??'idle',['idle','always'],'触发方式'),timeout:integer(input.timeout??15,'时限',2,90),
    dailyRuns:integer(input.dailyRuns??8,'每日次数',1,1440),dailyBudget:budget(input.dailyBudget)
  };
  const {m,lane,req,planned}=accessLane(db,model,channel,options);
  check(options.dailyBudget!=null&&options.dailyBudget>=planned,'请填写足够覆盖一次实测的当日预算','low_check_budget');
  const stats=exposure(db,old?.id);
  const runSlots=Math.max(0,options.dailyRuns-stats.runs);
  const available=Math.max(0,options.dailyBudget-stats.accounted);
  const remaining=planned?Math.min(runSlots,Math.floor(available/planned)):runSlots;
  const view={id:old?.id??null,version:old?.version??0,model,channel,modelVersion:m.version,channelVersion:lane.target.version,
    name:lane.target.name,upstream:lane.upstream,provider:lane.target.provider,prompt,input:req.input,output:req.output,
    planned,options,timeout:Math.min(options.timeout,lane.target.timeout)};
  return {...view,revision:sha(json(view)),stats,remaining,window:m.tuning.window,minSamples:m.tuning.minSamples};
}

export function monitorStatus(db,one){
  const rows=db.all(`SELECT m.*,c.name FROM monitors m JOIN channels c ON c.id=m.channel
    ${one?'WHERE m.id=?':''} ORDER BY m.enabled DESC,m.updated DESC`,...(one?[str(one,'实测编号')]:[]));
  if(one)exists(rows[0],'实测计划');
  return rows.map(row=>{
    const options=parse(row.config);
    const history=db.all('SELECT * FROM measurements WHERE monitor=? ORDER BY started DESC,rowid DESC LIMIT ?',row.id,one?60:1);
    const {config,enabled,...view}=row;
    return {...view,enabled:!!enabled,options,history,stats:exposure(db,row.id)};
  });
}
export function monitorIssues(db){
  return db.all(`SELECT m.id,m.model,c.name,m.reason,m.enabled,m.failures FROM monitors m
    JOIN channels c ON c.id=m.channel WHERE (m.enabled=1 AND m.failures>=2) OR
    (m.enabled=0 AND m.reason IN ('channel_changed','model_changed','overrun','interrupted','storage_error'))`);
}
export function pauseMonitors(db,reason){
  return db.run('UPDATE monitors SET enabled=0,version=version+1,due=NULL,reason=?,updated=? WHERE enabled=1',reason,now()).changes;
}
