import {fetchLLM} from './llm/assets.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, unlinkSync, chmodSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

if (process.platform!=='linux'||process.arch!=='x64') throw Error('Expected Linux x64 for this deployment')
const version='v0.2.0-alpha.2'
const name='NiceAPI-'+version+'-linux-x64.tar.gz'
const url='https://github.com/NiceAPI-Team/niceapi/releases/download/'+version+'/'+name
const digest=b=>createHash('sha256').update(b).digest('hex')
async function fetchPackage() {
 for (let i=0;i<3;i++){
  try {
   const res=await fetch(url,{signal:AbortSignal.timeout(60000)})
   if (!res.ok) throw Error('HTTP '+res.status)
   return new Uint8Array(await res.arrayBuffer())
  } catch {
   if(i===2) throw Error('Could not download signed-off NiceAPI release')
   await delay(1500*(i+1))
  }
 }
}
const src=await fetchPackage()
if (digest(src)!=='05b7a2c9fae27437a67feb8670dec50aa4883ce520595115b54e6ebe918a0b88')
 throw Error('Unexpected archive. Refusing to deploy.')
writeFileSync(name,src)
execFileSync('tar',['-xzf',name,'--strip-components=1','NiceAPI/niceapi','NiceAPI/NOTICES.txt','NiceAPI/BUILD.json'])
unlinkSync(name)
if(digest(readFileSync('niceapi'))!=='f456c7b6553fca8986a1c5ca8a2807338f72ab9b97f212cf66df1d5cb0177074')
 throw Error('Unexpected gateway executable')
const meta=JSON.parse(readFileSync('BUILD.json','utf8'))
if(meta.product!=='NiceAPI'||'v'+meta.version!==version||meta.target!=='linux-x64'||
   meta.commit!=='277e977067978afeedd1139e2349de2b29157527'||meta.web!=='3a9279078f821b')
 throw Error('Unexpected release metadata')
chmodSync('niceapi',0o755)
console.log(execFileSync('./niceapi',['--version'],{encoding:'utf8'}).trim())

await fetchLLM()
