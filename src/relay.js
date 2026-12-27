import { check, Fault, now, modelName, json, str, id } from './lib.js';
import { getModel, expandLanes } from './catalog.js';
import { admit, complete, authorise } from './ledger.js';
import { incoming, outgoing, prepare, rated } from './protocol.js';
import { transcriptText } from './uploads.js';
import { bindContext, mapResponse, remember } from './continuity.js';
import { protect,allowedLanes } from './policy.js';
import { acceptTask } from './jobs.js';
import { taskId } from './video.js';
import { firstWait, requestPlan, priceCheck } from './capabilities.js';
import { preferred } from './preferences.js';
import { upstreamJSON } from './transport.js';
import { streamReply, streamFailure } from './stream.js';
import { speed } from './performance.js';
import { totalIn } from './money.js';
import { permitted } from './teams.js';

const failover = new Set([401,403,404,429,500,502,503,529]);
const refused = new Set(['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE']);
export function sendJSON(res, code, value) {
  if (res.destroyed || res.writableEnded) return;
  const b = Buffer.from(json(value));
  res.writeHead(code, { 'content-type':'application/json; charset=utf-8', 'content-length':b.length });
  res.end(b);
}
function retryDelay(res) {
  const v = res.headers['retry-after'];
  const n = Number(v);
  return Math.min(300000, (n > 0 && Number.isFinite(n) ? n * 1000 : Math.max(0, Date.parse(v) - now())) || 10000);
}
async function binary(res) {
  const chunks = [];
  let size = 0;
  for await (const b of res) {
    size += b.length;
    check(size <= 32 * 1024 * 1024, '上游返回文件过大', 'invalid_response', 502);
    chunks.push(b);
  }
  check(size, '上游返回文件为空', 'invalid_response', 502);
  return Buffer.concat(chunks);
}
function upstreamStatus(code) {
  if ([401,403,404].includes(code)) return 502;
  if (code >= 400 && code < 500) return code;
  return code === 504 ? 504 : 502;
}
function errorForStatus(code) {
  return new Fault(upstreamStatus(code), 'upstream_' + code, '上游未完成请求，HTTP ' + code);
}

function reserve(ctx, request, res, input, token, job) {
  const { db, router } = ctx;
  check(!res?.destroyed,'客户端已断开','client_cancelled',499);
  const key=job?job.identity():authorise(db,token,request.nicePeer);
  if(key.grace)res?.setHeader('x-niceapi-key-retire-at',new Date(key.grace.expires).toISOString());
  const { endpoint, body } = input;
  const alias = modelName(input.alias ?? body.model);
  const config=getModel(db,alias);
  check(config?.enabled && permitted(key,alias), '该模型不可用或未授权', 'model_not_found', 404);
  const redactions=protect(key,endpoint,body);
  const req=prepare(config,endpoint,body,input.stream);
  if(redactions){
    req.redactions=redactions;
    res?.setHeader('x-niceapi-redactions',String(Object.values(redactions).reduce((a,b)=>a+b,0)));
  }
  req.retiring=!!key.grace;
  if(input.entries)req.entries=input.entries;
  const model=preferred(rated(config,req),request.headers);
  const lanes = bindContext(db,key,model,req,allowedLanes(key,expandLanes(db,model)));
  check(lanes.length,'该模型不可用或未授权','model_not_found',404);
  const session = request.headers['x-niceapi-session'];
  const seed = key.id + ':' + (session ? str(session,'会话标识',160) : '');
  priceCheck(request.headers,model,req);
  const {candidates:choices}=requestPlan(router,model,lanes,req,{seed});
  check(choices.length, '暂无符合协议且可用的线路', 'no_route', 503);
  const rid = res?.getHeader('x-request-id') || id('req');
  res?.setHeader('x-request-id', rid);
  res?.setHeader('x-niceapi-price-version',String(model.priceId));
  if(request.headers['x-niceapi-preference'])res?.setHeader('x-niceapi-preference',request.headers['x-niceapi-preference']);
  const ticket = admit(db, { key, model, endpoint, stream:req.stream, input:req.input, output:req.output, requestId:rid, idem:request.headers['idempotency-key'] });
  job?.start(ticket);
  return {req,model,choices,lanes,ticket,rid,key};
}

// A rejected first attempt can span an access revocation or a change to the
// privacy policy. Never forward the already prepared payload under new rules.
function recheck(db,request,token,key,model,lane,job) {
  const live=job?job.identity(true):authorise(db,token,request.nicePeer);
  const config=getModel(db,model.name);
  check(live.id===key.id&&live.project===key.project&&config?.enabled&&permitted(live,model.name)&&allowedLanes(live,[lane]).length,
    '请求期间访问范围已变更，已停止切换线路','access_changed',403);
  check(config.version===model.version&&json(live.rules.protection)===json(key.rules.protection),
    '调用期间配置已更新，请使用新配置重新发起请求','configuration_changed',409);
}

