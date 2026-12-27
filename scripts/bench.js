// Deterministic local-only baseline. No provider credentials are read.
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,rmSync,readdirSync,statSync} from 'node:fs';
import {tmpdir,cpus} from 'node:os';
import {join,dirname,resolve,basename} from 'node:path';
import {performance} from 'node:perf_hooks';
import {fixture} from './provider.js';
import {check,integer} from '../src/lib.js';

const round=v=>Math.round(v*100)/100;
const msg={model:'gpt-4o-mini',max_tokens:128,messages:[{role:'user',content:'Briefly introduce this service.'}]};
export async function measure({url,token,n=500,concurrency=8,stream=false,warmup=50}) {
  check(new URL(url).hostname==='127.0.0.1','benchmark must use a loopback endpoint');
  const path=url+'/v1/chat/completions';
  const common={method:'POST',headers:{'content-type':'application/json','authorization':'Bearer '+token},body:JSON.stringify({...msg,stream,...(stream?{stream_options:{include_usage:true}}:{})})};
  const times=[],bytes=[];
  let errors=0;
  async function run(i,warm) {
    const start=performance.now();
    const r=await fetch(path,{...common,signal:AbortSignal.timeout(15000)});
    const text=await r.text();
    if (!r.ok||!text.includes('你好')||stream&&!text.includes('[DONE]')) {
      if(warm)throw new Error('upstream validation failed '+r.status+' '+text.slice(0,150));
      errors++;return;
    }
    if(!warm){times[i]=performance.now()-start;bytes[i]=Buffer.byteLength(text);}
  }
  async function loop(count,warm=false) {
    let next=0;
    await Promise.all(Array.from({length:concurrency},async()=>{while(next<count)await run(next++,warm);}));
  }
  await loop(warmup,true);
  const start=performance.now();
  await loop(n);
  const elapsed=performance.now()-start;
  const sorted=times.filter(Number.isFinite).sort((a,b)=>a-b);
  const p=q=>round(sorted[Math.max(0,Math.ceil(sorted.length*q)-1)]);
  return {n,concurrency,stream,errors,rps:round((n-errors)*1000/elapsed),p50:p(.5),p95:p(.95),p99:p(.99),elapsed:round(elapsed),bytes:bytes[0]};
}
export async function measureGateway(upstream,config) {
  let worker;
  const tmp=resolve(tmpdir());
  const dir=config.memory?'memory':mkdtempSync(join(tmp,'niceapi-bench-'));
  try {
    worker=fork(fileURLToPath(new URL('./bench-worker.js',import.meta.url)),[upstream,dir,String(config.history||0)],{windowsHide:true,stdio:['ignore','ignore','inherit','ipc']});
    const read=()=>new Promise((resolve,reject)=>{
      function exit(){reject(new Error('Benchmark process ended'));}worker.once('exit',exit);
      worker.once('message',m=>{worker.off('exit',exit);resolve(m);});
    });
    const {url,token,rss}=await read();
    const result=await measure({...config,url,token});
    worker.send('stats');
    const end=await read();
    return {...result,initialMiB:round(rss/1048576),finalMiB:round(end.rss/1048576),rows:end.rows};
  } finally {
    if (worker?.connected){const exit=once(worker,'exit');worker.send('close');await exit;}
    if (dir!=='memory' && dirname(resolve(dir))===tmp && basename(dir).startsWith('niceapi-bench-')) rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}

async function main() {
  const flags=new Map(process.argv.slice(2).map(x=>x.replace(/^--/,'').split('=')));
  const config={
    n:integer(Number(flags.get('n')||500),'n',1,50000),
    concurrency:integer(Number(flags.get('c')||8),'c',1,128),
    history:integer(Number(flags.get('history')||0),'history',0,1000000),
    stream:flags.has('stream'),memory:flags.has('memory')
  };
  const f=await fixture();
  try {
    const direct=await measure({...config,url:f.url,token:'local-benchmark'});
    const gateway=await measureGateway(f.url,config);
    console.log(JSON.stringify({time:new Date().toISOString(),platform:process.platform,node:process.version,cpu:cpus()[0].model,config,direct,gateway},null,2));
    if (direct.errors||gateway.errors) process.exitCode=1;
  } finally {await f.close();}
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main();
