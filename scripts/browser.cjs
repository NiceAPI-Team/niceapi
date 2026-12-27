// Optional browser QA only. Production does not load Playwright.
const { chromium }=require('playwright');
const { mkdirSync }=require('node:fs');
const { join }=require('node:path');
const assert=require('node:assert/strict');

async function browserTest(check,{demo=true,entry=''}={}) {
  const {fixture}=await import('./provider.js');
  const {createApp}=await import('../src/app.js');
  const {seed}=await import('./demo-data.js');
  const provider=await fixture({delay:6});
  const app=createApp({demo,memory:true,allow:[provider.url]});
  let browser;
  const errors=[];
  try {
    if(demo) seed(app.ctx,provider.url);
    const origin=await app.listen();
    browser=await chromium.launch({headless:true,executablePath:process.env.NICEAPI_CHROMIUM||undefined});
    const page=await browser.newPage({viewport:{width:1440,height:990},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
    page.setDefaultTimeout(5500);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',msg=>{if(msg.type()==='error'&&!msg.text().includes('Failed to load resource'))errors.push(msg.text().slice(0,280));});
    page.on('requestfailed',r=>{if(!r.failure()?.errorText?.includes('ABORTED'))errors.push(r.url().slice(0,100)+' '+r.failure()?.errorText);});
    const folder=join(process.cwd(),'artifacts');
    mkdirSync(folder,{recursive:true});
    async function ready() {
      await page.locator('main:not([aria-busy=true]) h1').first().waitFor().catch(async err=>{
        console.error('UI', (await page.locator('body').innerText()).slice(0,480));
        throw err;
      });
    }
    async function capture(name,width=1440,height=990,fullPage=true) {
      await page.setViewportSize({width,height});
      await page.screenshot({path:join(folder,name+'.png'),fullPage,animations:'disabled'});
      const overflow=await page.evaluate(()=>Math.max(0,document.documentElement.scrollWidth-window.innerWidth));
      assert.ok(overflow<=1,name+' overflow '+overflow+'px');
    }
    const navigate=async route=>{
      await page.goto(origin+'/#'+route,{waitUntil:'domcontentloaded'});
      await ready();
    };
    await page.goto(origin+entry);
    await check({page,origin,app,provider,ready,capture,navigate,errors});
    assert.deepEqual(errors,[]);
  } finally {
    if(errors.length) console.error('Browser errors',errors.slice(0,4));
    await browser?.close();await app.close();await provider.close();
  }
}
module.exports={browserTest};
if(require.main===module) browserTest(async({ready,page,capture,navigate})=>{
  await ready();
  await page.locator('.site-hero').waitFor();
  const pages=process.argv.slice(2);
  if(!pages.length) pages.push('home');
  for (const route of pages) {
    await navigate(route);
    await capture(route);
    await capture(route+'-mobile',390,844);
    await page.locator('.bar [data-action=theme]').click();
    await capture(route+'-dark',1280,900);
    await page.locator('.bar [data-action=theme]').click();
    console.log('Rendered '+route);
  }
}).catch(err=>{console.error(err.message);process.exitCode=1;});
