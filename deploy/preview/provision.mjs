import {general,limit} from './llm/engine.mjs'
import {keySpec} from './restore.mjs'
import assert from 'node:assert/strict'
import {id,limits} from './model/infer.mjs'
const project='default'
export function client(url) {
  let cookie='',csrf=''
  async function call(path,body,expected=200,headers={}) {
    const r=await fetch(url+'/api/'+path,{method:body?'POST':'GET',redirect:'error',
      signal:AbortSignal.timeout(180000),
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

export async function provision(url,upstream,setup,secrets,cloud,includeGeneral,checkpoint) {
  const admin=client(url)
  const check=await admin('session')
  assert.ok(check.setup&&!check.demo,'Expected fresh, non-demo database')
  const session=await admin('setup',{token:setup,name:'operator',password:secrets.admin})
  assert.ok(session.user.role==='admin','Setup failed')
  const lane=await admin('channels',{name:'NiceMini · 内部推理',url:upstream+'/v1',provider:'openai',
    noKey:true,parallel:3,timeout:25,limits:{rpm:45,tpm:64000}})
  await admin('models/publish',{models:[{
    name:id,kind:'chat',rate:{mode:'free'},maxOutput:limits.output,
    tuning:{allowPreference:true,learnOutput:true,explore:0},policy:'adaptive',
    lanes:[{channel:lane.id,upstream:id,dialect:'chat',cost:{mode:'free'},constraints:{messagesViaChat:true,output:limits.output,exclude:['vision','audio','tools','structured']}}]
  }]})
  await admin('models/card',{name:id,version:0,logo:'mark',vendor:'NiceAPI',description:'NiceAPI 中文使用问答与简单算术。适合熟悉接入流程，每轮最多输入 4096 个字符。',tags:['使用问答','简单算术','纯文本']})
  const models=[id]
  if(includeGeneral) {
    const llm=await admin('channels',{name:'Liquid AI · 内部推理',url:upstream+'/general/v1',provider:'openai',
      noKey:true,parallel:2,timeout:220,limits:{rpm:15,tpm:24000}})
    await admin('models/publish',{models:[{
      name:general,kind:'chat',rate:{mode:'free'},maxOutput:limit,attempts:1,policy:'adaptive',
      tuning:{allowPreference:true,learnOutput:true,context:2048,firstContentMs:120000,explore:0},
      lanes:[{channel:llm.id,upstream:general,dialect:'chat',cost:{mode:'free'},
        constraints:{messagesViaChat:true,context:2048,output:limit,exclude:['vision','audio','tools','structured']}}]
    }]})
    await admin('models/card',{name:general,version:0,vendor:'Liquid AI',description:'轻量通用对话，适合短问答、改写和提炼。上下文 2048 tokens，单次最多生成 256 tokens。',tags:['短对话','改写','纯文本'],featured:true})
    models.unshift(general)
  }
  await admin('projects/default',{name:'个人体验空间',version:1,prepaid:true,budget:'5',rpm:30,parallel:2,
    models,protection:{batches:true,documents:true}})
  // Registration stays closed. The template is for reviewing the migration workflow.
  await admin('identity/policies/save',{name:'体验成员',models,budget:'5',rpm:20,parallel:2})
  await admin('commerce',{project,version:0,billing:'wallet',plans:false,requests:false})
  const {wallet}=await admin('wallet?project=default')
  await admin('adjust',{project,direction:'credit',version:wallet?.version??0,amount:'5',
    note:'体验额度 · 仅供测试，无现金价值'})
  await admin('reward-program',{version:0,daily:'0.10',cap:'3.10',referrals:false})
  await admin('users',{name:secrets.user,role:'member',project,password:secrets.member,enabled:true})
  const ids=[]
  const specs=checkpoint?checkpoint.keys.map(k=>keySpec(k,models,checkpoint.v)):[{name:'模型体验',project,models,rpm:20,parallel:2}]
  for(const spec of specs) ids.push((await admin('keys',spec)).id)
  await admin('homepage',{version:0,published:true,models,name:'NiceAPI',intro:'让每一次调用，都更好',
    description:'在一个工作台接入模型、对比表现、核对用量。让个人开发和团队协作更简单。',
    links:{help:'https://github.com/NiceAPI-Team/niceapi/blob/v0.4.0-alpha.1/docs/api.md',support:'https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.4.0-alpha.1'},
    notices:[
      {scope:'all',title:includeGeneral?'两款文本模型与文档检索':'NiceAPI 体验站',action:'help',
       text:(includeGeneral?'在模型广场复制接入信息。按 Ctrl+K 或 ⌘K 找到文档检索，使用当前密钥试读公开的 TXT 或 Markdown。':'使用 NiceMini 试试中文问答和简单算术。')+' 测试站休眠后可能回到升级快照，原访问密钥可能失效。请勿输入敏感内容。'},
      {scope:'admin',title:'新功能 · 计费与团队管理',action:'support',
       text:'管理后台可试用条件计费、角色与权限、成员迁入和规则包库。两款模型均为免费单线路，建议只做预览，不要导入真实成员或生产数据。'}
    ]})
  await admin('logout',{})
  return ids
}

export async function verify(url,secrets,checkpoint,testLLM,siteOnly=false) {
  const member=client(url)
  const login=await member('login',{name:secrets.user,password:secrets.member})
  assert.ok(login.user.role==='member' && !login.demo)
  const state=await member('state')
  assert.ok(!state.channels&&!state.users&&state.projects.length===1)
  assert.ok(state.models.some(m=>m.name===id)&&state.keys[0]?.id)
  assert.ok(state.models.every(m=>m.card?.description&&m.rate.mode==='free'&&['chat','messages','responses'].every(k=>m.endpoints.includes(k))))
  assert.ok(state.bulletins.items.some(n=>n.text.includes('快照')))
  assert.ok(state.reminders)
  await member('users',undefined,403)
  if(checkpoint) {
    assert.ok(state.desk.today.requests<=checkpoint.events.length)
    assert.ok(state.profile.version===checkpoint.pref.version)
    assert.ok(state.rewards.history.length===checkpoint.rewards.length)
    assert.ok((await member('logs?limit=200&range=all')).rows.length===checkpoint.events.length)
    assert.ok(state.projects[0].wallet.available===checkpoint.payments.at(-1).balance)
    if(checkpoint.v===2){
      const admin=client(url)
      const who=await admin('login',{name:'operator',password:secrets.admin})
      assert.equal(who.user.role,'admin')
      const all=await admin('state')
      assert.equal(all.profile.version,checkpoint.adminPref.version)
      assert.equal(all.models.length,2)
      const protection=all.projects.find(x=>x.id===project).rules.protection
      assert.ok(protection.documents && protection.batches)
      assert.ok(all.models.every(m=>m.rate.mode==='free'))
      assert.equal(all.keys.length,checkpoint.keys.length)
      for(const k of checkpoint.keys){
        const key=all.keys.find(x=>x.created===k.created && x.name===k.name)
        assert.ok(key && key.enabled===k.enabled && key.revoked===k.revoked && key.lastUsed===k.lastUsed)
        for(const f of ['period','expires','budget','rpm','parallel','models','modelCaps','windows'])assert.deepEqual(key[f],k[f])
      }
      const rows=(await admin('logs?range=all&limit=200')).rows
      for(const e of checkpoint.events){
        const r=rows.find(x=>x.id===e.id)
        assert.ok(r && r.model===e.model && r.status===e.status && r.charged===0 && r.started===e.started)
      }
      await admin('logout',{})
    }
    console.log('PASS restored account preferences, key restrictions and revocations, wallet, usage and rewards')
  }
  assert.ok(!state.projects[0].rules.protection)
  if (siteOnly) {
    await member('logout',{})
    console.log('PASS gateway, member, scope, ledger and model catalog; no inference sent')
    return
  }
  const key=state.keys.find(k=>k.enabled&&(!k.expires||k.expires>Date.now())&&k.name==='模型体验')?.id||state.keys.find(k=>k.enabled)?.id
  if(testLLM) {
    const promptBody={model:general,messages:[{role:'user',content:'请用一句中文描述春天的花园。'}],temperature:0.1,max_tokens:56}
    const result=await member('play',{key,project,request:promptBody})
    assert.ok(result.choices?.[0]?.message?.content?.trim()&&result.usage?.completion_tokens>0)
    console.log('PASS general model generation',result.usage.completion_tokens,'tokens')
    const stream=await member('play',{key,project,request:{...promptBody,stream:true,stream_options:{include_usage:true},
      max_tokens:28,messages:[{role:'user',content:'把 apple 翻译成中文。'}]}})
    const output=await stream.text()
    assert.ok(output.includes('[DONE]')&&output.includes('completion_tokens')&&output.includes('content'))
    console.log('PASS general model streaming and usage')
  }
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
  assert.ok(after.projects[0].wallet?.available===(checkpoint?.payments.at(-1).balance??5e9))
  await member('logout',{})
  console.log('PASS Rust UI session, member access, admin denial, quote, inference, SSE, usage and wallet')
}
