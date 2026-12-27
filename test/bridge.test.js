import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lab,chat} from './helper.js';
import {verify} from '../scripts/backup.js';
import {events} from '../src/stream.js';
import {Readable} from 'node:stream';
import {sendJSON} from '../src/relay.js';

const names={chat:'/v1/chat/completions',responses:'/v1/responses'};
const req={model:'nice',input:'Hello',max_output_tokens:128};
const tok={input_tokens:20,input_tokens_details:{cached_tokens:4},output_tokens:9,output_tokens_details:{reasoning_tokens:2},total_tokens:29};
const tokens={prompt_tokens:20,prompt_tokens_details:{cached_tokens:4},completion_tokens:9,completion_tokens_details:{reasoning_tokens:2},total_tokens:29};
const wrapped=f=>async(info,res)=>{await f(info,res);return true;};
const frames=async r=>{
  assert.equal(r.status,200);
  const rows=[];
  for await(const e of events(Readable.fromWeb(r.body)))rows.push(e.data==='[DONE]'?e.data:JSON.parse(e.data));
  return rows;
};
const sse=(res,array)=>{
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const d of array)res.write('data: '+(d==='[DONE]'?d:JSON.stringify(d))+'\r\n\r\n');
  res.end();
};
async function setup(t,dialect,override,tuning={}){
  const x=await lab(t,{fixture:{override}});
  const channel=x.channel();
  x.model([],{lanes:[{channel,dialect,upstream:'vendor-name'}],tuning});
  return x;
}
test('Responses → Chat keeps tool history, turns, strict functions, format, refusal and cache usage',async t=>{
  const x=await setup(t,'chat',wrapped((info,res)=>sendJSON(res,200,{
    choices:[{message:{role:'assistant',content:'ok',reasoning_content:'summary',refusal:'blocked',
      tool_calls:[{id:'call_1',type:'function',function:{name:'clock',arguments:'{}'}}]},finish_reason:'tool_calls'}],
    model:'private-id',usage:tokens})));
  const input={...req,instructions:'s',input:[{role:'user',content:[{type:'input_text',text:'test'}]},
    {type:'reasoning',summary:[{type:'summary_text',text:'keep'}]},
    {type:'function_call',name:'clock',call_id:'old',arguments:'{}'},
    {type:'function_call_output',call_id:'old',output:'result'}],reasoning:{effort:'low'},
    tools:[{type:'function',name:'clock',strict:true}],tool_choice:{type:'function',name:'clock'},
    text:{format:{type:'json_schema',schema:{type:'object'},name:'output'}}};
  const response=await x.call(input,names.responses);
  assert.equal(response.status,200);
  const result=await response.json(),sent=x.fake.calls[0];
  assert.equal(sent.path,'/ok/v1/chat/completions');
  assert.equal(sent.body.model,'vendor-name');
  assert.equal(sent.body.messages[2].reasoning_content,'keep');
  assert.equal(sent.body.messages[2].tool_calls[0].id,'old');
  assert.equal(sent.body.messages[3].tool_call_id,'old');
  assert.equal(sent.body.tools[0].function.strict,true);
  assert.equal(sent.body.tools[0].function.parameters.type,'object');
  assert.equal(sent.body.reasoning_effort,'low');
  assert.equal(sent.body.response_format.json_schema.name,'output');
  assert.equal(result.model,'nice');assert.equal(result.store,false);
  assert.deepEqual(result.output.map(o=>o.type),['reasoning','message','function_call']);
  assert.equal(result.output[1].content[1].refusal,'blocked');
  assert.equal(result.output[2].call_id,'call_1');
  assert.equal(result.usage.input_tokens_details.cached_tokens,4);
  assert.equal(result.usage.output_tokens_details.reasoning_tokens,2);
  assert.equal(x.read(response).charged,52800);
  assert.equal(JSON.parse(x.read(response).trail)[0].bridge,'chat');
  verify(x.db.db);
});

