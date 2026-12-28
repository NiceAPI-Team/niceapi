import assert from 'node:assert/strict'
import {id,limits} from './model/infer.mjs'
const project='default'
export function client(url) {
  let cookie='',csrf=''
  async function call(path,body,expected=200,headers={}) {
    const r=await fetch(url+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      signal:AbortSignal.timeout(50000),
      headers:{cookie,'x-niceapi':'1','x-csrf-token':csrf,'content-type':'application/json',...headers},
      body:body?JSON.stringify(body):undefined})
    if(r.headers.has('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0]
    if (r.status!==expected) {
      const x=await r.json().catch(()=>({}))
      const code=String(x.error?.code||'unexpected').replace(/[^a-z0-9_-]/gi,'').slice(0,50)
      throw Error(path.split('/')[0]+' HTTP '+r.status+' '+code)
    }
    if (r.headers.get('content-type')?.includes('text/event-stream')) return r
    const x=await r.json()
    if(x.csrf) csrf=x.csrf
    return x
  }
  return call
}

export async function provision(url,upstream,setup,secrets,cloud) {
  const admin=client(url)
  const check=await admin('session')
  assert.ok(check.setup&&!check.demo,'Expected fresh, non-demo database')
  const session=await admin('setup',{token:setup,name:'operator',password:secrets.admin})
  assert.ok(session.user.role==='admin','Setup failed')
  const lane=await admin('channels',{name:'NiceMini · 内部推理',url:upstream+'/v1',provider:'openai',
    noKey:true,parallel:3,timeout:25,limits:{rpm:45,tpm:64000}})
  await admin('models/publish',{models:[{
    name:id,kind:'chat',rate:{mode:'free'},maxOutput:limits.output,
    tuning:{allowPreference:true,explore:0},policy:'adaptive',
    lanes:[{channel:lane.id,upstream:id,cost:{mode:'free'}}]
  }]})
  await admin('projects/default',{name:'个人体验空间',version:1,prepaid:true,budget:'5',rpm:30,parallel:2,
    models:[id],protection:{batches:true}})
  await admin('commerce',{project,version:0,billing:'wallet',plans:false,requests:false})
  const {wallet}=await admin('wallet?project=default')
  await admin('adjust',{project,direction:'credit',version:wallet?.version??0,amount:'5',
    note:'体验额度 · 仅供测试，无现金价值'})
  await admin('reward-program',{version:0,daily:'0.10',cap:'3.10',referrals:false})
  await admin('users',{name:secrets.user,role:'member',project,password:secrets.member,enabled:true})
  await admin('keys',{name:'模型体验',project,models:[id],rpm:20,parallel:2})
  await admin('homepage',{version:0,published:true,models:[id],name:'NiceAPI',intro:'让每一次调用，都更好',
    notice:cloud?'云端测试 · NiceMini 擅长中文使用问答和简单算术。调用免费，休眠后体验记录可能重置。':'NiceMini · 中文使用问答与简单算术，免费体验。'})
  await admin('logout',{})
}

export async function verify(url, secrets) {
  const member=client(url)
  const login=await member('login',{name:secrets.user,password:secrets.member})
  assert.ok(login.user.role==='member' && !login.demo)
  const state=await member('state')
  assert.ok(!state.channels&&!state.users&&state.projects.length===1)
  assert.ok(state.models.some(m=>m.name===id)&&state.keys[0]?.id)
  await member('users',undefined,403)
  const key=state.keys[0].id
  const q=(content,stream=false)=>({project,key,request:{model:id,max_tokens:128,stream,
    ...(stream?{stream_options:{include_usage:true}}:{}),messages:[{role:'user',content}]}})
  const estimate=await member('play/estimate',q('你好'))
  assert.ok(estimate.route_available&&estimate.budget_ok&&estimate.price_ok)
  const ans=await member('play',q('你好'))
  assert.ok(ans.choices?.[0]?.message?.content?.includes('NiceMini')&&ans.usage?.total_tokens>0)
  const response=await member('play',q('18乘以7等于多少',true))
  const sse=await response.text()
  const frames=sse.split('\n').filter(l=>l.startsWith('data:')&&!l.includes('[DONE]')).map(l=>JSON.parse(l.slice(5)))
  const text=frames.map(f=>f.choices?.[0]?.delta?.content||'').join('')
  assert.ok(sse.includes('[DONE]')&&text.includes('126')&&frames.some(f=>f.usage?.total_tokens>0))
  const after=await member('state')
  assert.ok(after.desk.today.requests>=2 && after.desk.today.charged===0&&after.desk.today.tokens>0)
  assert.ok(after.projects[0].wallet?.available===5e9)
  await member('logout',{})
  console.log('PASS Rust UI session, member access, admin denial, quote, inference, SSE, usage and wallet')
}
