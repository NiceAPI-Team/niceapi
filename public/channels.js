import {$,$$,h,store,show,icon,pill,badge,button,square,heading,section,empty,table,select,channelById,field,numeric,input,note,dialog,form,foot,confirmAction,def,api,time,ago,num,ms,progress,searchBox,toggle,checkOf,choices,providers,logoText,toast} from './ui.js';

const common={
  'OpenAI':['openai','https://api.openai.com/v1'],
  'Anthropic':['anthropic','https://api.anthropic.com/v1'],
  'Google Gemini':['gemini','https://generativelanguage.googleapis.com/v1beta'],
  'DeepSeek':['openai','https://api.deepseek.com'],
  'Kimi · Moonshot':['openai','https://api.moonshot.cn/v1'],
  '硅基流动':['openai','https://api.siliconflow.cn/v1'],
  '火山方舟 · Ark':['openai','https://ark.cn-beijing.volces.com/api/v3'],
  'OpenRouter':['openai','https://openrouter.ai/api/v1'],
  'Ollama · 本地':['openai','http://127.0.0.1:11434/v1'],
  '自定义兼容服务':['openai','']
};
function presets() {
  const origin=store.data.demoOrigin;
  return store.me.demo?{
    'OpenAI 模拟':['openai',origin+'/demo/v1'],
    'Anthropic 模拟':['anthropic',origin+'/claude/v1'],
    'Gemini 模拟':['gemini',origin+'/gemini/v1beta'],
    '模拟限流 429':['openai',origin+'/rate/v1'],
    '模拟不可用 503':['openai',origin+'/fail/v1'],
    '模拟用量缺失':['openai',origin+'/missing/v1'],
    '模拟中途断流':['openai',origin+'/truncate/v1']
  }:common;
}
const linked=id=>store.data.models.filter(m=>m.lanes.some(l=>l.channel===id));
function channelList() {
  const visible=c=>store.channelGroup==='pools'?!!c.pool:store.channelGroup==='watch'?!!c.inventory?.minutes:
    store.channelGroup==='changes'?!!(c.inventory?.added||c.inventory?.removed||c.inventory?.error):store.channelGroup==='paused'?!c.enabled:true;
  const rows=store.data.channels.filter(c=>visible(c)&&(c.name+' '+c.url+' '+providers[c.provider]).toLowerCase().includes(store.query.toLowerCase().trim()));
  if(!rows.length)return h`<div class="panel">${store.data.channels.length?empty('search','没有符合筛选的渠道','试试其他名称或检查状态。',button('all-channels','清除筛选')):empty('network','连接第一个上游','选择一个常用预设，或输入你自己的兼容服务地址。',button('new-channel','添加渠道','plus','primary'))}</div>`;
  return h`<div class="cards">${rows.map((c,i)=>{
    const s=c.health,link=linked(c.id),r=c.inventory;
    const signal=r?.error?'检查失败':r?.added||r?.removed?'变更 +'+r.added+' / −'+r.removed:r?.minutes?'定时检查':'';
    return h`<article class="panel channel-card">
      <div class="split"><span class="with-icon">${logoText(c.name,i)}<h3>${c.name}</h3></span>${c.missing?pill('待配置凭据','warn'):c.enabled?badge(s.state):pill('已停用')}</div>
      <div><small>${providers[c.provider]}</small><code class="sub url" title="${c.url}">${c.url}</code></div>
      ${c.pool||signal?h`<div class="actions">${c.pool?button('pool-members','账号组','network','text small',c.pool):''}${signal?button('inventory',signal,r.error?'alert':'pulse','text small',c.id):''}</div>`:''}
      <div class="mini-stats"><div><small>关联模型</small><b>${link.length}</b></div><div><small>近期响应</small><b>${ms(s.latency)}</b></div><div><small>在途 / 上限</small><b>${s.inFlight} / ${c.parallel}</b></div></div>
      <div><div class="split"><small>${s.rpm} / ${c.limits.rpm||'不限'} RPM</small><small>${num(s.tpm)} / ${c.limits.tpm?num(c.limits.tpm):'不限'} TPM</small></div>
        ${s.until>Date.now()?note('冷却至 '+time(s.until,'clock')+'，之后放行一次试探请求。','warn'):''}
      </div>
      <div class="split"><div class="actions">${button('discover','检测与发现','pulse','small',c.id,c.missing)}${button('edit-channel',c.missing?'配置凭据':'编辑','',c.missing?'small primary':'small',c.id)}</div>
      ${square('channel-menu','more','渠道操作',c.id)}</div>
    </article>`;
  })}</div>`;
}
function channels() {
  return h`${heading('上游渠道','连接服务商和本地模型，独立管理凭据、请求限额与健康状态。',h`${!store.me.demo?button('migrate-new-api','从 New API 迁入','forward'):''}${button('new-channel','添加渠道','plus','primary')}`)}
    ${store.data.draftCount?note(h`有 ${store.data.draftCount} 个模型待核对。 ${button('draft-list','查看迁入草稿','stack','text')}`):''}
    <div class="toolbar">${searchBox('channel-search','搜索名称、地址或协议',store.query)}
    ${select('channel-group',{'':'全部渠道',pools:'账号组成员',watch:'定时检查中',changes:'目录变更或异常',paused:'暂停调度'},store.channelGroup||'')}
    <div class="end">${button('batch-check','批量查目录','pulse','small','',!store.data.channels.some(c=>!c.missing))}${button('go','主动实测','clock','small','monitor')}${button('go','运行健康','pulse','text','health')}</div></div>
    <div id="channel-list">${channelList()}</div>
    ${note('打开渠道右下角的更多操作，可以批量添加同一服务的账号，或定时检查模型目录。')}`;
}
function editChannel(id) {
  const c=channelById(id),demo=store.me.demo;
  store.editChannel=c;
  const options=presets(),first=Object.keys(options)[0];
  const current=Object.keys(options).find(p=>options[p][1]===c?.url)||(c?'':first);
  const formBody=h`${demo?note('本机演示仅允许使用内置模拟上游，支持模拟限流、断流和用量缺失。','warn'):''}
    ${c?.missing?note('从旧站迁入的渠道没有携带密钥。请先核对域名，再配置新凭据和是否参与调度。','warn'):''}
    ${field('服务预设',select('preset',{...(c?{'':'使用现有配置'}:{}),...Object.fromEntries(Object.keys(options).map(p=>[p,p]))},current))}
    <div class="cols">${field('渠道名称',input('name',c?.name||'','例如 华东主线路','text',true,h`maxlength="80"`))}
      ${field('上游协议',select('provider',providers,c?.provider||options[first][0]))}</div>
    ${field('服务地址 · Base URL',input('url',c?.url??options[first][1],'https://example.com/v1','url',true,demo?'readonly':''),'填写接口根路径，已含版本号时无需重复追加。')}
    <div id="local-warning" hidden>${note('使用本地地址前，请在服务端 NICEAPI_ALLOW_ORIGINS 明确放行该来源。','warn')}</div>
    ${demo?'':h`<div id="credential-field">${field('上游 API Key',input('apiKey','',c&&!c.missing?'留空保留原密钥':'输入服务商提供的密钥','password',false,h`autocomplete="new-password"`),c?'更改地址或协议后必须重新输入密钥。':'密钥加密保存，无法通过控制台查看。')}</div>
    ${toggle('noKey','该服务无需认证',false,c?'开启将清除已保存的认证信息。':'适用于已受保护的本地服务。')}`}
    <div class="cols">
      ${field('请求超时 · 秒',numeric('timeout',c?.timeout??90,2,600))}
      ${field('并发上限',numeric('parallel',c?.parallel??32,1,512))}
      ${field('每分钟请求上限 · RPM',numeric('rpm',c?.limits.rpm??0,0,1000000))}
      ${field('每分钟 Token 上限 · TPM',numeric('tpm',c?.limits.tpm??0,0,1000000000))}
    </div>
    <small>RPM 和 TPM 设为 0 则不限制。TPM 会预留本次输入估计与输出上限，结束后按实际用量修正。</small>
    ${toggle('enabled','参与调度',c?.enabled??true,'停用时保留配置，不再接收新请求。')}`;
  dialog(c?'编辑渠道':'添加上游渠道',form('channel',formBody,foot(c?'保存渠道':'添加并检测',c?'':button('channel-only','仅保存','','ghost push'))),'drawer');
}
function readChannel(c,f,d) {
  return {name:d.name,url:d.url,provider:d.provider,version:c?.version,apiKey:d.apiKey,
    noKey:!!store.me.demo||checkOf(f,'noKey'),enabled:checkOf(f,'enabled'),timeout:+d.timeout,parallel:+d.parallel,
    limits:{rpm:+d.rpm,tpm:+d.tpm}};
}
async function saveChannel(f,d) {
  const c=store.editChannel;
  const discoverNow=!c && f.dataset.only!=='1';
  const out=await api('channels'+(c?'/'+c.id:''),readChannel(c,f,d));
  await store.saved(discoverNow?'':'渠道已保存',discoverNow?()=>discover(out.id):null);
}
function channelMenu(id) {
  const c=channelById(id),models=linked(id);
  dialog(c.name,h`<div class="dialog-body">
    <dl>${def('关联模型',models.map(m=>m.name).join('、')||'暂无')}${def('上次响应',time(c.health.last||null,'long'))}
      ${def('近期连续失败',c.health.failures)}${def('配置版本','#'+c.version)}</dl>
    ${button('channel-new-model','为此渠道添加模型','plus','',id)}
    ${button('expand-pool','批量添加账号','plus','',id)}
    ${c.pool?button('pool-members','同组账号','network','',c.pool):''}
    ${button('inventory','目录检查与变更','pulse','',id,c.missing)}
    ${button('channel-logs','相关请求','receipt','',id)}
    ${button('toggle-channel',c.enabled?'暂停调度':'恢复调度',c.enabled?'pause':'play','',id)}
    ${button('archive-channel','归档渠道并清除凭据','trash','red',id,!!models.length)}
    ${models.length?note('归档前需在模型中解除所有关联。'):''}
  </div>`,'compact');
}
function toggleChannel(id) {
  const c=channelById(id);
  const text=c.enabled?'暂停后会跳过此渠道。依赖它的模型可能暂停服务。':'将重新允许此渠道参与新请求的选路。';
  confirmAction(c.enabled?'暂停渠道':'恢复渠道',text,c.enabled?'暂停':'恢复',async()=>{
    await api('channels/'+id,{...c,enabled:!c.enabled});
    await store.saved('渠道状态已更新');
  });
}
function archiveChannel(id) {
  const c=channelById(id);
  confirmAction('归档渠道','将清除「'+c.name+'」的密钥，保留历史账单。此操作不可恢复。','归档并清除',async()=>{
    await api('channels/'+id+'/archive',{version:c.version});await store.saved('已归档渠道');
  },true);
}
function foundRows(q='') {
  const {names,id}=store.discovery;
  const linkedSet=new Set(linked(id).flatMap(m=>m.lanes.filter(l=>l.channel===id).map(l=>l.upstream)));
  const display=names.filter(n=>n.toLowerCase().includes(q.toLowerCase()));
  return display.length?display.map(n=>h`<div class="discovery-row"><code>${n}</code>${linkedSet.has(n)?pill('已关联','good'):button('found-model','添加模型','plus','small',n)}</div>`):empty('search','没有匹配的模型','也可以直接填写上游模型标识。');
}
async function discover(id) {
  const c=channelById(id);
  const stamp=Symbol();store.detect=stamp;
  dialog('检测与发现',h`<div class="dialog-body"><p>正在请求 ${c.name} 的模型列表…</p><div class="loader"></div></div>`);
  try {
    const result=await api('channels/'+id+'/discover',{version:c.version});
    if(store.detect!==stamp || !$('#modal').open)return;
    store.discovery={id,names:result.models};
    const existing=linked(id).flatMap(m=>m.lanes.filter(l=>l.channel===id).map(l=>l.upstream));
    const absent=existing.filter(n=>!result.models.includes(n));
    dialog('检测与发现',h`<div class="dialog-body">
      ${note(c.name+' 已返回模型列表 · '+ms(result.latency)+' · 共 '+result.models.length+' 项','good','check')}
      ${absent.length?note('以下已关联标识未出现在本次列表中，请核实后再更改。'+absent.join('、'),'warn','alert'):''}
      <small>检测只读取模型列表，不代表推理调用可用。列表可能受分页与账号权限影响。</small>
      ${searchBox('discovery-filter','搜索上游模型')}
      <div id="found-models">${foundRows()}</div>
    </div><footer>${button('close','完成')}${button('channel-new-model','手动添加','plus','primary',id)}</footer>`);
  } catch(e) {
    if(store.detect!==stamp || !$('#modal').open)return;
    dialog('无法获取模型列表',h`<div class="dialog-body">${note(e.message,'warn','alert')}<p>渠道配置已保留。如果供应商不提供列表接口，可以手动填写模型标识。</p></div>
      <footer>${button('edit-channel','编辑渠道','edit','',id)}${button('channel-new-model','手动添加','plus','primary',id)}</footer>`);
  }
}
export const views={channels};
export const actions={
  'all-channels':()=>{store.channelGroup=store.query='';return store.render(false);},
  'new-channel':()=>editChannel(),'edit-channel':editChannel,'channel-menu':channelMenu,'toggle-channel':toggleChannel,'archive-channel':archiveChannel,
  'channel-logs':id=>store.logs({channel:id,project:'',range:'all'}),discover,
  'channel-only':(_,btn)=>{const f=btn.closest('form');f.dataset.only='1';f.requestSubmit();delete f.dataset.only;},
  'channel-new-model':id=>store.openModel(null,id),
  'found-model':name=>store.openModel(null,store.discovery.id,name)
};
export const forms={channel:saveChannel};
export function change(el) {
  if(el.name==='channel-group'){store.channelGroup=el.value;show($('#channel-list'),channelList());return;}
  const f=el.closest('[data-form=channel]');
  if(!f)return;
  const items=f.elements;
  if(el.name==='preset') {
    const c=store.editChannel;
    const [provider,url]=presets()[el.value]||[c.provider,c.url];
    items.url.value=url;
    items.provider.value=provider;
    if(!items.name.value && !c) items.name.value=el.value;
    if(items.apiKey)items.apiKey.value='';
    if(items.noKey)items.noKey.checked=el.value.startsWith('Ollama');
  }
  $('#local-warning').hidden=store.me.demo || !/^http:\/\//.test(items.url.value);
  if($('#credential-field')) $('#credential-field').hidden=items.noKey.checked;
}
export function onInput(el) {
  if(el.name==='url'&&el.closest('[data-form=channel]')) change(el);
  if(el.name==='channel-search'){store.query=el.value;show($('#channel-list'),channelList());}
  if(el.name==='discovery-filter')show($('#found-models'),foundRows(el.value));
}
export {onInput as input};
export function closed(){store.detect=null;}
export function leave(route){if(route==='channels')store.channelGroup='';}
export function clear(){store.discovery=null;store.editChannel=null;store.detect=null;store.channelGroup='';}
