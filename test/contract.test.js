import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {lab,chat} from './helper.js';
import {modelKinds} from '../src/protocol.js';
import {setRules} from '../src/teams.js';
import {refund} from '../src/ledger.js';

const require=createRequire(import.meta.url);
async function checker(doc){
  if(!process.env.NICEAPI_VALIDATE_OAS)return ()=>{};
  await require('@apidevtools/swagger-parser').validate(structuredClone(doc));
  const Ajv=require('ajv/dist/2020');
  const ajv=new Ajv({strict:false,validateFormats:false,allErrors:true});
  return (schema,payload,label)=>{
    const verify=ajv.compile({components:doc.components,...schema});
    assert.ok(verify(payload),label+' '+JSON.stringify(verify.errors));
  };
}
test('下载的 OpenAPI 入口逐项发起实际 HTTP 请求，检查操作可用性和返回格式',async t=>{
  const s=await lab(t,{app:{batchAuto:false}}),channels=[s.channel('open'),s.channel('native','anthropic'),s.channel('native2','gemini')];
  setRules(s.db,'default',{protection:{batches:true}});
  const hidden='never-document-test';
  for(const kind of modelKinds){
    const name=kind==='chat'?'nice':kind;
    s.model(kind==='chat'?channels:[channels[0]],{name,kind,rate:{mode:'request',each:'0.012345'},tuning:{allowCount:true,continuationHours:2,allowPreference:true}});
  }
  s.model([channels[0]],{name:hidden});
  s.model([channels[2]],{kind:'embedding',name:'native-vector'});
  const r=await fetch(s.url+'/openapi.json');
  assert.equal(r.status,200);
  assert.match(r.headers.get('content-type'),/application\/json/);
  const doc=await r.json();
  const source=JSON.stringify(doc);
  for(const text of [hidden,s.k1.token,s.fake.url,'fixture-test-only','/api/setup'])assert.ok(!source.includes(text));
  const check=await checker(doc),operations=new Map(),completed=new Set();
  for(const [path,item] of Object.entries(doc.paths))for(const [method,op] of Object.entries(item)){
    assert.ok(!operations.has(op.operationId),'duplicate operation '+op.operationId);
    operations.set(op.operationId,{path,method,op});
  }
  async function run(id,data,headers={},values={},expected=200){
    const {op,path,method}=operations.get(id);
    let url=path.replace(/\{(\w+)\}/g,(_,name)=>encodeURIComponent(values[name]??'nice'));
    if(id==='streamGenerateContent')url+='?alt=sse';
    const request={method:method.toUpperCase(),headers:{authorization:'Bearer '+s.k1.token,...headers}};
    const form=op.requestBody?.content['multipart/form-data'];
    if(form){
      check(form.schema,data,id+' form');
      request.body=new FormData();
      for(const [name,value] of Object.entries(data)){
        if(name==='image'||name==='file')request.body.append(name,new Blob([id==='uploadBatchFile'?JSON.stringify({custom_id:'item',method:'POST',url:'/v1/chat/completions',body:chat}):'fixture']),value);
        else request.body.append(name,value);
      }
    }else if(data){
      if(expected===200)check(op.requestBody.content['application/json'].schema,data,id+' body');
      request.headers['content-type']='application/json';
      request.body=JSON.stringify(data);
    }
    const res=await fetch(s.url+url,request);
    const mime=res.headers.get('content-type').split(';')[0];
    const set=op.responses[expected]||op.responses.default;
    const media=set.content[mime]??set.content[mime.split('/')[0]+'/*'];
    assert.ok(media,'undocumented response type '+id+' '+mime);
    const answer=mime==='application/json'?await res.json():await res.text();
    assert.equal(res.status,expected,id+' '+JSON.stringify(answer?.error));
    assert.ok(res.headers.get('x-request-id'));
    check(media.schema,answer,id+' response');
    if(expected===200)completed.add(id);
    return answer;
  }
  const contents=[{role:'user',parts:[{text:'hi'}]}];
  const idem={'Idempotency-Key':'request-1'};
  const input={model:'responses',input:'hi'};
  for(const op of ['listModels','getModel','listGeminiModels','getGeminiModel','usage','listRefunds'])await run(op);
  await run('estimate',{request:chat});
  await run('chat',chat,idem);
  await run('chat',chat,idem,{},409);
  await run('chat',{...chat,stream:true});
  const list=await run('listRequests');
  const original=s.read(list.data[0].id);
  refund(s.db,'owner',original.id,{amount:'0.000000001',expected:original.charged,note:'contract'});
  const refunds=await run('listRefunds');
  assert.equal(refunds.data[0].request_id,original.id);
  await run('getReceipt',null,{},list.data[0]);
  await run('receiptByTag',null,idem);
  await run('messages',chat);
  await run('countMessages',chat);
  const response=await run('responses',{...input,store:true});
  await run('forgetResponse',{id:response.id});
  await run('countResponses',input);
  for(const action of ['generateContent','streamGenerateContent','countTokens'])await run(action,{contents});
  for(const prefix of ['','v1_','express_','expressBeta_']){
    const row={model:'models/native-vector',content:{parts:[{text:'hello'}]}};
    const args={alias:'native-vector'};
    await run(prefix+'embedContent',row,{},args);
    await run(prefix+'batchEmbedContents',{requests:[row,row]},{},args);
  }
  for(const kind of ['embedding','moderation','speech'])await run(kind,{model:kind,input:'sample'});
  await run('rerank',{model:'rerank',query:'text',documents:['text','data']});
  await run('completion',{model:'completion',prompt:'sample'});
  await run('image',{model:'image',prompt:'sample'});
  await run('imageEdit',{model:'imageEdit',prompt:'sample',image:'fixture.png'});
  for(const kind of ['transcription','translation'])await run(kind,{model:kind,file:'sample.wav'});
  for(const suffix of ['','Ark','V1']){
    const job=await run('video'+suffix,{model:'video',duration:5,resolution:'720p',generate_audio:false,content:[{type:'text',text:'sample'}]});
    await run('listVideo'+suffix);
    await run('getVideo'+suffix,null,{},job);
  }
  const file=await run('uploadBatchFile',{purpose:'batch',file:'fixture.jsonl'});
  await run('listBatchFiles');
  await run('batchFile',null,{},file);
  await run('batchContent',null,{},file);
  const data={input_file_id:file.id,endpoint:'/v1/chat/completions',completion_window:'24h'};
  await run('previewBatch',data);
  const batch=await run('createBatch',data);
  await run('listBatches');
  await run('getBatch',null,{},batch);
  await run('cancelBatch',null,{},batch);
  await run('unsubmitted',null,{},batch);
  await run('deleteBatchFile',null,{},file);
  const remaining=[...operations.keys()].filter(id=>!completed.has(id));
  assert.deepEqual(remaining,[]);
  t.diagnostic('Validated '+completed.size+' operations'+(process.env.NICEAPI_VALIDATE_OAS?' with Swagger Parser and Ajv':''));
});
