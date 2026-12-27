import {$,$$,h,show,store,button,square,field,input,select,numeric,toggle,note,table,def,dialog,form,foot,checkOf,api,params,channelById,ms,time,ago,pill,empty,toast,badge} from './ui.js';

const modes={standby:'设为备用',split:'拆分原权重',separate:'只建渠道'};
const intervals={0:'仅手动',10:'每 10 分钟',30:'每 30 分钟',60:'每小时',360:'每 6 小时',1440:'每日'};
const descriptions={
  standby:'新账号放在末档。所有原有线路的优先级同时加一，原顺序和权重不变。每次请求的最多尝试次数保持不变。',
  split:'将模板线路的权重在新旧账号之间均分，余数从原账号起依次分配。实际流量还取决于选路策略和健康状态。',
  separate:'复制服务地址、协议、超时和限流。只创建独立渠道，不改动已有模型。'
};
let spec,step,readSerial=0;
function newAccounts(id){
  const c=channelById(id);
  const models=store.data.models.filter(m=>m.lanes.some(l=>l.channel===id&&l.weight));
  const mode=models.length?'standby':'separate';
  spec={source:c.id,version:c.version};
  dialog('批量添加上游账号',form('poolPrepare',h`<div class="info-block"><b>${c.name}</b><code class="sub url">${c.url}</code></div>
    <div class="cols">${field('名称前缀',input('label',c.name.slice(0,68),'账号名称','text',true,h`maxlength="68"`))}
      ${field('新增账号数',numeric('amount',2,1,15))}</div>
    ${field('线路安排',select('mode',modes,mode))}
    <p id="pool-hint">${descriptions[mode]}</p>
    <div id="pool-models" ${models.length?'':'hidden'}><div class="split"><b>同步到哪些模型</b>${button('pool-all','全部切换','','text')}</div>
      <div class="scope-list">${models.length?models.map(m=>h`<label class="check-row"><input type="checkbox" name="models" value="${m.name}" checked>${m.name} <small>${m.lanes.length} 条线路</small></label>`):'此渠道没有可复制的启用线路。'}</div>
    </div>
    ${toggle('enabled','创建后立即接收请求',false,'默认暂停。可先逐账号检查服务权限，再启用调度。')}
    ${note('此步骤不需要密钥。每份凭据会独立计算并发、限速、实测速度和故障退避。')}`,foot('预览分配')),'drawer');
}
async function prepare(f,d){
  const data={...spec,amount:+d.amount,label:d.label,mode:d.mode,enabled:checkOf(f,'enabled'),models:new FormData(f).getAll('models')};
  const plan=await api('pools/preview',data);
  if(!f.isConnected)return;
  step={...data,revision:plan.revision};
  dialog('核对账号和分配',form('poolSave',h`<div class="split"><h3>新增 ${plan.amount} 个账号 · ${modes[plan.mode]}</h3>${pill(plan.enabled?'立即接收请求':'创建后暂停',plan.enabled?'warn':'neutral')}</div>
    <code class="url">${plan.url}</code>
    ${plan.changes.length?h`${table(['模型','原权重','原账号 / 新账号权重','新优先级','价表'],plan.changes.map(c=>h`<tr><td>${c.name}</td><td>${c.oldWeight}</td>
       <td>${c.weights[0]} / ${c.weights.slice(1).join('、')}</td><td>${c.priority}</td><td>#${c.price}</td></tr>`))}
       ${note('沿用模板线路的采购成本、模型映射和能力限制。用户价表保持不变。'+(plan.mode==='split'&&!plan.enabled?'启用新账号前，原账号在同档的权重会减少。':''))}`:''}
    ${plan.exclusions?note('模板渠道已加入 '+plan.exclusions+' 个项目的渠道白名单。新账号不会自动加入。','warn'):''}
    ${store.me.demo?note('演示账号使用本机模拟渠道，无需提供真实密钥。'):note('请核对服务域名，勿在名称中粘贴密钥。每个凭据仅在确认时提交一次，保存后无法从页面取回。','warn')}
    ${plan.names.map((n,i)=>store.me.demo?h`<div class="split"><b>${n}</b>${pill('本地模拟')}</div>`:field(n,input('credential'+i,'','上游 API Key','password',true,h`autocomplete="new-password" maxlength="8192" spellcheck="false"`)))}
    `,foot('确认创建',button('expand-pool','返回设置','back','ghost push',data.source))),'drawer large');
}
async function save(f,d){
  const data={...step};
  if(!store.me.demo)data.credentials=Array.from({length:step.amount},(_,i)=>d['credential'+i]);
  const created=await api('pools/provision',data);
  for(const el of $$('input[type=password]',f))el.value='';
  step=spec=null;
  await store.saved('已添加 '+created.channels.length+' 个账号，更新 '+created.models+' 个模型',()=>members(created.root));
}
function members(root){
  const list=store.data.channels.filter(c=>c.pool===root);
  const ready=list.find(c=>c.enabled&&!c.missing)||list[0];
  if(!ready)throw new Error('账号组已不存在，请刷新。');
  dialog('同组上游账号',h`<div class="dialog-body">
    ${note('每个账号独立调度。暂停、限流与上游任务归属均按账号生效。')}
    ${table(['渠道','状态','在途 / 上限','近一分钟','操作'],list.map(c=>h`<tr><td>${c.name}<small class="sub">${c.id===root?'初始账号':'独立凭据'}</small></td>
       <td>${c.enabled?badge(c.health.state):pill('已停用')}</td><td>${c.health.inFlight} / ${c.parallel}</td><td>${c.health.rpm} 次</td>
       <td><div class="actions">${square('inventory','pulse','检查目录',c.id)}${square('edit-channel','edit','编辑单个账号',c.id)}${square('toggle-channel',c.enabled?'pause':'play',c.enabled?'暂停调度':'恢复调度',c.id)}</div></td></tr>`))}
    </div><footer>${button('close','关闭')}${button('batch-check','逐个检查','pulse','',root)}${button('expand-pool','添加账号','plus','primary',ready.id)}</footer>`,'wide');
}

