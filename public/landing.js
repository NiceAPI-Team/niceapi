import {$,h,store,icon,show,square,copy,kinds} from './ui.js';

const demos=[
  {name:'低延迟',metric:'92 ms',detail:'线路 A 的首字等待最短',mark:'clock',path:'M263 177 H323 Q349 177 349 151 V93 Q349 66 376 66 H437'},
  {name:'高速度',metric:'136 t/s',detail:'线路 B 每秒生成的 Token 最多',mark:'bolt',path:'M295 179 H437'},
  {name:'低成本',metric:'$0.35 / M',detail:'线路 C 每百万输入 Token 成本最低',mark:'dollar',path:'M254 183 H323 Q349 183 349 209 V264 Q349 291 376 291 H437'}
];
const vessel='M-106 -11 -20 -57 Q0 -68 20 -57 L106 -11 Q127 0 106 11 L20 57 Q0 68 -20 57 L-106 11 Q-127 0 -106 -11 Z';
const rim='M-116.5 0 Q-116.5 6 -106 11 L-20 57 Q0 68 20 57 L106 11 Q116.5 6 116.5 0 V16 Q116.5 22 106 27 L20 73 Q0 84 -20 73 L-106 27 Q-116.5 22 -116.5 16 Z';

function platform(top) {
  return h`<g>
    <path d="${rim}" fill="${top?'url(#edge-iris)':'url(#edge-glass)'}" stroke="${top?'#2635d5':'#b6c4ef'}"/>
    <path d="${vessel}" fill="${top?'url(#face-iris)':'url(#face-glass)'}" stroke="${top?'#8f9aff':'#e5edff'}" stroke-width="2"/>
    <path d="M-109 7 -16 56 Q0 64 16 56 L109 7" stroke="white" opacity=".68" fill="none" stroke-width="1.4"/>
    ${top?h`<g transform="matrix(1.19 .35 -.74 .78 -28 -76)">
      <path d="M21 88.5 33.9 81V64.2c0-23.7 36-25.3 36-1.3v16.3c0 10.4 9.4 10.6 14.9 2.5l15.6-22.9" stroke="#fff" fill="none" stroke-width="13.6" stroke-linecap="round"/>
      <circle cx="105.4" cy="41.2" r="8.2" fill="#ff9258"/>
    </g>`:h`<path d="M-87 26 -69 36 M-60 41 -54 44" stroke="#90a6f2" stroke-width="3" stroke-linecap="round"/>`}
  </g>`;
}

