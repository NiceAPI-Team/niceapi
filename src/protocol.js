import { check, choice, integer, list, record, str, Fault, id } from './lib.js';
import { readUsage, totalIn,selectModel } from './money.js';
import { buildUpload, uploads } from './uploads.js';
import {arkPath,videoInput} from './video.js';
import {geminiVector,validateVectors,vectorTarget,vectorReply} from './vectors.js';
import {adaptRequest,adaptResult} from './openai-format.js';

const paths = { chat: '/chat/completions', messages: '/messages', responses: '/responses', embedding: '/embeddings',
  rerank: '/rerank', image: '/images/generations', speech: '/audio/speech',video:arkPath,
  transcription:'/audio/transcriptions', translation:'/audio/translations', imageEdit:'/images/edits',
  moderation:'/moderations', completion:'/completions', countMessages:'/messages/count_tokens', countResponses:'/responses/input_tokens' };
export const endpoints = new Map(Object.entries(paths).map(([k,v]) => ['/v1' + v, k]));
const aliasKind = { embedContent:'embedding',batchEmbedContents:'embedding',messages:'chat', generate:'chat', countMessages:'chat', countGenerate:'chat', countResponses:'responses' };
const counters=new Set(['countMessages','countGenerate','countResponses']);
export const modelKinds=['chat','embedding','image','rerank','speech','responses','completion','moderation','video',...uploads];
export const flatKinds=new Set(['image','speech','rerank','moderation','video',...uploads]);
const unsupported = message => { throw new Fault(400, 'unsupported_conversion', message); };

export function supported(endpoint, provider) {
  if (endpoint === 'chat') return true;
  if (endpoint === 'messages' || endpoint==='countMessages') return provider === 'anthropic';
  if (geminiVector.has(endpoint) || endpoint === 'generate' || endpoint==='countGenerate') return provider === 'gemini';
  if(endpoint==='embedding')return provider==='openai'||provider==='gemini';
  return provider === 'openai';
}
export function prepare(model, endpoint, body, forcedStream) {
  record(body);
  const kind=aliasKind[endpoint]??endpoint;
  const counting=counters.has(endpoint);
  check(model.kind === kind || (model.kind === 'chat' && kind === 'responses'),
    '该模型与请求接口不匹配', 'wrong_endpoint', 400);
  if (counting) check(model.tuning?.allowCount,'管理员未启用此模型的原生计数','count_disabled',403);
  check(body.stream == null || typeof body.stream === 'boolean', 'stream 必须是布尔值');
  const stream = forcedStream ?? !!body.stream;
  if (stream) check(['chat','messages','generate','responses','completion'].includes(endpoint), '此接口不接受 stream');
  for (const key of ['max_tokens','max_completion_tokens','max_output_tokens']) {
    if (Object.hasOwn(body, key)) integer(body[key], key, 1, model.maxOutput);
  }
  if (body.n !== undefined) integer(body.n, 'n', 1, 1);
  let output = 0;
  if (endpoint==='video')videoInput(body);
  else if (endpoint==='completion') {
    check(body.prompt!=null,'需要 prompt');
    if (body.best_of!=null) integer(body.best_of,'best_of',1,1);
    check(body.max_completion_tokens==null && body.max_output_tokens==null,'请使用 max_tokens 设定补全上限');
    output=body.max_tokens??model.maxOutput;
  } else if (endpoint === 'chat' || endpoint === 'messages' || endpoint==='countMessages') {
    check(list(body.messages, 4096, 'messages').length, 'messages 不能为空');
    for (const m of body.messages) {
      choice(record(m).role, ['assistant','user','system','developer','tool','function'], '消息角色');
    }
    check(!(body.max_tokens && body.max_completion_tokens), '请只指定一种输出上限');
    output = body.max_completion_tokens ?? body.max_tokens ?? model.maxOutput;
  } else if (kind === 'responses') {
    check(body.input != null || body.previous_response_id || body.prompt, '需要 input、prompt 或 previous_response_id');
    output = body.max_output_tokens ?? model.maxOutput;
  } else if (endpoint==='countGenerate') {
    check((body.contents!=null)!==(body.generateContentRequest!=null),'请在 contents 和 generateContentRequest 中选择一种输入');
    check(list(body.contents??record(body.generateContentRequest).contents,4096,'contents').length,'contents 不能为空');
  } else if (endpoint === 'generate') {
    check(list(body.contents, 4096, 'contents').length, 'contents 不能为空');
    const cfg = record(body.generationConfig ?? {});
    if (cfg.candidateCount != null) integer(cfg.candidateCount, 'candidateCount', 1, 1);
    output = integer(cfg.maxOutputTokens ?? model.maxOutput, 'maxOutputTokens', 1, model.maxOutput);
  } else if (['embedding','speech','moderation'].includes(endpoint)) check(body.input != null, '需要 input');
  else if (endpoint === 'image') str(body.prompt?.replace?.(/[\r\n\t]/g, ' '), 'prompt', 50000);
  else if (endpoint === 'rerank') check(typeof body.query === 'string' && Array.isArray(body.documents), '需要 query 和 documents');
  if(kind==='embedding')validateVectors(model,endpoint,body);
  if (body.tools != null) list(body.tools, 256, 'tools');
  // Reserve against bytes, not an under-specified tokenizer. Remote media and
  // stateful handles can exceed it, so the final debit is bounded separately.
  const input = Buffer.byteLength(JSON.stringify(body)) + 128 + (body.messages?.length ?? 0) * 12;
  return { stream, output:counting?0:output, input, endpoint, body, vectorSize:kind==='embedding'?model.tuning?.vectorSize||0:0, alias: model.name, counting };
}

