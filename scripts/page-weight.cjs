// Run this script from a trusted NiceAPI source checkout. Each measurement
// starts a fresh signed-in browser context against an in-memory local demo.
const {chromium}=require('playwright');
const {resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');

const load=path=>import(pathToFileURL(resolve(path)).href);
async function measure(browser,origin,route){
  const context=await browser.newContext({reducedMotion:'reduce',locale:'zh-CN',viewport:{width:1440,height:900}});
  try{
    const login=await context.request.post(origin+'/api/demo',{headers:{'x-niceapi':'1'},data:{}});
    assert.equal(login.status(),200);
    const page=await context.newPage(),errors=[];
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(!r.ok())errors.push(new URL(r.url()).pathname+' '+r.status());});
    await page.goto(origin+'/#'+route);
    const heading=page.locator('main:not([aria-busy=true]) h1').first();
    await heading.waitFor();
    await page.waitForLoadState('networkidle');
    const title=await heading.innerText();
    assert.ok(title&&!title.includes('登录')&&new URL(page.url()).hash==='#'+route);
    const result=await page.evaluate(()=>{
      const entries=['navigation','resource'].flatMap(type=>performance.getEntriesByType(type));
      const files=entries.filter(x=>!/^\/(api|v1)\//.test(new URL(x.name).pathname));
      const total=(list,k)=>list.reduce((sum,entry)=>sum+entry[k],0);
      return {assets:files.length,staticBytes:total(files,'encodedBodySize'),rawBytes:total(files,'decodedBodySize'),
        bodyBytesWithAPIs:total(entries,'encodedBodySize')};
    });
    assert.deepEqual(errors,[]);
    assert.ok(result.staticBytes>0);
    return {route,title,...result};
  }finally{await context.close();}
}

async function main(){
  const routes=process.argv.slice(2);
  if(!routes.length)routes.push('home','wallet');
  for(const r of routes)assert.ok(['home','wallet','desk','profile','rewards','catalog'].includes(r),'Unknown page');
  const {name,version}=JSON.parse(readFileSync('package.json','utf8'));
  assert.equal(name,'@niceapi/gateway');
  const {fixture}=await load('scripts/provider.js');
  const {seed}=await load('scripts/demo-data.js');
  const {createApp}=await load('src/app.js');
  const provider=await fixture({delay:6});
  let app,browser;
  try{
    app=createApp({memory:true,demo:true,allow:[provider.url]});
    seed(app.ctx,provider.url);
    const origin=await app.listen();
    browser=await chromium.launch({headless:true,executablePath:process.env.NICEAPI_CHROMIUM||undefined});
    const results=[];
    for(const route of routes)results.push(await measure(browser,origin,route));
    assert.equal(provider.count,0);
    console.log(JSON.stringify({version,chromium:browser.version(),results},null,2));
  }finally{await browser?.close();await app?.close();await provider.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
