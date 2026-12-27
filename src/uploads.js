import {check,Fault,choice,modelName} from './lib.js';

export const uploads=new Set(['imageEdit','transcription','translation']);
const fields={
  imageEdit:['model','prompt','size','quality','n','background','output_format','output_compression','input_fidelity','moderation','response_format','user','stream','partial_images'],
  transcription:['model','language','prompt','response_format','temperature','stream','timestamp_granularities[]','include[]','chunking_strategy','known_speaker_names[]','known_speaker_references[]'],
  translation:['model','prompt','response_format','temperature']
};
const pictureTypes={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'};
const audioTypes={flac:'audio/flac',mp3:'audio/mpeg',mp4:'audio/mp4',mpeg:'audio/mpeg',mpga:'audio/mpeg',m4a:'audio/mp4',ogg:'audio/ogg',wav:'audio/wav',webm:'audio/webm'};

// Use the platform's multipart parser and rebuild an allowlisted request.
// Do not forward part headers, the original path, filenames or inbound cookies.
export async function upload(endpoint,data,type) {
  check(/^multipart\/form-data\s*;\s*boundary=/i.test(type||'') && type.length<240,'此接口需要 multipart/form-data 文件上传','invalid_content_type',415);
  let parsed;
  try {parsed=await new Response(data,{headers:{'content-type':type}}).formData();}
  catch {throw new Fault(400,'invalid_multipart','无法读取上传表单，请检查 boundary 和文件字段');}
  if(endpoint==='batchFile')return parsed;
  const image=endpoint==='imageEdit';
  const allowed=fields[endpoint];
  const extensions=image?pictureTypes:audioTypes;
  const entries=[];
  const files=new Map(),seen=new Map();
  for (const [name,value] of parsed) {
    check(entries.length<80,'上传表单字段过多');
    if (typeof value==='string') {
      check(allowed.includes(name),'包含不支持的表单字段');
      check(name.endsWith('[]')||!seen.has(name),'表单字段重复');
      check(value.length<=65536,'文本字段过大');
      if (name==='n')check(value==='1','每次调用只支持生成一张图片');
      if (name==='stream')check(value==='false','该上传接口暂不支持流式响应');
      if (name==='model')modelName(value);
      if (name==='response_format'&&!image)choice(value,endpoint==='translation'?['json','verbose_json','text','srt','vtt']:['json','verbose_json','diarized_json','text','srt','vtt'],'音频返回格式');
      seen.set(name,value);
      entries.push([name,value]);
    } else {
      check(image?['image','image[]','mask'].includes(name):name==='file','文件字段无效');
      const ext=value.name.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      check(ext && Object.hasOwn(extensions,ext) && value.size>0,'上传文件为空或格式不受支持');
      if (name==='mask')check(ext==='png','蒙版需为 PNG 文件');
      const n=(files.get(name)||0)+1;
      check(n<=(name==='image[]'?16:1),'文件数量超出限制');
      files.set(name,n);
      entries.push([name,value.slice(0,value.size,extensions[ext]),'upload-'+entries.length+'.'+ext]);
    }
  }
  check(seen.has('model'),'请指定对外模型名');
  if (image) {
    check(!!files.get('image')!==!!files.get('image[]'),'请提供 image 文件或一组 image[] 文件');
    check(seen.get('prompt')?.trim(),'图片编辑需要 prompt');
  } else check(files.get('file')===1,'请提供 file 文件');
  const body={model:seen.get('model'),response_format:seen.get('response_format'),prompt:seen.get('prompt'),size:seen.get('size'),quality:seen.get('quality')};
  return {body,entries};
}
export function buildUpload(entries,model) {
  const form=new FormData();
  for(const [name,value,file] of entries) {
    if (file) form.append(name,value,file);
    else form.append(name,name==='model'?model:value);
  }
  return form;
}
export function transcriptText(req) {
  return ['transcription','translation'].includes(req.endpoint)&&['text','vtt','srt'].includes(req.body.response_format);
}