// A count is still an authenticated upstream request. Record it separately so
// it never changes generation usage, purchase cost or performance baselines.
export function rated(model,req) {
  if(model.rate.mode==='variants'){
    const b=req.body;
    if(req.endpoint==='video')return selectModel(model,b.resolution+':'+(b.generate_audio?'audio':'silent'),b.duration);
    check((b.size==null||typeof b.size==='string')&&(b.quality==null||typeof b.quality==='string'),'需要有效的尺寸和质量');
    return selectModel(model,(b.size??'auto')+':'+(b.quality??'auto'),1);
  }
  return req.counting ? {...model,rate:{mode:'free'}} : model;
}

function parts(content, provider) {
  if (content == null) return [];
  const items = Array.isArray(content) ? content : [{ type:'text', text:content }];
  return items.map(piece => {
    const p = record(piece);
    if (p.type === 'text' && typeof p.text === 'string') {
      if (provider === 'gemini') return { text:p.text };
      return { type:'text', text:p.text, ...(p.cache_control ? { cache_control:p.cache_control } : {}) };
    }
    if (p.type === 'image_url') {
      const link = p.image_url?.url;
      check(typeof link === 'string','图片地址无效');
      const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(link);
      if (provider === 'anthropic') {
        if (match) return { type:'image', source:{ type:'base64', media_type:match[1], data:match[2] } };
        check(link.startsWith('https://'), '图片需要 HTTPS 或支持的 data URL');
        return { type:'image', source:{ type:'url', url:link } };
      }
      if (match) return { inlineData:{ mimeType:match[1], data:match[2] } };
      unsupported('Gemini 格式转换只支持内嵌图片，请传 data URL');
    }
    unsupported('无法转换该消息类型，请使用厂商原生接口');
  });
}
function argumentsObject(call) {
  try { return record(JSON.parse(call.function.arguments || '{}')); }
  catch { throw new Fault(400,'bad_tool_arguments','工具调用参数须为有效 JSON 对象'); }
}
function fromChat(req, provider) {
  const b = req.body;
  const claude = provider === 'anthropic';
  if (b.response_format && b.response_format.type !== 'text' && (claude || b.response_format.type !== 'json_object')) unsupported('所选协议不支持该结构化输出，请切换原生接口');
  for (const field of ['logprobs','logit_bias','audio','modalities','prediction','web_search_options','parallel_tool_calls','reasoning_effort','functions','function_call','service_tier','seed','frequency_penalty','presence_penalty']) {
    if (b[field] != null) unsupported('协议转换不支持 ' + field + '，请使用原生接口');
  }
  const messages = [], system = [], callNames = new Map();
  const append = (role, blocks) => {
    const key = claude ? 'content' : 'parts';
    if (messages.at(-1)?.role === role) messages.at(-1)[key].push(...blocks);
    else messages.push({ role, [key]:blocks });
  };
  for (const m of b.messages) {
    if (['system','developer'].includes(m.role)) {
      const instructions = parts(m.content, provider);
      check(instructions.every(p => typeof p.text === 'string'), '系统消息只支持文本');
      system.push(...instructions);
    } else if (m.role === 'tool') {
      const name = callNames.get(m.tool_call_id);
      check(name, '工具返回未匹配到调用');
      const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
      append('user', [claude ? { type:'tool_result', tool_use_id:m.tool_call_id, content:text } :
        { functionResponse:{ name, response:{ result:text } } }]);
    } else {
      if (m.role === 'function') unsupported('请使用 tools 和 tool_calls');
      const blocks = parts(m.content, provider);
      for (const call of list(m.tool_calls ?? [], 256, 'tool_calls')) {
        const name = str(call?.function?.name, '函数名');
        const key = str(call?.id, '工具标识', 180);
        callNames.set(key, name);
        const input = argumentsObject(call);
        blocks.push(claude ? { type:'tool_use', id:key, name, input } : { functionCall:{ name, args:input } });
      }
      check(blocks.length, '消息不能为空');
      append(m.role === 'user' ? 'user' : claude ? 'assistant' : 'model', blocks);
    }
  }
  check(messages.length, '至少需要一条普通消息');
  const tools = (b.tools ?? []).map(t => {
    check(t?.type === 'function', '仅支持函数工具');
    const fn = record(t.function);
    if (fn.strict) unsupported('跨协议转换不保证严格的函数参数，请使用原生接口');
    return { name:str(fn.name, '函数名'), description:fn.description, [claude ? 'input_schema' : 'parameters']:fn.parameters || { type:'object', properties:{} } };
  });
  const toolChoice = b.tool_choice;
  const named = toolChoice?.function?.name;
  if (toolChoice && !named) choice(toolChoice, ['none','required','auto'], 'tool_choice');
  const stop = typeof b.stop === 'string' ? [b.stop] : b.stop;
  if (claude) return {
    messages, system:system.length ? system : undefined, max_tokens:req.output, stream:req.stream,
    temperature:b.temperature, top_p:b.top_p, stop_sequences:stop,
    tools:tools.length ? tools : undefined,
    tool_choice:named ? { type:'tool', name:named } : toolChoice ? { type:toolChoice === 'required' ? 'any' : toolChoice } : undefined
  };
  return {
    contents:messages, systemInstruction:system.length ? { parts:system } : undefined,
    generationConfig:{ maxOutputTokens:req.output, temperature:b.temperature, topP:b.top_p, stopSequences:stop,
      responseMimeType:b.response_format?.type === 'json_object' ? 'application/json' : undefined },
    tools:tools.length ? [{ functionDeclarations:tools }] : undefined,
    toolConfig:toolChoice ? { functionCallingConfig:{ mode:named || toolChoice === 'required' ? 'ANY' : toolChoice.toUpperCase(), allowedFunctionNames:named ? [named] : undefined } } : undefined
  };
}
export function outgoing(req, lane) {
  const provider = lane.target.provider;
  const upstream = lane.upstream;
  const { endpoint, stream, output } = req;
  const adapted=adaptRequest(req,lane);
  if(adapted)return adapted;
  if (uploads.has(endpoint)) return {path:paths[endpoint],body:buildUpload(req.entries,upstream),converted:false};
  if(provider==='gemini'&&(endpoint==='embedding'||geminiVector.has(endpoint)))return vectorTarget(req,lane);
  const converted = endpoint === 'chat' && provider !== 'openai';
  const body = converted ? fromChat(req, provider) : { ...req.body };
  if(req.chain?.remote)body.previous_response_id=req.chain.remote;
  let path = paths[endpoint];
  if (provider === 'gemini') {
    delete body.model;
    delete body.stream;
    if (endpoint==='countGenerate') {
      if (body.generateContentRequest) body.generateContentRequest={...body.generateContentRequest,model:'models/'+upstream};
      return {path:'/models/'+encodeURIComponent(upstream)+':countTokens',body,converted};
    }
    body.generationConfig = { ...body.generationConfig, maxOutputTokens:output };
    path = '/models/' + encodeURIComponent(upstream) + (stream ? ':streamGenerateContent?alt=sse' : ':generateContent');
  } else {
    body.model = upstream;
    if(endpoint==='embedding'&&req.vectorSize)body.dimensions=req.vectorSize;
    if (req.counting) return {path,body,converted};
    if (provider === 'anthropic') {
      path = '/messages';
      body.max_tokens = output;
    } else if (endpoint==='completion') {
      body.max_tokens=output;
      if(stream) body.stream_options={...body.stream_options,include_usage:true};
    } else if (endpoint === 'chat') {
      if (body.max_tokens == null && body.max_completion_tokens == null) {
        if (/^(o[134]|gpt-[5-9])/.test(upstream)) body.max_completion_tokens = output;
        else body.max_tokens = output;
      }
      if (stream) body.stream_options = { ...body.stream_options, include_usage:true };
    } else if (endpoint === 'responses') body.max_output_tokens = output;
  }
  return { path, body, converted };
}

