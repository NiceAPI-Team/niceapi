import {Fault,check,record,list} from './lib.js';
import {totalIn} from './money.js';

// A lane can declare a single wire protocol. Native forwarding stays the default.
export const formats=['native','chat','responses'];
export function wire(endpoint,lane){
  if(lane?.target?.provider!=='openai'||!['responses','chat'].includes(endpoint))return endpoint;
  return formats.includes(lane.dialect)&&lane.dialect!=='native'?lane.dialect:endpoint;
}
function allowed(ok,detail){
  if(!ok)throw new Fault(400,'unsupported_conversion','此线路不能完整转换'+detail+'，请使用原生线路');
}
function fields(value,keys,prefix=''){
  const b=record(value);
  const bad=Object.keys(b).find(k=>!keys.includes(k)&&b[k]!=null);
  allowed(!bad,'字段 '+prefix+(bad??'').slice(0,50));
}
const string=(s,label)=>{allowed(typeof s==='string'&&s.length>0,label);return s;};
const common=['model','temperature','top_p','stream','store','tools','tool_choice','parallel_tool_calls','metadata',
  'service_tier','user','safety_identifier','prompt_cache_key','prompt_cache_retention'];
const defKeys=['name','parameters','description','strict'];
function settings(req,upstream,toChat){
  const {body:b,stream,output}=req;
  const target={model:upstream,stream,store:false};
  for(const key of common)if(!['model','stream','store','tools','tool_choice'].includes(key)&&b[key]!=null)target[key]=b[key];
  if(b.tools)target.tools=b.tools.map(tool=>{
    allowed(tool?.type==='function','内置工具或自定义工具');
    fields(tool,toChat?['type',...defKeys]:['type','function'],'tools.');
    const definition=toChat?tool:tool.function;
    if(!toChat)fields(definition,defKeys,'function.');
    const {type,...flat}=definition;
    string(flat.name,'函数名');
    if(flat.parameters==null)flat.parameters={type:'object',properties:{},additionalProperties:false};
    flat.strict??=false;
    return toChat?{type:'function',function:flat}:{type:'function',...flat};
  });
  if(typeof b.tool_choice==='string'){
    allowed(['auto','required','none'].includes(b.tool_choice),'工具选择');
    target.tool_choice=b.tool_choice;
  }else if(b.tool_choice!=null){
    const t=b.tool_choice;
    fields(t,['type',toChat?'name':'function'],'tool_choice.');
    allowed(t.type==='function','工具选择');
    if(!toChat)fields(t.function,['name'],'tool_choice.function.');
    const name=string(toChat?t.name:t.function.name,'工具名称');
    target.tool_choice=toChat?{type:'function',function:{name}}:{type:'function',name};
  }
  if(toChat){
    target[/^(o[134]|gpt-[5-9])/.test(upstream)?'max_completion_tokens':'max_tokens']=output;
    if(stream)target.stream_options={include_usage:true};
  }else target.max_output_tokens=output;
  return target;
}
function toResponseParts(message){
  const {content,role}=message;
  if(typeof content==='string')return content;
  if(content==null&&message.tool_calls?.length)return null;
  return list(content,4096,'消息内容').map(part=>{
    if(part?.type==='text'){
      fields(part,['type','text'],'消息.');
      allowed(typeof part.text==='string','消息文本');
      return {type:role==='assistant'?'output_text':'input_text',text:part.text,...(role==='assistant'?{annotations:[]}:{})};
    }
    allowed(role==='user'&&part?.type==='image_url','非文本消息');
    fields(part,['type','image_url'],'图片.');
    fields(part.image_url,['url','detail'],'图片.');
    return {type:'input_image',image_url:string(part.image_url.url,'图片'),detail:part.image_url.detail??'auto'};
  });
}
function toResponses(req,upstream){
  const b=req.body;
  fields(b,[...common,'messages','max_tokens','max_completion_tokens','n','stream_options','reasoning_effort','response_format']);
  if(b.stream_options)fields(b.stream_options,['include_usage'],'stream_options.');
  const target=settings(req,upstream,false),input=[];
  if(b.reasoning_effort!=null)target.reasoning={effort:b.reasoning_effort};
  if(b.response_format){
    const fmt=b.response_format;
    allowed(['text','json_object','json_schema'].includes(fmt.type),'输出格式');
    fields(fmt,['type','json_schema'],'response_format.');
    if(fmt.type==='json_schema')fields(fmt.json_schema,['name','description','schema','strict'],'json_schema.');
    target.text={format:fmt.type==='json_schema'?{type:'json_schema',...fmt.json_schema,strict:fmt.json_schema.strict??false}:{type:fmt.type}};
  }
  for(const m of b.messages){
    if(m.role==='tool'){
      fields(m,['role','tool_call_id','content'],'工具结果.');
      allowed(typeof m.content==='string','工具输出');
      input.push({type:'function_call_output',call_id:string(m.tool_call_id,'工具调用标识'),output:m.content});
      continue;
    }
    allowed(['user','assistant','system','developer'].includes(m.role),'消息角色');
    fields(m,['role','content','tool_calls','reasoning_content'],'消息.');
    if(m.reasoning_content!=null){
      allowed(m.role==='assistant'&&typeof m.reasoning_content==='string','推理摘要');
      if(m.reasoning_content)input.push({type:'reasoning',summary:[{type:'summary_text',text:m.reasoning_content}]});
    }
    const content=toResponseParts(m);
    if(content!=null&&!(m.tool_calls?.length&&content===''))input.push({role:m.role,content});
    if(m.tool_calls!=null){
      allowed(m.role==='assistant','工具调用角色');
      for(const call of list(m.tool_calls,256,'工具调用')){
        fields(call,['type','id','function'],'工具调用.');
        allowed(call.type==='function'&&typeof call.function?.arguments==='string','函数参数');
        fields(call.function,['name','arguments'],'函数.');
        input.push({type:'function_call',call_id:string(call.id,'工具标识'),name:string(call.function.name,'工具名'),arguments:call.function.arguments});
      }
    }
  }
  allowed(input.length,'空对话');
  target.input=input;
  return target;
}
function toChatParts(item){
  if(typeof item.content==='string')return item.content;
  return list(item.content,4096,'消息内容').map(p=>{
    if(p?.type==='input_image'){
      fields(p,['type','image_url','detail'],'图片.');
      allowed(item.role==='user','非用户图片');
      return {type:'image_url',image_url:{url:string(p.image_url,'图片'),detail:p.detail??'auto'}};
    }
    allowed(['input_text','output_text','text'].includes(p?.type)&&typeof p.text==='string','非文本消息');
    fields(p,['type','text','annotations','logprobs'],'消息片段.');
    return {type:'text',text:p.text};
  });
}
function toChat(req,upstream){
  const b=req.body;
  allowed(!b.store&&!b.previous_response_id&&!req.chain?.remote,'上游存储或会话标识');
  fields(b,[...common,'input','instructions','max_output_tokens','reasoning','text','background','truncation','include']);
  allowed(!b.background&&(!b.truncation||b.truncation==='disabled')&&(!b.include||Array.isArray(b.include)&&!b.include.length),'后台任务、裁剪或附加返回值');
  const target=settings(req,upstream,true),messages=[];
  if(b.reasoning){
    fields(b.reasoning,['effort'],'reasoning.');
    if(b.reasoning.effort!=null)target.reasoning_effort=b.reasoning.effort;
  }
  if(b.text){
    fields(b.text,['format'],'text.');
    if(b.text.format){
      const {type,...schema}=record(b.text.format);
      allowed(['text','json_object','json_schema'].includes(type),'输出格式');
      fields(schema,type==='json_schema'?['name','description','schema','strict']:[],'text.format.');
      target.response_format=type==='json_schema'?{type,json_schema:schema}:{type};
    }
  }
  if(b.instructions!=null)messages.push({role:'system',content:string(b.instructions,'指令')});
  const input=typeof b.input==='string'?[{role:'user',content:b.input}]:list(b.input,4096,'input');
  let assistant;
  for(const item of input){
    record(item);
    if(item.type==='reasoning'){
      fields(item,['type','id','summary','status'],'推理项目.');
      const summary=list(item.summary,256,'推理摘要').map(p=>{
        allowed(p?.type==='summary_text'&&typeof p.text==='string','推理输入');
        return p.text;
      }).join('');
      allowed(summary,'无可读摘要的推理项目');
      assistant={role:'assistant',content:null,reasoning_content:summary};
      messages.push(assistant);
    }else if(item.type==='function_call'){
      fields(item,['type','name','call_id','arguments','id','status'],'函数调用.');
      allowed(typeof item.arguments==='string','函数参数');
      if(!assistant){assistant={role:'assistant',content:null};messages.push(assistant);}
      (assistant.tool_calls??=[]).push({type:'function',id:string(item.call_id,'调用标识'),
        function:{name:string(item.name,'工具名'),arguments:item.arguments}});
    }else if(item.type==='function_call_output'){
      fields(item,['type','call_id','output','id','status'],'工具输出.');
      allowed(typeof item.output==='string','工具输出');
      messages.push({role:'tool',tool_call_id:string(item.call_id,'调用标识'),content:item.output});
      assistant=null;
    }else{
      allowed(!item.type||item.type==='message','输入项目 '+String(item.type).slice(0,40));
      fields(item,['type','id','role','content','status'],'消息.');
      allowed(['user','assistant','system','developer'].includes(item.role),'消息角色');
      const content=toChatParts(item);
      if(item.role==='assistant'&&assistant&&assistant.content==null&&!assistant.tool_calls)assistant.content=content;
      else{
        const message={role:item.role,content};
        messages.push(message);
        assistant=item.role==='assistant'?message:null;
      }
    }
  }
  allowed(input.length>0&&!messages.some(m=>m.role==='assistant'&&m.content==null&&!m.tool_calls?.length),'不完整的历史输入');
  target.messages=messages;
  return target;
}
export function adaptRequest(req,lane){
  const bridge=wire(req.endpoint,lane);
  if(bridge===req.endpoint)return null;
  const chat=bridge==='chat';
  const body=chat?toChat(req,lane.upstream):toResponses(req,lane.upstream);
  return {path:chat?'/chat/completions':'/responses',body,converted:true,bridge};
}