function batchCheck(root){
  const options=store.data.channels.filter(c=>!c.missing&&(!root||c.pool===root));
  if(!options.length)throw new Error('暂无已配置凭据的账号。');
  let initial=0;
  dialog('批量检查模型目录',form('inventoryBatch',h`${note('仅读取所选账号的模型列表，最多同时检查 3 个。不会生成内容，不会启停渠道。上游仍可能计入访问频率。')}
    <div class="split"><b>选择账号 · 每次最多 50 个</b>${button('pick-checks','全部切换','','text')}</div>
    <div class="scope-list">${options.map(c=>h`<label class="check-row"><input type="checkbox" name="account" value="${c.id}" ${c.enabled&&initial++<50?'checked':''}>
      ${c.name}${c.enabled?'':pill('已暂停')}<small>${c.inventory?.checked?ago(c.inventory.checked):'未检查'}</small></label>`)}</div><div id="testing"></div>`,foot('开始检查')),'wide');
}
async function runChecks(f){
  const channels=new FormData(f).getAll('account').map(id=>({id,version:channelById(id).version}));
  if(!channels.length||channels.length>50)throw new Error('请勾选 1 至 50 个账号。');
  show($('#testing',f),note('正在读取 '+channels.length+' 个账号的模型目录，关闭面板后本轮检查会继续。'));
  const {items}=await api('inventory/check',{channels});
  if(!f.isConnected)return;
  const success=items.filter(r=>!r.error).length;
  dialog('检查结果',h`<div class="dialog-body"><div class="split"><b>${success} / ${items.length} 个账号返回了目录</b>${pill(success===items.length?'检查完成':'有异常',success===items.length?'good':'warn')}</div>
    ${table(['渠道','模型数','目录延迟','结果',''],items.map(r=>h`<tr><td>${channelById(r.id)?.name}</td><td>${r.count??'—'}</td><td>${ms(r.latency)}</td>
      <td>${r.error||'成功'}</td><td>${button('inventory','查看变化','right','small',r.id)}</td></tr>`))}</div><footer>${button('close','完成')}</footer>`,'wide');
  if(store.route==='channels'||store.route==='health')await store.render(true);
}

const modelList=(label,names,color)=>names.length?h`<details open><summary>${label} · ${names.length}</summary>
  <div class="inventory-models">${names.slice(0,150).map(n=>pill(n,color))}</div>${names.length>150?note('仅展示前 150 项。'):''}</details>`:'';
