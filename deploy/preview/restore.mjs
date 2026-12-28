import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {id} from './model/infer.mjs'
import {general} from './llm/engine.mjs'

// Limited to the two free, local preview routes. No passwords, API secrets,
// sessions, paid events or provider credentials are accepted from a checkpoint.
function requireState(ok) {
 if(!ok) throw Error('Invalid preview checkpoint. Refusing to overwrite state.')
}
const supported = name => name === id || name === general
const stamp = n => Number.isSafeInteger(n) && n>0
const validProfileFields = new Set(['version','displayName','avatar','theme','motion','compact','favorites','project','start',
 'budgetAlert','expiryDays','balanceAlert','review','planDays','range','hideBalance','shortcuts','hiddenNav','defaultModel'])
function validateTrial(s) {
 requireState(s.project?.id==='default' && s.project.enabled && s.project.budget===5e9 &&
  s.project.rules.prepaid && s.project.rules.billing==='wallet' && !s.project.rules.expires &&
  s.project.rules.models.length===2 && s.project.rules.models.every(supported))
 requireState(s.models?.length===2 && s.models.every(m=>m.enabled && supported(m.name)) &&
  s.channels?.length===2 && s.channels.every(c=>c.enabled) && s.policy.billing==='wallet' &&
  s.ledger.held===0 && s.ledger.balance===s.payments.at(-1)?.balance &&
  s.keys.every(k=> k.project==='default' && stamp(k.created) && Number.isInteger(k.version) &&
   k.version>0 && typeof k.enabled==='boolean' && (k.revoked===null || (stamp(k.revoked)&&!k.enabled)) &&
   !('token' in k || 'hash' in k || 'prefix' in k) && k.models.every(supported)))
}
export function decode(value) {
 if(!value)return null
 requireState(typeof value==='string' && value.length<80000 && /^[\w-]+$/.test(value))
 const s=JSON.parse(gunzipSync(Buffer.from(value,'base64url'),{maxOutputLength:750000}))
 requireState([1,2].includes(s.v)&&s.tz==='Asia/Shanghai'&&s.keys.length>=1&&s.keys.length<=24&&s.events.length<=200)
 if(s.v===2)validateTrial(s)
 requireState(s.keys.every(k=>typeof k.name==='string' && (s.v===2||(!k.revoked&&k.models.every(m=>m===id)))))
 requireState(s.events.every(e=>(s.v===1?e.model===id:supported(e.model)) &&
   ((e.status==='ok' && e.outcome==='ok' && (s.v===1 || (e.hasChannel && e.provider==='openai' && e.upstream===e.model))) ||
    (s.v===2 && ['failed','cancelled','partial'].includes(e.status))) &&
   !e.charged && !e.hold && !e.reserved && !e.cost && !e.receipt?.amount && !e.receipt?.credits?.length &&
   Number.isInteger(e.keySlot)&&!!s.keys[e.keySlot] && Array.isArray(e.trail) &&
   stamp(e.started)&&stamp(e.ended)&&e.ended>=e.started&&typeof e.id==='string'))
 requireState(s.payments[0]?.kind==='credit'&&s.payments[0].amount===5000000000&&
  s.payments[0].balance===5000000000&&s.payments.slice(1).every(p=>p.kind==='reward'))
 requireState(s.rewards.every(r=>r.kind==='daily'||r.kind==='transfer'))
 return s
}
const amount=n=>n==null?'':(n/1e9).toFixed(9).replace(/0+$/,'').replace(/\.$/,'')
const caps=x=>Object.fromEntries(Object.entries(x||{}).map(([k,v])=>[k,amount(v)]))
export function keySpec(k,models,version) {
 const {name,expires,period,parallel,rpm,enabled}=k
 return {project:'default',name,expires:expires && expires<=Date.now()?null:expires,period,parallel,rpm,enabled:!k.revoked && enabled,
   budget:amount(k.budget),windows:caps(k.windows),modelCaps:caps(k.modelCaps),
   models:version===1&&k.models.length?[...models]:k.models}
}
const localDay=ts=>Math.floor((ts+28800000)/86400000)*86400000-28800000
const data=value=>value==null?null:JSON.stringify(value)
function restoreUsage(s,ids,read,write) {
 const routes=new Map()
 for(const [i,k] of s.keys.entries()){
   // Newly provisioned secrets are local to this database. Leave revoked keys
   // disabled and retain timestamps, project restrictions and usage links.
   requireState(write("UPDATE keys SET created=?,lastUsed=?,revoked=?,expires=?,version=? WHERE id=? AND project='default' AND enabled=?",
     k.created,k.lastUsed??null,k.revoked??null,k.expires??null,k.version??1,ids[i],Number(k.enabled)).changes===1)
 }
 for(const e of s.events) {
   if(!routes.has(e.model)){
    const price=read('SELECT id,rate FROM prices WHERE model=? ORDER BY id DESC LIMIT 1',e.model)
    const lanes=JSON.parse(read('SELECT lanes FROM models WHERE name=?',e.model).lanes)
    requireState(JSON.parse(price.rate).mode==='free'&&lanes.length===1&&lanes[0].upstream===e.model)
    routes.set(e.model,{price:price.id,rate:price.rate,channel:lanes[0].channel})
   }
   const {price,rate,channel}=routes.get(e.model)
   const legacy=s.v===1, selected=legacy||e.hasChannel
   const trail=e.trail.map(x=>({...x,channel}))
   write(`INSERT INTO requests(id,started,ended,key,project,model,provider,channel,endpoint,stream,upstream,returned,
     status,outcome,http,error,hold,reserved,charged,cost,price,rate,wholesale,usage,receipt,trail,
     input,output,cached,ttft,elapsed,accountDay)
    VALUES (?,?,?,?,'default',?,?,?,?,?,?,?,?,?,?,?,0,0,0,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    e.id,e.started,e.ended,ids[e.keySlot],e.model,legacy?'openai':e.provider??null,selected?channel:null,
    e.endpoint,Number(e.stream),legacy?id:e.upstream??null,legacy?id:e.returned??null,
    e.status,e.outcome,e.http??null,e.error??null,legacy?0:e.cost??null,price,rate,selected?rate:null,
    data(e.usage),data(e.receipt),data(trail),e.input,e.output,e.cached,e.ttft??null,e.elapsed??null,localDay(e.started))
 }
}
export async function restore(dir,s,ids) {
 if(!s)return
 const {DatabaseSync}=await import('node:sqlite')
 const db=new DatabaseSync(join(dir,'niceapi.sqlite'))
 const read=(q,...v)=>db.prepare(q).get(...v)
 const write=(q,...v)=>db.prepare(q).run(...v)
 try {
  db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE')
  const account=read("SELECT id,name FROM users WHERE role='member' AND project='default'")
  requireState(account&&ids.length===s.keys.length&&new Set(ids).size===ids.length)
  requireState(read('SELECT count(*) n FROM requests').n===0&&
   read('SELECT count(*) n FROM reward_entries').n===0&&read('SELECT count(*) n FROM movements').n===1)
  restoreUsage(s,ids,read,write)
  function profile(user,p) {
   const pref=Object.fromEntries(Object.entries(p).filter(([key,v])=>v!=null&&validProfileFields.has(key)))
   write('INSERT OR REPLACE INTO config(key,value) VALUES(?,?)','profile:'+user.id,data(pref))
  }
  profile(account,s.pref)
  if(s.v===2)profile(read("SELECT id FROM users WHERE role='admin'"),s.adminPref)
  let balance=0,earned=0,posted=1,wallet=s.payments[0].balance
  write("UPDATE movements SET at=? WHERE kind='credit' AND project='default'",s.payments[0].at)
  for(const [index,r] of s.rewards.entries()){
   const daily=r.kind==='daily'
   balance+=r.amount
   if(daily)earned+=r.amount
   requireState(r.balance===balance&&balance>=0&&(daily?r.amount===100000000:r.amount<0))
   const ref=daily?r.day:'reward_migrated_'+index
   write('INSERT INTO reward_entries(user,at,day,kind,amount,balance,ref,project) VALUES (?,?,?,?,?,?,?,?)',
     account.id,r.at,r.day,r.kind,r.amount,r.balance,ref,daily?null:'default')
   if(!daily){
    const payment=s.payments[posted++]
    wallet-=r.amount
    requireState(payment?.amount===-r.amount&&payment.balance===wallet)
    write("INSERT INTO movements(project,at,actor,kind,amount,balance,ref,note) VALUES ('default',?,?,'reward',?,?,?,'奖励划入')",
      payment.at,account.name,payment.amount,payment.balance,ref)
   }
  }
  requireState(posted===s.payments.length)
  write("UPDATE wallets SET balance=?,version=version+? WHERE project='default'",wallet,posted-1)
  write("INSERT OR REPLACE INTO reward_accounts(user,balance,earned,version) VALUES(?,?,?,?)",account.id,balance,earned,s.rewards.length)
  write("INSERT INTO audit(at,actor,action,subject,detail) VALUES(?,'operator','preview.restore','default',?)",
    Date.now(),JSON.stringify({source:s.at,requests:s.events.length,rewards:s.rewards.length,activeKeys:s.keys.filter(k=>k.enabled&&!k.revoked).length}))
  requireState(!read('PRAGMA foreign_key_check'))
  db.exec('COMMIT')
 } catch(e) {try {db.exec('ROLLBACK')} catch {} throw e}
 finally {db.close()}
}
