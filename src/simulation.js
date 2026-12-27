import { check, choice, str, modelName, list, now, parse, record } from './lib.js';
import { sampleModel,counts,invoice } from './money.js';
import { getModel,exists,expandLanes,current } from './catalog.js';
import { thresholds } from './performance.js';
import { policies,priced,hasCost } from './preferences.js';
import { allowedChannel } from './policy.js';
import { permitted,projectRules } from './teams.js';
import { supported } from './protocol.js';
import { capabilityList } from './capabilities.js';

function scope(db,data,name,ts) {
  const key=data.key?exists(db.get('SELECT id,project,models,enabled,revoked,expires FROM keys WHERE id=?',str(data.key,'密钥',80)),'密钥'):null;
  if(key&&data.project)check(key.project===data.project,'密钥和项目不匹配');
  const project=key?.project||data.project;
  if(!project)return {allowed:true};
  const p=exists(db.get('SELECT id,enabled FROM projects WHERE id=?',str(project,'项目')),'项目');
  const rules=projectRules(db,p.id);
  const account={models:key?parse(key.models):[],projectModels:rules.models,rules};
  const blocked=key&&(!key.enabled||key.revoked||key.expires!=null&&key.expires<=ts)?'inactive_key':
    !p.enabled||rules.expires&&rules.expires<=ts?'inactive_project':!permitted(account,name)?'forbidden_model':'';
  return {account,allowed:!blocked,blocked,key:key?.id,network:!!rules.protection?.networks?.length};
}

function trial(model,data){
  const draft=record(data.tuning??{});
  const tuning=thresholds({...model.tuning,...draft,allowCount:model.tuning.allowCount,allowPreference:model.tuning.allowPreference,
    firstContentMs:model.tuning.firstContentMs,vectorSize:model.tuning.vectorSize,continuationHours:model.tuning.continuationHours});
  const policy=choice(data.policy??model.policy,policies,'策略');
  check(!priced(policy)||hasCost(model),'此策略要求所有非零权重线路已配置采购成本');
  return {...model,policy,tuning};
}

// Use one snapshot across comparisons and never sample the live random source.
// A simulation never sends a probe or reserves a request, even for sticky keys.
export function simulate(ctx,data) {
  const {db,router}=ctx;
  const model=sampleModel(exists(getModel(db,modelName(data.name)),'模型'),data.sample);
  if(data.version!=null)current(model,data);
  const sample=counts(data.sample??{input:1000,output:Math.min(300,model.maxOutput)});
  const ts=now(),access=scope(db,data,model.name,ts);
  const exclude=new Set(list(data.exclude??[],32,'模拟停用'));
  const endpoint=choice(data.endpoint||model.kind,model.kind==='chat'?['chat','messages','generate','responses']:model.kind==='embedding'?['embedding','embedContent','batchEmbedContents']:[model.kind],'请求类型');
  const session=data.session?str(data.session,'会话',160):'';
  const text=['chat','responses','completion'].includes(model.kind);
  const stream=text && data.stream!==false;
  if(!text)sample.output=0;
  const required=capabilityList(data.required);
  const candidate=trial(model,data);
  const lanes=expandLanes(db,model);
  const reasons=new Map();
  for(const {target,channel} of lanes){
    const provider=target?.provider;
    const why=!model.enabled?'inactive_model':!access.allowed?access.blocked:
      !allowedChannel(access.account,channel)?'forbidden_channel':
      sample.output>model.maxOutput?'model_output_limit':exclude.has(channel)?'simulated':
      !supported(endpoint,provider)?'protocol':
      endpoint==='chat'&&provider!=='openai'&&required.includes('audio')?'no_audio':
      endpoint==='chat'&&provider==='anthropic'&&required.includes('structured')?'no_structured':'';
    if(why)reasons.set(channel,why);
  }
  const snapshot=new Map();
  const run=m=>router.plan(m,lanes,{
    sample,preview:true,stream,required,snapshot,
    seed:access.key||session?(access.key||'')+':'+session:'',
    filter:ch=>!reasons.has(ch.id)
  }).map(p=>reasons.has(p.channel)?{...p,reason:reasons.get(p.channel)}:p);
  const plan=run(candidate);
  const pricedAll=hasCost(model);
  const compare=policies.map(policy=>{
    if(priced(policy)&&!pricedAll)return {policy,disabled:'missing_cost'};
    const result=(policy===candidate.policy?plan:run({...candidate,policy})).filter(p=>!p.reason);
    const first=result[0];
    return {policy,first:first?.channel,second:candidate.attempts>1?result[1]?.channel:undefined,
      count:result.length,share:first?.share,breach:first?.breach,cold:first?.cold};
  });
  return {at:ts,version:model.version,plan,compare,stream,network:access.network,enabled:model.enabled,
    attempts:model.attempts,policy:candidate.policy,tuning:candidate.tuning,published:model.policy,receipt:invoice(model.rate,sample)};
}