export async function relay(ctx, request, res, input, token, job) {
  const { db, router } = ctx;
  const {endpoint}=input;
  const video=endpoint==='video';
  const {req,model,choices,lanes,ticket,rid,key}=await db.write(()=>reserve(ctx,request,res,input,token,job));
  const ctrl = new AbortController();
  const close = () => { if (!res.writableFinished) ctrl.abort(); };
  res?.once('close', close);
  if (res?.destroyed) ctrl.abort();
  const trail = [];
  const wait=firstWait(model,req,choices);
  let lastError = new Fault(503,'no_route','没有空闲线路');
  let final = { status:'failed', error:lastError.code, code:503, trail };
  let response;
  try {
    for (const option of choices) {
      if (trail.length>=model.attempts) break;
      const lane = lanes.find(l=>l.channel === option.channel);
      const channel = lane.target;
      // Recheck the config before sending a retry to a second provider.
      if (trail.length) {
        try {recheck(db,request,token,key,model,lane,job);}
        catch(error) {
          lastError=error instanceof Fault?error:new Fault(503,'retry_unavailable','暂时无法核实访问权限，已中止切换');
          final.error=lastError.code;final.code=lastError.status;
          break;
        }
        if(!db.get('SELECT 1 FROM channels WHERE id=? AND enabled=1 AND archived=0 AND version=?',channel.id,channel.version))continue;
      }
      const slot={tokens:req.input+req.output};
      if (!router.acquire(channel,slot)) continue;
      const started = now();
      const timer = AbortSignal.timeout(channel.timeout * 1000);
      const early=wait&&trail.length===0?new AbortController():null;
      const signal = AbortSignal.any(early?[timer,ctrl.signal,early.signal]:[timer,ctrl.signal]);
      const state = { delivered:false, started:false, finalUsage:false };
      const deadline=early?setTimeout(()=>{if(!state.started)early.abort();},wait):null;
      deadline?.unref();
      const attempt = { id:channel.id, name:channel.name, version:channel.version, priority:option.priority, upstream:lane.upstream,
        policy:model.policy, share:option.share, flags:option.flags, exploring:option.exploring, cold:option.cold, rank:option.rank };
      trail.push(attempt);
      if(early)attempt.firstLimit=wait;
      if(req.retiring)attempt.retiring=true;
      if(request.headers['x-niceapi-preference'])attempt.preference=request.headers['x-niceapi-preference'];
      if(req.redactions)attempt.redactions=req.redactions;
      const shared = { channel, upstream:lane.upstream, wholesale:req.counting||trail.some(a=>a.uncertainCost)?null:lane.cost, trail };
      let health = 'ignore', retryAfter = 0, responseStream, dispatched = false;
      try {
        const target = outgoing(req, lane);
        if(target.bridge)attempt.bridge=target.bridge;
        const apiKey = db.vault.open(channel.secret, channel.id);
        signal.throwIfAborted();
        dispatched = true;
        responseStream = await ctx.client.send(channel, apiKey, target.path, target.body, signal);
        attempt.http = responseStream.statusCode;
        if (attempt.http < 200 || attempt.http >= 300) {
          if (attempt.http === 429) retryAfter = retryDelay(responseStream);
          throw errorForStatus(attempt.http);
        }
        if (req.stream) {
          check(String(responseStream.headers['content-type']).toLowerCase().includes('text/event-stream'), '上游未返回事件流', 'invalid_stream', 502);
          await streamReply(req,channel,responseStream,res,ticket,signal,state,target.bridge);
        } else if(video){
          state.remoteTask=taskId(await upstreamJSON(responseStream));
        } else if(transcriptText(req)) {
          const mime=String(responseStream.headers['content-type']||'').split(';')[0].trim().toLowerCase();
          check(['text/plain','application/x-subrip','text/srt','text/vtt'].includes(mime),'无效字幕或转写格式','invalid_response',502);
          const body=await binary(responseStream);
          const start=body.subarray(0,512).toString('utf8').trimStart();
          check(!/^(?:<!doctype|<html\b|\{\s*"error"\s*:)/i.test(start),'上游未返回转写文本','invalid_response',502);
          response={type:'text/plain; charset=utf-8',body};
        } else if (endpoint === 'speech') {
          const mime = String(responseStream.headers['content-type'] || '').split(';')[0];
          check(/^audio\/[a-z0-9.+-]+$|^application\/octet-stream$/i.test(mime),'无效音频类型','invalid_response',502);
          response = { type:mime, body:await binary(responseStream) };
        } else {
          const answer = incoming(req,channel,await upstreamJSON(responseStream),rid,target.bridge);
          mapResponse(req,state,answer.payload);
          state.usage = answer.usage;
          state.returned = answer.returned;
          response = { body:answer.payload };
        }
        if(!state.remoteTask)signal.throwIfAborted();
        health = req.counting?'ignore':'ok';
        attempt.outcome = 'ok';
        final = { ...shared, status:'ok', code:200, usage:state.usage, returned:state.returned, ttft:state.ttft ?? null,remoteId:state.remoteId,tail:state.tail,remoteTask:state.remoteTask };
        break;
      } catch (error) {
        const canceled = ctrl.signal.aborted;
        const timeout = timer.aborted;
        const expired=early?.signal.aborted&&!state.started&&!canceled;
        const stalled=!!early&&!state.started&&(expired||error.code==='empty_response');
        if(stalled&&dispatched)attempt.uncertainCost=true;
        const beforeConnect = refused.has(error.code) || error.code === 'unsafe_url' || error.code === 'blocked_origin';
        const directFailure = attempt.http != null && (attempt.http < 200 || attempt.http >= 300);
        const ambiguousTask=video&&dispatched&&!beforeConnect&&(!directFailure||attempt.http>=500||attempt.http===408);
        const definite = !ambiguousTask&&(!dispatched || directFailure || beforeConnect || error.code === 'error_envelope' || error.code === 'stream_error' && !state.started);
        const retryable = !ambiguousTask&&!canceled && (!timeout||expired) && !state.started &&
          (stalled || failover.has(attempt.http) || refused.has(error.code) || error.code === 'stream_error' || error.code === 'error_envelope');
        if (canceled) lastError = new Fault(499, 'client_cancelled','客户端取消请求');
        else if(expired)lastError=new Fault(504,'first_content_timeout','首条线路没有在等待上限内返回有效内容');
        else if (timeout) lastError = new Fault(504, 'upstream_timeout','上游超时');
        else if (error instanceof Fault) lastError = error;
        else lastError = new Fault(502, beforeConnect ? 'connection_failed' : 'upstream_io','与上游通信失败');
        health = canceled ? 'cancel' : retryable || lastError.status >= 500 ? 'failed' : 'ignore';
        const more = retryable && trail.length < model.attempts && option!==choices.at(-1);
        attempt.outcome = more ? 'retry' : canceled ? 'cancelled' : 'stop';
        attempt.error = lastError.code;
        final = { ...shared, status:canceled ? 'cancelled' : state.started ? 'partial' : 'failed', error:lastError.code,
          code:lastError.status, usage:state.finalUsage ? state.usage : null, delivered:state.delivered,
          uncertain:!definite, returned:state.returned, ttft:state.ttft };
        if (!more) break;
      } finally {
        if(deadline)clearTimeout(deadline);
        attempt.elapsed = now() - started;
        if (responseStream && !responseStream.complete) responseStream.destroy();
        attempt.ttft=state.ttft==null?null:Math.max(0,ticket.ts+state.ttft-started);
        attempt.tps=speed(state);
        attempt.sample=health;
        const actual=state.usage && (state.finalUsage || !req.stream) ? totalIn(state.usage)+state.usage.output :
          !dispatched || [401,403,404,429].includes(attempt.http) ? 0 : null;
        router.finish(channel.id,health,attempt.ttft??attempt.elapsed,retryAfter,{
          upstream:lane.upstream,slot,actual,tps:attempt.tps,elapsed:attempt.elapsed,stream:req.stream,latency:attempt.ttft
        });
      }
    }
  } finally {
    if (trail.at(-1)?.outcome==='retry') trail.at(-1).outcome='stop';
    res?.off('close', close);
    const result = await db.write(()=>{
      if(final.remoteTask)return acceptTask(ctx,ticket,req,final);
      remember(db,req,final);
      const receipt=complete(db,ticket,final);
      // Queued responses and their debit share one durable commit.
      job?.finish(ticket,receipt,final,response?.body,lastError);
      return receipt;
    });
    if(final.remoteTask){
      response={body:{id:result.id,status:'queued',request_id:rid}};
      ctx.jobs.schedule();
    }
    if (res && !res.headersSent && !res.destroyed) {
      res.setHeader('x-niceapi-charge-nano-usd', String(result.charged));
      res.setHeader('x-niceapi-status', result.status);
    }
  }
  if (job || res.destroyed) return;
  if (final.status !== 'ok') {
    if (res.headersSent) { res.end(streamFailure(endpoint, lastError.code, rid)); return; }
    throw lastError;
  }
  if (req.stream) res.end(final.tail);
  else if (response.type) {
    res.writeHead(200, { 'content-type':response.type, 'content-length':response.body.length });
    res.end(response.body);
  } else sendJSON(res,200,response.body);
}
