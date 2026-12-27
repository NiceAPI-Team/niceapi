// A loopback-only provider for the interactive demo and socket-level tests.
// Nothing here is imported by the production server.
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { sendJSON } from '../src/relay.js';

const message = '你好，我是 NiceAPI 的本地模拟上游。你刚刚发起了一次真实的网关调用。打开「请求记录」，可以查看这次选路、首字延迟和每一项费用。';
const chatUsage = { prompt_tokens:120,completion_tokens:51,total_tokens:171,prompt_tokens_details:{cached_tokens:40} };
const claudeUsage = { input_tokens:75,output_tokens:51,cache_read_input_tokens:40,cache_creation_input_tokens:5,cache_creation:{ephemeral_5m_input_tokens:3,ephemeral_1h_input_tokens:2} };
const googleUsage = { promptTokenCount:120,cachedContentTokenCount:40,candidatesTokenCount:48,thoughtsTokenCount:3,totalTokenCount:171 };

export async function fixture({delay=0,capture=false,override}={}) {
  const calls = [];
  const tasks=new Map();
  let count = 0;
  async function handle(req,res) {
    const buf = [];
    for await (const chunk of req) buf.push(chunk);
    let body={};
    const files=[];
    if(req.headers['content-type']?.startsWith('multipart/form-data')) {
      const form=await new Response(Buffer.concat(buf),{headers:{'content-type':req.headers['content-type']}}).formData();
      for(const [key,v] of form) {
        if(typeof v==='string')body[key]=v;
        else files.push({key,name:v.name,size:v.size,type:v.type});
      }
    } else if(buf.length)body=JSON.parse(Buffer.concat(buf).toString());
    const url = new URL(req.url,'http://localhost');
    const path = url.pathname;
    const model = body.model || path.match(/models\/([^:]+):/)?.[1] || 'spark';
    const scenario=path.split('/')[1];
    const call={method:req.method,path,query:url.search,body,files,headers:req.headers,model,scenario};
    count++;
    if (capture) calls.push(call);
    if (override && await override(call,res)) return;
    const gemini = path.includes(':generateContent') || path.includes(':streamGenerateContent');
    const claude = path.endsWith('/messages');
    const completion=path.endsWith('/completions')&&!path.endsWith('/chat/completions');
    const responses = path.endsWith('/responses');
    const stream = body.stream || path.includes(':streamGenerateContent');
    const missing = scenario==='missing';
    const data = payload=>sendJSON(res,200,payload);
    if (scenario==='slow') await wait(2300);
    if (scenario==='fail') return sendJSON(res,503,{error:{message:'fixture upstream failure'}});
    if (scenario==='rate') {res.setHeader('retry-after','2');return sendJSON(res,429,{error:{message:'please retry'}});}
    if (scenario==='invalid') return sendJSON(res,400,{error:{message:'invalid input'}});
    if (scenario==='envelope') return data({error:{message:'fixture error'}});
    if (scenario==='redirect') {res.writeHead(302,{location:'/never'});res.end();return;}
    if (scenario==='broken') {res.end('not json');return;}
    if(path.endsWith('/contents/generations/tasks')){
      if(scenario==='no-id')return data({message:'unknown'});
      const id='cgt-'+count;
      tasks.set(id,{duration:body.duration,resolution:body.resolution,generate_audio:body.generate_audio,check:0,scenario,model});
      if(tasks.size>2000)tasks.delete(tasks.keys().next().value);
      return data({id});
    }
    if(path.includes('/contents/generations/tasks/')){
      const id=path.split('/').at(-1),job=tasks.get(id);
      if(!job||job.scenario!==scenario)return sendJSON(res,404,{error:{message:'unknown task'}});
      if(scenario==='poll-error')return sendJSON(res,503,{error:{message:'try later'}});
      if(!job.check++)return data({id,model:job.model,status:'running'});
      const status=({rejected:'failed',cancelled:'cancelled',expired:'expired'})[scenario]||'succeeded';
      return data({id,model:job.model,status,duration:job.duration+(scenario==='mismatch'?1:0),resolution:job.resolution,generate_audio:job.generate_audio,
        content:{video_url:'https://example.invalid/demo-video?signature=private-url'},usage:{completion_tokens:170,total_tokens:170}});
    }
    if (path.endsWith('/models')) {
      if (path.includes('/v1beta/')) return data({models:[{name:'models/orbit-flash'},{name:'models/orbit-pro'}]});
      const list = path.startsWith('/claude/')?['lumen','lumen-small']:['nova','nova-mini','vector-3','prism','sonic','rerank-v1'];
      return data({object:'list',data:list.map(id=>({id,object:'model'}))});
    }
    if (delay) await wait(delay*3);
    const vect=(i,n=2)=>Array.from({length:Math.min(n,4096)},(_,j)=>(i+1)/(j+2));
    if(path.endsWith(':embedContent')||path.endsWith(':batchEmbedContents')){
      const batch=path.endsWith(':batchEmbedContents');
      const rows=batch?body.requests:[body];
      const items=rows.map((row,i)=>({values:vect(i,row.outputDimensionality??row.output_dimensionality)}));
      return data({...(batch?{embeddings:items}:{embedding:items[0]}),...(missing?{}:{usageMetadata:{promptTokenCount:16*rows.length}})});
    }
    if(path.endsWith('/embeddings')){
      const rows=Array.isArray(body.input)&&!body.input.every(Number.isInteger)?body.input:[body.input];
      return data({object:'list',model,data:rows.map((_,index)=>({object:'embedding',index,embedding:vect(index,body.dimensions)})),
        usage:{prompt_tokens:16*rows.length,total_tokens:16*rows.length}});
    }
    if (path.endsWith('/images/generations')||path.endsWith('/images/edits')) return data({data:[{url:'https://example.invalid/demo-image'}]});
    if(path.endsWith('/audio/transcriptions')||path.endsWith('/audio/translations')){
      const text='这是一段演示转写。';
      if (['text','srt','vtt'].includes(body.response_format)) {
        res.writeHead(200,{'content-type':'text/plain; charset=utf-8'});res.end(text);return;
      }
      return data({text});
    }
    if (path.endsWith('/moderations'))return data({id:'modr_demo',model,results:[{flagged:false,categories:{},category_scores:{}}]});
    if (path.endsWith('/messages/count_tokens'))return data({input_tokens:14});
    if (path.endsWith(':countTokens'))return data({totalTokens:15});
    if (path.endsWith('/responses/input_tokens'))return data({object:'response.input_tokens',input_tokens:16});
    if (path.endsWith('/rerank')) return data({results:[{index:0,relevance_score:0.93}]});
    if (path.endsWith('/audio/speech')) {res.writeHead(200,{'content-type':'audio/wav'});res.end('RIFFfixture');return;}
    const text = scenario==='tool' ? '' : message;
    const maybe = usage=>missing?undefined:usage;
    const assistant={role:'assistant',content:text};
    const base={id:'chatcmpl-fixture',model,created:Math.floor(Date.now()/1000)};
    const anthropic = {id:'msg_fixture',model,type:'message',role:'assistant',content:[{type:'text',text}],stop_reason:'end_turn',usage:maybe(claudeUsage)};
    const google = (part,finish)=>({modelVersion:model,candidates:[{index:0,content:{role:'model',parts:[{text:part}]},finishReason:finish?'STOP':undefined}],usageMetadata:finish?maybe(googleUsage):undefined});
    const response={id:'resp_fixture',model,object:'response',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}],
      usage:maybe({input_tokens:120,input_tokens_details:{cached_tokens:40},output_tokens:51,total_tokens:171})};
    if (!stream) {
      if (claude) return data(anthropic);
      if (gemini) return data(google(text,true));
      if (responses) return data(response);
      if (completion) return data({...base,object:'text_completion',choices:[{index:0,text,finish_reason:'stop'}],usage:maybe(chatUsage)});
      return data({...base,object:'chat.completion',choices:[{index:0,message:assistant,finish_reason:'stop'}],usage:maybe(chatUsage)});
    }
    res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8'});
    res.write(': niceapi fixture\r\n\r\n');
    const emit=async (d,event='')=>{
      if (res.destroyed) return;
      const b=Buffer.from((event?'event: '+event+'\r\n':'')+'data: '+(typeof d==='string'?d:JSON.stringify(d))+'\r\n\r\n');
      if (scenario==='split') {
        const i=b.findIndex(x=>x>127)+1||3;
        res.write(b.subarray(0,i)); await wait(1);res.write(b.subarray(i));
      } else res.write(b);
    };
    const event = (type,payload={})=>emit({type,...payload},type);
    const delta = (part,finish=null)=>completion?
      emit({...base,object:'text_completion',choices:[{index:0,text:part.content||'',finish_reason:finish}]}):
      emit({...base,object:'chat.completion.chunk',choices:[{index:0,delta:part,finish_reason:finish}]});
    const err = ()=>event('error',{error:{message:'private upstream detail'}});
    if (scenario==='pre-error') {await err();res.end();return;}
    if (claude) {
      await event('message_start',{message:{...anthropic,usage:missing?undefined:{...claudeUsage,output_tokens:1},content:[],stop_reason:null}});
      await event('content_block_start',{index:0,content_block:{type:'text',text:''}});
    } else if (responses) await event('response.created',{response:{...response,status:'in_progress',output:[],usage:null}});
    else if (!gemini) await delta({role:'assistant',content:''});
    const pieces = text.match(/.{1,4}/gu)||[''];
    for (const part of pieces) {
      if (res.destroyed) return;
      if (claude) await event('content_block_delta',{index:0,delta:{type:'text_delta',text:part}});
      else if (gemini) await emit(google(part,false));
      else if (responses) await event('response.output_text.delta',{delta:part});
      else await delta({content:part});
      if (scenario==='partial') {await err();res.end();return;}
      if (scenario==='truncate') {res.end();return;}
      if (scenario==='cancel') {await wait(150);if (res.destroyed) return;}
      if (delay) await wait(delay);
    }
    if (claude) {
      await event('content_block_stop',{index:0});
      if (scenario!=='start-only') await event('message_delta',{delta:{stop_reason:'end_turn'},usage:maybe({output_tokens:51})});
      await event('message_stop');
    } else if (gemini) await emit(google('',true));
    else if (responses) await event('response.completed',{response});
    else {
      await delta({},'stop');
      if (body.stream_options?.include_usage && !missing) await emit({...base,object:'chat.completion.chunk',choices:[],usage:chatUsage});
      await emit('[DONE]');
    }
    res.end();
  }
  const server=createServer((req,res)=>handle(req,res).catch(()=>res.destroy()));
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return {url:'http://127.0.0.1:'+server.address().port,calls,get count(){return count;},
    close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}
