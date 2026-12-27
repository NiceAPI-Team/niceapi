import { once } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import { check, Fault, id, now } from './lib.js';
import { readUsage } from './money.js';
import { chatUsage, convertAnswer, stopReason } from './protocol.js';
import { mapResponse } from './continuity.js';
import {responseEvents,chatEvents} from './openai-events.js';

const LIMIT = 4 * 1024 * 1024;
export async function* events(source) {
  const decoder = new StringDecoder('utf8');
  let buffer = '', event = '', data = [], size = 0;
  function line(text) {
    if (text === '') {
      const frame = data.length ? { event, data:data.join('\n') } : null;
      event = ''; data = []; size = 0;
      return frame;
    }
    if (text.startsWith(':')) return null;
    const at = text.indexOf(':');
    const field = at < 0 ? text : text.slice(0, at);
    const value = at < 0 ? '' : text.slice(at + 1).replace(/^ /,'');
    if (field === 'event') event = value;
    if (field === 'data') {
      size += value.length + 1;
      check(size <= LIMIT, '单条流式消息过大', 'invalid_stream', 502);
      data.push(value);
    }
    return null;
  }
  for await (const part of source) {
    buffer += decoder.write(part);
    let pos = 0;
    for (;;) {
      const next = buffer.indexOf('\n', pos);
      if (next < 0) break;
      const frame = line(buffer.slice(pos,next).replace(/\r$/, ''));
      if (frame) yield frame;
      pos = next + 1;
    }
    buffer = buffer.slice(pos);
    check(buffer.length <= LIMIT, '流式消息过大', 'invalid_stream', 502);
  }
  buffer += decoder.end();
  if (buffer) line(buffer.replace(/\r$/,''));
  const frame = line('');
  if (frame) yield frame;
}

export function eventText(event, data) {
  return (event && /^[\w.-]{1,120}$/.test(event) ? 'event: ' + event + '\n' : '') + 'data: ' +
    (data === '[DONE]' ? data : JSON.stringify(data)) + '\n\n';
}
export async function sendChunk(res, text, signal) {
  signal.throwIfAborted();
  if (!res.write(text)) await once(res, 'drain', { signal });
}

function capturedOutput(data, endpoint) {
  if (endpoint==='completion') return !!data.choices?.[0]?.text;
  if (endpoint === 'messages') return !!(data.delta?.text || data.delta?.thinking || data.delta?.partial_json ||
    data.content_block?.text || data.content_block?.type === 'tool_use');
  if (endpoint === 'generate') return !!data.candidates?.some(c => c.content?.parts?.some(p=>p.text || p.functionCall || p.inlineData));
  if (endpoint === 'responses') return !!(data.type?.endsWith?.('.delta') && data.delta || data.type === 'response.output_item.done');
  const delta = data.choices?.[0]?.delta;
  return !!(delta?.content || delta?.reasoning || delta?.reasoning_details?.length || delta?.function_call || delta?.images?.length || delta?.reasoning_content || delta?.tool_calls?.length || delta?.audio || delta?.refusal);
}

function observe(state, provider, data) {
  const model = data.message?.model ?? data.response?.model ?? data.model ?? data.modelVersion;
  if (typeof model === 'string') state.returned = model.slice(0,150);
  if (provider === 'anthropic') {
    const u = data.message?.usage ?? data.usage;
    if (u) {
      // Both events are cumulative snapshots. Preserve fields left out by the delta.
      state.raw = { ...state.raw, ...u };
      state.usage = readUsage(provider, state.raw);
      if (data.type === 'message_delta' && u.output_tokens != null && state.usage) state.finalUsage = true;
    }
  } else {
    if (data.candidates?.[0]?.finishReason || data.choices?.[0]?.finish_reason) state.finished=true;
    const u = data.usage ?? data.response?.usage ?? data.usageMetadata;
    if (u) {
      state.usage = readUsage(provider, u);
      const complete = provider==='gemini' ? state.finished :
        data.response ? ['response.completed','response.incomplete'].includes(data.type) :
        state.finished || Array.isArray(data.choices) && !data.choices.length;
      state.finalUsage = !!state.usage && !!complete;
    }
  }
}

