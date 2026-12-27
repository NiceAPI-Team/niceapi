import { choice, integer, list, record, uniq, Fault, check } from './lib.js';
import { supported, outgoing } from './protocol.js';
import {wire} from './openai-format.js';
import { budget, ceiling } from './money.js';

const names=['tools','vision','structured','audio','stream'];
export const capabilityList=value=>uniq(list(value??[],names.length,'能力项')
  .map(v=>choice(v,names,'能力项')),'能力项');
export function constraints(value={}) {
  const limits=record(value);
  return {
    context:integer(limits.context??0,'上下文上限',0,100000000),
    output:integer(limits.output??0,'线路输出上限',0,1000000),
    exclude:capabilityList(limits.exclude)
  };
}

export function requirements(req) {
  const body=req.body;
  const set=new Set();
  if (req.stream) set.add('stream');
  if (body.tools?.length || body.functions?.length || body.tool_choice && body.tool_choice!=='none' || body.toolConfig) set.add('tools');
  if (body.audio || body.modalities?.includes?.('audio')) set.add('audio');
  const format=body.response_format?.type || body.text?.format?.type;
  if ((format && format!=='text') || body.generationConfig?.responseSchema || body.generationConfig?.responseJsonSchema ||
    body.generationConfig?.responseMimeType==='application/json' || body.output_config?.format) set.add('structured');
  const part=p=>{
    if (!p || typeof p!=='object') return;
    const mime=String(p.inlineData?.mimeType || p.fileData?.mimeType || p.inline_data?.mime_type || p.file_data?.mime_type || '');
    if (p.image_url || ['image','input_image'].includes(p.type) || mime.startsWith('image/')) set.add('vision');
    if (p.input_audio || p.type==='input_audio' || mime.startsWith('audio/')) set.add('audio');
    if (['function_call','function_call_output','tool_use','tool_result'].includes(p.type) || p.functionCall || p.functionResponse) set.add('tools');
  };
  if(req.endpoint==='embedContent')body.content.parts.forEach(part);
  if(req.endpoint==='batchEmbedContents')for(const row of body.requests)row.content.parts.forEach(part);
  const messages=body.messages??body.contents??body.input;
  if (Array.isArray(messages)) for(const message of messages) {
    part(message);
    if (message?.tool_calls?.length || message?.role==='tool') set.add('tools');
    const content=message?.content??message?.parts;
    if(Array.isArray(content)) for (const p of content) part(p);
  }
  return [...set];
}
export function constraintReason(lane,required,input,output) {
  const c=lane.constraints;
  if (!c) return '';
  if (c.context && input+output>c.context) return 'context_limit';
  if (c.output && output>c.output) return 'output_limit';
  const missing=c.exclude?.find(s=>required.includes(s));
  return missing ? 'no_'+missing : '';
}

// Validate conversions once per provider before reserving a budget. An
// incompatible provider may be skipped without consuming a retry slot or
// silently discarding a structured-output constraint.
const plainFields=new Set(['model','messages','stream','stream_options','max_tokens','max_completion_tokens',
  'temperature','top_p','n','stop','seed','frequency_penalty','presence_penalty','reasoning_effort','store']);
// A repeat may cost the operator money even when cancellation is immediate.
// Require explicit opt-in, a real alternate lane and a strictly text-only chat.
export function firstWait(model,req,candidates){
  const ms=model.tuning?.firstContentMs;
  if(!ms||!req.stream||req.endpoint!=='chat'||model.attempts<2||candidates.length<2)return 0;
  const body=req.body;
  if(body.store||Object.keys(body).some(key=>!plainFields.has(key)))return 0;
  if(body.stream_options&&Object.keys(body.stream_options).some(k=>k!=='include_usage'))return 0;
  return body.messages.every(m=>['system','developer','assistant','user'].includes(m.role)&&
    typeof m.content==='string'&&Object.keys(m).every(k=>k==='role'||k==='content'))?ms:0;
}
export function requestPlan(router,model,lanes,req,{seed='',preview=false}={}) {
  const checked=new Map();
  const required=requirements(req);
  let failure;
  const filter=(ch,lane)=>{
    if(!supported(req.endpoint,ch.provider))return false;
    if(lane.dialect==='chat'&&req.endpoint==='countResponses')return false;
    const destination=wire(req.endpoint,lane);
    const cross=destination!==req.endpoint;
    if(!cross&&(!['chat','embedding'].includes(req.endpoint)||ch.provider==='openai'))return true;
    const key=ch.provider+'-'+destination;
    if(!checked.has(key)){
      try{
        outgoing(req,lane);
        checked.set(key,true);
      }catch(e){
        if(!(e instanceof Fault))throw e;
        failure??=e;
        checked.set(key,false);
      }
    }
    return checked.get(key);
  };
  const plan=router.plan(model,lanes,{seed,preview,stream:req.stream,sample:{input:req.input,output:req.output},filter,required});
  const candidates=plan.filter(p=>!p.reason);
  const allIncompatible=plan.every(p=>['protocol','disabled','zero_weight'].includes(p.reason));
  if (!preview && !candidates.length && failure && allIncompatible) throw failure;
  if (!preview && !candidates.length && plan.some(p=>p.reason.startsWith('no_') || p.reason.endsWith('_limit')) &&
      plan.every(p=>['protocol','disabled','zero_weight'].includes(p.reason) || p.reason.startsWith('no_') || p.reason.endsWith('_limit'))) {
    throw new Fault(400,'capability_unavailable','该模型没有满足本次输入、输出上限和能力要求的线路，请调整参数或选择其他模型');
  }
  const byChannel=lanes.some(l=>l.dialect)?new Map(lanes.map(l=>[l.channel,l])):null;
  const conversions=!byChannel?[]:[...new Set(candidates.map(p=>wire(req.endpoint,byChannel.get(p.channel))).filter(v=>v!==req.endpoint))];
  return {plan,candidates,required,conversions,conversionIssue:!candidates.length&&allIncompatible?failure?.message:undefined};
}

export function priceCheck(headers,model,req,preview=false) {
  const version=headers['x-niceapi-price-version'];
  const max=headers['x-niceapi-max-usd'];
  if (version!=null) check(/^[1-9][0-9]{0,15}$/.test(version) && Number.isSafeInteger(+version),'价表版本应为正整数');
  const matches=version==null || Number(version)===model.priceId;
  const amount=max==null ? null : budget(max);
  check(max==null || amount!=null,'单次费用上限不能为空');
  const enough=amount==null || ceiling(model.rate,req.input,req.output)<=amount;
  if (!preview) {
    check(matches,'价表版本已变化，请重新预检','price_changed',409);
    check(enough,'单次预留超过指定的费用上限','request_limit_exceeded',402);
  }
  return {price_ok:matches,limit_ok:enough};
}
