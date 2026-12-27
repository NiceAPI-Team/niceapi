import {check} from './lib.js';
import {chatEnvelope,responseEnvelope,chatFinish,translatedUsage} from './openai-format.js';

const valid=ok=>check(ok,'协议转换遇到不一致的流式事件','invalid_stream',502);
const limit=8*1024*1024;
function bounded(){
  let remaining=limit;
  return s=>{
    valid(typeof s==='string');
    remaining-=Buffer.byteLength(s);
    check(remaining>=0,'转换流式响应超过 8 MiB','stream_too_large',502);
    return s;
  };
}

// Chat chunks → Responses events. Keep the original delivery order, each
// item's stable ID and its final representation, even for interleaved calls.
export function responseEvents(req,ticket,send){
  const output=[],tools=new Map(),take=bounded();
  let seq=0,started=false,finish=null,raw,reason,message;
  const emit=(type,rest)=>send(type,{type,sequence_number:seq++,...rest});
  const open=async()=>{
    if(started)return;
    started=true;
    const response=responseEnvelope(req,ticket,[],null,null);
    await emit('response.created',{response});
    await emit('response.in_progress',{response});
  };
  const add=async item=>{
    await open();
    const output_index=output.length;
    valid(output_index<258);
    await emit('response.output_item.added',{output_index,item});
    output.push(item);
    return {item,index:output_index,ref:{output_index,item_id:item.id}};
  };
  async function textPiece(key,s){
    take(s);
    if(!message)message=await add({id:'msg_'+ticket.requestId,type:'message',role:'assistant',status:'in_progress',content:[]});
    const {content}=message.item;
    let index=content.findIndex(v=>v.type===key);
    if(index<0){
      const part=key==='output_text'?{type:key,text:'',annotations:[],logprobs:[]}:{type:key,refusal:''};
      index=content.push(part)-1;
      await emit('response.content_part.added',{...message.ref,content_index:index,part});
    }
    const field=key==='output_text'?'text':'refusal';
    content[index][field]+=s;
    await emit('response.'+key+'.delta',{...message.ref,content_index:index,delta:s,...(key==='output_text'?{logprobs:[]}:{})});
  }
  async function summary(s){
    take(s);
    if(!reason){
      reason=await add({id:'rs_'+ticket.requestId,type:'reasoning',summary:[]});
      const part={type:'summary_text',text:''};
      reason.item.summary.push(part);
      await emit('response.reasoning_summary_part.added',{...reason.ref,summary_index:0,part});
    }
    reason.item.summary[0].text+=s;
    await emit('response.reasoning_summary_text.delta',{...reason.ref,summary_index:0,delta:s});
  }
  const ids=new Set();
  async function publish(call){
    if(call.entry)return;
    valid(call.id&&call.name&&!ids.has(call.id));
    ids.add(call.id);
    call.entry=await add({id:'fc_'+ticket.requestId+'_'+call.index,type:'function_call',call_id:call.id,
      name:call.name,arguments:'',status:'in_progress'});
  }
  async function tool(part){
    valid(Number.isInteger(part?.index)&&part.index>=0&&part.index<256&&(!part.type||part.type==='function'));
    let call=tools.get(part.index);
    if(!call){call={id:'',name:'',index:part.index};tools.set(part.index,call);}
    if(part.id!=null){valid(!call.id||call.id===part.id);call.id=take(part.id);}
    const f=part.function;
    if(f?.name){
      if(call.entry)valid(f.name===call.name);
      else call.name+=take(f.name);
    }
    if(f?.arguments!=null&&f.arguments!==''){
      await publish(call);
      call.entry.item.arguments+=take(f.arguments);
      await emit('response.function_call_arguments.delta',{...call.entry.ref,delta:f.arguments});
    }
  }
  return {
    async push(data){
      valid(Array.isArray(data.choices)&&data.choices.length<=1);
      if(data.usage)raw=data.usage;
      const c=data.choices[0];
      if(!c)return;
      valid(!finish&&(c.index==null||c.index===0));
      const d=c.delta??{};
      valid(!d.audio&&!d.function_call);
      if(d.reasoning_content)await summary(d.reasoning_content);
      if(d.content)await textPiece('output_text',d.content);
      if(d.refusal)await textPiece('refusal',d.refusal);
      if(d.tool_calls!=null){
        valid(Array.isArray(d.tool_calls));
        for(const t of d.tool_calls)await tool(t);
      }
      if(c.finish_reason!=null){
        valid(['stop','tool_calls','length','content_filter'].includes(c.finish_reason));
        finish=c.finish_reason;
      }
      return false;
    },
    async finish(usage){
      valid(finish);
      for(const call of tools.values())await publish(call);
      const incomplete=['length','content_filter'].includes(finish);
      valid((output.length||incomplete)&&(finish!=='tool_calls'||tools.size));
      await open();
      for(const [output_index,item] of output.entries()){
        const ref={output_index,item_id:item.id};
        if(item.type==='message'){
          for(const [content_index,part] of item.content.entries()){
            const common={...ref,content_index};
            if(part.type==='refusal')await emit('response.refusal.done',{...common,refusal:part.refusal});
            else await emit('response.output_text.done',{...common,text:part.text,logprobs:[]});
            await emit('response.content_part.done',{...common,part});
          }
        }else if(item.type==='reasoning'){
          const part=item.summary[0];
          await emit('response.reasoning_summary_text.done',{...ref,summary_index:0,text:part.text});
          await emit('response.reasoning_summary_part.done',{...ref,summary_index:0,part});
        }else{
          await emit('response.function_call_arguments.done',{...ref,name:item.name,arguments:item.arguments});
        }
        if(item.status)item.status=incomplete?'incomplete':'completed';
        await emit('response.output_item.done',{output_index,item});
      }
      const response=responseEnvelope(req,ticket,output,finish,usage,raw);
      await emit('response.'+response.status,{response});
    }
  };
}

