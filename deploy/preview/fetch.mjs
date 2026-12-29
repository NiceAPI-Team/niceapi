import {fetchLLM} from './llm/assets.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, unlinkSync, chmodSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

if (process.platform!=='linux'||process.arch!=='x64') throw Error('Expected Linux x64 for this deployment')
const version='v0.3.0-alpha.3'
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
if (digest(src)!=='1a89085c63eec92b901c59cb487c7dcb19b88b592c9606d6cba532f60589613e')
 throw Error('Unexpected archive. Refusing to deploy.')
writeFileSync(name,src)
execFileSync('tar',['-xzf',name,'--strip-components=1','NiceAPI/niceapi','NiceAPI/NOTICES.txt','NiceAPI/BUILD.json'])
unlinkSync(name)
if(digest(readFileSync('niceapi'))!=='3bb448d4080d085ce3d4e7edf5797f90a601d02b339bc787b0cb0c5be4e9712b')
 throw Error('Unexpected gateway executable')
const meta=JSON.parse(readFileSync('BUILD.json','utf8'))
if(meta.product!=='NiceAPI'||'v'+meta.version!==version||meta.target!=='linux-x64'||
   meta.commit!=='55655a402c7799a03a5b185153aeca624f38bb36'||meta.web!=='21de4e3356e238')
 throw Error('Unexpected release metadata')
chmodSync('niceapi',0o755)
console.log(execFileSync('./niceapi',['--version'],{encoding:'utf8'}).trim())

await fetchLLM()
