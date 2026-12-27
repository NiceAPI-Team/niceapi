import {h,dialog,form,field,note,foot,button,def,pill,progress,time,store} from './ui.js';

const periods={day:'今日',week:'本周',month:'本月',lifetime:'累计',term:'整期'};
const amount=x=>x==null?'不限':'$'+x;
export function openUsage(){
  dialog('查询密钥用量',form('allowance',h`
    ${note(store.me.demo?'本机演示请只使用本次演示中创建的 nk_ 密钥。':'仅查询本站签发的 nk_ 密钥。请先核对浏览器地址栏的站点域名。',store.me.demo?'warn':'blue')}
    ${field('访问密钥',h`<input type="password" name="access" autocomplete="off" spellcheck="false" autocapitalize="off" maxlength="96" required placeholder="nk_…">`,
      '只发送至本站 /v1/usage，不调用上游。提交后清空输入框，不保存在本地。')}
  `,foot('查看用量')),'compact',location.host);
}
function usageRow(title,r){
  return h`<section class="quota-row">
    <div class="split"><b>${title}</b>${pill('剩余 '+amount(r.remaining??r.available),'blue')}</div>
    ${r.limit!=null?progress(Number(r.spent)+Number(r.held),Number(r.limit)):''}
    <small>已用 ${amount(r.spent??r.charged)} · 预留 ${amount(r.held)} · 限额 ${amount(r.limit??r.quota)}
    ${r.reset_ms?' · '+time(r.reset_ms,'long')+' 重置':''}</small>
  </section>`;
}
export async function lookup(f){
  const key=f.elements.access.value.trim();
  f.elements.access.value='';
  if(!/^nk_[a-zA-Z0-9_-]{43}$/.test(key))throw new Error('请输入本站完整的 nk_ 访问密钥。');
  const result=await fetch('/v1/usage',{method:'GET',headers:{Authorization:'Bearer '+key},cache:'no-store',
    credentials:'omit',redirect:'error',mode:'same-origin',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000)});
  const r=await result.json();
  if(!f.isConnected)return;
  if(!result.ok)throw new Error(r?.error?.message||'暂时无法查询，请稍后重试。');
  dialog('密钥用量',h`<div class="dialog-body">
    <dl>${def('名称',r.name)}${def('密钥前缀',r.prefix+'…')}
    ${def('有效期',r.expires?time(r.expires,'long'):'长期有效')}${def('账单时区',r.zone)}</dl>
    ${r.rotated?note('此密钥处于轮换过渡期，请尽快更换。','warn'):''}
    ${usageRow((periods[r.period]||'本期')+'主预算',r)}
    ${r.windows.filter(w=>w.period!==r.period).map(w=>usageRow((periods[w.period]||'额外')+'预算',w))}
    ${Object.entries(r.models).map(([m,v])=>usageRow(m,v))}
    ${r.subscription?.active?usageRow('项目共用套餐',{...r.subscription,reset_ms:r.subscription.cycle_end}):r.subscription?.paused?note('项目套餐已暂停。','warn'):''}
    <small>这里显示的是密钥预算和已有套餐。项目余额、其他额度上限和模型授权仍可能限制请求。</small>
    </div><footer>${button('allowance','查询另一把','search')}${button('close','完成','','primary')}</footer>`);
}
