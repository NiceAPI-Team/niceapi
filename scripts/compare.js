// Optional local cross-check against the official Windows rc.53 release.
// Does not download, install, modify or access an existing New API instance.
import {createHash,randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {createReadStream,mkdtempSync,rmSync} from 'node:fs';
import {resolve,join,basename,dirname} from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {cpus,tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {check,integer,rand} from '../src/lib.js';
import {measure,measureGateway} from './bench.js';
import {fixture} from './provider.js';
import {convert} from './migrate.js';

const digest='94da99863312d49a828355bb1ce5406e95f30cf1040210efb974d77346abd9a0';
function rss(proc) {
  check(Number.isInteger(proc.pid),'Invalid process ID');
  const n=execFileSync('powershell.exe',['-NoLogo','-NonInteractive','-Command','(Get-Process -Id '+proc.pid+').WorkingSet64'],{windowsHide:true,encoding:'utf8'});
  return Math.round(Number(n.trim())/1048576*100)/100;
}
async function checkBinary(file) {
  const hash=createHash('sha256');
  for await (const block of createReadStream(file))hash.update(block);
  check(hash.digest('hex')===digest,'Use the unmodified Windows v1.0.0-rc.53 release');
}
async function port() {
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const n=server.address().port;
  const done=once(server,'close');
  server.close();await done;return n;
}
function start(file,cwd,bind) {
  const env=Object.fromEntries(['PATH','Path','SystemRoot','WINDIR','COMSPEC','PATHEXT','SYSTEMDRIVE','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  Object.assign(env,{TEMP:cwd,TMP:cwd,USERPROFILE:cwd,APPDATA:cwd,LOCALAPPDATA:cwd,
    HOST:'127.0.0.1',PORT:String(bind),GIN_MODE:'release',SQLITE_PATH:join(cwd,'reference.db'),
    SESSION_SECRET:rand(32),CRYPTO_SECRET:rand(32),SYNC_FREQUENCY:'60'});
  return spawn(file,[],{cwd,env,windowsHide:true,stdio:'ignore'});
}
async function setup(base,f,proc) {
  let cookie='',access='',uid='';
  async function api(path,data) {
    const headers={'content-type':'application/json',origin:base};
    if (cookie) headers.cookie=cookie;
    if (access) headers.authorization='Bearer '+access;
    if (uid) headers['New-Api-User']=String(uid);
    const r=await fetch(base+'/api/'+path,{method:data?'POST':'GET',headers,
      body:data?JSON.stringify(data):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
    const authCookies=r.headers.getSetCookie();
    if(authCookies.length)cookie=authCookies.map(v=>v.split(';')[0]).join('; ');
    const result=await r.json();
    if(!r.ok || !result.success) throw new Error('reference '+path+' '+r.status+' '+String(result.message||'request failed').slice(0,140));
    return result.data;
  }
  let ready;
  for(let i=0;i<150;i++) {
    if(proc.exitCode!=null)throw new Error('Reference process ended before setup, code '+proc.exitCode);
    try {ready=await api('setup');break;} catch {}
    await delay(150);
  }
  check(ready && !ready.status && !ready.root_init,'Only an empty, fresh reference install may be benchmarked');
  const password=rand(18)+'Aa7!',username='bench'+randomBytes(3).toString('hex');
  await api('setup',{username,password,confirmPassword:password,SelfUseModeEnabled:true,DemoSiteEnabled:false});
  const user=await api('user/login',{username,password});
  uid=user.id||user.user?.id;access=user.access_token||'';
  await api('channel/',{mode:'single',channel:{type:1,name:'Local fixture',base_url:f.url,key:rand(24),models:'gpt-4o-mini',group:'default',priority:1,weight:100,status:1}});
  await api('token/',{name:'Local benchmark',expired_time:-1,remain_quota:100000000,unlimited_quota:false,group:'default'});
  const page=await api('token/');
  const id=(page.items||page)[0]?.id;
  check(id,'Reference credential was not created');
  const {key}=await api('token/'+id+'/key',{});
  return key.startsWith('sk-')?key:'sk-'+key;
}
async function main() {
  check(process.platform==='win32'&&process.argv[2],'Usage: node scripts/compare.js <path-to-official-Windows-rc.53.exe> [n] [concurrency] [rounds]');
  const file=resolve(process.argv[2]);
  await checkBinary(file);
  const config={n:integer(Number(process.argv[3]||500),'n',1,10000),concurrency:integer(Number(process.argv[4]||8),'concurrency',1,128),stream:process.argv.includes('--stream')};
  const rounds=integer(Number(process.argv[5]||3),'rounds',1,10);
  const f=await fixture(),results=[];
  const tmp=resolve(tmpdir());
  try {
    for(let i=0;i<rounds;i++){
      const dir=mkdtempSync(join(tmp,'niceapi-reference-'));
      const row={round:i+1};
      const bind=await port();
      const url='http://127.0.0.1:'+bind;
      let ref;
      try {
        row.direct=await measure({...config,url:f.url,token:'benchmark-only'});
        if(i%2===0)row.niceapi=await measureGateway(f.url,config);
        ref=start(file,dir,bind);
        const token=await setup(url,f,ref);
        if (process.argv.includes('--verify-import')) {
          const draft=convert(join(dir,'reference.db'));
          const model=draft.models.find(m=>m.name==='gpt-4o-mini');
          check(!JSON.stringify(draft).includes(token.slice(-16)) && draft.channels.length===1 && draft.channels[0].url===f.url+'/v1',
            'reference import mismatch');
          check(model?.lanes.length===1 && model.lanes[0].upstream==='gpt-4o-mini' && model.lanes[0].weight===100,'reference route mismatch');
          console.error('Verified read-only migration of the official reference schema');
        }
        const initialMiB=rss(ref);
        const begin=f.count;
        row.reference=await measure({...config,url,token});
        Object.assign(row.reference,{initialMiB,finalMiB:rss(ref)});
        check(f.count-begin===config.n+50,'Unexpected reference upstream count');
        check(!row.reference.errors,'Reference did not complete every measured request');
        results.push(row);
      } finally {
        if (ref && ref.exitCode===null && !ref.signalCode) {
          const done=once(ref,'exit');ref.kill();await done;
        }
        if (dirname(dir)===tmp && basename(dir).startsWith('niceapi-reference-')) rmSync(dir,{recursive:true,force:true,maxRetries:3});
      }
      if(i%2!==0)row.niceapi=await measureGateway(f.url,config);
      check(!row.niceapi.errors&&row.niceapi.rows===config.n+50,'Unexpected gateway results');
      console.error('Completed round',i+1);
    }
    console.log(JSON.stringify({date:new Date().toISOString(),platform:process.platform,node:process.version,cpu:cpus()[0].model,config,release:'v1.0.0-rc.53',results},null,2));
  } finally {await f.close();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
