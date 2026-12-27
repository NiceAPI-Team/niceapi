import http from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { extname } from 'node:path';
import { check, Fault, record, id, parse, periodStart, now, rand, str, modelName, choice } from './lib.js';
import { Store } from './store.js';
import { Router } from './router.js';
import { client } from './transport.js';
import { authorise, spent, budgetForecast } from './ledger.js';
import {keyWindows,externalWindow} from './windows.js';
import { visibleModels, expandLanes, getModel } from './catalog.js';
import { endpoints, prepare, rated } from './protocol.js';
import {geminiVector,vectorRoutes} from './vectors.js';
import { uploads, upload } from './uploads.js';
import { bindContext,forget } from './continuity.js';
import { videoPaths } from './video.js';
import { JobWorker,jobPage } from './jobs.js';
import { InventoryChecks } from './inventory.js';
import { clientAddress,compileNetworks,protect,allowedLanes } from './policy.js';
import { firstWait, requestPlan, priceCheck } from './capabilities.js';
import { preferred, preferences } from './preferences.js';
import { relay, sendJSON } from './relay.js';
import { manage } from './manage.js';
import { metrics, inspect } from './operations.js';
import { AlertCenter } from './alerts.js';
import { PriceCalendar } from './pricing.js';
import { destination } from './notify.js';
import {isStatusPath,serveStatus} from './status.js';
import { BatchQueue, batchRoute, isBatchPath } from './batches.js';
import {LaneMonitor} from './live-checks.js';
import { permitted } from './teams.js';
import { receipts } from './receipts.js';
import {ReportRunner} from './report-runner.js';
import {listRefunds} from './refunds.js';
import { openapi } from './openapi.js';
import { publicCoverage, planShare } from './subscriptions.js';
import {checkoutProvider,notifyCheckout} from './checkout.js';
import { same, sha } from './lib.js';
import { gzipSync } from 'node:zlib';
import { usd, ceiling } from './money.js';

