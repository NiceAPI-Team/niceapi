import {constraintInfo} from './windows.js';
import {$,$$,h,show,store,button,square,icon,pill,select,input,field,amount,toggle,note,submit,empty,def,ms,num,usd,api,saveFile,copy,canEdit,kinds,modelByName,checkOf,dataOf} from './ui.js';
import {sample,multipart,protocols,pathFor} from './examples.js';
import {taskActions,watchTask,clearTask} from './tasks.js';

let current,download,asset;
const renders=new WeakMap();
const version=new WeakMap();
function dispose(){
  clearTask();
  if(asset)URL.revokeObjectURL(asset);
  download=asset=null;
}
export function stopLab(){current?.abort();dispose();}
export const labBusy=()=>!!current;
const blank=()=>h`<div class="panel play-blank">${empty('code','查看接口返回','预检只校验参数、线路和预算。发送时才会调用上游，文件仅随发送上传。')}</div>`;
const isImage=k=>k==='imageEdit';
function uploadBox(name,accept,caption,required=false){
  return h`<span class="upload-pane"><input type="file" name="${name}" accept="${accept}" ${required?'required':''}>
    ${icon('upload',21)}<span><b>${caption}</b><small>${accept.split(',').map(v=>v.slice(1).toUpperCase()).join(' · ')}</small></span></span>`;
}
function inputs(m,kind){
  const upload=multipart.has(kind);
  const pic=isImage(kind);
  const payload=sample(m.name,kind);
  delete payload.model;
  if(kind==='chat'||kind==='messages'||kind==='completion')payload.max_tokens=Math.min(128,m.maxOutput);
  return h`<div class="lab-path"><strong>POST</strong><code>${pathFor(m.name,kind)}</code></div>
    ${kind.startsWith('count')?note('计数会把输入发送给上游，计入请求限流。本次不扣费。'):''}
    ${kind==='video'?h`<div>${button('recent-tasks','查看此密钥最近的任务','history','small')}</div>${note('发送即提交异步任务，离开页面不会取消生成。成功后按下单价表结算。建议先预检。')}`:''}
    ${upload?field(pic?'原图':'音频文件',uploadBox('asset',pic?'.png,.jpg,.jpeg,.webp':'.flac,.mp3,.mp4,.mpeg,.mpga,.m4a,.ogg,.wav,.webm','选择文件或拖放到这里',true),h`<span id="file-size">整个表单最多 ${num(store.data.maxBody/1048576,2)} MiB</span>`):''}
    ${pic?field('蒙版 · 可选',uploadBox('mask','.png','选择蒙版或拖放到这里')):''}
    ${field(upload?'表单文本参数 · JSON':'请求参数 · JSON',h`<textarea rows="${upload?5:9}" class="json-input" name="payload" spellcheck="false" maxlength="1000000" required>${JSON.stringify(payload,null,2)}</textarea>`,upload?'每个参数按表单字段发送，模型名自动填写。':'自动使用所选模型。调试视图接收非流式返回。')}`;
}
export function lab(models,initial) {
  const model=models.find(m=>m.name===store.playModel)||models[0];
  const opts=Object.fromEntries(models.map(m=>[m.name,m.name+' · '+kinds[m.kind]]));
  return h`<div class="play-layout lab-layout"><form data-form="lab" class="panel play-config">
    <div class="split"><h2>接口调试</h2>${square('lab-reset','refresh','重置参数与结果')}</div>
    ${field('调试模型',select('model',opts,model.name))}
    ${field('请求接口',select('endpoint',protocols(model),model.kind))}
    ${field('访问密钥',input('token',initial,'nk_…','password',true,h`autocomplete="off" spellcheck="false"`),'仅本页临时使用，离开后清除。')}
    <div class="actions">${store.me.demo?button('demo-key','生成演示密钥','key','small'):canEdit()?button('new-key','创建密钥','key','small'):''}${button('check-key','权限与预算','','text')}</div>
    <div id="key-info" hidden></div>
    <div id="lab-fields">${inputs(model,model.kind)}</div>
    <details><summary>费用保护</summary>
      ${field('单次费用上限 · USD',amount('requestBudget'))}
      ${toggle('pinPrice','锁定已预检的价表',true,'变更模型或接口后请重新预检。')}
    </details>
    <div class="form-error" role="alert" hidden></div>
    <div class="actions">${button('lab-quote','仅预检','sliders')}${submit('发送请求','send')}<button type="button" class="btn danger" id="halt" hidden data-action="lab-halt">${icon('stop',15)} 停止</button></div>
  </form><div class="play-results" id="play-results">${blank()}</div></div>`;
}
function refresh(f,update) {
  const m=modelByName(f.elements.model.value);
  store.playModel=m.name;
  if(update) {
    const endpoint=f.elements.endpoint;
    endpoint.replaceChildren(...Object.entries(protocols(m)).map(([key,name])=>new Option(name,key,false,key===m.kind)));
  }
  show($('#lab-fields',f),inputs(m,f.elements.endpoint.value));
  show($('#play-results'),blank());
  $('.form-error',f).hidden=true;
  version.delete(f);renders.delete(f);dispose();
}
export function labChange(el){
  const f=el.form;
  if(f?.dataset.form!=='lab')return;
  if(el.name==='token')resetAccess(f);
  if(['model','endpoint'].includes(el.name))refresh(f,el.name==='model');
  if(el.type==='file') {
    const size=$$('input[type=file]',f).reduce((n,input)=>n+(input.files[0]?.size||0),0);
    $('b',el.parentElement).textContent=el.files[0]?.name||'选择文件或拖放到这里';
    $('#file-size',f).textContent='已选 '+(size<1024?num(size)+' B':num(size/1024,1)+' KiB')+' · 表单上限 '+num(store.data.maxBody/1048576,2)+' MiB';
  }
}
export function resetAccess(f){
  dispose();version.delete(f);renders.delete(f);
  $('#key-info',f).hidden=true;
  show($('#play-results'),blank());
}
function request(f,d,preview) {
  const kind=d.endpoint;
  let data;
  try {data=JSON.parse(d.payload);} catch {throw new Error('参数不是有效的 JSON，请检查引号与逗号。');}
  if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('参数应为 JSON 对象。');
  if(data.stream)throw new Error('当前调试视图仅支持非流式调用，请关闭 stream。');
  if(['generate','countGenerate','embedContent','batchEmbedContents'].includes(kind))delete data.model;
  else data.model=d.model;
  if(preview)return JSON.stringify({request:data,model:d.model,endpoint:kind});
  if(!multipart.has(kind))return JSON.stringify(data);
  const form=new FormData();
  for (const [k,v] of Object.entries(data)){
    if (v==null||typeof v==='object')throw new Error('表单文本参数须为单个字符串、布尔值或数字。');
    form.set(k,String(v));
  }
  form.set(isImage(kind)?'image':'file',d.asset);
  if(d.mask?.size)form.set('mask',d.mask);
  if((d.asset?.size||0)+(d.mask?.size||0)>=store.data.maxBody)throw new Error('文件总大小已超过站点单次上传限制。');
  return form;
}
async function result(resp) {
  const type=resp.headers.get('content-type')?.split(';')[0]||'';
  if(!resp.ok) {
    const payload=await resp.json().catch(()=>null);
    throw new Error(payload?.error?.message||'请求失败，HTTP '+resp.status);
  }
  if(type==='application/json')return {data:await resp.json(),type};
  if(type==='text/plain')return {data:await resp.text(),type};
  return {data:await resp.blob(),type};
}
const audioExt={'audio/mpeg':'mp3','audio/mp3':'mp3','audio/wav':'wav','audio/flac':'flac','audio/aac':'aac','audio/ogg':'ogg','audio/opus':'opus','audio/pcm':'pcm'};
function format(data,type) {
  if(data instanceof Blob) {
    const ext=Object.hasOwn(audioExt,type)?audioExt[type]:'bin';
    download={data,name:'audio.'+ext,type};
    if(type.startsWith('audio/'))asset=URL.createObjectURL(data);
    return h`${asset?h`<audio controls preload="metadata" src="${asset}"></audio>`:''}<small>${type} · ${num(data.size/1024,1)} KiB</small>`;
  }
  const value=type==='text/plain'?data:JSON.stringify(data,null,2);
  download={data:value,type,name:type==='text/plain'?'result.txt':'result.json'};
  const b64=data?.data?.[0]?.b64_json;
  let preview;
  if(typeof b64==='string'&&/^(?:iVBORw0KGgo|\/9j\/|UklGR)/.test(b64)) {
    try{
      const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
      const mime=b64.startsWith('iVBOR')?'image/png':b64.startsWith('/9j/')?'image/jpeg':'image/webp';
      const img=new Blob([bytes],{type:mime});
      asset=URL.createObjectURL(img);
      preview=h`<img alt="返回的图像" src="${asset}">`;
      download.image={name:'image.'+mime.slice(6),data:img,type:mime};
    }catch{}
  }
  const notice=data?.data?.[0]?.url?'上游返回了远程地址。为保护隐私，页面不会自动访问。':'';
  const clipped=value.length>18000;
  return h`${preview||''}${notice?note(notice):''}<pre class="code-block" id="lab-output">${value.slice(0,18000)}${clipped?'\n… 预览已截断，下载可获取完整内容。':''}</pre>`;
}
export async function runLab(f,d,headers,preview=false) {
  if(current)throw new Error('上一次调试还在进行。');
  const body=request(f,d,preview);
  if(body instanceof FormData)delete headers['Content-Type'];
  if(!preview&&checkOf(f,'pinPrice')&&version.has(f))headers['X-NiceAPI-Price-Version']=String(version.get(f));
  const ticket=Symbol();
  renders.set(f,ticket);
  const target=$('#play-results');
  const ctl=new AbortController();current=ctl;
  const started=performance.now();
  const halt=$('#halt',f),send=$('button[type=submit]',f);
  halt.hidden=false;send.hidden=true;
  const lock=$$('button,input,select,textarea',f).filter(el=>el!==halt&&el!==send&&!el.disabled);
  for(const el of lock)el.disabled=true;
  dispose();
  show(target,h`<div class="panel play-blank"><div class="loader" aria-label="正在提交"></div></div>`);
  if(innerWidth<840)target.scrollIntoView({block:'start'});
  let rid;
  try{
    const r=await fetch(preview?'/v1/estimate':pathFor(d.model,d.endpoint),{method:'POST',headers,body,signal:ctl.signal});
    rid=r.headers.get('x-request-id');
    const {data,type}=await result(r);
    if(!f.isConnected||renders.get(f)!==ticket)return;
    const elapsed=performance.now()-started;
    if(preview) {
      version.set(f,data.price_version);
      const ok=data.route_available&&data.budget_ok&&data.limit_ok;
      show(target,h`<div class="panel access-box">
        <div class="split"><h2>预检结果</h2>${pill(ok?'可发送':!data.route_available?'无可用线路':!data.limit_ok?'单次限额不足':'预算不足',ok?'good':'warn')}</div>
        ${note('未调用上游，未上传文件，未占用预算。厂商可能有额外的参数和文件格式限制。')}
        ${data.redactions?note('按项目规则，发送前将替换 '+Object.values(data.redactions).reduce((s,n)=>s+n,0)+' 处敏感信息。','warn'):''}
        ${data.conversion_issue?note(data.conversion_issue,'warn'):data.conversions?.length?note('可用线路可能转换到 '+data.conversions.join('、')+' 接口。'):''}
        <dl>${def('预留上限','$'+data.reserve)}${def('当前可用额度',data.available==null?'不限':'$'+data.available)}${data.history_estimate?def('历史输入估计',num(data.history_estimate)+' Token'):''}${def('生效价表','#'+data.price_version)}${def('模型',d.model)}${constraintInfo(data.constraint)}</dl>
      </div>`);
      return;
    }
    if(d.endpoint==='video')return await watchTask(data.id,f);
    const value=format(data,type);
    const row=await api('logs/'+rid).catch(()=>null);
    if(!f.isConnected||renders.get(f)!==ticket)return;
    show(target,h`<section class="panel response lab-result"><div class="split"><h2>${d.model}</h2>${pill('HTTP 200','good',true)}</div>
      <div class="actions">${button('lab-save','下载结果','download','small')}${download.image?button('lab-image','保存图片','download','small'):''}${typeof download.data==='string'?button('lab-copy','复制返回值','copy','small'):''}</div>
      ${value}
      <dl>${def('响应时间',ms(elapsed))}${def('费用',row?.status==='review'?'待核对':usd(row?.charged,true))}${def('请求编号',rid)}</dl>
      ${row?h`<div>${button('receipt','查看用量收据','receipt','small',rid)}</div>`:''}</section>`);
  }catch(e){
    if(f.isConnected)show(target,h`<div class="panel access-box"><h2>${e.name==='AbortError'?'已停止':'请求未完成'}</h2>${note(e.name==='AbortError'?'已经提交的请求请在记录页核对结算。':e.message,'warn')}${rid?h`<small>请求编号 ${rid}</small>`:''}</div>`);
  }finally{
    if(current===ctl)current=null;
    halt.hidden=true;send.hidden=false;
    for(const el of lock)el.disabled=false;
  }
}
function save(file){if(file)saveFile(file.name,file.data,file.type);}
export const labActions={
  ...taskActions,
  'lab-halt':()=>current?.abort(),
  'lab-reset':(_,btn)=>refresh(btn.form,false),
  'lab-copy':()=>download&&copy(download.data),
  'lab-save':()=>save(download),
  'lab-image':()=>save(download?.image)
};
