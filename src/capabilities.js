import { choice, integer, list, record, uniq, Fault, check } from './lib.js';
import { supported, outgoing } from './protocol.js';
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
export function requestPlan(router,model,lanes,req,{seed='',preview=false}={}) {
  const checked=new Map();
  const required=requirements(req);
  let failure;
  const filter=ch=>{
    if (!supported(req.endpoint,ch.provider)) return false;
    if (!['chat','embedding'].includes(req.endpoint) || ch.provider==='openai') return true;
    if (!checked.has(ch.provider)) {
      try {
        outgoing(req,{target:ch,upstream:'compatibility-check'});
        checked.set(ch.provider,true);
      } catch (e) {
        if (!(e instanceof Fault)) throw e;
        failure??=e;
        checked.set(ch.provider,false);
      }
    }
    return checked.get(ch.provider);
  };
  const plan=router.plan(model,lanes,{seed,preview,stream:req.stream,sample:{input:req.input,output:req.output},filter,required});
  const candidates=plan.filter(p=>!p.reason);
  const allIncompatible=plan.every(p=>['protocol','disabled','zero_weight'].includes(p.reason));
  if (!preview && !candidates.length && failure && allIncompatible) throw failure;
  if (!preview && !candidates.length && plan.some(p=>p.reason.startsWith('no_') || p.reason.endsWith('_limit')) &&
      plan.every(p=>['protocol','disabled','zero_weight'].includes(p.reason) || p.reason.startsWith('no_') || p.reason.endsWith('_limit'))) {
    throw new Fault(400,'capability_unavailable','该模型没有满足本次输入、输出上限和能力要求的线路，请调整参数或选择其他模型');
  }
  return {plan,candidates,required};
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
