import {constraintInfo} from './windows.js';
import {$,h,store,show,button,icon,pill,select,input,field,note,submit,empty,def,num,saveFile,copy,canEdit,
  kinds,modelByName,tabs,dialog,close,time,table,square,confirmAction,toast,params} from './ui.js';

const endpoints={chat:'/v1/chat/completions',responses:'/v1/responses',embedding:'/v1/embeddings',
  moderation:'/v1/moderations',completion:'/v1/completions',rerank:'/v1/rerank',messages:'/v1/messages'};
const names={in_progress:'执行中',completed:'处理完毕',cancelled:'已取消',cancelling:'取消中',expired:'已过期',failed:'已停止'};
const colors={in_progress:'blue',completed:'good',cancelled:'neutral',cancelling:'warn',expired:'warn',failed:'bad'};
const waits={concurrency_limit:'密钥并发',project_concurrency:'项目并发',rate_limit:'密钥频率',project_rate_limit:'项目频率',no_route:'可用线路',price_calendar_failed:'价格发布'};
const status=b=>pill(names[b.status],colors[b.status],true);
const live=b=>['in_progress','cancelling'].includes(b.status);
const sample='用一句话说明为什么天空是蓝色的。\n用一句话说明为什么云是白色的。\n用一句话说明为什么夕阳是红色的。';
const config=()=>$('[data-form=batch]');
let timer,revision=0,state=null;
export function forgetBatch(){clearTimeout(timer);revision++;state=null;}
export function clear(){forgetBatch();}
function initialBox(){
  return h`<div class="job-idle">
    <div class="batch-steps">${[['edit','准备请求','每行输入一条提示词，或上传自己的 JSONL 文件。'],
      ['sliders','检查价格与线路','提交前会显示费用上限。预览会上传文件，暂不产生推理费用。'],
      ['download','取回结果','结果、错误和未受理行可以分别下载，便于核对和重提。']].map(([ico,label,body],i)=>h`
      <div><i>${icon(ico,20)}</i><span><b>${i+1}. ${label}</b><small>${body}</small></span></div>`)}</div>
    ${note('需要管理员在「项目与成员 → 数据保护」启用异步批处理。输入与结果分别加密保留最多 24 小时。')}</div>`;
}
function dashboard(content=initialBox()){
  return h`<section class="panel batch-monitor">
    <div class="panel-head"><h2>批次进度</h2><div class="actions">${button('batch-history','近期任务','history','small')}${button('batch-files','文件','layers','small')}</div></div>
    <div id="batch-result" aria-live="polite">${content}</div></section>`;
}
export function batchPanel(models,initial){
  const list=models.filter(m=>Object.hasOwn(endpoints,m.kind)&&m.kind!=='rerank');
  const name=list.find(m=>m.name===store.playModel)?.name||list.find(m=>m.kind==='chat')?.name||list[0]?.name||'';
  const opts=Object.fromEntries(list.map(m=>[m.name,m.name+' · '+kinds[m.kind]]));
  return h`<div class="play-layout batch-layout">
    <form data-form="batch" class="panel play-config">
      <div class="split"><h2>新建批次</h2>${square('batch-reset','refresh','清空当前输入')}</div>
      ${field('访问密钥',input('token',initial,'nk_…','password',true,h`autocomplete="off" spellcheck="false"`),'只在当前页面使用，离开后清除。')}
      <div class="actions">${store.me.demo?button('demo-key','生成演示密钥','key','small'):canEdit()?button('new-key','创建密钥','key','small'):''}
        ${button('batch-history','找回任务','','text')}</div><div id="key-info" hidden></div>
      ${tabs('batch-format',{plain:'逐行输入',jsonl:'上传 JSONL'},name?'plain':'jsonl')}
      <div id="batch-plain" ${name?'':'hidden'}>
        ${field('批量调用模型',select('model',opts,name))}
        ${field('一行一条，最多 100 条',h`<textarea rows="6" name="lines" placeholder="每一行都是一次独立调用" maxlength="2000000"></textarea>`)}
        <div class="split"><small id="batch-count">0 条</small><div class="actions">${button('batch-sample','填入示例','','text small')}${button('batch-export','导出 JSONL','download','text small')}</div></div>
      </div>
      <div id="batch-upload" ${name?'hidden':''}>
        ${field('JSONL 文件',h`<span class="batch-file-picker">${icon('layers',18)}<span id="batch-filename">选择或拖入 JSONL 文件</span><input type="file" name="file" accept=".jsonl,application/jsonl"></span>`,'单个文件不超过 2 MiB。每行使用相同接口和模型。')}
        ${button('batch-code','查看样例','code','text small')}
      </div>
      ${field('文件保留时间',select('retention',{3600:'1 小时',21600:'6 小时',86400:'24 小时'},'86400'),'输入文件到期也是任务截止时间。结果文件从任务结束时起计算。')}
      <div class="form-error" hidden></div>
      ${submit('上传并预览','sliders')}
    </form>${dashboard()}</div>`;
}
function identity(){
  const f=config();
  const token=f?.elements.token.value.trim();
  if(!/^nk_[\w-]{30,90}$/.test(token))throw new Error('请填写可用的 NiceAPI 访问密钥。');
  return 'Bearer '+token;
}
async function request(path,body,options={}){
  const headers={Authorization:identity(),...options.headers};
  if(body&&!(body instanceof FormData)){
    headers['Content-Type']='application/json';
    body=JSON.stringify(body);
  }
  const r=await fetch('/v1/'+path,{method:options.method|| (body?'POST':'GET'),headers,body});
  if(!r.ok){
    const data=await r.json().catch(()=>({}));
    throw new Error(data.error?.message||'请求未能完成，请检查密钥与项目设置。');
  }
  return options.text?r.text():r.json();
}
function prompts(f){return f.elements.lines.value.trim().split(/\r?\n/).map(l=>l.trim()).filter(Boolean);}
function plain(f){
  const m=modelByName(f.elements.model.value);
  if(!m)throw new Error('没有可用的文字模型，请上传 JSONL。');
  const entries=prompts(f);
  if(!entries.length||entries.length>100)throw new Error('请输入 1 到 100 条请求。');
  return entries.map((value,i)=>{
    const limit=Math.min(256,m.maxOutput);
    const body={model:m.name};
    if(m.kind==='chat')Object.assign(body,{messages:[{role:'user',content:value}],max_tokens:limit});
    else if(m.kind==='completion')Object.assign(body,{prompt:value,max_tokens:limit});
    else if(m.kind==='responses')Object.assign(body,{input:value,max_output_tokens:limit});
    else body.input=value;
    return JSON.stringify({custom_id:'line-'+(i+1),method:'POST',url:endpoints[m.kind],body});
  }).join('\n')+'\n';
}
function paint(content){
  const box=$('#batch-result');
  if(!box)return;
  show(box,content);
}
function reveal(){
  if(matchMedia('(max-width:850px)').matches)$('#batch-result')?.closest('section')?.scrollIntoView({block:'start'});
}
export function resetBatch(f){
  forgetBatch();
  if(f?.isConnected)paint(initialBox());
}
function count(f){$('#batch-count',f).textContent=prompts(f).length+' 条';}
export function inputChanged(el){
  const f=el.form;
  if(f?.dataset.form!=='batch')return;
  if(el.name==='lines')count(f);
  if(el.name==='file')$('#batch-filename').textContent=el.files[0]?.name||'选择或拖入 JSONL 文件';
  if(el.name==='token'||state?.quote||state?.loading)resetBatch(f);
}
export {inputChanged as input};
export function change(el){inputChanged(el);}
function format(mode){
  const f=config();
  if(!f.elements.model.value&&mode==='plain')throw new Error('没有可用于逐行输入的模型。');
  if(state?.quote||state?.loading)resetBatch(f);
  $('#batch-plain').hidden=mode!=='plain';
  $('#batch-upload').hidden=mode==='plain';
  show($('.tabs',f),h`${Object.entries({plain:'逐行输入',jsonl:'上传 JSONL'}).map(([k,t])=>h`<button type="button" data-action="batch-format" data-value="${k}" class="${k===mode?'on':''}" aria-pressed="${k===mode}">${t}</button>`)}`);
}
function review(file,q){
  return h`<div class="job-progress">
    <div class="split"><h3>${q.model}</h3>${pill('待确认','blue')}</div>
    <p class="sub">${file.filename} · ${q.endpoint}</p>
    <div class="batch-metrics batch-cost"><div><small>请求数</small><strong>${q.total}</strong></div>
      <div><small>当前有可用线路</small><strong>${q.route_ready} / ${q.total}</strong></div>
      <div><small>整批预留上限</small><strong>$${q.reserve_usd}</strong></div></div>
    <dl>${def('可用预算',q.available_usd==null?'不限':'$'+q.available_usd)}${constraintInfo(q.constraint)}
      ${def('锁定价表','#'+q.price_version)}${def('任务截止时间',time(q.expires_at*1000,'long'))}</dl>
    ${file.niceapi.redactions?note('已按项目规则替换 '+file.niceapi.redactions+' 处敏感信息。','warn'):''}
    ${!q.budget_ok?note('预算可能不足。超出可用额度的请求不会被受理。','warn'):''}
    ${q.total>q.route_ready?note('部分请求暂时缺少线路，可能排队等待或因能力不符被拒绝。','warn'):''}
    ${note('提交后将实际调用上游，按每条请求单独预留和结算。价格或模型配置变化时会停止后续请求。')}
    <div class="actions">${button('batch-remove','删除输入文件','trash','red',file.id)}
      ${button('batch-launch','确认提交 '+q.total+' 条','send','primary')}</div>
  </div>`;
}
async function upload(f) {
  identity();
  const file=$('#batch-plain').hidden?f.elements.file.files[0]:new File([plain(f)],'input.jsonl',{type:'application/jsonl'});
  if(!file||!file.size||file.size>2097152)throw new Error('请选择有效的 JSONL 文件，最大 2 MiB。');
  const ttl=Number(f.elements.retention.value);
  const data=new FormData();
  data.append('purpose','batch');data.append('file',file);
  data.append('expires_after[anchor]','created_at');data.append('expires_after[seconds]',String(ttl));
  forgetBatch();
  const n=revision;
  state={loading:true};
  paint(h`<div class="loader" aria-label="正在预览"></div>`);
  let created;
  try{
    created=await request('files',data);
    if(n!==revision)return;
    const q=await request('batches/preview',{input_file_id:created.id,endpoint:created.niceapi.endpoint});
    if(n!==revision)return;
    state={file:created,quote:q,ttl};
    paint(review(created,q));
    reveal();
  }catch(e){
    if(n===revision){
      state=null;
      paint(created?empty('alert','没有开始推理',e.message,button('batch-remove','删除已上传的文件','trash','red',created.id)):initialBox());
    }
    throw e;
  }
}
async function launch(){
  const {quote:q,ttl}=state||{};
  if(!q)throw new Error('请重新预览。');
  const n=revision;
  const data={input_file_id:q.input_file_id,endpoint:q.endpoint,completion_window:'24h',
    price_version:q.price_version,max_total_usd:q.reserve_usd,output_expires_after:{anchor:'created_at',seconds:ttl}};
  const b=await request('batches',data,{headers:{'Idempotency-Key':'batch-'+q.input_file_id}});
  if(n===revision){track(b);toast('已提交 '+q.total+' 条请求');}
}
function downloadButton(label,id){return id?button('batch-download',label,'download','small',id):'';}
function detail(b){
  const c=b.request_counts,v=b.niceapi,count=c.completed+c.failed;
  const waiting=v.waiting_for;
  const ended=!live(b);
  return h`<div class="job-progress">
    <div class="split"><h3>${v.model}</h3>${status(b)}</div>
    <div class="split job-number"><code>${b.id}</code>${square('batch-copy','copy','复制批次编号',b.id)}</div>
    <div class="batch-metrics"><div><small>成功</small><strong>${c.completed}</strong></div>
      <div><small>失败</small><strong>${c.failed}</strong></div>
      <div><small>${ended?'未处理':'剩余'}</small><strong>${c.total-count}</strong></div></div>
    <div><div class="split"><b>已处理 ${count} / ${c.total}</b><small>${Math.floor(count*100/c.total)}%</small></div>
      <progress value="${count}" max="${c.total}"></progress></div>
    ${waiting?note('等待'+(waits[waiting]||'可用资源')+'。恢复后自动继续。','warn'):''}
    ${b.status==='cancelling'?note('等待正在进行的请求结算，不会再发出新的请求。'):''}
    ${c.failed?note('请下载错误文件核对。已经受理的失败项附带请求编号，可在「请求记录」查看收据。','warn'):''}
    ${v.restored?note('批次来自备份快照，后续处理情况未知。请先向原系统核实，避免重复提交。','warn'):''}
    <dl>${def('批次提交时间',time(b.created_at*1000,'long'))}
      ${def('任务截止时间',time(b.expires_at*1000,'long'))}
      ${def('锁定价表','#'+v.price_version)}${def('整批预留上限','$'+v.reserve_usd)}</dl>
    <div class="actions">
      ${downloadButton('结果文件',b.output_file_id)}${downloadButton('错误文件',b.error_file_id)}
      ${v.remaining_file_available?button('batch-unsent','未受理行 '+v.unsubmitted,'download','small',b.id):''}
      ${!ended?button('batch-cancel','取消剩余请求','stop','red small',b.id,b.status==='cancelling'):''}
      ${button('batch-refresh','刷新','refresh','text small',b.id)}
    </div>
    ${v.remaining_file_available?note('「未受理行」只包含从未创建用量记录的请求。可以下载后复核，再作为新的输入文件提交。'):''}
    ${ended&&!b.output_file_id&&!b.error_file_id?note(count?'结果文件已删除或过期。':'没有产生结果文件。'):''}
  </div>`;
}
function track(b){
  if(state?.job?.id!==b.id)forgetBatch();else clearTimeout(timer);
  state={job:b};
  paint(detail(b));
  if(!live(b))return;
  const n=revision;
  timer=setTimeout(async()=>{
    if(revision!==n||!config())return;
    if(document.hidden){track(b);return;}
    try{await refresh(b.id);}
    catch(e){if(n===revision)paint(h`${note(e.message,'warn')}${detail(b)}`);}
  },b.niceapi.waiting_for?5000:1800);
}
async function refresh(bid){
  if(bid!==state?.job?.id)forgetBatch();
  const n=revision;
  const b=await request('batches/'+bid);
  if(n===revision)track(b);
}
async function download(id,unsent=false){
  const n=revision;
  const path=unsent?'batches/'+id+'/remaining':'files/'+id+'/content';
  const content=await request(path,null,{text:true});
  if(n===revision)saveFile((unsent?'unsent-':'')+id+'.jsonl',content,'application/jsonl');
}
async function history(after='',files=false){
  const f=config(),n=revision,prior=$('#dialog-title');
  const q=params({limit:12,after});
  const data=await request((files?'files?':'batches?')+q);
  if(n!==revision||f!==config()||prior!==$('#dialog-title'))return;
  const headers=files?['文件名','类型','大小','到期时间','操作']:['模型','提交时间','状态','已处理',''];
  const action=files?'batch-files':'batch-history';
  const rows=data.data.map(item=>{
    if(files)return h`<tr><td><b>${item.filename}</b></td><td>${item.purpose==='batch'?'输入':'结果'}</td><td>${num(item.bytes/1024,1)} KiB</td>
      <td>${time(item.expires_at*1000)}</td><td><div class="actions">${square('batch-download','download','下载文件',item.id)}${square('batch-remove','trash','删除文件',item.id)}</div></td></tr>`;
    const c=item.request_counts;
    return h`<tr><td><b>${item.niceapi.model}</b><small class="sub">${item.id.slice(-8)}</small></td><td>${time(item.created_at*1000)}</td>
      <td>${status(item)}</td><td>${c.completed+c.failed} / ${c.total}</td><td>${square('batch-open','right','查看任务',item.id)}</td></tr>`;
  });
  dialog(files?'批处理文件':'近期批次',h`<div class="dialog-body">
    ${rows.length?table(headers,rows):empty('layers','还没有记录','只显示当前密钥下未过期的记录。')}
    ${note(files?'输入与结果分别到期，删除文件不会删除收据。':'每个批次在结束后保留 24 小时。请及时下载需要的结果。')}
    </div><footer>${after?button(action,'回到首页','back','push'):''}${data.has_more?button(action,'下一页','right','',data.last_id):''}${button('close','完成')}</footer>`,'wide');
}
function removeFile(id){
  confirmAction('删除批处理文件','删除后不能再下载该文件。删除输入文件后也无法再导出未受理行。','删除文件',async()=>{
    await request('files/'+id,null,{method:'DELETE'});
    close();
    if(state?.job)await refresh(state.job.id);
    else resetBatch(config());
    toast('文件已删除');
  },true);
}
function cancel(bid){
  confirmAction('取消剩余请求','在途请求会继续处理并正常结算。尚未受理的请求可以在批次结束后单独下载。','确认取消',async()=>{
    const b=await request('batches/'+bid+'/cancel',{});
    if(!config())return;
    close();track(b);
  },true);
}
export function batchCode(){
  const f=config(),m=modelByName(f?.elements.model.value);
  const kind=m?.kind||'chat';
  const endpoint=endpoints[kind];
  const example={method:'POST',custom_id:'item-1',url:endpoint,body:{model:m?.name||'my-chat',...(kind==='chat'?{messages:[{role:'user',content:'示例问题'}]}:kind==='completion'?{prompt:'示例问题'}:{input:'示例内容'})}};
  const code=`import os, time
from openai import OpenAI

client = OpenAI(base_url=${JSON.stringify(location.origin+'/v1')}, api_key=os.environ["NICEAPI_KEY"])
with open("input.jsonl", "rb") as src:
    source = client.files.create(file=src, purpose="batch")
job = client.batches.create(input_file_id=source.id, endpoint=${JSON.stringify(endpoint)}, completion_window="24h")
print(job.id)
while job.status in ("in_progress", "cancelling"):
    time.sleep(5)
    job = client.batches.retrieve(job.id)
for suffix, file_id in [("results", job.output_file_id), ("errors", job.error_file_id)]:
    if file_id:
        client.files.content(file_id).write_to_file(f"{job.id}-{suffix}.jsonl")`;
  dialog('批处理示例',h`<div class="dialog-body">
    ${note('把每个请求分别写成一行 JSON，保存为 UTF-8 的 input.jsonl。每行 custom_id 必须唯一。运行下面的代码会提交真实请求。')}
    <h3>input.jsonl</h3><pre class="code-block">${JSON.stringify(example)}</pre>
    <h3>Python · OpenAI SDK</h3><pre id="batch-source" class="code-block">${code}</pre></div>
    <footer>${button('close','关闭')}${button('batch-copy-code','复制 Python 示例','copy','primary')}</footer>`,'wide');
}
export const forms={batch:upload};
export const actions={
  'batch-reset':()=>{const f=config();f.reset();f.elements.token.value='';resetBatch(f);count(f);inputChanged(f.elements.file);},
  'batch-format':format,
  'batch-sample':()=>{const f=config();f.elements.lines.value=sample;inputChanged(f.elements.lines);},
  'batch-export':()=>saveFile('input.jsonl',plain(config()),'application/jsonl'),
  'batch-launch':launch,
  'batch-history':after=>history(after),
  'batch-files':after=>history(after,true),
  'batch-copy':id=>copy(id),
  'batch-refresh':refresh,
  'batch-code':batchCode,
  'batch-copy-code':()=>copy($('#batch-source').textContent),
  'batch-open':async id=>{close();await refresh(id);reveal();},
  'batch-cancel':cancel,
  'batch-remove':removeFile,
  'batch-download':id=>download(id),
  'batch-unsent':id=>download(id,true)
};
