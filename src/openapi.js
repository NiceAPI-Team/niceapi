import {version} from './version.js';
import {endpoints} from './protocol.js';
import {videoPaths} from './video.js';
import {adaptivePolicies} from './preferences.js';
import {batchEndpoints} from './batch-input.js';
import {vectorRoutes} from './vectors.js';

// This document is shared with the settings page. Only static metadata goes
// here. It must never reflect private model names, prices, origins or keys.
const ref=name=>({$ref:'#/components/schemas/'+name});
const object=(properties={},required=[],extra={})=>({type:'object',properties,...(required.length?{required}:{}),...extra});
const array=items=>({type:'array',items});
const list=items=>({...array(items),minItems:1});
const oneOf=(...options)=>({oneOf:options});
const options=(...values)=>({type:'string',enum:values});
const string={type:'string'};
const number={type:'number'};
const flag={type:'boolean'};
const integer={type:'integer',minimum:0};
const positive={type:'integer',minimum:1};
const nullable=s=>({anyOf:[s,{type:'null'}]});
const dollars={type:'string',pattern:'^[0-9]+(?:\\.[0-9]{1,9})?$',description:'十进制美元金额，最多九位小数'};
const model={type:'string',minLength:1,maxLength:150,description:'当前访问密钥有权使用的对外模型名'};
const attachment={type:'string',format:'binary'};
const input=oneOf(string,array({}),object());
const json=schema=>({'application/json':{schema}});
const parameter=(name,where,schema,description,required=false)=>({name,in:where,description,required,schema});
const query=(name,schema,description)=>parameter(name,'query',schema,description);
const pathParam=(name,schema,description)=>parameter(name,'path',schema,description,true);
const header=(name,schema,description)=>parameter(name,'header',schema,description);
const idem=header('Idempotency-Key',{...string,minLength:1,maxLength:160},'同一逻辑密钥下每次操作使用唯一标识，重复提交返回 409 和原请求号');
const hints=[
  header('X-NiceAPI-Max-USD',dollars,'本次允许预留的最高金额'),
  header('X-NiceAPI-Price-Version',positive,'要求匹配的价表版本'),
  header('X-NiceAPI-Preference',options('default',...adaptivePolicies),'仅允许模型目录中开放的偏好'),
  header('X-NiceAPI-Session',{...string,maxLength:160},'会话亲和的自定义标识')
];
const rates=object({mode:options('free','tokens','request','variants','variant'),input:dollars,read:dollars,write:dollars,write1h:dollars,
  output:dollars,each:dollars,unit:string,tier:object(),values:{type:'object',additionalProperties:dollars}},['mode']);
const bill=object({currency:options('USD'),price_version:positive,reserved:dollars,held:dollars,charged:dollars,
  legacy_total_only:flag,rate:rates,long_context:nullable(flag),before_credits:dollars,uncovered:dollars,
  lines:array(object({kind:string,spec:string,quantity:integer,unit:dollars,amount:dollars},['kind','quantity','unit','amount'])),
  credits:array(object({at_ms:integer,amount:dollars},['at_ms','amount'])),
  funding:object({plan:dollars,wallet:dollars,standard:dollars,plan_held:dollars,wallet_held:dollars,standard_held:dollars})
},['currency','price_version','reserved','held','charged']);
const status=options('pending','ok','failed','partial','cancelled','review','confirmed','released');
const request=object({object:options('request'),id:string,model,endpoint:string,stream:flag,started_ms:integer,ended_ms:nullable(integer),
  elapsed_ms:nullable(integer),first_content_ms:nullable(integer),http_status:nullable(integer),
  converted_to:nullable(options('chat','responses')),first_content_switched:flag,
  outcome:nullable(string),status,billing:bill,usage:nullable(object({input:integer,read:integer,write:integer,write1h:integer,output:integer})),
  task:object({id:string,status:string})},['object','id','model','endpoint','status','outcome','billing','started_ms']);
