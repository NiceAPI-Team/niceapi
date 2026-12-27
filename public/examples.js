export const paths={
  chat:'/v1/chat/completions',responses:'/v1/responses',embedding:'/v1/embeddings',image:'/v1/images/generations',
  speech:'/v1/audio/speech',rerank:'/v1/rerank',messages:'/v1/messages',generate:'/v1beta/models/{model}:generateContent',
  countMessages:'/v1/messages/count_tokens',countResponses:'/v1/responses/input_tokens',countGenerate:'/v1beta/models/{model}:countTokens',
  embedContent:'/v1beta/models/{model}:embedContent',batchEmbedContents:'/v1beta/models/{model}:batchEmbedContents',
  transcription:'/v1/audio/transcriptions',translation:'/v1/audio/translations',imageEdit:'/v1/images/edits',
  moderation:'/v1/moderations',completion:'/v1/completions',video:'/v1/video/tasks'
};
export const multipart=new Set(['transcription','translation','imageEdit']);
export const pathFor=(name,kind)=>paths[kind].replace('{model}',encodeURIComponent(name));
export function protocols(m) {
  const opts=m.kind==='chat'?{chat:'Chat Completions',messages:'Anthropic Messages',generate:'Gemini 原生',responses:'Responses'}:{[m.kind]:paths[m.kind]};
  if(m.kind==='embedding')Object.assign(opts,{embedContent:'Gemini · 单条向量',batchEmbedContents:'Gemini · 批量向量'});
  if(m.tuning?.allowCount||m.nativeCount) {
    if(m.kind==='chat')Object.assign(opts,{countMessages:'Messages 输入计数',countGenerate:'Gemini 输入计数'});
    if(['chat','responses'].includes(m.kind))opts.countResponses='Responses 输入计数';
  }
  return opts;
}
function fileCode(url,name,kind,lang) {
  const image=kind==='imageEdit';
  const field=image?'image':'file';
  const file=image?'input.png':'voice.wav';
  const data=sample(name,kind);
  const params=Object.entries(data);
  if(lang==='python')return `import os
import requests

with open("${file}", "rb") as source:
    r = requests.post(
        "${url}",
        headers={"Authorization": "Bearer " + os.environ["NICEAPI_KEY"]},
        files={"${field}": ("${file}", source, "${image?'image/png':'audio/wav'}")},
        data=${JSON.stringify(data)},
        timeout=120,
    )
r.raise_for_status()
print(r.json())`;
  if(lang==='node')return `import { openAsBlob } from "node:fs";

const body = new FormData();
body.set("${field}", await openAsBlob("${file}"), "${file}");
${params.map(([k,v])=>'body.set("'+k+'", '+JSON.stringify(v)+');').join('\n')}
const res = await fetch("${url}", {
  method: "POST",
  headers: {Authorization: "Bearer " + process.env.NICEAPI_KEY},
  body
});
if (!res.ok) throw new Error(await res.text());
console.log(await res.json());`;
  if(lang==='powershell')return `# PowerShell 7
$headers = @{ Authorization = "Bearer $env:NICEAPI_KEY" }
$form = @{
  ${field} = Get-Item -LiteralPath './${file}'
${params.map(([k,v])=>"  "+k+" = '"+v+"'").join('\n')}
}
Invoke-RestMethod -Method Post -Uri "${url}" -Headers $headers -Form $form`;
  return `curl "${url}" \\
  -H "Authorization: Bearer $NICEAPI_KEY" \\
  -F '${field}=@${file}' \\
  ${params.map(([k,v])=>"--form-string '"+k+"="+v+"'").join(' \\\n  ')}`;
}
export function sample(name,kind) {
  const model=name;
  const messages=[{role:'user',content:'你好，介绍一下自己。'}];
  switch(kind) {
    case 'countMessages':return {model,messages};
    case 'countGenerate':return {contents:[{role:'user',parts:[{text:'NiceAPI'}]}]};
    case 'countResponses':return {model,input:'Hello'};
    case 'moderation':return {model,input:'Hello'};
    case 'video':return {model,content:[{type:'text',text:'Morning clouds drift over a blue mountain lake.'}],resolution:'720p',duration:5,generate_audio:false};
    case 'completion':return {model,prompt:'NiceAPI',max_tokens:80};
    case 'transcription':case 'translation':return {model,response_format:'json'};
    case 'imageEdit':return {model,prompt:'Change the background to ochre.'};
    case 'messages':return {model,messages,max_tokens:128};
    case 'generate':return {contents:[{role:'user',parts:[{text:messages[0].content}]}]};
    case 'responses':return {model,input:messages[0].content};
    case 'speech':return {model,input:'Hello',voice:'alloy'};
    case 'embedding':return {model,input:'NiceAPI'};
    case 'embedContent':return {content:{parts:[{text:'NiceAPI'}]}};
    case 'batchEmbedContents':return {requests:['搜索文档','查询价格'].map(text=>({model:'models/'+name,content:{parts:[{text}]}}))};
    case 'rerank':return {model,query:'API gateway',documents:['NiceAPI','Coffee']};
    case 'image':return {model,prompt:'A blue ceramic teapot on a table',n:1};
    default:return {model,messages,max_tokens:128};
  }
}
export function codeFor(name,kind,lang,origin=location.origin) {
  const url=origin+pathFor(name,kind);
  if(multipart.has(kind))return fileCode(url,name,kind,lang);
  const body=sample(name,kind);
  const text=JSON.stringify(body,null,2);
  if(lang==='python')return `import os
import requests

response = requests.post(
    "${url}",
    headers={"Authorization": "Bearer " + os.environ["NICEAPI_KEY"]},
    json=${text.replaceAll('\n','\n    ').replace(/: (true|false)(?=,|\n)/g,(_,v)=>': '+(v==='true'?'True':'False'))},
    timeout=90,
)
response.raise_for_status()
${kind==='speech'?'with open("audio.mp3", "wb") as file:\n    file.write(response.content)':'print(response.json())'}`;
  if(lang==='node')return `const response = await fetch("${url}", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: "Bearer " + process.env.NICEAPI_KEY
  },
  body: JSON.stringify(${text.replaceAll('\n','\n  ')})
});
if (!response.ok) throw new Error(await response.text());
${kind==='speech'?'const audio = await response.arrayBuffer();':'console.log(await response.json());'}`;
  if(lang==='powershell')return `$headers = @{ Authorization = "Bearer $env:NICEAPI_KEY" }
$body = @'
${text}
'@
Invoke-RestMethod -Method Post -Uri "${url}" -Headers $headers -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))${kind==='speech'?' -OutFile audio.mp3':''}`;
  return `curl "${url}" \\
  -H "Authorization: Bearer $NICEAPI_KEY" \\
  -H "Content-Type: application/json" \\
  -d '${text}'${kind==='speech'?' -o audio.mp3':''}`;
}