export function chatUsage(u) {
  return u && { prompt_tokens:totalIn(u), completion_tokens:u.output, total_tokens:totalIn(u) + u.output,
    prompt_tokens_details:{ cached_tokens:u.read, cache_creation_tokens:u.write + u.write1h } };
}
export const stopReason = (reason, tool) => tool || reason === 'tool_use' ? 'tool_calls' :
  ['max_tokens','MAX_TOKENS'].includes(reason) ? 'length' :
  ['SAFETY','BLOCKLIST','PROHIBITED_CONTENT','RECITATION','refusal'].includes(reason) ? 'content_filter' : 'stop';

export function convertAnswer(provider, data) {
  const claude = provider === 'anthropic';
  const candidate = data?.candidates?.[0];
  const parts = claude ? data.content : candidate?.content?.parts;
  check(Array.isArray(parts) || candidate?.finishReason, '上游没有返回有效内容', 'bad_response', 502);
  const text = [], thinking = [], tools = [];
  for (const block of parts ?? []) {
    if (block.type === 'thinking' || block.thought) thinking.push(block.thinking ?? block.text ?? '');
    else if (block.text != null) text.push(block.text);
    else if (block.type === 'tool_use' || block.functionCall) {
      const fn = block.functionCall || block;
      tools.push({ id:fn.id || id('call'), type:'function', function:{ name:fn.name, arguments:JSON.stringify(fn.args ?? fn.input ?? {}) } });
    }
  }
  const message = { role:'assistant', content:text.join('') || (tools.length ? null : '') };
  if (tools.length) message.tool_calls = tools;
  if (thinking.length) message.reasoning_content = thinking.join('');
  return { message, finish_reason:stopReason(claude ? data.stop_reason : candidate?.finishReason, tools.length > 0) };
}