function claudeDelta(s, data) {
  const { type, content_block:block, delta } = data;
  switch (type) {
    case 'message_start': return { role:'assistant', content:'' };
    case 'content_block_start':
      if (block?.type === 'tool_use') {
        const index = s.tools.size;
        s.tools.set(data.index, index);
        return { tool_calls:[{ index, id:block.id, type:'function', function:{ name:block.name, arguments:'' } }] };
      }
      if (block?.text) return { content:block.text };
      break;
    case 'content_block_delta':
      if (delta?.type === 'text_delta') return { content:delta.text };
      if (delta?.type === 'thinking_delta') return { reasoning_content:delta.thinking };
      if (delta?.type === 'input_json_delta') {
        check(s.tools.has(data.index), '工具片段缺少起始事件', 'invalid_stream', 502);
        return { tool_calls:[{ index:s.tools.get(data.index), function:{ arguments:delta.partial_json } }] };
      }
      break;
    case 'message_delta': if (delta?.stop_reason) s.reason = stopReason(delta.stop_reason, s.tools.size);
  }
  return null;
}
function geminiDelta(s, data) {
  const candidate = data.candidates?.[0];
  if (!candidate) return null;
  const { message, finish_reason } = convertAnswer('gemini', data);
  if (candidate.finishReason) s.reason = s.tools.size ? 'tool_calls' : finish_reason;
  if (s.started) delete message.role;
  if (message.tool_calls) for (const call of message.tool_calls) {
    call.index = s.tools.size;
    s.tools.set(call.index, call.index);
  }
  if (!message.content && !message.tool_calls && !message.reasoning_content && !message.role) return null;
  return message;
}

