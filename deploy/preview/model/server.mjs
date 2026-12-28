import {general,respond} from '../llm/engine.mjs'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { generate, id, limits } from './infer.mjs'

function json(res, status, body) {
  res.writeHead(status, { 'content-type':'application/json; charset=utf-8','cache-control':'no-store' })
  res.end(JSON.stringify(body))
}
function error(res, status, message) {
  json(res,status,{error:{message,type:'invalid_request_error',code:'invalid_request'}})
}
async function reply(req, res) {
  if(req.method==='GET'&&req.url==='/general/v1/models')return json(res,200,{object:'list',data:[{id:general,object:'model',owned_by:'Liquid AI'}]})
  if(req.method==='POST'&&req.url==='/general/v1/chat/completions')return respond(req,res)
  if (req.method === 'GET' && req.url === '/v1/models') {
    return json(res,200,{object:'list',data:[{id,object:'model',owned_by:'niceapi'}]})
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return error(res,404,'Unknown route')
  const buffers=[]
  let size=0
  for await (const b of req) {
    size+=b.length
    if (size>65536) return error(res,413,'消息过长，请清空历史再试。')
    buffers.push(b)
  }
  let body
  try { body=JSON.parse(Buffer.concat(buffers).toString('utf8')) } catch { return error(res,400,'Invalid JSON') }
  if (body?.model!==id) return error(res,404,'Unknown model')
  const {messages, stream=false, temperature=0}=body
  const max=body.max_completion_tokens??body.max_tokens??limits.output
  if (!Array.isArray(messages)||!messages.length||messages.length>50||
      messages.some(m=>!['system','assistant','user','developer'].includes(m?.role)||typeof m.content!=='string')||
      messages.at(-1)?.role!=='user'||!messages.at(-1).content.trim()) return error(res,400,'请输入一条文字消息。')
  if (!Number.isInteger(max)||max<1||max>limits.output||!Number.isFinite(temperature)||temperature<0||temperature>2)
    return error(res,400,'请将输出上限设在 1 到 256 之间，温度设在 0 到 2 之间。')
  const input=messages.reduce((n,m)=>n+Array.from(m.content).length,0)
  if (input>limits.input) return error(res,400,'上下文超过 4096 个字符，请清空历史再试。')
  if (body.tools?.length || body.n>1) return error(res,400,'当前模型只支持单条中文文本回复。')
  const common={id:'chatcmpl-'+randomUUID(), model:id, created:Math.floor(Date.now()/1000),
    object:stream?'chat.completion.chunk':'chat.completion'}
  const chunk=(choices,extra={})=>res.write('data: '+JSON.stringify({...common,choices,...extra})+'\n\n')
  if(stream) {
    res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform','x-accel-buffering':'no'})
    chunk([{index:0,delta:{role:'assistant'},finish_reason:null}])
  }
  let text='', count=0, finish_reason='stop', part=''
  for (const c of generate(messages,temperature)) {
    if (res.destroyed) return
    if (count>=max){finish_reason='length';break}
    count++
    text+=c
    if (stream) {
      part+=c
      if (count===1||count%5===0) {
        chunk([{index:0,delta:{content:part},finish_reason:null}])
        part=''
        await setImmediate()
      }
    }
  }
  const usage={prompt_tokens:input, completion_tokens:count,total_tokens:input+count}
  if (!stream) return json(res,200,{...common,choices:[{index:0,message:{role:'assistant',content:text},finish_reason}],usage})
  if(part) chunk([{index:0,delta:{content:part},finish_reason:null}])
  chunk([{index:0,delta:{},finish_reason}])
  if (body.stream_options?.include_usage!==false) chunk([],{usage})
  res.end('data: [DONE]\n\n')
}
export async function startModel(port) {
  const server=createServer({requestTimeout:10000,headersTimeout:8000},(req,res)=>{
    reply(req,res).catch(()=>res.headersSent?res.destroy():error(res,500,'Model unavailable'))
  })
  server.maxConnections=8
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  return { origin:'http://127.0.0.1:'+server.address().port, stop:()=>{
    server.close()
    server.closeAllConnections()
  }}
}
