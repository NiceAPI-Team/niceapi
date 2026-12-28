import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import {id} from './model/infer.mjs'

// Limited, opt-in upgrade of a single free trial project. This is deliberately
// not a general DB restorer. Auth records and upstream secrets are never imported.
function requireState(ok) {
 if(!ok) throw Error('Invalid preview checkpoint. Refusing to overwrite state.')
}
export function decode(value) {
 if(!value)return null
 requireState(typeof value==='string' && value.length<80000 && /^[\w-]+$/.test(value))
 const s=JSON.parse(gunzipSync(Buffer.from(value,'base64url'),{maxOutputLength:750000}))
 requireState(s.v===1&&s.tz==='Asia/Shanghai'&&s.keys.length>=1&&s.keys.length<=6&&s.events.length<=150)
 requireState(s.keys.every(k=>!k.revoked&&typeof k.name==='string'&&k.models.every(m=>m===id)))
 requireState(s.events.every(e=>e.model===id&&e.status==='ok'&&e.outcome==='ok'&&
   !e.receipt?.amount&&!e.receipt?.credits?.length&&Number.isInteger(e.keySlot)&&!!s.keys[e.keySlot]&&
   Number.isSafeInteger(e.started)&&e.started>0&&e.ended>=e.started&&typeof e.id==='string'))
 requireState(s.payments[0]?.kind==='credit'&&s.payments[0].amount===5000000000&&
  s.payments[0].balance===5000000000&&s.payments.slice(1).every(p=>p.kind==='reward'))
 requireState(s.rewards.every(r=>r.kind==='daily'||r.kind==='transfer'))
 return s
}
const amount=n=>n==null?'':(n/1e9).toFixed(9).replace(/0+$/,'').replace(/\.$/,'')
const caps=x=>Object.fromEntries(Object.entries(x||{}).map(([k,v])=>[k,amount(v)]))
export function keySpec(k,models) {
 const {name,expires,period,parallel,rpm,enabled}=k
 return {project:'default',name,expires,period,parallel,rpm,enabled,
   budget:amount(k.budget),windows:caps(k.windows),modelCaps:caps(k.modelCaps),
   models:k.models.length?[...models]:[]}
}
const localDay=ts=>Math.floor((ts+28800000)/86400000)*86400000-28800000
export async function restore(dir,s,ids) {
 if(!s)return
 const {DatabaseSync}=await import('node:sqlite')
 const db=new DatabaseSync(join(dir,'niceapi.sqlite'))
 const read=(q,...v)=>db.prepare(q).get(...v)
 const write=(q,...v)=>db.prepare(q).run(...v)
 const account=read("SELECT id,name FROM users WHERE role='member' AND project='default'")
 requireState(account&&ids.length===s.keys.length)
 try {
  db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE')
  requireState(read('SELECT count(*) n FROM requests').n===0&&
   read('SELECT count(*) n FROM reward_entries').n===0&&read('SELECT count(*) n FROM movements').n===1)
  const {id:price,rate}=read('SELECT id,rate FROM prices WHERE model=? ORDER BY id DESC LIMIT 1',id)
  requireState(JSON.parse(rate).mode==='free')
  const lanes=JSON.parse(read('SELECT lanes FROM models WHERE name=?',id).lanes)
  const channel=lanes[0].channel
  for(const [i,k] of s.keys.entries()){
   requireState(write("UPDATE keys SET created=?,lastUsed=? WHERE id=? AND project='default'",k.created,k.lastUsed,ids[i]).changes===1)
  }
  for(const e of s.events) {
   const trail=e.trail.map(x=>({...x,channel}))
   write(`INSERT INTO requests(id,started,ended,key,project,model,provider,channel,endpoint,stream,upstream,returned,
     status,outcome,http,error,hold,reserved,charged,cost,price,rate,wholesale,usage,receipt,trail,
     input,output,cached,ttft,elapsed,accountDay)
    VALUES (?,?,?,?,'default',?,'openai',?,?,?,?,?,?,?,?,?,0,0,0,0,?,?,?,?,?,?,?,?,?,?,?,?)`,
    e.id,e.started,e.ended,ids[e.keySlot],id,channel,e.endpoint,Number(e.stream),id,id,e.status,e.outcome,e.http,e.error,
    price,rate,rate,JSON.stringify(e.usage),JSON.stringify(e.receipt),JSON.stringify(trail),
    e.input,e.output,e.cached,e.ttft,e.elapsed,localDay(e.started))
  }
  const pref=Object.fromEntries(Object.entries(s.pref).filter(([key,v])=>v!=null&&
    ['version','displayName','avatar','theme','motion','compact','favorites','project','start','budgetAlert',
     'expiryDays','balanceAlert','review','planDays','range','hideBalance','shortcuts','hiddenNav','defaultModel'].includes(key)))
  write('INSERT OR REPLACE INTO config(key,value) VALUES(?,?)','profile:'+account.id,JSON.stringify(pref))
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
    Date.now(),JSON.stringify({source:s.at,requests:s.events.length,rewards:s.rewards.length,keysReissued:ids.length}))
  requireState(!read('PRAGMA foreign_key_check'))
  db.exec('COMMIT')
 } catch(e) {try {db.exec('ROLLBACK')} catch {} throw e}
 finally {db.close()}
}
