import assert from 'node:assert/strict';
import {fixture} from './provider.js';
import {createApp} from '../src/app.js';
import {seed} from './demo-data.js';
const f=await fixture();
const app=createApp({demo:true,memory:true,allow:[f.url]});
try {
  const demo=seed(app.ctx,f.url);
  const base=await app.listen();
  const http=async(path,options={})=>{
    const r=await fetch(base+path,options);
    assert.equal(r.status,200,path+' HTTP '+r.status);
    return r;
  };
  assert.match(await (await http('/')).text(),/NiceAPI/);
  const headers={'content-type':'application/json','x-niceapi':'1'};
  const r=await http('/api/demo',{method:'POST',headers,body:'{}'});
  headers.cookie=r.headers.get('set-cookie').split(';')[0];
  headers['x-csrf-token']=(await r.json()).csrf;
  const key=await (await http('/api/keys',{method:'POST',headers,body:JSON.stringify({name:'Smoke',project:'default'})})).json();
  const client={'content-type':'application/json',authorization:'Bearer '+key.token};
  const request={model:'nova-chat',messages:[{role:'user',content:'hello'}],stream:true,max_tokens:250};
  const quote=await (await http('/v1/estimate',{method:'POST',headers:client,body:JSON.stringify({request})})).json();
  assert.ok(quote.route_available&&quote.budget_ok);
  const relay=await http('/v1/chat/completions',{method:'POST',headers:client,body:JSON.stringify(request)});
  assert.match(await relay.text(),/\[DONE\]/);
  const row=await (await http('/api/logs/'+relay.headers.get('x-request-id'),{headers})).json();
  assert.equal(row.status,'ok');assert.ok(row.charged>0 && row.charged<=row.reserved);
  const catalog=(await (await http('/v1/models',{headers:client})).json()).data;
  assert.ok(catalog.some(m=>m.kind==='imageEdit')&&catalog.some(m=>m.kind==='transcription'));
  assert.equal(catalog.length,demo.models);
  assert.equal((await (await http('/api/health',{headers})).json()).runtime.modelCount,demo.models);
  console.log('NiceAPI smoke OK · console → key → estimate → stream → receipt → health');
} finally {await app.close();await f.close();}
