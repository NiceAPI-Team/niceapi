import {fetchLLM} from './llm/assets.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, unlinkSync, chmodSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

if (process.platform!=='linux'||process.arch!=='x64') throw Error('Expected Linux x64 for this deployment')
const version='v0.2.0-alpha.1'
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
if (digest(src)!=='2e47a36f94bfe716f123f6cc9b024770baff923b34c64699d3f52b4f913c2f03')
 throw Error('Unexpected archive. Refusing to deploy.')
writeFileSync(name,src)
execFileSync('tar',['-xzf',name,'--strip-components=1','NiceAPI/niceapi','NiceAPI/NOTICES.txt','NiceAPI/BUILD.json'])
unlinkSync(name)
if(digest(readFileSync('niceapi'))!=='bd6ca6174d892e70627cb3ec2b499063ff12dba9849eba204a14373c112a3ff0')
 throw Error('Unexpected gateway executable')
chmodSync('niceapi',0o755)
console.log(execFileSync('./niceapi',['--version'],{encoding:'utf8'}).trim())

await fetchLLM()