function diagram() {
  return h`<div class="relay-art" data-lane="0">
    <svg class="gateway-print" viewBox="0 0 600 358" aria-hidden="true">
      <defs>
        <linearGradient id="face-iris" x1="0" y1=".2" x2=".75" y2="1"><stop stop-color="#849cff"/><stop offset=".42" stop-color="#5265ff"/><stop offset="1" stop-color="#263aef"/></linearGradient>
        <linearGradient id="edge-iris"><stop stop-color="#1629d4"/><stop offset=".045" stop-color="#4e66ff"/><stop offset=".46" stop-color="#1828c1"/><stop offset=".53" stop-color="#5269ff"/><stop offset="1" stop-color="#2737dd"/></linearGradient>
        <linearGradient id="face-glass" x1="0" x2="1" y1=".7" y2=".2"><stop stop-color="#e7f1ff"/><stop offset=".43" stop-color="#a4b5ff"/><stop offset=".97" stop-color="#f5f9ff"/></linearGradient>
        <linearGradient id="edge-glass"><stop stop-color="#adbef4"/><stop offset=".06" stop-color="white"/><stop offset=".44" stop-color="#c4d4fb"/><stop offset=".51" stop-color="#fff"/><stop offset="1" stop-color="#92aff8"/></linearGradient>
        <pattern id="map-grid" width="52" height="28" patternUnits="userSpaceOnUse"><path d="M0 0 52 28M0 28 52 0" stroke="currentColor" stroke-width=".7" fill="none"/></pattern>
        <radialGradient id="map-fade"><stop stop-color="white"/><stop offset=".55" stop-color="white" stop-opacity=".7"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient>
        <mask id="map-mask"><rect width="600" height="358" fill="url(#map-fade)"/></mask>
        <radialGradient id="map-shade"><stop stop-color="#172fdf" stop-opacity=".33"/><stop offset="1" stop-color="#516eff" stop-opacity="0"/></radialGradient>
      </defs>
      <rect width="600" height="358" fill="url(#map-grid)" mask="url(#map-mask)" class="map-grid"/>
      <ellipse cx="214" cy="251" rx="172" ry="88" fill="url(#map-shade)"/>
      ${demos.map((d,i)=>h`<g class="lane lane-${i}">
        <path d="${d.path}" stroke="currentColor" fill="none" stroke-width="2.4" stroke-linecap="round" class="lane-trace"/>
        <path d="${d.path}" pathLength="100" class="lane-packet" stroke="#ff8849" fill="none" stroke-width="5" stroke-dasharray="2 110" stroke-linecap="round"/>
        <g transform="translate(432 ${[33,146,258][i]})">
          <rect width="152" height="66" rx="15" class="lane-badge" stroke-width="1.3"/>
          <circle cx="0" cy="33" r="4.5" fill="currentColor" class="lane-jack"/>
          <circle cx="34" cy="33" r="18" fill="currentColor" opacity=".10"/>
          <svg x="24" y="23" width="20" height="20" viewBox="0 0 24 24">${icon(d.mark,24)}</svg>
          <text x="57" y="26" class="lane-title">线路 ${'ABC'[i]}</text><text x="57" y="48" class="lane-metric">${d.metric}</text>
          <circle cx="134" cy="16" r="4" class="lane-led"/>
        </g>
      </g>`)}
      <path d="M33 180 H131" stroke="#768aff" stroke-width="2.5" fill="none"/>
      <path d="M33 180 H131" class="lane-in" stroke="#ff844d" stroke-width="5" stroke-dasharray="4 110" stroke-linecap="round" fill="none"/>
      <g class="lane-client"><rect x="8" y="152" width="56" height="56" rx="16"/><path d="m30 172 -8 8 8 8 M43 172l8 8-8 8 M39 168l-6 24" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" stroke="currentColor"/></g>
      <g transform="translate(211 214)">${platform(false)}</g>
      <g transform="translate(211 174)" class="platter-middle">${platform(false)}</g>
      <g transform="translate(211 131)" class="platter-top">${platform(true)}</g>
    </svg>
    <div class="route-switch"><span>选路示例</span><div class="tabs" role="group" aria-label="切换示例选路策略">
      ${demos.map((d,i)=>h`<button data-action="example-route" data-value="${i}" aria-pressed="${String(!i)}">${d.name}</button>`)}
    </div></div>
    <output class="route-explain">${demos[0].detail}</output>
  </div>`;
}
function choose(index) {
  const el=$('.relay-art');
  el.dataset.lane=index;
  for (const btn of el.querySelectorAll('[data-action=example-route]'))btn.setAttribute('aria-pressed',String(btn.dataset.value===index));
  $('output',el).textContent=demos[index].detail;
  if(!window.matchMedia('(prefers-reduced-motion: reduce)').matches && document.documentElement.dataset.motion!=='reduce'){
    for(const atom of el.querySelectorAll('.lane-in,.lane-'+index+' .lane-packet')) {
      for (const a of atom.getAnimations()) {a.currentTime=0;a.play();}
    }
  }
}