// State is shared with the relay even when the client disconnects. We start
// downstream only on a parseable, forwardable event and never splice streams.
export async function streamReply(req, channel, upstream, downstream, ticket, signal, state, bridge) {
  const provider = channel.provider;
  const convert = req.endpoint === 'chat' && provider !== 'openai';
  const chat = req.endpoint === 'chat' || req.endpoint==='completion';
  const template = { id:'chatcmpl-' + ticket.requestId, object:'chat.completion.chunk', created:Math.floor(ticket.ts / 1000), model:req.alias };
  const s = { tools:new Map(), reason:null, started:false };
  let terminal = false, sawChoice = false;
  const chunk = (delta, finish = null) => ({ ...template, choices:[{ index:0, delta, finish_reason:finish }] });
  let preamble='',preambleCount=0;
  const send = async (event, data) => {
    const has=capturedOutput(data,req.endpoint);
    // A role or keepalive alone is not a completed Chat response. Keep a
    // bounded preamble until content, refusal or length termination arrives.
    if(req.endpoint==='chat'&&!state.started&&!has&&!['content_filter','length'].includes(data.choices?.[0]?.finish_reason)){
      if(data==='[DONE]')throw new Fault(502,'empty_response','上游仅返回空事件');
      preamble+=eventText(event,data);
      check(preamble.length<=65536&&++preambleCount<=64,'上游空事件过多','empty_response',502);
      s.started=true;
      return;
    }
    signal.throwIfAborted();
    if (!state.started) {
      downstream.writeHead(200, { 'content-type':'text/event-stream; charset=utf-8', 'cache-control':'no-cache, no-transform', 'x-accel-buffering':'no' });
      state.started = true;
    }
    await sendChunk(downstream,preamble+eventText(event, data), signal);
    preamble='';
    if (has) {
      state.delivered = true;
      state.lastOutput = now()-ticket.ts;
      state.ttft ??= state.lastOutput;
      state.fragments = (state.fragments??0)+1;
    }
    s.started = true;
  };
  const adapter=bridge==='chat'?responseEvents(req,ticket,send):bridge==='responses'?chatEvents(req,ticket,send):null;
  for await (const frame of events(upstream)) {
    if (frame.data === '[DONE]') {
      if (bridge==='chat'||!adapter&&provider==='openai'&&chat&&sawChoice)terminal=true;
      break;
    }
    let data;
    try { data = JSON.parse(frame.data); }
    catch { throw new Fault(502, 'invalid_stream', '上游流式事件不是有效 JSON'); }
    check(data && typeof data === 'object', '无效流式消息', 'invalid_stream', 502);
    if (data.type === 'ping') continue;
    observe(state, provider, data);
    if (frame.event === 'error' || data.error || data.type === 'error' || data.type === 'response.failed') {
      throw new Fault(502, 'stream_error', '上游流式响应中断');
    }
    if(adapter){
      terminal=await adapter.push(data);
      if(terminal)break;
      continue;
    }
    if (provider === 'anthropic') terminal = data.type === 'message_stop';
    if (provider === 'gemini' && data.candidates?.[0]?.finishReason) terminal = true;
    if(provider==='gemini'&&data.promptFeedback?.blockReason){
      terminal=true;
      if(convert)s.reason='content_filter';
    }
    if (req.endpoint === 'responses' && ['response.completed', 'response.incomplete'].includes(data.type)) terminal = true;
    if (convert) {
      const delta = provider === 'anthropic' ? claudeDelta(s,data) : geminiDelta(s,data);
      if (delta) await send('',chunk(delta));
    } else {
      if (data.model != null) data.model = req.alias;
      if (data.modelVersion != null) data.modelVersion = req.alias;
      if (data.message?.model != null) data.message.model = req.alias;
      if (data.response?.model != null) data.response.model = req.alias;
      if(req.endpoint==='responses'&&req.chain) {
        if(data.response)mapResponse(req,state,data.response);
        if(req.chain.store&&data.response_id!=null)data.response_id=req.chain.handle;
        if(req.chain.store&&terminal) {
          check(data.response&&state.remoteId,'上游缺少最终会话标识','invalid_response',502);
          state.tail=eventText(frame.event,data);
          if(!state.started){
            downstream.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform','x-accel-buffering':'no'});
            state.started=true;
          }
          break;
        }
      }
      if (chat) {
        check(Array.isArray(data.choices),'无效 Chat 流式事件','invalid_stream',502);
        if (data.choices.length) sawChoice = true;
        if (!data.choices.length && data.usage && req.body.stream_options?.include_usage !== true) continue;
      }
      await send(frame.event, data);
    }
    if (terminal && provider !== 'gemini') break;
  }
  if(req.endpoint==='chat'&&!state.started&&!adapter&&!(convert&&['length','content_filter'].includes(s.reason)))
    throw new Fault(502,'empty_response','上游在有效输出前结束');
  check(terminal, '上游未发送完整结束事件', 'truncated_stream', 502);
  if(!state.finalUsage)state.usage=null;
  if(adapter)return adapter.finish(state.usage);
  check(state.started||convert&&['length','content_filter'].includes(s.reason),'上游未发送有效回答','truncated_stream',502);
  if (convert) {
    await send('', chunk({}, s.reason ?? stopReason(null, s.tools.size)));
    if (req.body.stream_options?.include_usage && state.usage) await send('', { ...template, choices:[], usage:chatUsage(state.usage) });
  }
  if (chat) await send('', '[DONE]');
}

export function streamFailure(endpoint, code, requestId) {
  const error = { message:'上游流式响应未完成', type:'upstream_error', code, request_id:requestId };
  if (endpoint === 'messages') return eventText('error',{type:'error', error});
  if (endpoint === 'responses') return eventText('error',{type:'error', ...error});
  return eventText('',{error}) + (['chat','completion'].includes(endpoint) ? eventText('', '[DONE]') : '');
}