function snapshot(r){
  const elapsed=ms(r.latency);
  const expand=r.added.length+r.removed.length;
  const current=r.history.slice().reverse();
  const checked=r.checked?time(r.checked,'long'):'还未检查';
  dialog('目录检查与变更',form('inventoryConfig',h`<input type="hidden" name="channel" value="${r.channel}">
    <input type="hidden" name="revision" value="${r.revision}"><input type="hidden" name="version" value="${r.version}">
    <div class="split"><h3>${r.name}</h3>${button('inspect-now','立即检查','pulse','small',r.channel)}</div>
    <div class="catalog-score"><div><small>上次成功的目录</small><strong>${r.items??'—'}</strong></div>
      <div><small>新增</small><strong>${r.added.length}</strong></div><div><small>缺少</small><strong>${r.removed.length}</strong></div>
      <div><small>本次耗时</small><strong>${elapsed}</strong></div></div>
    <div class="split"><small>${checked}</small>${r.checked?pill(r.error?'失败':'成功',r.error?'bad':'good',true):''}</div>
    ${current.length?h`<div class="inventory-history" aria-label="最近 24 次检查">${r.history.map(row=>h`<i title="${time(row.at,'long')} · ${row.error||ms(row.latency)}" class="${row.error?'fail':''}"></i>`)}</div>`:''}
    ${r.error?note('连续 '+r.failures+' 次检查失败 · '+r.error+'。保留上次成功的目录。','warn'):''}
    ${modelList('已在使用但未出现在目录',r.missing,'warn')}
    ${modelList('待确认的新增模型',r.added,'good')}${modelList('与确认版本相比缺少的模型',r.removed,'warn')}
    ${expand&&!r.error?toggle('ack','将本次结果设为对比基线',false,'只更新目录快照，不修改已有模型或计费。'):''}
    ${field('自动检查间隔',select('minutes',intervals,r.minutes),'仅对启用中的渠道定时读取 /models。上游可能对该接口限速，目录检查不代表模型推理成功。')}
    ${current.length?h`<details><summary>检查历史与最近的目录</summary>
      ${table(['时间','结果','耗时','模型数'],current.map(row=>h`<tr><td>${time(row.at,'long')}</td><td>${row.error||'成功'}</td><td>${ms(row.latency)}</td><td>${row.items??'—'}</td></tr>`))}
      ${r.models.length?h`<pre class="code-block">${r.models.join('\n')}</pre>`:''}</details>`:''}
    ${note('目录只保留首批有效标识，分页和账号权限会影响结果。发现变化后请先确认再调整路由。')}
    `,foot('保存检查设置',button('discover','发现并添加模型','plus','ghost push',r.channel))),'drawer');
}
async function inventory(id){
  const stamp=++readSerial;
  const head=$('#modal[open] header');
  const data=await api('inventory?'+params({channel:id}));
  if(stamp===readSerial&&head===$('#modal[open] header'))snapshot(data);
}
async function inspect(id,btn){
  const f=btn.form;
  const {items}=await api('inventory/check',{channels:[{id,version:+f.elements.version.value}]});
  if(!f.isConnected)return;
  if(items[0]?.error==='conflict')throw new Error('渠道配置已变动，请刷新。');
  await inventory(id);
  if(store.route==='channels'||store.route==='health')await store.render(true);
}
async function update(f,d){
  await api('inventory/configure',{channel:d.channel,revision:+d.revision,version:+d.version,minutes:+d.minutes,ack:checkOf(f,'ack')});
  return store.saved('目录检查设置已更新');
}
function invert(name,el) {
  const boxes=$$('input[name='+name+']',el.form),some=boxes.some(b=>!b.checked);
  boxes.forEach((b,i)=>b.checked=some&&i<(name==='models'?200:50));
}
export const forms={poolPrepare:prepare,poolSave:save,inventoryBatch:runChecks,inventoryConfig:update};
export const actions={'expand-pool':newAccounts,'pool-all':(_,el)=>invert('models',el),'pool-members':members,
  'batch-check':batchCheck,'pick-checks':(_,el)=>invert('account',el),'inspect-now':inspect,inventory};
export function change(el){
  if(el.form?.dataset.form==='poolPrepare'&&el.name==='mode'){
    $('#pool-hint').textContent=descriptions[el.value];
    $('#pool-models').hidden=el.value==='separate';
  }
}
export function clear(){spec=step=null;readSerial++;}
export function closed(){if(!$('#modal').open)clear();}
