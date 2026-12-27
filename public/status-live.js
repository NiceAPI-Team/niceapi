import {statusView,bindStatus} from './status-view.js';

const main=document.getElementById('service');
bindStatus(main);
async function refresh(){
  if(document.hidden)return;
  try{
    const r=await fetch('/status.json',{credentials:'omit',cache:'no-store'});
    if(r.status===404){main.textContent='该页面已关闭。';return;}
    if(!r.ok)return;
    const d=await r.json();
    // Don't move focus out of the date picker or a keyboard user's controls.
    if(main.contains(document.activeElement)||!window.getSelection()?.isCollapsed)return;
    const selector=main.querySelector('select');
    const selected=selector?.selectedIndex?selector.value:null;
    const open=[...main.querySelectorAll('details[open]')].map(el=>el.closest('[id]')?.id);
    main.innerHTML=String(statusView(d,false,selected));
    for(const el of main.querySelectorAll('details'))el.open=open.includes(el.closest('[id]')?.id);
    document.title=d.title+' · 服务状态';
  }catch{ /* Keep the explicitly timestamped last snapshot while offline. */ }
}
setInterval(refresh,60000);
document.addEventListener('visibilitychange',refresh);