export function incoming(req, channel, data, requestId, bridge) {
  check(data && typeof data === 'object' && !data.error && data.type !== 'error' && data.status !== 'failed', '上游返回错误对象', 'error_envelope', 502);
  if (req.counting) {
    const count=req.endpoint==='countGenerate'?data.totalTokens:data.input_tokens;
    check(Number.isSafeInteger(count)&&count>=0,'计数接口未返回有效数量','bad_response',502);
    const payload={...data};
    if(data.model!=null)payload.model=req.alias;
    if(data.modelVersion!=null)payload.modelVersion=req.alias;
    return {payload};
  }
  const provider = channel.provider;
  const declared = data.model ?? data.modelVersion;
  const returned = typeof declared === 'string' ? declared.slice(0,150) : null;
  if(req.endpoint==='embedding'||geminiVector.has(req.endpoint))return {...vectorReply(req,provider,data),returned};
  const usage = readUsage(provider,data.usage??data.usageMetadata);
  if(bridge)return {payload:adaptResult(req,bridge,data,usage,requestId),usage,returned};
  let payload;
  if (req.endpoint === 'chat' && provider !== 'openai') {
    const choice = convertAnswer(provider, data);
    payload = { id:'chatcmpl-' + requestId, object:'chat.completion', created:Math.floor(Date.now()/1000), model:req.alias,
      choices:[{ index:0, ...choice }], ...(usage ? { usage:chatUsage(usage) } : {}) };
  } else {
    if (req.endpoint === 'chat') check(data.choices?.[0]?.message, '上游未返回聊天消息', 'bad_response', 502);
    if (req.endpoint === 'responses') check(data.object === 'response' || Array.isArray(data.output), '上游未返回 Responses 对象', 'bad_response', 502);
    if (['image','imageEdit'].includes(req.endpoint)) check(Array.isArray(data.data)&&data.data.some(p=>p?.url||p?.b64_json),'上游没有返回图片','bad_response',502);
    if (['transcription','translation'].includes(req.endpoint)) check(typeof data.text==='string','上游没有返回转写文本','bad_response',502);
    if (req.endpoint==='moderation') check(Array.isArray(data.results)&&data.results.length>0&&data.results.every(r=>typeof r?.flagged==='boolean'),'上游没有返回审核结果','bad_response',502);
    if (req.endpoint==='completion') check(typeof data.choices?.[0]?.text==='string','上游没有返回补全文本','bad_response',502);
    if (req.endpoint === 'rerank') check(Array.isArray(data.results), '上游没有返回排序结果', 'bad_response', 502);
    if (req.endpoint === 'messages') check(Array.isArray(data.content), '上游没有返回内容', 'bad_response', 502);
    if (req.endpoint === 'generate') check(data.candidates || data.promptFeedback, '上游没有返回候选项', 'bad_response', 502);
    payload = { ...data };
    if (data.model != null) payload.model = req.alias;
    if (data.modelVersion != null) payload.modelVersion = req.alias;
  }
  return { payload, usage, returned };
}