const sdkNames={curl:'cURL',python:'Python',node:'Node.js'};
const codeSample=(lang,model)=>{
  const base=location.origin+'/v1';
  const alias=JSON.stringify(model);
  if(lang==='python')return `from openai import OpenAI
import os

client = OpenAI(
    base_url="${base}",
    api_key=os.environ["NICEAPI_KEY"],
)
reply = client.chat.completions.create(
    model=${alias},
    messages=[{"role": "user", "content": "你好"}],
    max_tokens=128,
)
print(reply.choices[0].message.content)`;
  if(lang==='node')return `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${base}",
  apiKey: process.env.NICEAPI_KEY,
});
const reply = await client.chat.completions.create({
  model: ${alias},
  messages: [{ role: "user", content: "你好" }],
  max_tokens: 128,
});
console.log(reply.choices[0].message.content);`;
  return `curl "${base}/chat/completions" \\
  -H "Authorization: Bearer $NICEAPI_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": ${alias},
    "messages": [
      {"role": "user", "content": "你好"}
    ],
    "max_tokens": 128
  }'`;
};
const highlight=code=>code.split(/("(?:[^"\\]|\\.)*"|'[^'\n]+'|\b(?:from|import|new|const|await|curl|print|128)\b)/g)
  .map((word,i)=>i%2?h`<span class="${/^["']/.test(word)?'code-value':'code-word'}">${word}</span>`:word);
function example(lang){
  const select=$('[name=sample-model]');
  show($('#site-code'),highlight(codeSample(lang,select?.value||'your-model')));
  for (const btn of document.querySelectorAll('[data-action=site-code]'))btn.setAttribute('aria-pressed',String(btn.dataset.value===lang));
}
function pricing(m) {
  const p=m.price;
  if (p.mode==='free')return '免费';
  if (p.mode==='request')return '$'+p.each+' / 次';
  if (p.mode==='variants')return '按规格计费';
  return h`<span>输入 <b>$${p.input}</b></span><span>输出 <b>$${p.output}</b></span>${p.tiered?h`<small>基础档</small>`:''}`;
}
function catalogue(models) {
  return h`<section class="site-section public-catalog" id="directory" tabindex="-1">
    <div class="split"><h2>模型目录</h2><a class="inline-link" href="#catalog">进入模型广场 ${icon('forward',16)}</a></div>
    <p>本站公开展示的模型。输入和输出按每百万 Token 计价，实际授权及完整阶梯价请登录查看。</p>
    <div class="catalog-tiles">${models.map(m=>h`<article>
      <div class="split"><span>${icon(m.kind==='chat'?'spark':m.kind==='embedding'?'stack':'layers',17)} ${kinds[m.kind]}</span>${square('copy','copy','复制 '+m.name+' 模型名',m.name)}</div>
      <h3>${m.name}</h3><div class="tile-rate">${pricing(m)}</div>
    </article>`)}</div></section>`;
}
function guide(models) {
  const chat=models.filter(m=>m.kind==='chat');
  return h`<section class="site-section site-guide" id="guide" tabindex="-1">
    <div class="guide-info"><h2>快速接入</h2><p>沿用熟悉的 OpenAI SDK，替换地址、密钥和模型名。</p>
      <ol class="guide-steps">
        <li><div><h3>获取访问密钥</h3><p>登录后打开<a href="#keys">访问密钥</a>，将密钥保存在环境变量 <code>NICEAPI_KEY</code> 中。</p><button type="button" class="inline-link usage-link" data-action="allowance">${icon('key',15)} 查询密钥用量</button></div></li>
        <li><div><h3>设置接口地址</h3><div class="public-url"><code>${location.origin}/v1</code>${square('copy','copy','复制 Base URL',location.origin+'/v1')}</div></div></li>
        <li><div><h3>选择对话模型</h3>${chat.length?h`<select name="sample-model" aria-label="代码示例模型">${chat.map(m=>h`<option>${m.name}</option>`)}</select><small>请确认密钥已获得对应模型的访问权限。</small>`:h`<p>将 <code>your-model</code> 换成<a href="#catalog">模型广场</a>中有权访问的对话模型。</p>`}</div></li>
      </ol>
    </div>
    <div class="code-editor"><div class="code-top"><div role="group" aria-label="示例语言">${Object.entries(sdkNames).map(([k,v])=>h`<button type="button" data-action="site-code" data-value="${k}" aria-pressed="${String(k==='curl')}">${v}</button>`)}</div>
      ${square('site-copy','copy','复制示例代码')}</div>
      <pre tabindex="0" aria-label="接入示例"><code id="site-code">${highlight(codeSample('curl',chat[0]?.name||'your-model'))}</code></pre>
      <div class="code-caption">${icon('info',14)}${store.me.demo?'演示环境使用本机模拟服务，请勿输入真实凭据。':'示例不会自动执行。调用真实模型可能产生费用。'}</div>
    </div></section>`;
}

