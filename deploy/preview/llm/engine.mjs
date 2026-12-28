import {spawn} from 'node:child_process'
import {resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {randomBytes} from 'node:crypto'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'

export const general='lfm2.5-350m'
export const limit=256
const port=11472
const base='http://127.0.0.1:'+port
const token=randomBytes(24).toString('hex')
const auth={'authorization':'Bearer '+token}
let ready=false, closing=false, proc, restart
let retries=[]
function start(){
 const args=['--host','127.0.0.1','--port',String(port),'--model','model.gguf','--alias',general,
  '--threads','1','--threads-batch','1','--threads-http','2','--parallel','1','--n-gpu-layers','0',
  '--ctx-size','2048','--batch-size','96','--ubatch-size','48','--cache-ram','0','--no-repack',
  '--no-slots','--no-webui','--no-context-shift','--no-warmup','--offline',
  '--poll','0','--poll-batch','0','--temp','0.1','--top-k','50','--repeat-penalty','1.05','--predict',String(limit)]
 const dir=resolve('engine')
 // Only the loopback inference secret is inherited. No gateway credentials.
 const child=spawn(resolve(dir,'llama-server'),args,{cwd:dir,windowsHide:true,
  env:{PATH:process.env.PATH,LD_LIBRARY_PATH:dir,LLAMA_API_KEY:token,
    LANG:'C.UTF-8',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',MALLOC_ARENA_MAX:'2'},
  stdio:['ignore','ignore','pipe']})
 let ended=false,reason=''
 proc=child
 child.once('error',()=>{ended=true;reason='spawn error'})
 child.once('exit',(code,sig)=>{
  ended=true
  if(proc!==child)return
  ready=false
  if(closing)return
  console.error('General inference stopped',code??sig)
  retries=retries.filter(x=>Date.now()-x<300000)
  if(retries.length<2){
    retries.push(Date.now())
    restart=setTimeout(()=>start().catch(()=>console.error('Inference recovery failed')),3000)
  }
 })
 const lines=createInterface({input:child.stderr})
 lines.on('line',line=>{
  if(ready||closing||!line)return
  if(/invalid argument|unknown argument|unrecognized option|GLIBC_|error while loading shared libraries|failed to load model/i.test(line))
    reason=line.replaceAll(token,'***').replace(/[^-\w .:/]/g,'').slice(0,160)
 })
 return (async()=>{
  for(let i=0;i<450&&!closing;i++){
   if(ended)throw Error('llama-server startup failed '+reason)
   try {
    const res=await fetch(base+'/health',{headers:auth,signal:AbortSignal.timeout(2000)})
    if(res.ok&&(await res.json()).status==='ok'){ready=true; console.log('General model ready:',general);return}
    await res.body?.cancel()
   }catch{}
   await delay(200)
  }
  throw Error('Model startup timed out')
 })()
}
export async function startGeneral(){await start()}
export function stopGeneral(){
 closing=true
 clearTimeout(restart)
 if(proc&&proc.exitCode===null&&proc.signalCode===null)proc.kill('SIGTERM')
}
function fail(res,status,message) {
 res.writeHead(status,{'content-type':'application/json; charset=utf-8'})
 res.end(JSON.stringify({error:{type:'invalid_request_error',message}}))
}
export function toLlama(body) {
 const req=body||{}
 if(req.model!==general||!Array.isArray(req.messages)||!req.messages.length||req.messages.length>50)
  throw Error('请检查模型和对话轮数。')
 let length=0
 const messages=req.messages.map(m=>{
  if(!['system','assistant','user','developer'].includes(m?.role))throw Error('只支持文字消息。')
  const content=Array.isArray(m.content)&&m.content.every(c=>c?.type==='text'&&typeof c.text==='string')?
    m.content.map(c=>c.text).join('\n'):m.content
  if(typeof content!=='string')throw Error('只支持文字消息。')
  length+=content.length
  return {role:m.role==='developer'?'system':m.role,content}
 })
 if(!length||length>10000)throw Error('消息过长或为空，请缩短上下文。')
 if(req.tools?.length||req.n>1||req.response_format?.type&&req.response_format.type!=='text')
    throw Error('本线路支持单条文本回复。')
 const max_tokens=req.max_completion_tokens??req.max_tokens??limit
 if(!Number.isInteger(max_tokens)||max_tokens<1||max_tokens>limit)throw Error('输出上限为 256 tokens。')
 const stream=req.stream===true
 const out={model:general,messages,max_tokens,stream,cache_prompt:false,
  ...(stream?{stream_options:{include_usage:true}}:{})}
 for(const [key,lo,hi] of [['temperature',0,2],['top_p',0,1],['frequency_penalty',-2,2],['presence_penalty',-2,2],['seed',0,4294967295]]){
  const value=req[key]
  if(value==null)continue
  if(!Number.isFinite(value)||value<lo||value>hi)throw Error('请检查参数 '+key)
  out[key]=value
 }
 if(req.stop!=null){
  const stop=Array.isArray(req.stop)?req.stop:[req.stop]
  if(stop.length>4||stop.some(s=>typeof s!=='string'||s.length>128||!s.length))throw Error('停止词格式不正确。')
  out.stop=stop
 }
 return out
}
export async function respond(req,res) {
 if(!ready)return fail(res,503,'模型正在启动，请稍后重试。')
 let size=0
 const chunks=[]
 for await(const chunk of req){
  size+=chunk.length
  if(size>65536)return fail(res,413,'请缩短消息后重试。')
  chunks.push(chunk)
 }
 let params
 try {params=toLlama(JSON.parse(Buffer.concat(chunks).toString('utf8')))}
 catch(e){return fail(res,400,e instanceof SyntaxError?'消息格式错误':e.message)}
 const cancel=new AbortController()
 res.once('close',()=>cancel.abort())
 if(res.destroyed)return
 try{
  const llm=await fetch(base+'/v1/chat/completions',{
    method:'POST',redirect:'error',headers:{...auth,'content-type':'application/json'},
    body:JSON.stringify(params),signal:AbortSignal.any([cancel.signal,AbortSignal.timeout(210000)])})
  if(!llm.ok){
    await llm.body?.cancel()
    if(llm.status===400||llm.status===413)return fail(res,400,'本次对话超出模型的有效上下文或参数范围，请缩短消息重试。')
    return fail(res,502,'推理服务暂不可用。')
  }
  res.writeHead(200,{'content-type':params.stream?'text/event-stream; charset=utf-8':'application/json; charset=utf-8',
    'cache-control':'no-store, no-transform','x-accel-buffering':'no'})
  await pipeline(Readable.fromWeb(llm.body),res)
 }catch{
  if(res.headersSent||res.destroyed)res.destroy()
  else fail(res,503,'模型连接中断，请稍后重试。')
 }
}
