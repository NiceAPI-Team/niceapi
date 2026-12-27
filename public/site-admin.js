import {$,$$,h,store,show,api,button,field,input,toggle,note,form,dialog,close,toast,kinds,checkOf,pill} from './ui.js';

let draft;
async function edit() {
  const user=store.me.user.id,route=store.route;
  const current=await api('homepage');
  if(user!==store.me?.user?.id||route!==store.route)return;
  draft=current;
  editor();
}
function editor(){
  const s=draft;
  const models=store.data.models.filter(m=>m.enabled);
  const stale=s.models.filter(k=>!models.some(m=>m.name===k));
  dialog('编辑站点首页',form('site-preview',h`
    <div class="split">${s.published?pill('已公开自定义内容','blue',true):pill('使用默认首页','neutral',true)}
      <a href="/#site" target="_blank" rel="noopener">查看当前首页 ↗</a></div>
    ${field('站点名称',input('name',s.name,'NiceAPI','text',false,h`maxlength="24"`))}
    ${field('首页说明',h`<textarea name="intro" maxlength="110" rows="3" placeholder="留空时使用默认介绍">${s.intro}</textarea>`,'最多 110 个字符。仅支持纯文本。')}
    ${field('首页公告',input('notice',s.notice,'留空时不显示公告','text',false,h`maxlength="140"`))}
    <div class="split"><h3>公开展示的模型</h3><small class="site-selection"></small></div>
    ${models.length?h`<div class="showcase-list">${models.map(m=>h`<label>
      <input type="checkbox" name="alias" value="${m.name}" ${s.models.includes(m.name)?'checked':''}><span>${m.name}</span><small>${kinds[m.kind]}</small></label>`)}</div>`:note('暂无已启用的模型，可先发布站点介绍。')}
    ${note('选中的对外模型名、类型和基础售价将对所有访客可见，后续调价也会同步。请勿填写密钥、内部地址或客户信息。','warn','alert')}
    ${stale.length?note('本次将移除 '+stale.length+' 个已停用或不存在的模型。'):''}
  `,h`${s.published?button('site-hide','停用展示','','red'):''}${button('close','取消')}<button type="submit" class="btn primary">预览更改</button>`),'drawer','仅管理员可以提交更改');
  count();
}
function count(){
  const n=$$('[name=alias]:checked').length;
  const el=$('.site-selection');
  if (el)el.textContent='已选择 '+n+' / 9';
}
function preview(f,d){
  const models=new FormData(f).getAll('alias');
  if(models.length>9)throw new Error('首页最多展示 9 个模型。');
  draft={...draft,models,name:d.name.trim(),notice:d.notice.trim(),intro:d.intro.trim()};
  dialog('确认公开首页内容',form('site-publish',h`
    <div class="site-mini"><b>${draft.name||'NiceAPI'}</b>
      ${draft.notice?note(draft.notice,'blue','bell'):''}
      <h2>一个接口，连接多种模型</h2>
      <p>${draft.intro||'统一接入 OpenAI、Claude 和 Gemini。根据首字延迟、生成速度和成本自动选择线路，每次调用都有账可查。'}</p>
    </div>
    <h3>公开模型和基础售价 · USD</h3>
    ${models.length?models.map(k=>{
      const {rate:r}=store.data.models.find(m=>m.name===k);
      return h`<div class="split"><b>${k}</b><small>${r.mode==='tokens'?'每百万输入 $'+r.input+' / 输出 $'+r.output:r.mode==='request'?'$'+r.each+' / 次':r.mode==='free'?'免费':'按规格'}</small></div>`;
    }):h`<p>不在访客首页展示模型。</p>`}
    ${toggle('confirm','我已核对，以上内容可向未登录的访客公开。')}
    `,h`${button('site-back','返回编辑')}<button class="btn primary">确认发布</button>`),'drawer');
}
function hide(){
  dialog('停用自定义展示',form('site-unpublish',h`<p>首页将恢复默认介绍，公告与公开模型会隐藏。保留现有设置，已登录用户的访问权限不受影响。</p>`,
    h`${button('site-back','返回编辑')}<button class="btn primary">确认停用</button>`),'compact');
}
async function publish(f,published){
  if(published&&!checkOf(f,'confirm'))throw new Error('请先确认公开范围。');
  const config=published?draft:{...draft,models:draft.models.filter(k=>store.data.models.some(m=>m.enabled&&m.name===k))};
  await api('homepage',{...config,published});
  if(!f.isConnected)return;
  close();toast(published?'站点首页已更新':'已恢复默认首页');
}
export const actions={'site-edit':edit,'site-back':editor,'site-hide':hide};
export const forms={'site-preview':preview,'site-publish':f=>publish(f,true),'site-unpublish':f=>publish(f,false)};
export function change(el){if(el.name==='alias')count();}
export function clear(){draft=null;}