const mimes = {'.js':'text/javascript; charset=utf-8','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
function assets() {
  const dir = new URL('../public/',import.meta.url);
  const entries = new Map();
  entries.set('/openapi.json',{type:'application/json; charset=utf-8',data:Buffer.from(JSON.stringify(openapi()))});
  for (const item of readdirSync(dir,{withFileTypes:true})) {
    const type = mimes[extname(item.name)];
    if (item.isFile() && type) entries.set('/'+item.name,{type,data:readFileSync(new URL(item.name,dir))});
  }
  return entries;
}
// Build once per immutable public asset. API responses, sessions and
// user-specific HTML never share these validators or compression buffers.
function serveAsset(req,res,asset) {
  const accepts=String(req.headers['accept-encoding']||'').toLowerCase().split(',');
  const gzip=accepts.some(part=>/^\s*gzip\s*(?:;\s*q\s*=\s*(?:1(?:\.0{0,3})?|0?\.(?!0{1,3}\s*$)\d{1,3})\s*)?$/.test(part));
  asset.tag??='W/"'+sha(asset.data)+'"';
  res.setHeader('etag',asset.tag);
  res.setHeader('vary','Accept-Encoding');
  res.setHeader('cache-control','private, no-cache');
  const tags=req.headers['if-none-match']?.split(',').map(v=>v.trim().replace(/^W\//,''));
  if(tags?.includes(asset.tag.slice(2))||tags?.includes('*')){
    res.writeHead(304);return res.end();
  }
  let body=asset.data;
  if(gzip&&body.length>=700&&/^(?:text\/|application\/json|image\/svg)/.test(asset.type)){
    body=asset.gzip??=gzipSync(body,{level:5});
    res.setHeader('content-encoding','gzip');
  }
  res.writeHead(200,{'content-type':asset.type,'content-length':body.length});
  res.end(req.method==='HEAD'?null:body);
}
const keyFrom = req => req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1] ?? req.headers['x-api-key'] ?? req.headers['x-goog-api-key'];

function getUsage(db,key) {
  const ts=now(),since=periodStart(ts,db.zone,key.period);
  function format(limit,params=[]) {
    const {spent:charged,held} = spent(db,params.length?'key=? AND model=?':'key=?',[key.id,...params],since);
    return {limit:usd(limit),spent:usd(charged),held:usd(held),remaining:limit==null?null:usd(Math.max(0,limit-charged-held))};
  }
  return {id:key.id,name:key.name,prefix:key.grace?.prefix??key.prefix,currency:'USD',zone:db.zone,period:key.period,since,
    expires:key.grace?.expires??key.expires,rotated:!!key.grace,
    ...format(key.budget),windows:keyWindows(db,key,ts).map(externalWindow),subscription:publicCoverage(db,key),models:Object.fromEntries(Object.entries(key.modelCaps).map(([name,cap])=>[name,format(cap,[name])]))};
}
function estimate(ctx,key,data,headers) {
  const body=record(data.request);
  const endpoint=choice(data.endpoint||'chat',[...endpoints.values(),'generate','countGenerate',...geminiVector],'接口');
  const name=modelName(data.model||body.model);
  const config=getModel(ctx.db,name);
  check(config?.enabled && permitted(key,name),'该模型不可用或未授权','model_not_found',404);
  const redactions=protect(key,endpoint,body);
  const req=prepare(config,endpoint,body);
  const model=preferred(rated(config,req),headers);
  const lanes=bindContext(ctx.db,key,model,req,allowedLanes(key,expandLanes(ctx.db,model)));
  check(lanes.length,'该模型不可用或未授权','model_not_found',404);
  const condition=priceCheck(headers,model,req,true);
  const session=headers['x-niceapi-session'];
  const seed=key.id+':'+(session?str(session,'会话标识',160):'');
  const {candidates,required,conversions,conversionIssue}=requestPlan(ctx.router,model,lanes,req,{preview:true,seed});
  const limit=ceiling(model.rate,req.input,req.output);
  const {funds,available,constraint}=budgetForecast(ctx.db,key,name);
  const covered=planShare(funds,limit);
  return {model:name,preference:headers['x-niceapi-preference']||'default',price_version:model.priceId,currency:'USD',reserve:usd(limit),available:usd(available),constraint,history_estimate:req.history??0,redactions,
    selection:model.rate.mode==='variant'?model.rate:undefined,
    ...condition,first_content_limit_ms:firstWait(model,req,candidates)||null,conversions,conversion_issue:conversionIssue,required,budget_ok:!funds.paused&&(available==null||limit<=available),route_available:candidates.length>0,input_estimate:req.input,max_output:req.output,
    subscription_reserve:usd(covered),wallet_reserve:usd(funds.wallet?Math.max(0,limit-covered):0)};
}
async function body(ctx,req,max,endpoint) {
  const type=req.headers['content-type'] || '';
  const form=uploads.has(endpoint)||endpoint==='batchFile';
  if (form) check(/^multipart\/form-data\s*;/i.test(type),'请使用 multipart/form-data','invalid_content_type',415);
  else check(/^application\/json(?:\s*;|$)/i.test(type),'请使用 application/json','invalid_content_type',415);
  check(!req.headers['content-encoding'] || req.headers['content-encoding']==='identity','不支持压缩请求','invalid_encoding',415);
  const cap = n=>check(n<=max,'请求体超过大小限制','payload_too_large',413);
  cap(Number(req.headers['content-length'] || 0));
  const chunks = [];
  let total = 0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    total+=chunk.length;
    cap(total);
    check(ctx.incoming+chunk.length<=ctx.incomingLimit,'同时上传的数据过多，请稍后重试','body_capacity',503);
    ctx.incoming+=chunk.length;
    req.niceBytes=total;
    chunks.push(chunk);
  }
  if (form) return upload(endpoint,Buffer.concat(chunks,total),type);
  if (endpoint==='checkout-notification')return Buffer.concat(chunks,total);
  let result;
  try { result = parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,total))); }
  catch { throw new Fault(400,'invalid_json','请输入有效的 UTF-8 JSON'); }
  return record(result);
}
function errorResponse(res,e,path) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) { res.end();return; }
  const rid = res.getHeader('x-request-id');
  if (!(e instanceof Fault)) {
    if (e.errcode===2067 || e.errcode===1555) e = new Fault(409,'conflict','名称或标识已存在');
    else {
      // Never log upstream bodies, URLs, API keys, prompts, or database values.
      console.error('[NiceAPI]',rid,'internal error',e.constructor?.name,e.code || '',e.stack?.split('\n').find(s=>/^\s+at .+\/src\/\w+.js:\d+/.test(s))?.trim() || '');
      e = new Fault(500,'internal_error','处理失败，请提供请求编号联系管理员');
    }
  }
  if (e.status===413 || e.code==='body_capacity') res.setHeader('connection','close');
  const error = { message:e.message, type:e.status===401?'authentication_error':e.status===429?'rate_limit_error':e.status<500?'invalid_request_error':'api_error',
    code:e.code,request_id:rid,original:e.original };
  if (e.required!=null) Object.assign(error,{currency:'USD',limit:usd(e.limit),available:usd(e.available),required:usd(e.required)});
  if(e.constraint)error.constraint=e.constraint;
  if (path?.startsWith('/v1/messages')) return sendJSON(res,e.status,{type:'error',error,request_id:rid});
  if (path?.startsWith('/v1beta/')||path?.startsWith('/v1beta1/')||path?.startsWith('/v1/publishers/google/')||path?.match(/:(?:batchEmbedContents|embedContent)$/)) return sendJSON(res,e.status,{error:{...error,reason:e.code,code:e.status,status:e.status===401?'UNAUTHENTICATED':e.status===429?'RESOURCE_EXHAUSTED':e.status>=500?'UNAVAILABLE':'INVALID_ARGUMENT'}});
  return sendJSON(res,e.status,{error});
}
function originSetting(origin) {
  let url;
  try { url=new URL(origin); } catch { throw new Error('服务地址需为完整的 http(s) origin'); }
  check(['http:','https:'].includes(url.protocol) && url.href===url.origin+'/','地址只能含协议、主机和端口');
  return url.origin;
}
function headers(ctx,req,res) {
  res.setHeader('x-request-id',id('req'));
  res.setHeader('x-content-type-options','nosniff');
  res.setHeader('x-frame-options','DENY');
  res.setHeader('referrer-policy','no-referrer');
  res.setHeader('cache-control','no-store');
  res.setHeader('cross-origin-resource-policy','same-origin');
  res.setHeader('permissions-policy','camera=(),microphone=(),geolocation=()');
  res.setHeader('content-security-policy',"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const host = req.headers.host;
  check(typeof host==='string' && host.length<=260 && !/[\s/?#\\@]/.test(host),'主机名无效','bad_host',400);
  const expected = ctx.origin || 'http://'+host;
  if (ctx.origin) check(host.toLowerCase()===new URL(ctx.origin).host,'请使用已配置的站点域名','bad_host',421);
  else check(/^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i.test(host),'外部访问请设置 NICEAPI_ORIGIN','bad_host',421);
  if (req.headers.origin) check(req.headers.origin===expected,'拒绝跨站访问','bad_origin',403);
  check(req.headers['sec-fetch-site']!=='cross-site' || req.method==='GET' && req.headers['sec-fetch-mode']==='navigate','拒绝跨站请求','bad_origin',403);
}
async function serve(ctx,req,res) {
  headers(ctx,req,res);
  check(/^(GET|HEAD|POST|DELETE)$/.test(req.method),'请求方法不支持','method_not_allowed',405);
  check(req.url.startsWith('/') && !req.url.startsWith('//') && !req.url.includes('\\'),'请求地址无效');
  const url = new URL(req.url,'http://localhost');
  const path = url.pathname;
  if(req.method==='DELETE')check(/^\/v1\/files\/[^/]+$/.test(path),'请求方法不支持','method_not_allowed',405);
  if(ctx.calendar.next!=null&&ctx.calendar.next<=now()&&!ctx.calendar.failed)ctx.calendar.ensure();
  if(ctx.calendar.failed&&req.method==='POST'&&(/^(?:\/v1\/|\/v1beta1?\/|\/api\/v3\/)/.test(path)))throw new Fault(503,'price_calendar_failed','调价计划暂时不可用，请稍后重试');
  if (path==='/healthz') return sendJSON(res,200,{ok:ctx.db.get('SELECT 1 ok').ok===1});
  if (path==='/webhooks/stripe'){
    check(ctx.checkout&&req.method==='POST','接口未启用','not_found',404);
    const bytes=await body(ctx,req,512*1024,'checkout-notification');
    return sendJSON(res,200,notifyCheckout(ctx,bytes,req.headers['stripe-signature']));
  }
  if(isStatusPath(path))return serveStatus(ctx,req,res,path);
  if (path==='/metrics' && ctx.metricsToken && req.method==='GET') {
    check(same(req.headers.authorization,'Bearer '+ctx.metricsToken),'需要指标读取令牌','invalid_api_key',401);
    const content=metrics(ctx);
    res.writeHead(200,{'content-type':'text/plain; version=0.0.4; charset=utf-8'});
    res.end(content);
    return;
  }
  const videoPath=videoPaths.find(v=>path===v||path.startsWith(v+'/'));
  if (path.startsWith('/api/') && !videoPath) {
    check(req.method!=='HEAD','请使用 GET 或 POST','method_not_allowed',405);
    const write=req.method==='POST';
    if (write) check(req.headers['x-niceapi']==='1','缺少 X-NiceAPI 请求头','bad_origin',403);
    const data = write ? await body(ctx,req,2*1024*1024) : null;
    const result = await manage(ctx,req,res,url,data);
    if (!res.writableEnded) sendJSON(res,200,result ?? {ok:true});
    return;
  }
  if (path.startsWith('/v1/') || path.startsWith('/v1beta/') || path.startsWith('/v1beta1/publishers/google/') || videoPath) {
    const token = keyFrom(req);
    req.nicePeer=clientAddress(req,ctx.trusted);
    const key = authorise(ctx.db,token,req.nicePeer);
    if(key.grace)res.setHeader('x-niceapi-key-retire-at',new Date(key.grace.expires).toISOString());
    if(isBatchPath(path))return batchRoute(ctx,req,res,url,key,token,body,estimate);
    if(videoPath){
      const handle=path.slice(videoPath.length+1);
      if(req.method==='GET')return sendJSON(res,200,jobPage(ctx.db,key,handle,url.searchParams));
      check(path===videoPath&&req.method==='POST','任务路径或请求方法无效','method_not_allowed',405);
      return relay(ctx,req,res,{endpoint:'video',body:await body(ctx,req,ctx.maxBody)},token);
    }
    if (path==='/v1/responses/forget' && req.method==='POST') {
      const data=await body(ctx,req,4096);
      return sendJSON(res,200,forget(ctx.db,authorise(ctx.db,token,req.nicePeer),data.id));
    }
    if (path==='/v1/estimate' && req.method==='POST') {
      const data=await body(ctx,req,ctx.maxBody);
      return sendJSON(res,200,estimate(ctx,authorise(ctx.db,token,req.nicePeer),data,req.headers));
    }
    if (req.method==='GET') {
      if (path==='/v1/usage') return sendJSON(res,200,getUsage(ctx.db,key));
      if (path==='/v1/refunds') return sendJSON(res,200,listRefunds(ctx.db,key,url.searchParams));
      if(path==='/v1/requests'||path.startsWith('/v1/requests/'))return sendJSON(res,200,receipts(ctx.db,key,path,url.searchParams,req.headers));
      if (path==='/v1/models' || path==='/v1beta/models' || path.startsWith('/v1/models/') || path.startsWith('/v1beta/models/')) {
        const available=visibleModels(ctx.db,key);
        const render=(models,beta=false)=>{
          if(path.endsWith('/models') && path.split('/').length===3) return sendJSON(res,200,beta?{models}:{object:'list',data:models});
          let name;
          try { name=decodeURIComponent(path.split('/').slice(3).join('/')); } catch { throw new Fault(400,'invalid_model','模型名编码无效'); }
          const item=models.find(m=>beta?m.name==='models/'+name:m.id===name);
          check(item,'该模型不可用或未授权','model_not_found',404);
          return sendJSON(res,200,item);
        };
        if (path.startsWith('/v1beta/')) {
          const candidates=available.filter(m=>['chat','embedding'].includes(m.kind)&&allowedLanes(key,expandLanes(ctx.db,m)).some(l=>l.target?.enabled && l.weight && l.target.provider==='gemini'));
          return render(candidates.map(m=>({name:'models/'+m.name,displayName:m.name,...(m.kind==='embedding'?{}:{outputTokenLimit:m.maxOutput}),
            supportedGenerationMethods:m.kind==='embedding'?[...geminiVector]:['generateContent','streamGenerateContent',...(m.tuning?.allowCount?['countTokens']:[])]})),true);
        }
        return render(available.map(m=>({id:m.name,object:'model',created:Math.floor(m.created/1000),owned_by:'niceapi',kind:m.kind,max_output_tokens:m.maxOutput,
          native_count:!!m.tuning?.allowCount&&['chat','responses'].includes(m.kind),continuation_hours:m.tuning?.continuationHours??0,
          ...(m.kind==='embedding'?{dimensions:m.tuning.vectorSize||null}:{}),
          routing_preferences:preferences(m),
          pricing:{currency:'USD',unit:m.rate.mode==='tokens'?'1M tokens':'request',version:m.priceId,...m.rate}})));
      }
    }
    const prefix=vectorRoutes.find(v=>path.startsWith(v));
    const vector=prefix&&path.slice(prefix.length).match(/^(.+):(embedContent|batchEmbedContents)$/);
    const match=vector||path.match(/^\/v1beta\/models\/(.+):(generateContent|streamGenerateContent|countTokens)$/);
    const endpoint=vector?vector[2]:match?(match[2]==='countTokens'?'countGenerate':'generate'):endpoints.get(path);
    check(req.method==='POST' && endpoint,'未找到中转接口','not_found',404);
    const data=await body(ctx,req,ctx.maxBody,endpoint);
    const input=uploads.has(endpoint)?{endpoint,...data}:{endpoint,body:data};
    if (match) {
      try { input.alias=decodeURIComponent(match[1]); } catch { throw new Fault(400,'invalid_model','模型名编码无效'); }
      input.stream=match[2]==='streamGenerateContent';
    }
    return relay(ctx,req,res,input,token);
  }
  const asset = ctx.static.get(path==='/'?'/index.html':path);
  check(asset && req.method!=='POST','页面不存在','not_found',404);
  return serveAsset(req,res,asset);
}
export function createApp(opts={}) {
  const trusted=compileNetworks(opts.trusted);
  const allow = new Set((opts.allow||[]).map(originSetting));
  const origin=opts.origin?originSetting(opts.origin):null;
  check(!opts.demo || !origin,'演示模式仅支持本机访问');
  const setup=opts.setup ? str(opts.setup,'NICEAPI_SETUP_TOKEN',240,16) : rand();
  const metricsToken=opts.metricsToken?str(opts.metricsToken,'NICEAPI_METRICS_TOKEN',256,24):null;
  const dest=destination(opts);
  const checkout=checkoutProvider(opts,origin);
  const db=opts.db ?? new Store(opts);
  const ctx={db,checkout,allow,trusted,origin,secure:origin?.startsWith('https://') || false,
    setup:db.userCount()?null:setup,signins:new Map(),probes:new Set(),demo:!!opts.demo,metricsToken,
    client:client(allow,opts.demo),router:new Router(),static:assets(),maxBody:opts.maxBody??8*1024*1024,
    incoming:0,incomingLimit:opts.incomingLimit??128*1024*1024};
  db.recover();
  ctx.jobs=new JobWorker(ctx,opts);
  ctx.checks=new InventoryChecks(ctx);
  ctx.alerts=new AlertCenter(ctx,inspect,dest);
  ctx.calendar=new PriceCalendar(db);
  ctx.batches=new BatchQueue(ctx,opts);
  ctx.reports=new ReportRunner(db);
  ctx.router.observed.restore(db);
  ctx.monitor=new LaneMonitor(ctx);
  const pending=new Set();
  const server = http.createServer({requestTimeout:60000,headersTimeout:15000,maxHeaderSize:16*1024},(req,res)=>{
    const work=serve(ctx,req,res).catch(error=>{
      if (!req.complete && !req.destroyed) req.resume();
      errorResponse(res,error,req.url?.split('?')[0]);
    }).finally(()=>{ctx.incoming-=req.niceBytes||0;pending.delete(work);});
    pending.add(work);
  });
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 80;
  server.maxConnections = 2048;
  return {
    ctx,server,
    listen(port=0,host='127.0.0.1') {
      check(!opts.demo || host==='127.0.0.1','演示仅允许绑定本机');
      return new Promise((resolve,reject)=>{
        // A second listen after EADDRINUSE must not run the previous
        // ready callback and accidentally start background work twice.
        const failed=error=>{
          server.off('listening',ready);
          reject(error);
        };
        const ready=()=>{
          server.off('error',failed);
          ctx.jobs.schedule();
          ctx.checks.schedule();
          ctx.monitor.start();
          ctx.calendar.start();
          ctx.alerts.start();
          ctx.batches.start();
          resolve(origin||'http://'+(host.includes(':')?'['+host+']':host)+':'+server.address().port);
        };
        server.once('error',failed);
        server.once('listening',ready);
        try {server.listen(port,host);}
        catch(error){server.off('error',failed);failed(error);}
      });
    },
    async close() {
      ctx.calendar.close();
      await Promise.all([ctx.batches.close(),ctx.jobs.close(),ctx.checks.close(),ctx.monitor.close(),ctx.alerts.close()]);
      if (server.listening) await new Promise(resolve=>server.close(resolve));
      await Promise.allSettled(pending);
      await ctx.reports.close();
      ctx.client.close();
      if (!opts.db) db.close();
    }
  };
}
