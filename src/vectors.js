import {check,integer,list,record,Fault} from './lib.js';
import {readUsage} from './money.js';

export const geminiVector=new Set(['embedContent','batchEmbedContents']);
export const vectorRoutes=['/v1beta/models/','/v1/models/','/v1/publishers/google/models/','/v1beta1/publishers/google/models/'];
const maxItems=100;
const bound=value=>integer(value,'向量维度',1,65536);
const nativeName=name=>['models/'+name,name,'publishers/google/models/'+name];
function part(p){
  record(p);
  const modes=['text','inlineData','inline_data','fileData','file_data'].filter(k=>p[k]!=null);
  check(modes.length===1,'向量输入的每个片段需要一种文本或媒体内容');
  if(modes[0]==='text')check(typeof p.text==='string'&&p.text.trim(),'向量文本不能为空');
  else {
    const item=record(p[modes[0]]);
    check(typeof (item.mimeType??item.mime_type)==='string','媒体需要 mimeType');
    const data=modes[0].startsWith('inline')?item.data:item.fileUri??item.file_uri;
    check(typeof data==='string'&&data.length,'缺少媒体内容或地址');
  }
}

export function validateVectors(model,endpoint,body){
  const locked=model.tuning?.vectorSize||0;
  if(endpoint==='embedding'){
    if(body.dimensions!=null){
      bound(body.dimensions);
      check(!locked||body.dimensions===locked,'该模型已固定向量维度','vector_size');
    }
    if(body.encoding_format!=null)check(['float','base64'].includes(body.encoding_format),'不支持此向量编码');
    return;
  }
  check(!body.stream,'向量接口不接受流式请求');
  if(endpoint==='batchEmbedContents')check(Object.keys(body).every(k=>['requests','model','stream'].includes(k)),'批量向量仅接受 requests');
  const rows=endpoint==='batchEmbedContents'?list(body.requests,maxItems,'requests'):[body];
  check(rows.length>0,'向量批次不能为空');
  for(const row of rows){
    record(row);
    // URL aliases are authoritative. Never let a nested batch select a different model.
    check(row.model==null||nativeName(model.name).includes(row.model),'向量模型必须与请求路径一致','model_mismatch');
    const parts=list(record(row.content).parts,1024,'parts');
    check(parts.length,'向量内容不能为空');
    for(const p of parts)part(p);
    check(row.outputDimensionality==null||row.output_dimensionality==null,'向量维度只能设置一次');
    const size=row.outputDimensionality??row.output_dimensionality;
    if(size!=null)check(bound(size)&&(!locked||size===locked),'该模型已固定向量维度','vector_size');
  }
}
function inputs(body){
  return Array.isArray(body.input)&&!body.input.every(Number.isInteger)?body.input:[body.input];
}
function convertible(body){
  const allowed=['input','model','dimensions','encoding_format','stream'];
  const rows=inputs(body);
  if(!rows.length||rows.length>maxItems||!rows.every(v=>typeof v==='string'&&v.trim())||
      Object.keys(body).some(k=>!allowed.includes(k)))
    throw new Fault(400,'unsupported_conversion','Gemini 向量转换支持 1 至 100 段文本、dimensions 与 encoding_format，其他参数需要兼容渠道');
  return rows;
}
const dimensions=(size)=>size?{outputDimensionality:size}:{};
export function vectorTarget(req,lane){
  const {upstream,target}=lane;
  const prefix=target.url?.endsWith('/publishers/google')?'publishers/google/models/':'models/';
  const model=prefix+upstream;
  const path='/models/'+encodeURIComponent(upstream)+':';
  const {endpoint,body,vectorSize}=req;
  if(endpoint==='embedding'){
    const items=convertible(body).map(text=>({content:{parts:[{text}]},...dimensions(body.dimensions||vectorSize)}));
    if(items.length===1)return {path:path+'embedContent',converted:true,body:items[0]};
    return {path:path+'batchEmbedContents',converted:true,body:{requests:items.map(item=>({...item,model}))}};
  }
  const single=row=>{
    const {model:alias,stream,...out}=row;
    return {...out,...dimensions(vectorSize&&out.output_dimensionality==null?vectorSize:0)};
  };
  const data=endpoint==='embedContent'?single(body):{requests:body.requests.map(row=>({...single(row),model}))};
  return {path:path+endpoint,converted:false,body:data};
}

