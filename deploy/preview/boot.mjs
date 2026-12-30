import {decode,restore} from './restore.mjs'
import {unseal} from './snapshot.mjs'
import {startGeneral,stopGeneral} from './llm/engine.mjs'
import {execFileSync} from 'node:child_process'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join, basename, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { startModel } from './model/server.mjs'
import { provision, verify } from './provision.mjs'

const random=()=>randomBytes(24).toString('base64url')
const mode=process.argv[2]||'cloud'
if (!['check','check-site','cloud','init','local'].includes(mode)) throw Error('Unsupported startup mode')
const check=mode==='check'||mode==='check-site', cloud=mode==='cloud'
const dir=check ? mkdtempSync(join(tmpdir(),'niceapi-verify-')) : resolve(process.env.NICEAPI_DATA||'.niceapi')
const exe=resolve(process.env.NICEAPI_BIN||(process.platform==='win32'?'niceapi.exe':'./niceapi'))
const port=cloud ? Number(process.env.PORT||10000) : 4198
const host=cloud ? process.env.RENDER_EXTERNAL_HOSTNAME||'' : ''
if (cloud&&!/^[a-z0-9][a-z0-9-]*\.onrender\.com$/.test(host)) throw Error('Expected HTTPS service hostname')
if (!existsSync(exe)) throw Error('Missing NiceAPI executable')
const secret={
  admin:check ? random() : process.env.PREVIEW_ADMIN_PASSWORD,
  member:check ? random() : process.env.PREVIEW_MEMBER_PASSWORD,
  user:check ? 'preview_user' : process.env.PREVIEW_MEMBER_NAME || 'visitor'
}
const checkpoint=decode(unseal(process.env.PREVIEW_IMPORT_V1,process.env.PREVIEW_ADMIN_PASSWORD))
for(const k of ['PREVIEW_ADMIN_PASSWORD','PREVIEW_MEMBER_PASSWORD','PREVIEW_MEMBER_NAME']) delete process.env[k]
const llm=cloud||(mode==='check'&&existsSync('engine/llama-server'))
delete process.env.PREVIEW_IMPORT_V1
const mark=join(dir,'.configured-v1'),db=join(dir,'niceapi.sqlite')
if (existsSync(mark)!==existsSync(db)) throw Error('Incomplete setup. Restore the original data before starting.')
if (mode==='local'&&!existsSync(mark)) throw Error('Run init first')
if (!existsSync(mark)&&(!secret.admin||!secret.member||secret.admin.length<20||secret.member.length<16||secret.member===secret.admin))
  throw Error('Set unique random admin and member credentials before initialization')
mkdirSync(dir,{recursive:true,mode:0o700})
const model=await startModel(check?0:11471)
const cleanEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^NICEAPI_|^PREVIEW_/i.test(name)))
let running,stopping=false
function spawnGateway(external, token) {
 const env={...cleanEnv,NICEAPI_DATA:dir,NICEAPI_ALLOW_ORIGINS:model.origin,
  NICEAPI_SETUP_TOKEN:token, NICEAPI_MAX_BODY_MB:'1',
  NICEAPI_HOST:external&&cloud?'0.0.0.0':'127.0.0.1',
  NICEAPI_PORT:external?String(port):'0',
  ...(external&&cloud?{NICEAPI_ORIGIN:'https://'+host}:{})}
 const child=spawn(exe,[],{env,windowsHide:true,stdio:['ignore','pipe','pipe']})
 running=child
 // Never forward the first-run token or services' response bodies to host logs.
 child.stderr.resume()
 const ended=once(child,'exit')
 const started=new Promise((ok,fail)=>{
  const timer=setTimeout(()=>fail(Error('Gateway startup timeout')),30000)
  timer.unref()
  child.once('error',()=>{clearTimeout(timer);fail(Error('Gateway failed to spawn'))})
  child.once('exit',()=>{clearTimeout(timer);fail(Error('Gateway exited at startup'))})
  createInterface({input:child.stdout}).on('line',line=>{
   const match=line.match(/Rust .*http:\/\/(?:127\.0\.0\.1|0\.0\.0\.0):(\d+)/)
   if (!match) return
   clearTimeout(timer)
   ok('http://127.0.0.1:'+match[1])
  })
 })
 return {started,ended,close:async()=>{
   if (child.exitCode===null&&child.signalCode===null) child.kill('SIGTERM')
   await ended
   if(running===child)running=undefined
 }}
}
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>{
 stopping=true
 if (running) running.kill('SIGTERM')
})
async function main(){
 if(llm) await startGeneral()
 if (!existsSync(mark)) {
   const token=random()
   let ids
   const setup=spawnGateway(false,token)
   try {
     const url=await setup.started
     ids=await provision(url,model.origin,token,secret,cloud,llm||check,checkpoint)
   } finally { await setup.close() }
   if (stopping) return
   await restore(dir,checkpoint,ids)
   const verifyStore=()=>execFileSync(exe,['--check'],{
     env:{...cleanEnv,NICEAPI_DATA:dir},stdio:'pipe',timeout:30000,windowsHide:true
   })
   verifyStore()
   if(check){
     const isolated=spawnGateway(false,random())
     try {await verify(await isolated.started,secret,checkpoint,llm,mode==='check-site')} finally {await isolated.close()}
     verifyStore()
   }
   writeFileSync(mark,'1\n',{flag:'wx',mode:0o600})
   console.log('Provisioned NiceAPI and private inference.')
 }
 secret.admin=secret.member=undefined
 if (check||mode==='init'||stopping) return
 const service=spawnGateway(true,random())
 const local=await service.started
 const health=await fetch(local+'/healthz',{signal:AbortSignal.timeout(6000)}).then(r=>r.json())
 if (health.engine!=='rust'||!health.ok) throw Error('Gateway health check failed')
 console.log('NiceAPI '+health.version+' ready. Private model endpoints ready.')
 await service.ended
 if (!stopping) throw Error('Gateway exited unexpectedly')
}
try { await main() } catch (error) {
 if (!stopping) {
   console.error('Startup failed:',error.code==='ERR_ASSERTION'?'provisioning check':String(error.message).slice(0,160))
   process.exitCode=1
 }
} finally {
 if (running && running.exitCode===null&&running.signalCode===null) running.kill('SIGTERM')
 stopGeneral()
 model.stop()
 if(check&&dirname(realpathSync(dir))===realpathSync(tmpdir())&&/^niceapi-verify-[A-Za-z0-9_-]{6}$/.test(basename(dir))){
   rmSync(dir,{recursive:true,force:true,maxRetries:4})
 }
}
