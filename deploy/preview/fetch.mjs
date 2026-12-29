import {fetchLLM} from './llm/assets.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, unlinkSync, chmodSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

if (process.platform!=='linux'||process.arch!=='x64') throw Error('Expected Linux x64 for this deployment')
const version='v0.3.0-alpha.2'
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
if (digest(src)!=='ec396e7a86ad5e64d746ca5af549d739c08891dba0b733873d1637a75dda9c1b')
 throw Error('Unexpected archive. Refusing to deploy.')
writeFileSync(name,src)
execFileSync('tar',['-xzf',name,'--strip-components=1','NiceAPI/niceapi','NiceAPI/NOTICES.txt','NiceAPI/BUILD.json'])
unlinkSync(name)
if(digest(readFileSync('niceapi'))!=='b7d31053437b796dbd1301ec86b1c0495d6287da791817e3f0deefac8f5e16fb')
 throw Error('Unexpected gateway executable')
const meta=JSON.parse(readFileSync('BUILD.json','utf8'))
if(meta.product!=='NiceAPI'||'v'+meta.version!==version||meta.target!=='linux-x64'||
   meta.commit!=='366800f170e33fc66c69ce83f2c82d9251bdf882'||meta.web!=='18c6c122e38441')
 throw Error('Unexpected release metadata')
chmodSync('niceapi',0o755)
console.log(execFileSync('./niceapi',['--version'],{encoding:'utf8'}).trim())

await fetchLLM()
