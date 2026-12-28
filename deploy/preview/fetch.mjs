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
if (digest(src)!=='e58b3b221b9154cfa70272d672072bb0c54c61179f76791050d1238d949607b1')
 throw Error('Unexpected archive. Refusing to deploy.')
writeFileSync(name,src)
execFileSync('tar',['-xzf',name,'--strip-components=1','NiceAPI/niceapi','NiceAPI/NOTICES.txt','NiceAPI/BUILD.json'])
unlinkSync(name)
if(digest(readFileSync('niceapi'))!=='e4dc81a15584e247e84514c338c17afeafeb27303a1c012050a157ffebad16c5')
 throw Error('Unexpected gateway executable')
const meta=JSON.parse(readFileSync('BUILD.json','utf8'))
if(meta.product!=='NiceAPI'||'v'+meta.version!==version||meta.target!=='linux-x64'||
   meta.commit!=='d25abdae0be1c05e8591c6df97774779f68df042'||meta.web!=='422dc59bf68099')
 throw Error('Unexpected release metadata')
chmodSync('niceapi',0o755)
console.log(execFileSync('./niceapi',['--version'],{encoding:'utf8'}).trim())

await fetchLLM()