export function landing(site) {
  const {user,demo,setup,statusPage}=store.me;
  const dest=user||demo?'#console':'#login';
  const primary=user?'进入工作区':setup?'初始化工作区':demo?'进入演示':'登录控制台';
  const announce=site.notice;
  const name=site.name||'NiceAPI';
  const statusLink=statusPage?h`<a href="/status">服务状态 ${icon('diagonal',13)}</a>`:'';
  return h`<div class="site">
    <header class="site-header"><div class="site-width">
      <a class="brand" href="#site"><img src="/mark.svg" width="36" height="36" alt=""><span>${name}</span></a>
      <nav aria-label="站点导航"><a href="#site">首页</a>${site.models.length?h`<a href="#directory">模型目录</a>`:''}<a href="#guide">接入指南</a>${statusLink}</nav>
      <div class="site-tools">${square('theme',store.theme==='dark'?'sun':'moon','切换明暗主题')}
        ${user?h`<a class="btn primary" href="#profile">个人中心 ${icon('right',15)}</a>`:h`<a class="btn primary" href="${dest}">${primary} ${icon('forward',15)}</a>`}
      </div>
    </div></header>
    <main class="site-width">
      ${announce?h`<aside class="site-notice">${icon('bell',17)}<span>${announce}</span></aside>`:''}
      <section class="site-hero" id="site" tabindex="-1">
        <div class="hero-intro">
          <div class="hero-eyebrow"><i></i>${demo?'本地演示':'自托管 AI 网关'}<span></span> NiceAPI</div>
          <h1>一个接口，<br>连接<em>多种模型</em><i aria-hidden="true"></i></h1>
          <p>${site.intro||'统一接入 OpenAI、Claude 和 Gemini。根据首字延迟、生成速度和成本自动选择线路，每次调用都有账可查。'}</p>
          <div class="hero-cta"><a class="btn primary" href="${dest}">${primary} ${icon('forward',18)}</a><a href="#guide" class="btn">${icon('code',18)} 快速接入</a></div>
          ${demo?h`<small class="demo-hint">使用模拟数据，无需注册或输入真实密钥。</small>`:''}
        </div>
        ${diagram()}
      </section>
      ${site.models.length?catalogue(site.models):''}
      ${guide(site.models)}
    </main>
    <footer class="site-width"><span><img width="21" height="21" src="/mark.svg" alt="">NiceAPI <small>v${store.me.version}</small></span>
      <div>${statusLink}<a href="/openapi.json" target="_blank" rel="noopener">OpenAPI ${icon('diagonal',13)}</a>
      <a href="https://github.com/NiceAPI-Team/niceapi" target="_blank" rel="noopener noreferrer">GitHub ${icon('diagonal',13)}</a></div>
    </footer>
  </div>`;
}
export function position(route,instant=false) {
  const current=route==='directory'&&!$('#directory')?'site':route;
  for(const a of document.querySelectorAll('.site-header nav a')) {
    if(a.hash==='#'+current)a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
  const scroll=instant||document.documentElement.dataset.motion==='reduce'||matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth';
  if(current==='site')window.scrollTo({top:0,behavior:scroll});
  else {
    const target=document.getElementById(current);
    target?.focus({preventScroll:true});
    target?.scrollIntoView({behavior:scroll,block:'start'});
  }
}
export const siteActions={'example-route':choose,'site-code':example,'site-copy':(_,btn)=>copy($('#site-code').textContent,btn)};
export function siteChange(el) {
  if(el.name==='sample-model')example($('[data-action=site-code][aria-pressed=true]').dataset.value);
}