const messages=list(object({role:string,content:{description:'文本、内容块数组或工具消息'},tool_calls:array(object())},['role']));
const typedModel=(fields,required=[])=>object({model,...fields},['model',...required]);
const generation={temperature:number,top_p:number,stream:flag,tools:array(object()),max_tokens:positive};
const fileExpiry=object({anchor:options('created_at'),seconds:{type:'integer',minimum:3600,maximum:86400}},['anchor','seconds']);
const batchFields={input_file_id:string,endpoint:options(...batchEndpoints),completion_window:options('24h'),price_version:positive,
  max_total_usd:dollars,metadata:nullable(object({},[],{maxProperties:16,additionalProperties:{...string,maxLength:512}})),output_expires_after:fileExpiry};
const collection=schema=>object({object:options('list'),data:array(schema),first_id:nullable(string),last_id:nullable(string),has_more:flag},['object','data','has_more']);
const schemas={
  BatchFile:object({object:options('file'),id:string,bytes:integer,created_at:integer,expires_at:integer,filename:string,
    purpose:options('batch','batch_output'),status:options('processed')},['object','id','filename','created_at','expires_at','bytes','purpose']),
  BatchCreate:object(batchFields,['input_file_id','endpoint','completion_window'],{additionalProperties:false}),
  BatchPreview:object({object:options('batch.preview'),input_file_id:string,endpoint:string,model,price_version:positive,total:positive,route_ready:integer,
    reserve_usd:dollars,available_usd:nullable(dollars),constraint:nullable(ref('Constraint')),budget_ok:flag,expires_at:integer},['input_file_id','price_version','reserve_usd','total','budget_ok']),
  Batch:object({id:string,object:options('batch'),endpoint:string,input_file_id:string,completion_window:options('24h'),
    status:options('in_progress','completed','cancelling','cancelled','expired','failed'),output_file_id:nullable(string),error_file_id:nullable(string),
    created_at:integer,expires_at:integer,completed_at:nullable(integer),metadata:nullable(object()),
    request_counts:object({total:positive,completed:integer,failed:integer},['total','completed','failed']),
    niceapi:object({model,price_version:positive,reserve_usd:dollars,waiting_for:nullable(string),processing:flag,admitted:integer,unsubmitted:integer,remaining_file_available:flag})
  },['id','object','status','endpoint','input_file_id','created_at','expires_at','request_counts','niceapi']),
  Constraint:object({scope:string,period:nullable(string),reset_ms:nullable(integer)},['scope','period','reset_ms']),
  SpendingWindow:object({scope:string,period:string,since_ms:integer,reset_ms:nullable(integer),
    limit:dollars,spent:dollars,held:dollars,remaining:dollars},['scope','period','since_ms','reset_ms','limit','spent','held','remaining']),
  Error:object({error:object({message:string,type:string,code:oneOf(string,integer),reason:string,request_id:string,original:string,constraint:ref('Constraint'),available:nullable(dollars),limit:nullable(dollars),required:dollars},['message','code'])},['error']),
  Model:object({id:model,object:options('model'),kind:string,created:integer,owned_by:string,max_output_tokens:positive,
    native_count:flag,continuation_hours:integer,pricing:rates,routing_preferences:array(options(...adaptivePolicies))},['id','object','kind','pricing']),
  Estimate:object({endpoint:string,model,request:object()},['request']),
  EstimateResult:object({model,preference:string,currency:options('USD'),price_version:positive,reserve:dollars,available:nullable(dollars),
    constraint:nullable(ref('Constraint')),conversions:array(string),conversion_issue:string,first_content_limit_ms:nullable(integer),budget_ok:flag,route_available:flag,price_ok:flag,limit_ok:flag,input_estimate:integer,max_output:integer,required:array(string),
    subscription_reserve:dollars,wallet_reserve:dollars,history_estimate:integer},['model','price_version','reserve','budget_ok','route_available']),
  Usage:object({currency:options('USD'),zone:string,period:string,since:integer,spent:dollars,held:dollars,remaining:nullable(dollars),limit:nullable(dollars),
    rotated:flag,windows:array(ref('SpendingWindow')),subscription:nullable(object({windows:array(ref('SpendingWindow'))})),models:object()},['currency','spent','held','remaining']),
  Request:request,
  RequestPage:object({object:options('list'),data:array(ref('Request')),has_more:flag,next_before:nullable(string)},['object','data','has_more','next_before']),
  RefundPage:object({object:options('list'),total_count:integer,total_amount:dollars,currency:options('USD'),has_more:flag,next_before:nullable(string),
    data:array(object({object:options('refund'),id:string,request_id:string,at_ms:integer,started_ms:integer,model,endpoint:string,amount:dollars,currency:options('USD')},
      ['object','id','request_id','at_ms','started_ms','model','endpoint','amount','currency']))},['object','data','has_more','next_before','total_count','total_amount','currency']),
  Chat:typedModel({...generation,messages,max_completion_tokens:positive,stream_options:object({include_usage:flag}),response_format:object(),n:{const:1}},['messages']),
  Messages:typedModel({...generation,messages,system:oneOf(string,array(object()))},['messages']),
  Responses:typedModel({input:oneOf(string,array(object())),prompt:object(),previous_response_id:string,store:flag,stream:flag,tools:array(object()),max_output_tokens:positive}),
  Completion:typedModel({...generation,prompt:input},['prompt']),
  Gemini:object({contents:list(object()),systemInstruction:object(),tools:array(object()),generationConfig:object({maxOutputTokens:positive})},['contents']),
  Embedding:typedModel({input,dimensions:positive,encoding_format:options('float','base64')},['input']),
  GeminiEmbedding:object({model,content:object({parts:list(object())},['parts']),taskType:string,title:string,outputDimensionality:positive},['content']),
  GeminiVector:object({values:list(number)},['values']),
  Moderation:typedModel({input},['input']),
  Speech:typedModel({input:string,voice:oneOf(string,object()),response_format:string,speed:number},['input']),
  Transcription:typedModel({file:attachment,language:string,prompt:string,response_format:string},['file']),
  Rerank:typedModel({query:string,documents:array({}),top_n:positive},['query','documents']),
  Image:typedModel({prompt:string,n:{const:1},size:string,quality:string},['prompt']),
  ImageEdit:{...typedModel({image:attachment,'image[]':list(attachment),mask:attachment,prompt:string,size:string,quality:string},['prompt']),
    anyOf:[{required:['image']},{required:['image[]']}]},
  Video:typedModel({content:list(object({type:options('text','image_url','video_url','audio_url'),text:string,image_url:object(),video_url:object(),audio_url:object(),role:string},['type'])),
    duration:{type:'integer',minimum:4,maximum:30},resolution:options('480p','720p','1080p','4k'),generate_audio:flag,ratio:string,seed:{type:'integer'},
    watermark:flag,return_last_frame:flag,camera_fixed:flag,execution_expires_after:integer,safety_identifier:string},['content','duration','resolution','generate_audio']),
  Task:object({id:string,status:string,request_id:string,model,billing:object(),content:object(),poll_after_ms:integer},['id','status','request_id'])
};
const names={
  chat:['对话','对话生成与工具调用','Chat','stream'],
  messages:['对话','Anthropic 原生消息','Messages','stream'],
  responses:['对话','Responses 原生接口','Responses','stream'],
  completion:['对话','文本补全','Completion','stream'],
  embedding:['数据','生成文本向量','Embedding'],
  rerank:['数据','文档重排','Rerank'],
  moderation:['数据','内容审核','Moderation'],
  image:['媒体','生成图片','Image'],
  imageEdit:['媒体','上传图片并编辑','ImageEdit','form'],
  speech:['媒体','文字转语音','Speech','audio'],
  transcription:['媒体','语音转写','Transcription','form'],
  translation:['媒体','语音翻译','Transcription','form'],
  countMessages:['计数','计算 Messages 输入 Token','Messages'],
  countResponses:['计数','计算 Responses 输入 Token','Responses']
};
const securitySchemes={
  bearer:{type:'http',scheme:'bearer',description:'NiceAPI 访问密钥'},
  anthropic:{type:'apiKey',name:'x-api-key',in:'header'},
  google:{type:'apiKey',name:'x-goog-api-key',in:'header'}
};
const documentedHeaders={
  'x-request-id':{schema:string,description:'请求编号，进账本前的拒绝也有编号'},
  'x-niceapi-price-version':{schema:positive,description:'本次冻结的价格版本'},
  'x-niceapi-charge-nano-usd':{schema:integer,description:'非流式结算时已知的纳美元金额，流式或异步结果请查询收据'},
  'x-niceapi-status':{schema:status,description:'响应开始时若已知的账务状态'}
};