function validVector(v,size){
  check(Array.isArray(v)&&v.length&&v.length<=65536&&(!size||v.length===size)&&
    v.every(n=>Number.isFinite(n)&&Number.isFinite(Math.fround(n))),'上游向量维度或数值无效','invalid_vector',502);
}
function encode(v){
  const bytes=Buffer.alloc(v.length*4);
  for(let i=0;i<v.length;i++)bytes.writeFloatLE(v[i],4*i);
  return bytes.toString('base64');
}
function measured(data,items){
  // Prefer one aggregate. Do not add it to the per-item figures. Incomplete
  // item counts, like missing metadata, must leave a token tariff in review.
  const total=data.usageMetadata?.promptTokenCount??data.usage_metadata?.prompt_token_count;
  if(total!=null)return readUsage('gemini',{promptTokenCount:total});
  const values=items.map(row=>row.statistics?.token_count??row.statistics?.tokenCount??row.usageMetadata?.promptTokenCount);
  if(!values.every(n=>Number.isSafeInteger(n)&&n>=0))return null;
  return readUsage('gemini',{promptTokenCount:values.reduce((a,b)=>a+b,0)});
}
export function vectorReply(req,provider,data){
  const {body,endpoint,alias,vectorSize}=req;
  if(provider==='openai'){
    const n=inputs(body).length;
    const seen=new Set();
    check(Array.isArray(data.data)&&data.data.length===n&&n>0,'上游向量数量无效','invalid_vector',502);
    let size=body.dimensions||vectorSize;
    const rows=data.data.map((item,pos)=>{
      const i=item?.index??pos;
      check(Number.isInteger(i)&&i>=0&&i<n&&!seen.has(i),'上游向量索引无效','invalid_vector',502);
      seen.add(i);
      let value=item?.embedding;
      if(typeof value==='string'){
        const bytes=Buffer.from(value,'base64');
        check(bytes.length>0&&bytes.length%4===0&&bytes.length<=262144&&value===bytes.toString('base64'),
          '上游向量编码无效','invalid_vector',502);
        const x=Array.from({length:bytes.length/4},(_,j)=>bytes.readFloatLE(j*4));
        validVector(x,size);size=x.length;
        if(body.encoding_format!=='base64')value=x;
      }else{
        validVector(value,size);size=value.length;
        if(body.encoding_format==='base64')value=encode(value);
      }
      return {...item,index:i,embedding:value};
    });
    return {payload:{...data,model:alias,data:rows.sort((a,b)=>a.index-b.index)},usage:readUsage('embedding',data.usage)};
  }
  const converted=endpoint==='embedding';
  const batch=endpoint==='batchEmbedContents'||converted&&inputs(body).length>1;
  const rows=converted?inputs(body):batch?body.requests:[body];
  const items=batch?data.embeddings:[data.embedding];
  check(Array.isArray(items)&&items.length===rows.length,'上游向量数量无效','invalid_vector',502);
  let defaultSize=0;
  for(const [i,item] of items.entries()){
    const size=vectorSize||(converted?body.dimensions:rows[i].outputDimensionality??rows[i].output_dimensionality);
    check(item?.index==null||item.index===i,'上游向量索引无效','invalid_vector',502);
    validVector(item?.values,size||defaultSize);
    if(!size)defaultSize=item.values.length;
  }
  const usage=measured(data,items);
  if(!converted){
    const payload={...data};
    if('model' in data)payload.model=alias;
    if('modelVersion' in data)payload.modelVersion=alias;
    return {payload,usage};
  }
  return {payload:{object:'list',model:alias,data:items.map((item,index)=>({object:'embedding',index,
    embedding:body.encoding_format==='base64'?encode(item.values):item.values})),
    ...(usage?{usage:{prompt_tokens:usage.input,total_tokens:usage.input}}:{})},usage};
}
