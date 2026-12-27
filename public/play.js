import {constraintInfo} from './windows.js';
import {$,$$,h,store,show,icon,pill,badge,button,square,heading,section,empty,table,select,optionMap,field,input,numeric,note,dialog,form,foot,confirmAction,def,api,params,time,ago,num,ms,progress,searchBox,toggle,checkOf,choices,providers,logoText,toast,modelByName,usd,decimal,submit,copy,tabs,canEdit,isAdmin,dataOf} from './ui.js';

import {amount,policy} from './ui.js';
let active, pending;
const quotes=new WeakMap();
const checks=new WeakMap();
import {codeFor,protocols} from './examples.js';
import {lab,labBusy,labChange,labActions,runLab,stopLab,resetAccess} from './lab.js';
import {batchPanel,forgetBatch,batchCode,resetBatch} from './batch.js';
const threads=new WeakMap();
export function snippet(name) {
  const m=modelByName(name)||store.data.models.find(x=>x.enabled);
  if(!m) throw new Error('请先配置可用模型。');
  const opts=protocols(m);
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
  stopLab();forgetBatch();
  const available=store.data.models.filter(m=>m.enabled);
  if(!available.length)return h`${heading('体验台')}<div class="panel">${empty('terminal','还没有可用的模型','配置一条上游线路就可以开始调试。',isAdmin()?button('new-model','创建模型','plus','primary'):button('go','模型广场','layers','','catalog'))}</div>`;
  const models=available.filter(m=>m.kind==='chat');
  const mode=store.playMode=store.playMode==='batch'?'batch':models.length?store.playMode||'chat':'lab';
  const initial=store.playToken||'';store.playToken='';
  const tabsList={...(models.length?{chat:'对话对比'}:{}),lab:'接口调试',batch:'批处理'};
  const help={chat:'通过网关实际调用，比较首字时间、速度与本次费用。',lab:'测试原生协议、文件上传和非流式接口，核对响应和收据。',batch:'一次提交多条请求。离开页面后任务会继续，凭同一密钥取回结果。'};
  const top=heading('体验台',help[mode],h`${tabs('play-mode',tabsList,mode)}${button('play-code','接入代码','code')}`);
  if(mode==='batch')return h`${top}${batchPanel(available,initial)}`;
  if(mode==='lab')return h`${top}${lab(available,initial)}`;
  const name=models.find(m=>m.name===store.playModel)?.name||models[0].name;
  const options=optionMap(models,'name');
  return h`${top}
    <div class="play-layout"><form data-form="prompt" class="panel play-config">
      <div class="split"><h2>请求参数</h2>${square('reset-play','refresh','清空输入与结果')}</div>
      ${field('对话模型',select('model',options,name))}
      ${models.length>1?field('同时对比',select('second',{'':'不启用',...options},'','第二个模型'),'选择后会分别调用两个模型，各自结算。'):''}
      <div id="play-preference">${preference(name)}</div>
      ${field('访问密钥',input('token',initial,'nk_…','password',true,h`autocomplete="off" autocapitalize="off" spellcheck="false"`),'仅本页临时使用，离开后清除。')}
      <div class="actions">
        ${store.me.demo?button('demo-key','生成演示密钥','key','small'):canEdit()?button('new-key','创建密钥','key','small'):''}
        ${button('check-key','检查权限与预算','','text')}
      </div>
      <div id="key-info" hidden></div>
      <div class="cols">${field('输出上限',numeric('max',Math.min(512,modelByName(name).maxOutput),1,1000000))}
        ${field('温度',input('temperature','','服务商默认','number',false,h`min="0" max="2" step="0.1"`))}</div>
      ${toggle('carry','多轮对话',false,'每个模型单独携带最近 6 轮，计入输入费用。切换密钥或离开本页即清除。')}
      <div class="actions" id="thread-summary" hidden></div>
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
function preference(name,second='',current='') {
  const primary=modelByName(name)?.routingPreferences||[];
  const extra=modelByName(second)?.routingPreferences||[];
  const shared=second?primary.filter(p=>extra.includes(p)):primary;
  if(!shared.length)return '';
  return field('本次路由偏好',select('preference',{'':'使用模型默认值',...Object.fromEntries(shared.map(p=>[p,policy[p]]))},current),
    second?'仅列出两个模型共同开放的选项。':'保持售价和访问范围不变。');
}
function getHeaders(f) {
  const key=f.elements.token.value.trim();
  if(!/^nk_[\w-]{30,90}$/.test(key))throw new Error('请提供有效的 NiceAPI 密钥。');
  const session=f.elements.session?.value.trim()||'';
  const limit=f.elements.requestBudget.value.trim();
  const preferred=f.elements.preference?.value;
  return {'Content-Type':'application/json',Authorization:'Bearer '+key,...(preferred?{'X-NiceAPI-Preference':preferred}:{}),...(session?{'X-NiceAPI-Session':session}:{}),...(limit?{'X-NiceAPI-Max-USD':limit}:{})};
}
function clearThread(f) {
  threads.delete(f);
  $('#thread-summary',f).hidden=true;
}
function summary(f) {
  const el=$('#thread-summary',f);
  const map=threads.get(f);
  el.hidden=!map?.size;
  show(el,h`<small>${[...(map||[])].map(([name,pairs])=>name+' · '+pairs.length+' 轮').join(' / ')}</small> ${button('thread-show','查看上下文','','text')} ${button('thread-forget','清空','','text')}`);
}
function threadView(f){
  const rows=threads.get(f)||[];
  dialog('本页对话上下文',h`<div class="dialog-body">${note('发送时仅附带同名模型的最近 6 轮成功对话。推理过程不会加入上下文。')}
    ${[...rows].map(([name,items])=>h`<section class="info-block"><h3>${name}</h3>${items.map(([q,a])=>h`<div class="history-pair"><small>你</small><pre>${q.content}</pre><small>${name}</small><pre>${a.content}</pre></div>`)}</section>`)}</div><footer>${button('close','关闭')}</footer>`,'wide');
}
function requests(d,f) {
  if (d.model===d.second) throw new Error('对比模型请选另一个名称。');
  if (!d.prompt.trim()) throw new Error('请输入消息。');
  const messages=[];
  if (d.system.trim()) messages.push({role:'system',content:d.system});
  messages.push({role:'user',content:d.prompt});
  return [d.model,d.second].filter(Boolean).map(model=>({
    model,messages:[...messages.slice(0,-1),...(d.carry?threads.get(f)?.get(model)?.flat()||[]:[]),messages.at(-1)],stream:true,stream_options:{include_usage:true},max_tokens:+d.max,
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
  const bodies=requests(dataOf(f),f);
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
      ${r.redactions?note('按项目规则，发送前将替换 '+Object.values(r.redactions).reduce((s,n)=>s+n,0)+' 处敏感信息。','warn'):''}
      ${r.conversion_issue?note(r.conversion_issue,'warn'):r.conversions?.length?note('可用线路可能转换到 '+r.conversions.join('、')+' 接口。'):''}
      ${r.first_content_limit_ms?note('首条线路等待 '+r.first_content_limit_ms+' 毫秒仍无内容时，网关会尝试切换。'):''}
      <dl>${def('预留上限','$'+r.reserve)}${def('当前可用额度',r.available==null?'不限':'$'+r.available)}${constraintInfo(r.constraint)}
        ${+r.subscription_reserve?def('其中套餐预留','$'+r.subscription_reserve):''}${+r.wallet_reserve?def('其中余额预留','$'+r.wallet_reserve):''}
        ${r.preference!=='default'?def('本次路由偏好',policy[r.preference]):''}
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
  if(f.dataset.form==='prompt')clearThread(f);
  else if(f.dataset.form==='lab')resetAccess(f);
  else if(f.dataset.form==='batch')resetBatch(f);
  $('#key-info').hidden=true;
  f.elements.token.value=out.token;
  toast('已填入 1 小时有效的演示密钥');
}
async function one(body,headers,panel,signal,f,carry) {
  let reply='';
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
    if(typeof delta?.content==='string')reply+=delta.content;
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
    if(carry&&reply&&f.isConnected) {
      const map=threads.get(f)||new Map();
      const history=map.get(body.model)||[];
      history.push([body.messages.at(-1),{role:'assistant',content:reply}]);
      map.set(body.model,history.slice(-6));
      if(map.size>12)map.delete(map.keys().next().value);
      threads.set(f,map);summary(f);
    }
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
  const tasks=requests(d,f);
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
      return one(body,version?{...headers,'X-NiceAPI-Price-Version':String(version)}:headers,panels[i],active.signal,f,!!d.carry);
    }));
  } finally {
    halt.hidden=true;send.hidden=false;active=null;
    for(const el of lock)el.disabled=false;
  }
}
export const views={play};
export const actions={
  ...labActions,
  snippet,'play-code':()=>store.playMode==='batch'?batchCode():snippet($('.play-config [name=model]').value),
  'thread-show':(_,btn)=>threadView(btn.form),
  'thread-forget':(_,btn)=>clearThread(btn.form),
  'play-mode':v=>{
    if(labBusy()||active)throw new Error('请先停止正在进行的请求。');
    if(v===store.playMode)return;
    const f=$('.play-config');
    store.playToken=f.elements.token.value;
    store.playModel=f.elements.model.value;
    store.playMode=v;
    return store.render(false);
  },
  'lab-quote':(_,btn)=>{const f=btn.form;return runLab(f,dataOf(f),getHeaders(f),true);},
  language:v=>{store.example.lang=v;renderCode();},'copy-snippet':()=>copy($('#snippet').textContent),
  'demo-key':demoKey,'check-key':checkKey,estimate,halt:()=>active?.abort(),
  'reset-play':()=>{const f=$('[data-form=prompt]');checks.delete(f);quotes.delete(f);clearThread(f);f.reset();show($('#play-preference',f),preference(f.elements.model.value));f.elements.token.value='';$('#key-info').hidden=true;show($('#play-results'),blank());}
};
export const forms={prompt,lab:(f,d)=>runLab(f,d,getHeaders(f))};
export function change(el) {
  labChange(el);
  if(el.form?.dataset.form==='prompt'&&['model','second'].includes(el.name)){
    const f=el.form;
    checks.delete(f);
    show($('#play-preference',f),preference(f.elements.model.value,f.elements.second?.value,f.elements.preference?.value));
  }
  if(el.form?.dataset.form==='prompt'&&el.name==='carry'&&!el.checked)clearThread(el.form);
  if(el.name==='code-kind'){store.example.kind=el.value;renderCode();}
}
export function mounted(route) {
  if(route!=='play')return;
  const labForm=$('[data-form=lab]');
  if(labForm)labForm.elements.token.oninput=()=>resetAccess(labForm);
  const f=$('[data-form=prompt]');
  if(!f)return;
  f.elements.token.oninput=()=>{clearThread(f);$('#key-info').hidden=true;};
  f.elements.prompt.onkeydown=e=>{
    if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();f.requestSubmit();}
  };
}
export function leave(route){if(route==='play'){active?.abort();stopLab();forgetBatch();store.playMode=null;store.playModel=null;store.playToken='';}}
export function clear(){active?.abort();stopLab();store.playMode=null;store.playModel=null;store.playToken='';store.example=null;}