export function openapi(){
  const paths={};
  function add(method,path,operationId,tag,summary,{body,result=object(),params=[],format,relay=false,description}={}){
    const content=json(result);
    if(format==='stream')content['text/event-stream']={schema:string};
    if(format==='jsonl'){delete content['application/json'];content['application/jsonl']={schema:string};}
    if(format==='audio'){delete content['application/json'];content['audio/*']={schema:attachment};content['application/octet-stream']={schema:attachment};}
    if(['translation','transcription'].includes(operationId))content['text/plain']={schema:string};
    const edit={operationId,tags:[tag],summary,description,parameters:[...params,...(relay?[idem,...hints]:[])],
      responses:{
        200:{description:'成功',headers:relay?documentedHeaders:{'x-request-id':documentedHeaders['x-request-id']},content},
        default:{description:'请求失败，详见 error.code 与 error.request_id',content:json(ref('Error'))}
      }};
    if(body)edit.requestBody={required:true,content:format==='form'?{'multipart/form-data':{schema:body}}:json(body)};
    (paths[path]??={})[method]=edit;
  }
  const alias=pathParam('alias',model,'对外模型名称，路径部分请编码');
  const get=(...args)=>add('get',...args);
  const post=(...args)=>add('post',...args);
  get('/v1/models','listModels','发现','可用模型、费率和路由偏好',{result:object({object:options('list'),data:array(ref('Model'))},['data'])});
  get('/v1/models/{alias}','getModel','发现','单个模型详情',{result:ref('Model'),params:[alias]});
  get('/v1beta/models','listGeminiModels','发现','Gemini 原生模型目录',{result:object({models:array(object())},['models'])});
  get('/v1beta/models/{alias}','getGeminiModel','发现','Gemini 单个模型详情',{params:[alias]});
  post('/v1/estimate','estimate','用量','预检预算、费用上限与线路',{body:ref('Estimate'),result:ref('EstimateResult'),params:hints,description:'不会访问上游，也不占用预算。'});
  get('/v1/usage','usage','用量','当前密钥的支出、预留和预算',{result:ref('Usage')});
  get('/v1/refunds','listRefunds','用量','按退款到账时间查询当前密钥的退款流水及合计',{result:ref('RefundPage'),params:[
    query('limit',{...positive,maximum:100,default:20},'每页条数'),query('before',string,'上一页的 next_before'),query('model',model,'限定模型'),
    query('request_id',string,'指定原请求'),query('from_ms',integer,'最早退款时间，含此毫秒'),query('to_ms',integer,'最晚退款时间，不含此毫秒')]});
  get('/v1/requests','listRequests','用量','当前密钥的请求记录',{result:ref('RequestPage'),params:[
    query('limit',{...positive,maximum:100,default:20},'每页条数'),query('before',string,'上一页的 next_before'),query('model',model,'限定模型'),query('status',status,'按账务状态筛选')]});
  get('/v1/requests/by-idempotency-key','receiptByTag','用量','按幂等标识找回收据',{result:ref('Request'),params:[{...idem,required:true,description:'原推理调用使用的标识'}]});
  get('/v1/requests/{id}','getReceipt','用量','按请求编号查看收据',{result:ref('Request'),params:[pathParam('id',string,'原调用的 x-request-id')]});
  for(const [url,kind] of endpoints){
    if(kind==='video')continue;
    const [tag,summary,schema,format]=names[kind];
    post(url,kind,tag,summary,{body:ref(schema),format,relay:true,description:'使用对外模型名。未展开的业务字段和成功响应采用对应的供应商协议。'});
  }
  for(const action of ['generateContent','streamGenerateContent','countTokens']){
    const streaming=action==='streamGenerateContent',count=action==='countTokens';
    const body=count?object({contents:list(object()),generateContentRequest:object()}):ref('Gemini');
    const params=streaming?[alias,query('alt',options('sse'),'流式事件')]:[alias];
    post('/v1beta/models/{alias}:'+action,action,count?'计数':'对话',count?'计算 Gemini 输入 Token':streaming?'Gemini 流式生成':'Gemini 原生生成',
      {body,relay:true,format:streaming?'stream':undefined,params});
  }
  for(const [i,base] of vectorRoutes.entries()){
    const prefix=['','v1_','express_','expressBeta_'][i];
    post(base+'{alias}:embedContent',prefix+'embedContent','数据','Gemini 单条向量',
      {body:ref('GeminiEmbedding'),params:[alias],relay:true,result:object({embedding:ref('GeminiVector')},['embedding'])});
    post(base+'{alias}:batchEmbedContents',prefix+'batchEmbedContents','数据','Gemini 批量向量',
      {body:object({requests:{...list(ref('GeminiEmbedding')),maxItems:100}},['requests']),
        params:[alias],relay:true,result:object({embeddings:list(ref('GeminiVector'))},['embeddings'])});
  }
  post('/v1/responses/forget','forgetResponse','对话','清除本地会话续接映射',{body:object({id:string},['id']),result:object({forgotten:flag,deleted_upstream:flag})});
  const page=[query('after',string,'前一页的 last_id'),query('order',options('asc','desc'),'按创建时间排序'),query('limit',{...positive,maximum:100},'每页条数')];
  const file=[pathParam('id',string,'当前密钥的文件编号')],job=[pathParam('id',string,'当前密钥的批次编号')];
  post('/v1/files','uploadBatchFile','批处理','上传批处理输入文件',{format:'form',result:ref('BatchFile'),body:object({purpose:options('batch'),file:attachment,
    'expires_after[anchor]':options('created_at'),'expires_after[seconds]':{type:'integer',minimum:3600,maximum:86400}},['purpose','file']),
    description:'需启用项目批处理。JSONL 最多 2 MiB、100 条，使用相同接口与模型。上传不会发起推理。'});
  get('/v1/files','listBatchFiles','批处理','列出保留中的文件',{params:[...page,query('purpose',options('batch','batch_output'),'文件用途')],result:collection(ref('BatchFile'))});
  get('/v1/files/{id}','batchFile','批处理','查询输入或结果文件',{params:file,result:ref('BatchFile')});
  get('/v1/files/{id}/content','batchContent','批处理','下载文件内容',{params:file,format:'jsonl'});
  add('delete','/v1/files/{id}','deleteBatchFile','批处理','删除已不用的文件',{params:file,result:object({deleted:flag,id:string,object:options('file')},['id','deleted'])});
  post('/v1/batches/preview','previewBatch','批处理','预检整批费用和可用线路',{body:object(batchFields,['input_file_id','endpoint']),result:ref('BatchPreview')});
  post('/v1/batches','createBatch','批处理','按当前模型配置提交推理任务',{body:ref('BatchCreate'),result:ref('Batch'),
    params:[{...idem,description:'同一密钥与同一提交参数可取回原批次。输入文件只能建批一次。'}]});
  get('/v1/batches','listBatches','批处理','查询近期批次',{params:page,result:collection(ref('Batch'))});
  get('/v1/batches/{id}','getBatch','批处理','检查进度和结果文件编号',{params:job,result:ref('Batch')});
  post('/v1/batches/{id}/cancel','cancelBatch','批处理','取消还未开始的任务',{params:job,result:ref('Batch')});
  get('/v1/batches/{id}/remaining','unsubmitted','批处理','导出没有受理过的输入行',{params:job,format:'jsonl',description:'仅在结束后且输入文件未过期时可用，不含已受理失败和状态不明的行。'});
  videoPaths.forEach((url,index)=>{
    const suffix=['','Ark','V1'][index];
    post(url,'video'+suffix,'媒体','提交视频任务'+(index?' · 兼容路径':''),{body:ref('Video'),result:ref('Task'),relay:true});
    get(url,'listVideo'+suffix,'媒体','列出当前密钥的视频任务',{params:[query('page_size',{...positive,maximum:100},'每页条数'),
      query('page_num',positive,'页码'),query('filter.status',string,'任务状态')],result:object({total:integer,items:array(ref('Task'))},['total','items'])});
    get(url+'/{id}','getVideo'+suffix,'媒体','查询视频任务状态和结果',{params:[pathParam('id',string,'网关签发的任务编号')],result:ref('Task')});
  });
  return {openapi:'3.1.1',info:{title:'NiceAPI',version,description:'使用服务根地址作为服务器。认证信息只放在请求头。文档覆盖网关校验的公共字段，供应商扩展和响应结构以对应原生协议为准。'},
    servers:[{url:'/'}],security:[{bearer:[]},{anthropic:[]},{google:[]}],paths,components:{securitySchemes,schemas}};
}