const responseUsage=(usage,raw)=>usage?{
  input_tokens:totalIn(usage),input_tokens_details:{cached_tokens:usage.read,cache_creation_tokens:usage.write+usage.write1h},
  output_tokens:usage.output,output_tokens_details:{reasoning_tokens:raw?.completion_tokens_details?.reasoning_tokens??0},
  total_tokens:totalIn(usage)+usage.output
}:null;
export function translatedUsage(usage,raw){
  return usage?{prompt_tokens:totalIn(usage),completion_tokens:usage.output,total_tokens:totalIn(usage)+usage.output,
    prompt_tokens_details:{cached_tokens:usage.read,cache_creation_tokens:usage.write+usage.write1h},
    completion_tokens_details:{reasoning_tokens:raw?.output_tokens_details?.reasoning_tokens??0}}:null;
}
export function responseEnvelope(req,ticket,output,finish,usage,raw){
  const b=req.body;
  const reason=finish==='length'?'max_output_tokens':finish==='content_filter'?'content_filter':null;
  return {object:'response',id:'resp_'+ticket.requestId,model:req.alias,created_at:Math.floor(ticket.ts/1000),
    status:!finish?'in_progress':reason?'incomplete':'completed',error:null,incomplete_details:reason?{reason}:null,
    instructions:b.instructions??null,max_output_tokens:req.output,store:false,output,parallel_tool_calls:b.parallel_tool_calls??true,
    previous_response_id:null,metadata:b.metadata??{},temperature:b.temperature??null,top_p:b.top_p??null,
    tool_choice:b.tool_choice??'auto',tools:b.tools??[],text:b.text??{format:{type:'text'}},truncation:'disabled',
    usage:responseUsage(usage,raw)};
}
export function chatEnvelope(req,ticket){
  return {id:'chatcmpl-'+ticket.requestId,object:'chat.completion',model:req.alias,created:Math.floor(ticket.ts/1000)};
}
export function chatFinish(data,hasCalls){
  if(data?.status==='incomplete')return data.incomplete_details?.reason==='content_filter'?'content_filter':'length';
  return hasCalls?'tool_calls':'stop';
}
export const responseCheck=(value)=>check(value,'上游返回无法完整转换的回答或工具调用','bad_response',502);
export function asOutput(message,ticket,finish){
  const output=[];
  responseCheck(message&&typeof message==='object');
  if(message.reasoning_content){
    responseCheck(typeof message.reasoning_content==='string');
    output.push({type:'reasoning',id:'rs_'+ticket.requestId,summary:[{type:'summary_text',text:message.reasoning_content}]});
  }
  const status=['length','content_filter'].includes(finish)?'incomplete':'completed';
  const content=[];
  if(message.content!=null&&message.content!==''){
    responseCheck(typeof message.content==='string');
    content.push({type:'output_text',text:message.content,annotations:[],logprobs:[]});
  }
  if(message.refusal){
    responseCheck(typeof message.refusal==='string');
    content.push({type:'refusal',refusal:message.refusal});
  }
  if(content.length)output.push({type:'message',id:'msg_'+ticket.requestId,status,role:'assistant',content});
  const calls=new Set();
  responseCheck(!message.tool_calls||Array.isArray(message.tool_calls));
  for(const c of message.tool_calls??[]){
    responseCheck(c?.type==='function'&&c.id&&!calls.has(c.id)&&c.function?.name&&typeof c.function.arguments==='string');
    output.push({type:'function_call',id:'fc_'+ticket.requestId+'_'+calls.size,status,call_id:c.id,
      name:c.function.name,arguments:c.function.arguments});
    calls.add(c.id);
  }
  responseCheck(!message.function_call&&!message.audio&&(output.length||status==='incomplete'));
  return output;
}
export function adaptResult(req,bridge,data,usage,requestId){
  const ticket={requestId,ts:Date.now()};
  if(bridge==='chat'){
    const answer=data.choices?.[0];
    responseCheck(answer&&data.choices.length===1);
    const items=asOutput(answer.message,ticket,answer.finish_reason);
    return responseEnvelope(req,ticket,items,answer.finish_reason||'stop',usage,data.usage);
  }
  responseCheck(Array.isArray(data.output)&&['completed','incomplete',undefined].includes(data.status));
  const message={role:'assistant',content:null},calls=new Map();
  for(const item of data.output){
    if(item?.type==='message'){
      responseCheck(Array.isArray(item.content));
      for(const part of item.content){
        if(part?.type==='output_text'&&typeof part.text==='string')message.content=(message.content??'')+part.text;
        else if(part?.type==='refusal'&&typeof part.refusal==='string')message.refusal=(message.refusal??'')+part.refusal;
        else responseCheck(false);
      }
    }else if(item?.type==='function_call'){
      responseCheck(item.call_id&&item.name&&typeof item.arguments==='string');
      const existing=calls.get(item.call_id);
      if(existing)responseCheck(existing.function.name===item.name&&existing.function.arguments===item.arguments);
      else calls.set(item.call_id,{type:'function',id:item.call_id,function:{name:item.name,arguments:item.arguments}});
    }else if(item?.type==='reasoning'){
      for(const p of item.summary??[])if(typeof p?.text==='string')message.reasoning_content=(message.reasoning_content??'')+p.text;
    }else responseCheck(false);
  }
  if(calls.size)message.tool_calls=Array.from(calls.values());
  responseCheck(calls.size||message.content||message.refusal||message.reasoning_content||data.status==='incomplete');
  return {...chatEnvelope(req,ticket),choices:[{index:0,message,finish_reason:chatFinish(data,calls.size)}],
    ...(usage?{usage:translatedUsage(usage,data.usage)}:{})};
}
