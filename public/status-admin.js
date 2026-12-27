import {$,$$,h,store,show,api,button,square,icon,pill,toggle,table,field,input,select,checkOf,
  note,dialog,form,foot,time,submit,empty,toast,close} from './ui.js';
import {statusView,stages,bindStatus} from './status-view.js';

let page,submission,seq=0;
const kinds={incident:'服务故障',maintenance:'计划维护',notice:'一般公告'};
const impact={degraded:'性能下降',unavailable:'不可用'};
const allowed={incident:['investigating','identified','monitoring','resolved'],maintenance:['scheduled','resolved','cancelled'],notice:['published']};
const stage=p=>p.stage!=='scheduled'?p.stage:p.start>Date.now()?'scheduled':p.end>Date.now()?'maintaining':'resolved';
const byId=id=>page.notices.find(p=>p.id===id);
const alive=()=>{
  const n=++seq,head=$('#dialog-title'),route=store.route;
  return ()=>n===seq&&head===$('#dialog-title')&&route===store.route&&store.me?.user;
};
async function consolePage(){
  const valid=alive();
  const result=await api('status-page');
  if(!valid())return;
  page=result;
  overview();
}
function overview(){
  submission=null;
  dialog('访客状态页',h`<div class="dialog-body">
    <div class="split"><h3>${page.title}</h3>${page.enabled?pill('已公开','good',true):pill('未公开')}</div>
    ${page.enabled?h`<div class="secret"><a href="/status" target="_blank" rel="noopener">${location.origin}/status</a>
      ${square('copy','copy','复制公开地址',location.origin+'/status')}</div>`:
      note('访客页面已关闭。你可以先选择对外服务、准备公告并预览，再决定是否开放。')}
    <div class="split"><small>${page.services.length} 项服务 · ${page.timing?'展示首字时间':'隐藏首字时间'} · 版本 ${page.version}</small>
      ${button('status-settings','页面设置','sliders','small')}</div>
    <div class="split"><h3>服务动态</h3>${button('status-new','写公告','plus','primary small')}</div>
    ${page.notices.length?table(['标题','当前状态','最近修改',''],page.notices.map(p=>h`<tr>
      <td><b>${p.title}</b><small class="sub">${kinds[p.kind]} · ${p.updates.length} 条进展</small></td>
      <td>${pill(stages[stage(p)],p.kind==='incident'&&stage(p)!=='resolved'?'warn':'neutral')}</td>
      <td>${time(p.updated)}</td><td>${square('status-entry','right','查看公告',p.id)}</td></tr>`)):
      empty('calendar','还没有服务动态','通知维护时间、记录故障处理进度，或发布使用说明。')}
    ${note('页面只展示你选定的对外名称和汇总表现。所有动态、帮助地址和正文都会公开。不要填写内部信息或凭据。')}
    </div><footer>${button('close','完成')}${button('status-settings','编辑公开范围','edit','primary')}</footer>`,'wide');
}
function settings(initial=page){
  const selected=new Map(initial.services.map(s=>[s.model,s.label]));
  const names=[...new Set([...selected.keys(),...store.data.models.map(m=>m.name)])];
  dialog('状态页设置',form('statusSettings',h`
    ${toggle('enabled','开放访客状态页',initial.enabled,'任何人都能访问 /status、/status.json 和 /status.atom，无需登录。')}
    <div class="cols">${field('站点名称',input('title',initial.title,'例如 NiceAPI','text',true,h`maxlength="48"`))}
      ${field('帮助链接 · 可选',input('support',initial.support,'https://example.org/help','url',false,h`maxlength="320"`))}</div>
    ${field('公开说明 · 可选',input('intro',initial.intro,'欢迎关注服务进展','text',false,h`maxlength="180"`))}
    <div class="split"><h3>对外服务</h3><small>最多 24 项</small></div>
    <div class="svc-service-list">${names.map((name,i)=>{
      const checked=selected.has(name);
      return h`<div><label class="check-row"><input type="checkbox" name="service" value="${name}" ${checked?'checked':''}><b>${name}</b></label>
        <input name="label-${i}" aria-label="${name} 的对外名称" value="${selected.get(name)||''}" placeholder="仅展示此名称" maxlength="64" ${checked?'required':'disabled'}>
      </div>`;
    })}${names.length?'':note('请先在「模型与定价」添加模型。')}</div>
    ${toggle('timing','展示流式首字 P90',initial.timing,'只在近期有不少于 10 个有效流式样本时展示。')}
    ${note('已选择的模型会展示最近 30 天的汇总表现，包括发布前的历史请求。移除某项服务后，仅涉及该项服务的公告将被隐藏。')}
  `,foot('预览变化',button('status-home','返回','back','push'))),'wide');
}
function configure(f,d){
  const services=$$('[name=service]',f).flatMap((el,i)=>el.checked?[{model:el.value,label:f.elements['label-'+i].value}]:[]);
  return preview({action:'settings',enabled:checkOf(f,'enabled'),timing:checkOf(f,'timing'),title:d.title,intro:d.intro,support:d.support,services});
}
const localValue=n=>n?new Date(n-new Date(n).getTimezoneOffset()*60000).toISOString().slice(0,16):'';
const localZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
function compose(initial={}){
  const kind=initial.kind||'incident';
  dialog('发布服务动态',form('statusPost',h`
    <div class="cols">${field('类型',select('kind',kinds,kind))}
      <div id="status-impact" ${kind==='incident'?'':'hidden'}>${field('影响程度',select('severity',impact,initial.severity))}</div></div>
    ${field('标题',input('title',initial.title||'','请简要说明','text',true,h`maxlength="80"`))}
    <div id="service-window" ${kind==='maintenance'?'':'hidden'}><div class="cols">
      ${field('计划开始',input('start',localValue(initial.start),'','datetime-local'))}
      ${field('计划结束',input('end',localValue(initial.end),'','datetime-local'))}
    </div><small>按浏览器时区 ${localZone()} 输入，页面统一以 ${store.me.zone} 显示。</small></div>
    ${field('公开内容',h`<textarea name="message" rows="4" maxlength="800" required placeholder="说明影响、可采取的措施和下次更新时间">${initial.message||''}</textarea>`)}
    ${page.services.length?h`<div><h3>影响范围</h3><small>留空适用于全部服务。</small>
      <div class="scope-list">${page.services.map(s=>h`<label class="check-row"><input type="checkbox" name="target" value="${s.model}" ${initial.targets?.includes(s.model)?'checked':''}>${s.label}</label>`)}</div></div>`:''}
    ${note('公告按纯文本展示。填写时请使用对外名称。故障和进行中的维护会影响对应服务的状态。')}
  `,foot('查看访客预览',button('status-home','返回','back','push'))),'wide');
}
function post(f,d){
  const change={action:'post',kind:d.kind,title:d.title,message:d.message,targets:new FormData(f).getAll('target')};
  if(d.kind==='maintenance'){
    if(!d.start||!d.end)throw new Error('请指定维护起止时间。');
    change.start=new Date(d.start).getTime();change.end=new Date(d.end).getTime();
  }
  if(d.kind==='incident')change.severity=d.severity;
  return preview(change);
}
function entry(id,draft={}){
  const p=byId(id);
  const closed=['resolved','cancelled'].includes(stage(p));
  const choices=Object.fromEntries(allowed[p.kind].map(k=>[k,stages[k]]));
  const body=h`<div class="split"><h3>${p.title}</h3>${pill(stages[stage(p)])}</div>
    <small>${p.targets.length?p.targets.map(name=>page.services.find(s=>s.model===name)?.label||'已隐藏服务').join('、'):'全部服务'}</small>
    ${p.kind==='maintenance'?note(time(p.start,'long')+' 至 '+time(p.end,'long')):''}
    ${p.updates.map(u=>h`<div><small>${time(u.at,'long')} · ${stages[u.stage]}</small><p>${u.message}</p></div>`)}
    ${closed?'':h`<input type="hidden" name="id" value="${p.id}">
      ${field('更新阶段',select('stage',choices,draft.stage||p.stage))}
      ${field('本次进展',h`<textarea name="message" maxlength="800" required rows="3">${draft.message||''}</textarea>`)}`}`;
  const actions=h`${button('status-remove','撤下公告','trash','red push',p.id)}${button('status-home','返回')}
    ${closed?'':submit('预览进展','forward')}`;
  dialog('公告与进展',form('statusUpdate',body,actions),'wide');
}
function update(f,d){return preview({action:'update',id:d.id,stage:d.stage,message:d.message});}
async function preview(change){
  const valid=alive();
  const version=page.version;
  const res=await api('status-page/preview',{version,change});
  if(!valid())return;
  submission={version,change,revision:res.revision};
  const enabled=res.enabled;
  const action=change.action==='remove'?'确认撤下':enabled?'确认公开':page.enabled?'确认关闭页面':'保存设置';
  const warning=enabled?'核对对外名称、帮助网址、说明和所有公告。页面不要求登录，发布后可能被其他人复制或订阅。':
    '保存后访客页面将不可访问。以下展示再次开启时的内容。';
  dialog('核对访客页面',form('statusPublish',h`
    ${note(warning,enabled?'warn':'blue')}
    ${res.snapshot.support?field('帮助链接',h`<code>${res.snapshot.support}</code>`):''}
    <div class="svc-preview">${statusView(res.snapshot,true)}</div>
    ${enabled?toggle('confirmed','我已确认上述内容可向访客公开',false):''}
  `,h`${button('status-back','返回编辑','back','push')}${button('close','取消')}${submit(action)}`),'status-dialog');
  bindStatus($('.svc-preview'));
}
function back(){
  const c=submission.change;
  submission=null;
  if(c.action==='settings')return settings(c);
  if(c.action==='post')return compose(c);
  entry(c.id,c);
}
async function publish(f){
  const valid=alive(),confirmed=checkOf(f,'confirmed');
  const r=await api('status-page/publish',{...submission,confirmed});
  if(store.me)store.me.statusPage=r.enabled;
  if(store.data)store.data.statusPage=r.enabled;
  if(!valid())return;
  await store.saved(r.enabled?'状态页已发布':'已保存，访客页面未开放',consolePage);
}
export const forms={statusSettings:configure,statusPublish:publish,statusPost:post,statusUpdate:update};
export const actions={
  'status-console':consolePage,'status-home':overview,'status-settings':()=>settings(),'status-new':()=>compose(),
  'status-entry':entry,'status-back':back,'status-remove':id=>preview({action:'remove',id})
};
export function change(el){
  if(el.form?.dataset.form==='statusSettings'&&el.name==='service'){
    const label=el.closest('div').querySelector('input[type=text],input:not([type])');
    label.disabled=!el.checked;
    label.required=el.checked;
    if(el.checked)label.focus();
  }
  if(el.form?.dataset.form==='statusPost'&&el.name==='kind'){
    $('#status-impact').hidden=el.value!=='incident';
    $('#service-window').hidden=el.value!=='maintenance';
  }
}
export function clear(){seq++;page=null;submission=null;}
export function closed(){clear();}
