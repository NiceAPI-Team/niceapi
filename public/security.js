import {$,h,api,store,field,input,note,pill,dialog,form,button,foot,time,confirmAction,copy,saveFile,toast,close} from './ui.js';

const password=()=>field('当前密码',input('current','','确认你的登录密码','password',true,h`autocomplete="current-password"`));
const token=()=>field('动态码或恢复码',input('code','','6 位动态码或一次性恢复码','text',true,h`autocomplete="one-time-code" maxlength="40" spellcheck="false"`));
let reading;
async function devices(_,el) {
  const job=Symbol();reading=job;
  const data=await api('security');
  if (reading!==job || el&&!el.isConnected)return;
  dialog('账号安全',h`<div class="dialog-body">
    <div class="split"><h3>两步验证</h3>${data.enabled?pill('已启用','good',true):pill('未启用')}</div>
    ${data.enabled?h`<p>登录时需要验证器动态码。可用的备用恢复码还剩 ${data.remaining} 组。</p>
      <div class="actions">${button('mfa-action','重新生成恢复码','refresh','','regenerate')}${button('mfa-action','关闭两步验证','','red','disable')}</div>`:
      h`<p>密码验证后，再使用手机验证器生成的 6 位动态码。也可以用一次性恢复码登录。</p>
      <div>${button('mfa-action','绑定验证器','lock','primary','enroll')}</div>`}
    <div class="split"><h3>登录设备</h3>${data.devices.length>1?button('end-device','退出其他设备','','text','others'):''}</div>
    ${data.devices.map(d=>h`<div class="split device-line"><div><b>${d.device}</b><small class="sub">${d.started?time(d.started)+' 登录 · ':''}${time(d.expires)} 到期</small></div>
      ${d.current?pill('当前会话','blue'):button('end-device','退出','logout','small',d.id)}</div>`)}
    <small>名称根据客户端声明推测。退出设备会使相应控制台会话失效，应用密钥不受影响。</small>
  </div><footer>${button('close','完成')}</footer>`,'','管理 '+store.me.user.name+' 的登录方式');
}

function revoke(id) {
  const all=id==='others';
  confirmAction(all?'退出其他设备':'退出登录设备',all?'保留当前会话，结束这个账号的所有其他登录。':'此设备下次访问需要重新登录。','确认退出',async()=>{
    await api('security/logout',{id});
    toast('已退出');
    await devices();
  });
}
const verbs={enroll:'绑定验证器',disable:'关闭两步验证',regenerate:'重新生成恢复码'};
function challenge(action) {
  const msg={enroll:'请先确认当前登录密码。下一步会显示仅在本机生成的二维码。',disable:'关闭后，所有恢复码立即失效。下次登录仅需密码。',regenerate:'当前全部恢复码将失效。请保存新生成的 8 组恢复码。'};
  dialog(verbs[action],form('factor',h`<input type="hidden" name="action" value="${action}">
    ${note(msg[action],action==='enroll'?'blue':'warn')}
    ${password()}${action==='enroll'?'':token()}
    <small>完成后会退出其他设备。</small>`,foot(action==='enroll'?'继续':verbs[action])),'compact');
}

async function enroll({key,expires}) {
  dialog('扫描二维码',form('activate',h`<p>打开验证器，添加账号并扫描下方二维码，或手动输入绑定密钥。</p>
    <canvas class="auth-qr" role="img" aria-label="验证器绑定二维码"></canvas>
    <div class="secret"><code id="enroll-key">${key}</code>${button('copy-factor','复制','copy','small')}</div>
    <small>二维码与密钥请勿分享。需在 ${time(expires,'clock')} 前完成验证。</small>
    ${field('6 位动态码',input('code','','000000','text',true,h`autocomplete="one-time-code" minlength="6" maxlength="6" inputmode="numeric" pattern="[0-9]{6}"`))}
    `,foot('确认启用')),'compact');
  const canvas=$('.auth-qr');
  try {
    const {default:qr}=await import('./qrcode.js');
    if (!canvas.isConnected)return;
    const name=encodeURIComponent(store.me.user.name+'@'+location.hostname);
    const matrix=qr(0,'M');
    matrix.addData('otpauth://totp/NiceAPI:'+name+'?secret='+key+'&issuer=NiceAPI&algorithm=SHA1&digits=6&period=30','Byte');
    matrix.make();
    const n=matrix.getModuleCount();
    canvas.width=canvas.height=(n+8)*6;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle='#000';
    for(let y=0;y<n;y++) for(let x=0;x<n;x++) if(matrix.isDark(y,x))ctx.fillRect((x+4)*6,(y+4)*6,6,6);
  } catch {
    if (canvas.isConnected){canvas.hidden=true;toast('请改用手动输入绑定密钥。');}
  }
}

function result(res) {
  store.me=res.session;
  if (!res.codes.length) {close();toast('已关闭两步验证');return;}
  dialog('保存恢复码',h`<div class="dialog-body">
    ${note('每组恢复码只能使用一次，关闭此窗口后无法再次查看。请保存在独立的安全位置。','warn')}
    <div id="rescue-list">${res.codes.map(c=>h`<code>${c}</code>`)}</div>
    <div class="actions">${button('copy-codes','复制全部','copy')}${button('save-codes','下载文本','download')}</div>
    <small>遗失验证器时，可用密码和任一恢复码登录。使用恢复码后，其他会话将退出。</small>
    </div><footer>${button('close','我已保存','check','primary')}</footer>`,'compact');
}
const recoveryText=()=>Array.from($('#rescue-list').children,x=>x.textContent).join('\n');
export const actions={
  security:devices,'mfa-action':challenge,'end-device':revoke,
  'copy-factor':()=>copy($('#enroll-key').textContent),
  'copy-codes':()=>copy(recoveryText()),
  'save-codes':()=>saveFile('niceapi-recovery.txt','NiceAPI  '+location.host+'\n'+store.me.user.name+'\n\n'+recoveryText()+'\n','text/plain')
};
export const forms={
  factor:async(f,d)=>{
    const res=await api('security/'+d.action,d);
    if (d.action==='enroll') {if(f.isConnected)await enroll(res);return;}
    if(store.me?.user?.id===res.session.user.id) result(res);
  },
  activate:async(f,d)=>{
    const res=await api('security/confirm',d);
    if(store.me?.user?.id===res.session.user.id)result(res);
  }
};
export function clear(){reading=null;}