test('Chat → Responses preserves tool history and multimodal and schema settings without storage',async t=>{
  const item={type:'function_call',call_id:'call1',arguments:'{"city":"London"}',name:'weather'};
  const x=await setup(t,'responses',wrapped((info,res)=>sendJSON(res,200,{object:'response',status:'completed',
    output:[{type:'message',content:[{type:'output_text',text:'hi'}]},item,item],usage:tok})));
  const messages=[{role:'user',content:[{type:'text',text:'look'},{type:'image_url',image_url:{url:'data:image/png;base64,eA=='}}]},
    {role:'assistant',content:null,tool_calls:[{type:'function',id:'previous',function:{name:'clock',arguments:'{}'}}]},
    {role:'tool',tool_call_id:'previous',content:'now'}];
  const q={...chat,messages,tools:[{type:'function',function:{name:'clock'}}],reasoning_effort:'low',
    response_format:{type:'json_schema',json_schema:{name:'named',schema:{type:'object'}}}};
  const pre=await (await x.call({request:q},'/v1/estimate')).json();
  assert.deepEqual(pre.conversions,['responses']);
  assert.equal(x.fake.count,0);
  const r=await x.call(q);
  assert.equal(r.status,200);
  const body=x.fake.calls[0].body;
  assert.equal(x.fake.calls[0].path,'/ok/v1/responses');
  assert.equal(body.input[0].content[1].type,'input_image');
  assert.equal(body.input[2].call_id,'previous');
  assert.equal(body.store,false);assert.equal(body.max_output_tokens,128);
  assert.equal(body.text.format.name,'named');
  assert.equal(body.tools[0].strict,false);
  assert.equal(body.reasoning.effort,'low');
  const data=await r.json();
  assert.equal(data.choices[0].finish_reason,'tool_calls');
  assert.equal(data.choices[0].message.tool_calls.length,1);
  assert.equal(data.choices[0].message.content,'hi');
  assert.equal(data.usage.completion_tokens_details.reasoning_tokens,2);
  assert.equal(x.read(r).charged,52800);
});

test('incompatible lanes are skipped before booking and cannot silently drop state, options or tools',async t=>{
  const x=await setup(t,'chat',undefined,{continuationHours:1,allowCount:true});
  for(const extra of [{store:true},{tools:[{type:'web_search'}]},{reasoning:{summary:'auto'}},{text:{verbosity:'low'}}]){
    const invalid={...req,...extra};
    const q=await (await x.call({endpoint:'responses',request:invalid},'/v1/estimate')).json();
    assert.equal(q.route_available,false);
    assert.ok(q.conversion_issue);
    const r=await x.call(invalid,names.responses);
    assert.equal(r.status,400);
    assert.equal((await r.json()).error.code,'unsupported_conversion');
  }
  assert.equal((await x.call(req,'/v1/responses/input_tokens')).status,503);
  assert.equal(x.db.get('SELECT COUNT(*) n FROM requests').n,0);
  assert.equal(x.fake.count,0);
  const y=await lab(t);
  y.model([],{attempts:1,lanes:[{channel:y.channel(),upstream:'a',priority:2,dialect:'responses'},
    {channel:y.channel(),upstream:'b',priority:1}]});
  assert.equal((await y.call({...chat,stop:'END'})).status,200);
  assert.equal(y.fake.calls.length,1);
  assert.equal(y.fake.calls[0].body.model,'b');
});

