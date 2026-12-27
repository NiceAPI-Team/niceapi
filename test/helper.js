import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { fixture } from '../scripts/provider.js';
import { saveChannel, batch } from '../src/catalog.js';
import { saveKey } from '../src/access.js';

export const admin={name:'owner',role:'admin'};
export const price={mode:'tokens',input:'1',read:'0.2',write:'2',write1h:'3',output:'4'};
export const chat={model:'nice',max_tokens:128,messages:[{role:'user',content:'你好'}]};
export async function lab(t,opts={}) {
  const fake=await fixture({capture:true,...opts.fixture});
  const app=createApp({memory:true,allow:[fake.url],...opts.app});
  const url=await app.listen();
  const {ctx}=app;
  const {db}=ctx;
  t.after(async()=>{await app.close();await fake.close();});
  let k=0;
  function channel(scenario='ok',provider='openai',more={}) {
    const url=fake.url+'/'+scenario+(provider==='gemini'?'/v1beta':'/v1');
    return saveChannel(ctx,admin.name,{name:scenario+(++k),provider,url,apiKey:'fixture-test-only',...more}).id;
  }
  function model(channels,more={}) {
    const lanes=channels.map((id,i)=>({channel:id,priority:channels.length-i,upstream:'up-'+i}));
    const m={name:'nice',rate:price,lanes,attempts:3,maxOutput:1000,...more};
    batch(db,admin.name,{models:[m]});
    return m.name;
  }
  const key=(data={})=>saveKey(db,admin,{name:'SDK',project:'default',...data});
  const k1=key(opts.key);
  async function call(body=chat,path='/v1/chat/completions',headers={},signal) {
    return fetch(url+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+k1.token,'content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined,signal});
  }
  function browser() {
    let cookie='',csrf='';
    async function visit(path,data,options={}) {
      const method=data?'POST':'GET';
      const resp=await fetch(url+'/api/'+path,{method,headers:{cookie,'x-niceapi':'1','x-csrf-token':csrf,'content-type':'application/json',...options},body:data?JSON.stringify(data):undefined});
      const text=await resp.text();
      const out=resp.headers.get('content-type')?.includes('application/json')?JSON.parse(text):text;
      if (resp.headers.get('set-cookie')) cookie=resp.headers.get('set-cookie').split(';')[0];
      if (out.csrf || out.session?.csrf) csrf=out.csrf||out.session.csrf;
      return {status:resp.status,data:out,headers:resp.headers};
    }
    async function ok(...args) {
      const res=await visit(...args);
      assert.equal(res.status,200,JSON.stringify(res.data?.error));
      return res.data;
    }
    const setup=()=>ok('setup',{name:'owner',password:'testing-only-account',token:ctx.setup});
    return {visit,ok,setup};
  }
  const read=r=>db.get('SELECT * FROM requests WHERE id=?',typeof r==='string'?r:r.headers.get('x-request-id'));
  return {url,ctx,db,fake,channel,model,key,call,read,browser,k1,app};
}