// Responses sends deltas, done snapshots and a final output array for the
// same logical item. Only forward the suffix which the caller hasn't seen.
export function chatEvents(req,ticket,send){
  const tools=new Map(),byCall=new Map(),fields=new Map(),ids=new Map(),take=bounded();
  const template={...chatEnvelope(req,ticket),object:'chat.completion.chunk'};
  let started=false,terminal;
  const chunk=(delta,finish_reason=null)=>send('',{...template,choices:[{delta,index:0,finish_reason}]});
  const start=async()=>{
    if(started)return;
    started=true;
    await chunk({role:'assistant'});
  };
  function slot(event){
    const id=event.item_id??event.item?.id;
    const index=event.output_index??ids.get(id)??0;
    valid(Number.isInteger(index)&&index>=0&&index<4096);
    if(id){
      valid(typeof id==='string'&&id.length<512&&(!ids.has(id)||ids.get(id)===index)&&ids.size<4096);
      ids.set(id,index);
    }
    return index;
  }
  async function delta(k,next,full,emit){
    if(next==null||next==='')return;
    const prior=fields.get(k)||'';
    valid(typeof next==='string'&&fields.size<8192);
    if(full){
      valid(next.startsWith(prior));
      next=next.slice(prior.length);
    }
    if(next){
      fields.set(k,prior+take(next));
      await start();
      await emit(next);
    }
  }
  const content=(i,j,type,value,full)=>{
    valid(Number.isInteger(j)&&j>=0&&j<4096);
    return delta(i+'-'+j+'-'+type,value,full,s=>chunk({[type]:s}));
  };
  const callDelta=(call,value,full)=>delta('tool-'+call.index,value,full,s=>
    chunk({tool_calls:[{index:call.index,function:{arguments:s}}]}));
  async function item(row,i,done=false){
    if(row?.type==='function_call'){
      valid(typeof row.call_id==='string'&&row.call_id&&typeof row.name==='string'&&row.name);
      let call=tools.get(i)??byCall.get(row.call_id);
      if(!call){
        valid(byCall.size<256);
        call={index:byCall.size,id:take(row.call_id),name:take(row.name)};
        byCall.set(row.call_id,call);
        await start();
        await chunk({tool_calls:[{type:'function',id:call.id,index:call.index,function:{name:call.name,arguments:''}}]});
      }
      valid(call.name===row.name&&call.id===row.call_id);
      tools.set(i,call);
      if(done||row.arguments)await callDelta(call,row.arguments,true);
    }else if(row?.type==='message'){
      valid(Array.isArray(row.content??[]));
      for(const [j,p] of (row.content??[]).entries()){
        if(p?.type==='output_text')await content(i,j,'content',p.text,true);
        else if(p?.type==='refusal')await content(i,j,'refusal',p.refusal,true);
        else valid(false);
      }
    }else if(row?.type==='reasoning'){
      valid(Array.isArray(row.summary??[]));
      for(const [j,part] of (row.summary??[]).entries())await content(i,j,'reasoning_content',part.text,true);
    }else valid(false);
  }
  return {
    async push(d){
      const i=slot(d),j=d.content_index??d.summary_index??0;
      switch(d.type){
        case 'response.output_item.added':
        case 'response.output_item.done':
          await item(d.item,i,d.type.endsWith('.done'));break;
        case 'response.output_text.delta':await content(i,j,'content',d.delta,false);break;
        case 'response.output_text.done':await content(i,j,'content',d.text,true);break;
        case 'response.refusal.delta':await content(i,j,'refusal',d.delta,false);break;
        case 'response.refusal.done':await content(i,j,'refusal',d.refusal,true);break;
        case 'response.reasoning_summary_text.delta':await content(i,j,'reasoning_content',d.delta,false);break;
        case 'response.reasoning_summary_text.done':await content(i,j,'reasoning_content',d.text,true);break;
        case 'response.function_call_arguments.delta':
        case 'response.function_call_arguments.done':{
          const call=tools.get(i);
          valid(call);
          await callDelta(call,d.delta??d.arguments,d.type.endsWith('.done'));
          break;
        }
        case 'response.completed':
        case 'response.incomplete':{
          valid(d.response&&Array.isArray(d.response.output??[]));
          terminal={...d.response,status:d.type.slice(9)};
          for(const [pos,row] of (d.response.output??[]).entries()){
            const index=ids.get(row?.id)??pos;
            await item(row,index,true);
          }
          return true;
        }
      }
      return false;
    },
    async finish(usage){
      valid(terminal&&(started||terminal.status==='incomplete'));
      await start();
      await chunk({},chatFinish(terminal,byCall.size));
      if(req.body.stream_options?.include_usage&&usage)
        await send('',{...template,choices:[],usage:translatedUsage(usage,terminal.usage)});
      await send('','[DONE]');
    }
  };
}