test('Chat stream becomes ordered Responses items with complete final tool arguments and summary lifecycle',async t=>{
  const chunk=(delta,finish_reason=null)=>({choices:[{delta,index:0,finish_reason}]});
  const call=(index,f,id)=>({index,id,type:'function',function:f});
  const x=await setup(t,'chat',wrapped((info,res)=>sse(res,[
    chunk({role:'assistant',content:null}),chunk({reasoning_content:'plan'}),
    chunk({content:'one'}),chunk({content:' two'}),
    chunk({tool_calls:[call(0,{name:'wea'},'id0'),call(1,{name:'time',arguments:'{'},'id1')]}),
    chunk({tool_calls:[call(0,{name:'ther',arguments:'{"a":'}),call(1,{arguments:'}'})]}),
    chunk({tool_calls:[call(0,{arguments:'1}'})]}),chunk({},'tool_calls'),
    {choices:[],usage:tokens},'[DONE]'
  ])));
  const r=await x.call({...req,stream:true},names.responses);
  const data=await frames(r);
  assert.ok(data.every((d,i)=>d.sequence_number===i));
  assert.equal(data[0].type,'response.created');
  assert.equal(data[0].response.output.length,0);
  const last=data.at(-1);
  assert.equal(last.type,'response.completed');
  assert.equal(last.response.output[0].summary[0].text,'plan');
  const item=last.response.output.find(i=>i.type==='message');
  assert.equal(item.content[0].text,'one two');
  const calls=last.response.output.filter(i=>i.type==='function_call');
  assert.deepEqual(Object.fromEntries(calls.map(c=>[c.name,c.arguments])),{weather:'{"a":1}',time:'{}'});
  assert.equal(data.filter(x=>x.type==='response.output_item.added').length,4);
  assert.equal(data.filter(x=>x.type==='response.output_item.done').length,4);
  assert.deepEqual(data.filter(x=>x.type.startsWith('response.reasoning_')).map(d=>d.type.slice(9)),
    ['reasoning_summary_part.added','reasoning_summary_text.delta','reasoning_summary_text.done','reasoning_summary_part.done']);
  assert.equal(last.response.usage.total_tokens,29);
  assert.equal(x.read(r).charged,52800);
  verify(x.db.db);
});

test('Responses stream snapshots cannot duplicate function calls or text in Chat',async t=>{
  const initial={id:'fc_1',type:'function_call',name:'clock',arguments:'',call_id:'call0'};
  const args='{"zone":"utc"}',complete={...initial,arguments:args};
  const message={type:'message',id:'msg1',content:[{type:'output_text',text:'hello'}]};
  const x=await setup(t,'responses',wrapped((info,res)=>sse(res,[
    {type:'response.created',response:{model:'private-model'}},
    {type:'response.output_text.delta',output_index:0,item_id:'msg1',content_index:0,delta:'he'},
    {type:'response.output_text.done',output_index:0,item_id:'msg1',content_index:0,text:'hello'},
    {type:'response.output_item.done',output_index:0,item:message},
    {type:'response.output_item.added',output_index:1,item:initial},
    {type:'response.function_call_arguments.delta',output_index:1,item_id:'fc_1',delta:'{"zone":'},
    {type:'response.function_call_arguments.delta',output_index:1,item_id:'fc_1',delta:'"utc"}'},
    {type:'response.function_call_arguments.done',output_index:1,item_id:'fc_1',arguments:args},
    {type:'response.output_item.done',output_index:1,item:complete},
    {type:'response.completed',response:{status:'completed',output:[message,complete],usage:tok}}
  ])));
  const r=await x.call({...chat,stream:true,stream_options:{include_usage:true}});
  const data=await frames(r);
  assert.equal(data.at(-1),'[DONE]');
  assert.equal(data.at(-2).usage.total_tokens,29);
  assert.equal(data.at(-3).choices[0].finish_reason,'tool_calls');
  const deltas=data.flatMap(d=>d.choices?.map(c=>c.delta)??[]);
  assert.equal(deltas.map(d=>d.content).join(''),'hello');
  assert.equal(deltas.flatMap(d=>d.tool_calls??[]).filter(t=>t.id).length,1);
  assert.equal(deltas.flatMap(d=>d.tool_calls??[]).map(c=>c.function.arguments).join(''),args);
  assert.equal(x.read(r).charged,52800);
});

test('interrupted translated SSE never gets a fake completion and cannot be retried after output',async t=>{
  const x=await lab(t,{fixture:{override:wrapped((info,res)=>sse(res,[
    {type:'response.output_text.delta',output_index:0,delta:'half'},
    {type:'response.failed',response:{status:'failed'}}
  ]))}});
  x.model([],{lanes:[{channel:x.channel(),upstream:'a',priority:2,dialect:'responses'},
    {channel:x.channel(),upstream:'b',priority:1}]});
  const r=await x.call({...chat,stream:true});
  const data=await frames(r);
  assert.ok(data.some(d=>d.error));
  assert.ok(!data.some(d=>d.choices?.[0]?.finish_reason));
  assert.equal(x.fake.count,1);
  assert.equal(x.read(r).status,'review');
  assert.equal(x.read(r).charged,0);
});
