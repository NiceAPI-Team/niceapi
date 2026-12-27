import {$,$$,h,store,show,icon,pill,badge,button,square,heading,section,empty,table,select,optionMap,field,input,numeric,note,dialog,form,foot,confirmAction,def,api,params,time,ago,num,ms,progress,searchBox,toggle,checkOf,choices,providers,logoText,toast,modelByName,usd,decimal,submit,copy,tabs,canEdit,isAdmin,dataOf} from './ui.js';

import {amount} from './ui.js';
let active, pending;
const quotes=new WeakMap();
const checks=new WeakMap();
const paths={chat:'/v1/chat/completions',responses:'/v1/responses',embedding:'/v1/embeddings',image:'/v1/images/generations',speech:'/v1/audio/speech',rerank:'/v1/rerank',messages:'/v1/messages',generate:'/v1beta/models/'};
function sample(name,kind) {
  const model=name;
  const messages=[{role:'user',content:'你好，介绍一下自己。'}];
  switch(kind) {
    case 'messages':return {model,messages,max_tokens:128};
    case 'generate':return {contents:[{role:'user',parts:[{text:messages[0].content}]}]};
    case 'responses':return {model,input:messages[0].content};
    case 'speech':return {model,input:'Hello',voice:'alloy'};
    case 'embedding':return {model,input:'NiceAPI'};
    case 'rerank':return {model,query:'API gateway',documents:['NiceAPI','Coffee']};
    case 'image':return {model,prompt:'A blue ceramic teapot on a table',n:1};
    default:return {model,messages,max_tokens:128};
  }
}
function codeFor(name,kind,lang) {
  const path=paths[kind]+(kind==='generate'?name+':generateContent':'');
  const url=location.origin+path;
  const body=sample(name,kind);
  const text=JSON.stringify(body,null,2);
  if(lang==='python')return `import os
import requests

response = requests.post(
    "${url}",
    headers={"Authorization": "Bearer " + os.environ["NICEAPI_KEY"]},
    json=${text.replaceAll('\n','\n    ')},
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
export function snippet(name) {
  const m=modelByName(name)||store.data.models.find(x=>x.enabled);
  if(!m) throw new Error('请先配置可用模型。');
  const opts=m.kind==='chat'?{chat:'Chat Completions',messages:'Anthropic Messages',generate:'Gemini 原生',responses:'Responses'}:{[m.kind]:paths[m.kind]};
  store.example={name:m.name,kind:m.kind,lang:'curl'};
  dialog('接入示例',h`<div class="dialog-body">
    <div class="split"><b>${m.name}</b>${select('code-kind',opts,m.kind,'调用协议')}</div>
    ${note('在应用服务端设置环境变量 NICEAPI_KEY。原生接口需要模型已绑定对应协议的上游。请勿把密钥写进网页代码。')}
    <div id="source-code"></div></div><footer>${button('close','关闭')}${button('copy-snippet','复制代码','copy','primary')}</footer>`,'wide');
  renderCode();
}
function renderCode() {
  const {name,kind,lang}=store.example;
  show($('#source-code'),h`${tabs('language',{curl:'cURL',powershell:'PowerShell',python:'Python',node:'Node.js'},lang)}
    <pre class="code-block snippet" id="snippet">${codeFor(name,kind,lang)}</pre>`);
}
function play() {
  const models=store.data.models.filter(m=>m.enabled && m.kind==='chat');
  const name=models.find(m=>m.name===store.playModel)?.name||models[0]?.name;
  if(!name) return h`${heading('体验台')}<div class="panel">${empty('terminal','还没有可用的对话模型','体验台使用 Chat Completions 接口。',isAdmin()?button('new-model','创建模型','plus','primary'):button('go','模型广场','layers','','catalog'))}</div>`;
  const options=optionMap(models,'name');
  const initial=store.playToken||'';store.playToken='';
  return h`${heading('体验台','通过网关实际调用，比较首字时间、速度与本次费用。',button('play-code','接入代码','code'))}
    <div class="play-layout"><form data-form="prompt" class="panel play-config">
      <div class="split"><h2>请求参数</h2>${square('reset-play','refresh','清空输入与结果')}</div>
      ${field('对话模型',select('model',options,name))}
      ${models.length>1?field('同时对比',select('second',{'':'不启用',...options},'','第二个模型'),'选择后会分别调用两个模型，各自结算。'):''}
      ${field('访问密钥',input('token',initial,'nk_…','password',true,h`autocomplete="off" autocapitalize="off" spellcheck="false"`),'仅本页临时使用，离开后清除。')}
      <div class="actions">
        ${store.me.demo?button('demo-key','生成演示密钥','key','small'):canEdit()?button('new-key','创建密钥','key','small'):''}
        ${button('check-key','检查权限与预算','','text')}
      </div>
      <div id="key-info" hidden></div>
      <div class="cols">${field('输出上限',numeric('max',Math.min(512,modelByName(name).maxOutput),1,1000000))}
        ${field('温度',input('temperature','','服务商默认','number',false,h`min="0" max="2" step="0.1"`))}</div>
      <details><summary>费用保护、系统指令与会话</summary>
        ${field('单次费用上限 · USD',amount('requestBudget'),'预留超过上限将拒绝本次请求。对比时每个模型分别受限。')}
        ${toggle('pinPrice','锁定预检过的价表',true,'价表变化后需重新预检。未预检的模型使用当前售价。')}
        ${field('系统指令',h`<textarea rows="3" name="system" placeholder="可选"></textarea>`)}
        ${field('会话标识',input('session','','用于会话亲和，如 test-1','text',false,h`pattern="[a-zA-Z0-9_.:\-]{1,120}"`))}
      </details>
      ${field('消息',h`<textarea name="prompt" rows="5" maxlength="120000" placeholder="输入消息，Ctrl + Enter 发送" required>${store.me.demo?'你好，介绍一下你的路由和计费方式。':''}</textarea>`)}
      <div class="form-error" role="alert" hidden></div>
      <div class="actions">${button('estimate','仅预检','sliders')}${submit('流式发送','send')}<button type="button" class="btn danger" id="halt" data-action="halt" hidden>${icon('stop',15)} 停止</button></div>
    </form>
    <div class="play-results" id="play-results">${blank()}</div></div>`;
}
function blank() {
  return h`<div class="panel play-blank">${empty('terminal',store.me.demo?'试试本机模拟线路':'准备就绪',store.me.demo?'生成一把演示密钥，再点击流式发送。整个过程只使用本地模拟上游。':'预检会计算预算上限，不调用上游。发送会按实际用量计费。')}</div>`;
}
function getHeaders(f) {
  const key=f.elements.token.value.trim();
  if(!/^nk_[\w-]{30,90}$/.test(key))throw new Error('请提供有效的 NiceAPI 密钥。');
  const session=f.elements.session.value.trim();
  const limit=f.elements.requestBudget.value.trim();
  return {'Content-Type':'application/json',Authorization:'Bearer '+key,...(session?{'X-NiceAPI-Session':session}:{}),...(limit?{'X-NiceAPI-Max-USD':limit}:{})};
}
function requests(d) {
  if (d.model===d.second) throw new Error('对比模型请选另一个名称。');
  if (!d.prompt.trim()) throw new Error('请输入消息。');
  const messages=[];
  if (d.system.trim()) messages.push({role:'system',content:d.system});
  messages.push({role:'user',content:d.prompt});
  return [d.model,d.second].filter(Boolean).map(model=>({
    model,messages,stream:true,stream_options:{include_usage:true},max_tokens:+d.max,
    ...(d.temperature===''?{}:{temperature:+d.temperature})
  }));
}
async function parseResponse(r) {
  const data=await r.json();
  if (!r.ok) throw new Error(data.error?.message||'请求失败');
  return data;
}
async function estimate(_,btn) {
  const f=btn.form;if(!f.reportValidity())return;
  const headers=getHeaders(f);
  const bodies=requests(dataOf(f));
  const check=Symbol();
  checks.set(f,check);
  const rows=await Promise.all(bodies.map(request=>fetch('/v1/estimate',{method:'POST',headers,body:JSON.stringify({request})}).then(parseResponse)));
  if(!f.isConnected || checks.get(f)!==check || active)return;
  const quote=quotes.get(f)||new Map();
  for(const row of rows)quote.set(row.model,row.price_version);
  quotes.set(f,quote);
  show($('#play-results'),h`<div class="panel access-box">
    <h2>预检结果</h2>${note('未调用上游，未占用预算。各项按当前快照独立计算，并发发送的结果可能不同。')}
    ${rows.map(r=>h`<section class="info-block"><div class="split"><h3>${r.model}</h3>${r.budget_ok&&r.route_available&&r.limit_ok?pill('预算与线路可用','good'):pill(!r.limit_ok?'超过单次上限':!r.budget_ok?'预算不足':'无可用线路','warn')}</div>
      <dl>${def('预留上限','$'+r.reserve)}${def('当前可用额度',r.available==null?'不限':'$'+r.available)}
        ${+r.subscription_reserve?def('其中套餐预留','$'+r.subscription_reserve):''}${+r.wallet_reserve?def('其中余额预留','$'+r.wallet_reserve):''}
        ${def('输入估计 / 输出上限',r.input_estimate+' / '+r.max_output)}${def('当前价表','#'+r.price_version)}</dl></section>`)}
    <p>输入按请求字节和消息开销保守估计。结算使用供应商返回的用量，预留差额会释放。</p>
    </div>`);
}
async function checkKey(_,btn) {
  const f=btn.form;
  const headers=getHeaders(f);
  const [usage,models]=await Promise.all(['/v1/usage','/v1/models'].map(path=>fetch(path,{headers}).then(parseResponse)));
  if(!f.isConnected)return;
  const el=$('#key-info');el.hidden=false;
  show(el,note(h`${usage.name} · ${usage.remaining==null?'密钥预算不限':'剩余 $'+usage.remaining}<br>可用模型 ${models.data.map(m=>m.id).join('、')||'无'}`));
}
async function demoKey(_,btn) {
  const f=btn.form;
  const out=await api('keys',{project:'default',name:'体验台 · '+new Date().toLocaleTimeString('zh-CN',{hour12:false}),budget:'2',period:'day',expires:Date.now()+3600000});
  if(!f.isConnected)return;
  f.elements.token.value=out.token;
  toast('已填入 1 小时有效的演示密钥');
}
async function one(body,headers,panel,signal) {
  const started=performance.now();
  let first,usage,id,done=false;
  const out=$('pre',panel),state=$('.run-state',panel);
  function frame(frame) {
    const raw=frame.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trim()).join('\n');
    if(!raw)return;
    if(raw==='[DONE]'){done=true;return;}
    const event=JSON.parse(raw);
    if(event.error)throw new Error(event.error.message||event.error.code);
    const delta=event.choices?.[0]?.delta;
    const text=delta?.content||delta?.reasoning_content||'';
    if(text){
      first??=performance.now()-started;
      out.append(document.createTextNode(text));
      out.scrollTop=out.scrollHeight;
    }
    if(event.usage) usage=event.usage;
  }
  try {
    const r=await fetch('/v1/chat/completions',{method:'POST',headers,body:JSON.stringify(body),signal});
    id=r.headers.get('x-request-id');
    if(!r.ok) {id=null;await parseResponse(r);}
    const reader=r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer='';
    for(;;) {
      const {value,done:end}=await reader.read();
      if(end)break;
      buffer+=value;
      const frames=buffer.split(/\r?\n\r?\n/);
      buffer=frames.pop();
      for(const f of frames)frame(f);
    }
    if(buffer)frame(buffer);
    if(!done)throw new Error('响应意外结束');
    show(state,pill('已完成','good',true));
  } catch(e) {
    const stop=e.name==='AbortError';
    show(state,pill(stop?'已停止':'失败',stop?'neutral':'bad',true));
    show($('.run-error',panel),note(stop?'已请求中止，最终结算请查看请求记录。':e.message,stop?'warn':'bad'));
  } finally {
    const elapsed=performance.now()-started;
    let record;
    if (id && panel.isConnected) {
      try {record=await api('logs/'+id);} catch {}
    }
    show($('.run-stats',panel),h`<dl>${def('首字时间',ms(record?.ttft??first))}${def('总耗时',ms(record?.elapsed??elapsed))}
      ${def('Token 用量',usage?.total_tokens??(record?.usage?record.input+record.output:'—'))}
      ${record?.trail?.at(-1)?.tps?def('持续输出速度',num(record.trail.at(-1).tps,1)+' t/s'):''}
      ${record?def('实付',record.status==='review'?'待核对':usd(record.charged,true)):''}</dl>
      ${record?button('receipt','查看用量收据','receipt','small',id):id?h`<small>请求编号 ${id}</small>`:''}`);
  }
}
async function prompt(f,d) {
  const headers=getHeaders(f);
  const tasks=requests(d);
  if(active)throw new Error('上一次请求尚未结束。');
  checks.delete(f);
  active=new AbortController();
  const target=$('#play-results');
  show(target,h`<div class="response-grid">${tasks.map(b=>h`<section class="panel response">
    <div class="split"><h3>${b.model}</h3><span class="run-state">${pill('生成中','blue',true)}</span></div>
    <pre aria-live="polite"></pre><div class="run-error"></div><div class="run-stats"></div></section>`)}</div>`);
  const halt=$('#halt'),send=$('button[type=submit]',f);
  halt.hidden=false;send.hidden=true;
  const lock=$$('button,input,select,textarea',f).filter(el=>el!==halt&&el!==send&&!el.disabled);
  for(const el of lock)el.disabled=true;
  if(innerWidth<840)target.scrollIntoView({block:'start'});
  try {
    const panels=$$('.response',target);
    await Promise.all(tasks.map((body,i)=>{
      const version=d.pinPrice&&quotes.get(f)?.get(body.model);
      return one(body,version?{...headers,'X-NiceAPI-Price-Version':String(version)}:headers,panels[i],active.signal);
    }));
  } finally {
    halt.hidden=true;send.hidden=false;active=null;
    for(const el of lock)el.disabled=false;
  }
}
export const views={play};
export const actions={
  snippet,'play-code':()=>snippet($('[name=model]',$('[data-form=prompt]')).value),
  language:v=>{store.example.lang=v;renderCode();},'copy-snippet':()=>copy($('#snippet').textContent),
  'demo-key':demoKey,'check-key':checkKey,estimate,halt:()=>active?.abort(),
  'reset-play':()=>{const f=$('[data-form=prompt]');checks.delete(f);quotes.delete(f);f.reset();f.elements.token.value='';$('#key-info').hidden=true;show($('#play-results'),blank());}
};
export const forms={prompt};
export function change(el) {
  if(el.name==='code-kind'){store.example.kind=el.value;renderCode();}
}
export function mounted(route) {
  if(route!=='play')return;
  const f=$('[data-form=prompt]');
  if(!f)return;
  f.elements.prompt.onkeydown=e=>{
    if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();f.requestSubmit();}
  };
}
export function leave(route){if(route==='play'){active?.abort();store.playToken='';}}
export function clear(){active?.abort();store.playToken='';store.example=null;}
