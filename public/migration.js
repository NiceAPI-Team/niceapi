import {$,h,show,store,api,field,input,note,pill,button,form,foot,dialog,table,confirmAction,kinds,providers,empty,submit,channelById,copy,searchBox} from './ui.js';
let files=[],stamp;
const example='node scripts/migrate.js old-backup.db --group=default --out=review.niceapi.json';
function wizard() {
  dialog('从 New API 迁入',form('migration',h`<details id="migration-help" open><summary>1　离线转换</summary>
    <p>在本机项目目录执行下面的命令。将 old-backup.db 改为受信任的旧站 SQLite 备份，也可使用授权导出的渠道 JSON。每次只处理一个分组。</p>
    <div class="split"><code class="mono">${example}</code>${button('copy-migrate','复制','copy','small')}</div>
    ${note('不要上传原始数据库或原站导出文件。离线清单不含凭据字段，但可能包含内部模型名和域名，请先检查内容。','warn')}</details>
    <h3>2　检查清单</h3>
    ${field('选择 .niceapi.json 清单',h`<span class="file-picker"><span class="btn small">选择清单</span><span id="chosen-draft">尚未选择文件</span><input name="plan" type="file" accept=".json" required></span>`,'最多 2 MiB。只提交经过离线转换的管理配置。')}
    ${field('名称前缀',input('prefix','','可选，例如 team-','text',false,h`maxlength="24"`),'同时添加至渠道和对外模型名，上游模型标识不变。')}
    <div id="migration-preview"></div>`,foot('检查清单')),'wide','导入只创建已停用的渠道和待复核的模型草稿。不会替换已有记录。');
}
function validateFile(data) {
  const invalid=()=>{throw new Error('请选择由 NiceAPI 离线工具生成的清单。原始数据不会提交。');};
  if(data?.format!=='niceapi-draft-1'||!Array.isArray(data.channels)||!Array.isArray(data.models))invalid();
  const allow=(x,keys)=>{if(!x||typeof x!=='object'||Object.keys(x).some(k=>!keys.split(' ').includes(k)))invalid();};
  allow(data,'format group channels models warnings filtered skipped');
  for(const c of data.channels)allow(c,'ref name provider url wasEnabled multi');
  for(const m of data.models) {
    allow(m,'name kind rate warning lanes');
    if(m.rate)allow(m.rate,'mode input output read write write1h each');
    if(!Array.isArray(m.lanes))invalid();
    for(const l of m.lanes)allow(l,'ref upstream priority weight');
  }
  if(!Array.isArray(data.warnings)||data.warnings.some(w=>typeof w!=='string'))invalid();
  return data;
}
async function submitFile(f,d) {
  const file=d.plan;
  if(!file?.name?.endsWith('.niceapi.json')||file.size>2097152)throw new Error('请选择小于 2 MiB 的 .niceapi.json 清单');
  if (f.review) {
    const payload=f.review;
    const done=await api('imports/stage',payload);
    return store.saved('已迁入 '+done.channels+' 个停用渠道和 '+done.drafts+' 个草稿',()=>{
      dialog('已保存迁入配置',h`<div class="dialog-body">
        ${note('目前没有新增模型接收流量。请先在渠道中核对服务地址、填写新密钥并启用，再逐个核对模型。')}
        <div class="actions">${button('go','配置渠道','network','primary','channels')}${done.drafts?button('draft-list','核对模型','stack'):''}</div></div>`,'compact');
    });
  }
  const ref=Symbol();f.attempt=ref;
  let draft;
  try{draft=validateFile(JSON.parse(await file.text()));}catch{throw new Error('清单格式不符，原始数据没有提交。请先运行离线转换命令。');}
  const payload={draft,prefix:d.prefix.trim()};
  const result=await api('imports/preview',payload);
  if(!f.isConnected||f.attempt!==ref)return;
  const bad=[...result.conflicts,...result.blocked];
  const {channels,models,proposed}=result;
  const cMap=new Map(channels.map(c=>[c.ref,c.name]));
  show($('#migration-preview',f),h`<div class="info-block">
    <div class="split"><h3>${result.source} 分组</h3>${pill(bad.length?bad.length+' 项阻塞':'可以迁入',bad.length?'bad':'good')}</div>
    <p>${channels.length} 个渠道 · ${models.length} 个模型 · ${proposed} 项价格建议 · ${draft.filtered||0} 个其他组 · ${draft.skipped||0} 个跳过</p>
    ${bad.slice(0,8).map(w=>note(w,'bad'))}
    ${table(['渠道','连接地址','原始状态'],channels.map(c=>h`<tr><td>${c.name}<span class="sub">${providers[c.provider]}</span></td><td>${c.url||'待核对'}</td>
      <td>${c.wasEnabled?'启用':'停用'}${c.multi?' · 多密钥':''}</td></tr>`))}
    ${models.length?h`<details><summary>查看全部模型与映射</summary>${table(['对外名','上游线路','计价'],models.map(m=>h`<tr><td>${m.name}</td>
      <td>${m.lanes.map(l=>h`<div>${cMap.get(l.ref)} → ${l.upstream} · 权重 ${l.weight}</div>`)}</td><td>${quote(m.rate)}</td></tr>`))}</details>`:''}
    ${draft.warnings.length?h`<details><summary>转换提示 · ${draft.warnings.length}</summary>${draft.warnings.slice(0,100).map(w=>h`<p>${w}</p>`)}</details>`:''}
    ${note('价格为倍率试算，未复刻旧站内置定价、表达式与用户分组。需要在发布前核对。','warn')}
  </div>`);
  if(!bad.length) {
    f.review=payload;
    show($('footer',f),h`${button('close','取消')}${submit('确认迁入草稿','check')}`);
  }
  $('#migration-help',f).open=false;
  $('#migration-preview',f).scrollIntoView({block:'nearest'});
}
function quote(r) {
  if(!r)return pill('待定价','warn');
  return r.mode==='tokens'?'$'+r.input+' / $'+r.output+' 每百万':r.mode==='request'?'$'+r.each+' / 次':'待核实免费';
}
async function listDrafts() {
  const job=Symbol();stamp=job;
  const list=await api('imports');
  if(job!==stamp)return;
  files=list;
  dialog('迁入草稿',h`<div class="dialog-body">
    ${note('草稿不会出现在模型列表中。核对类型、重定向、权重、缓存和售价。发布同名模型后草稿自动移除。')}
    ${files.length?h`<div class="split">${searchBox('draft-search','搜索模型或来源分组') }${pill(files.length+' 个草稿')}</div><div id="draft-list">${draftRows()}</div>`:
      empty('stack','没有待核对的草稿','可在上游渠道中迁入配置清单。')}
    </div><footer>${button('close','关闭')}${button('go','查看渠道','network','primary','channels')}</footer>`,'drawer large');
}
function draftRows(query='') {
  const rows=files.filter(r=>(r.name+' '+r.source).toLowerCase().includes(query.trim().toLowerCase()));
  return h`${rows.map(r=>{
    const ready=r.spec.lanes.filter(l=>l.weight&&channelById(l.channel)?.enabled).length;
    return h`<div class="revision">
      <div class="split"><h3>${r.name}</h3>${pill(kinds[r.spec.kind])}</div>
      <span>${r.source} · ${ready} / ${r.spec.lanes.length} 条可用线路 · ${quote(r.spec.rate)}</span>
      <div class="actions">${button('draft-edit','核对并编辑','edit','small primary',r.name)}${button('draft-delete','丢弃草稿','trash','small red',r.name)}</div>
    </div>`;
  })}`;
}
function openDraft(name) {
  const d=files.find(r=>r.name===name);
  store.openModel('',null,'',{...d.spec,importing:true});
  $('form[data-form=model] [name=reason]').value='迁入并核对 '+d.source+' 分组';
}
function discard(name) {
  confirmAction('丢弃迁入草稿','仅移除 '+name+' 的草稿。已创建的停用渠道需另行管理。','丢弃草稿',async()=>{
    await api('imports/discard',{names:[name]});
    await store.saved('草稿已丢弃',listDrafts);
  },true);
}
function onInput(el) {
  if(el.name==='draft-search') show($('#draft-list'),draftRows(el.value));
  const f=el.closest('[data-form=migration]');
  if(!f)return;
  if(el.name==='plan')$('#chosen-draft').textContent=el.files[0]?.name||'尚未选择文件';
  f.attempt=null;f.review=null;
  show($('#migration-preview',f),'');
  show($('footer',f),foot('检查清单'));
}
export {onInput as input};
export const forms={migration:submitFile};
export const actions={'migrate-new-api':wizard,'copy-migrate':()=>copy(example),'draft-list':listDrafts,'draft-edit':openDraft,'draft-delete':discard};
export function clear(){files=[];stamp=null;}
