import {createHash} from 'node:crypto'
import {createWriteStream, mkdirSync, chmodSync, renameSync, unlinkSync} from 'node:fs'
import {pipeline} from 'node:stream/promises'
import {execFileSync} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'

const engine='llama-b13758-bin-ubuntu-x64.tar.gz'
const weights='LFM2.5-350M-Q4_K_M.gguf'
const revision='657e078c94084481950a2d555a941481f715536b'
const artifacts=[
 {name:engine,path:'engine/cpu.tar.gz',size:24869102,
  url:'https://github.com/ggml-org/llama.cpp/releases/download/b13758/'+engine,
  hash:'56acd04ffc0ed905ea639169f116025f00704fed52ec8e4b8aafea79075608db'},
 {name:weights,path:'engine/model.gguf',size:229312224,
  url:'https://huggingface.co/LiquidAI/LFM2.5-350M-GGUF/resolve/'+revision+'/'+weights,
  hash:'7e6f72643caafc9a68256686638c4d7916f2cec76d1df478d4c3ddcd95a6aed4'}
]
async function download(item) {
 const target=item.path+'.part'
 for(let attempt=0;attempt<3;attempt++) {
  try {
   const extra=attempt>0&&item.name===weights?'?download=true':''
   const res=await fetch(item.url+extra,{headers:{'user-agent':'NiceAPI-preview-build/1.0'},signal:AbortSignal.timeout(300000)})
   if(!res.ok||!res.url.startsWith('https://')) throw Error('HTTP '+res.status)
   const h=createHash('sha256')
   let size=0
   await pipeline(res.body,async function*(chunks) {
    for await (const chunk of chunks) {
     size+=chunk.length
     if(size>item.size) throw Error('File too large')
     h.update(chunk)
     yield chunk
    }
   },createWriteStream(target))
   if(size!==item.size||h.digest('hex')!==item.hash) throw Error('Unexpected file digest or length')
   renameSync(target,item.path)
   console.log('Verified',item.name, size,'bytes')
   return
  } catch(e) {
   const message=/^(HTTP \d+|Unexpected file digest or length|File too large)$/.test(e.message)?e.message:'transfer error'
   console.warn('Fetch',item.name,attempt+1,message)
   if (attempt===2) throw Error('Unable to verify '+item.name)
   await sleep(1500*(attempt+1))
  }
 }
}
export async function fetchLLM() {
 mkdirSync('engine',{recursive:true})
 await Promise.all(artifacts.map(download))
 const files=execFileSync('tar',['-tzf',artifacts[0].path],{encoding:'utf8'}).split('\n')
   .filter(path=>/^llama-b13758\/(?:llama-server|lib[\w.+-]+\.so[\d.]*|LICENSE[\w.-]*)$/.test(path))
 if(!files.includes('llama-b13758/llama-server')) throw Error('Expected CPU server binary')
 execFileSync('tar',['-xzf',artifacts[0].path,'-C','engine','--strip-components=1',...files])
 unlinkSync(artifacts[0].path)
 chmodSync('engine/llama-server',0o755)
 execFileSync('./engine/llama-server',['--version'],{
   env:{PATH:process.env.PATH,LD_LIBRARY_PATH:process.cwd()+'/engine'},timeout:15000,stdio:'inherit'
 })
}
