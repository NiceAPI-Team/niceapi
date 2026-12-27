// Invoke with the bundled Node executable from a fresh, disposable extraction only.
// This intentionally refuses to touch an initialized folder.
const assert=require('node:assert/strict');
const {resolve,join}=require('node:path');
const {fork,execFileSync,spawnSync}=require('node:child_process');
const {readFileSync,readdirSync,existsSync}=require('node:fs');
const {randomBytes,createHash}=require('node:crypto');
const {once}=require('node:events');
const {createServer}=require('node:net');
const {setTimeout:delay}=require('node:timers/promises');

const cwd=process.cwd(),env={};
const windows=process.platform==='win32';
const expected=resolve(cwd,'runtime',windows?'node.exe':'node');
assert.equal(require('node:fs').realpathSync(process.execPath),require('node:fs').realpathSync(expected));
if(windows){
  for(const k of ['SystemRoot','TEMP','TMP','WINDIR','COMSPEC','USERPROFILE'])env[k]=process.env[k];
  env.PATH=join(env.SystemRoot,'System32');
}else env.PATH='/usr/bin:/bin';
const build=JSON.parse(readFileSync('BUILD.json','utf8'));
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const run=(...args)=>execFileSync(process.execPath,args,{cwd,env,encoding:'utf8',timeout:40000,windowsHide:true});
const account={name:'local-admin',password:randomBytes(32).toString('hex')};
const token=randomBytes(32).toString('hex');

async function port(){
  const listener=createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const value=listener.address().port;
  await new Promise(done=>listener.close(done));
  return value;
}
async function service(demo,work){
  const number=await port();
  const base='http://127.0.0.1:'+number;
  const child=fork(demo?'scripts/demo.js':'src/main.js',[],{cwd,silent:true,windowsHide:true,execArgv:[],
    env:{...env,NICEAPI_PORT:String(number),NICEAPI_DEMO_PORT:String(number),NICEAPI_SETUP_TOKEN:token}});
  child.stdout.resume();child.stderr.resume();
  const exit=once(child,'exit');
  try{
    const request=async(path,body)=>{
      const response=await fetch(base+path,{method:body?'POST':'GET',headers:{'x-niceapi':'1','content-type':'application/json'},
        body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(3000)});
      assert.equal(response.status,200,path);
      return response.json();
    };
    let ok=false;
    for(let i=0;i<150&&!ok&&child.exitCode==null;i++){
      try {ok=(await request('/healthz')).ok;}catch {await delay(100);}
    }
    assert.ok(ok,'Waiting for portable gateway failed');
    const session=await request('/api/session');
    assert.equal(session.demo,demo);
    assert.equal(session.version,build.version);
    if(process.platform==='win32'){
      // Exercise each launcher against an occupied demo port or database lock.
      // The duplicate process should exit through its normal failure path.
      const name=demo?'NiceAPI-Demo.cmd':'NiceAPI.cmd';
      const duplicate=spawnSync(env.COMSPEC,['/d','/c',name],{input:'\r\n',env:{...env,NICEAPI_DEMO_PORT:String(number)},
        timeout:20000,encoding:'utf8',cwd,windowsHide:true});
      if(duplicate.error)throw duplicate.error;
      assert.match(duplicate.stderr+duplicate.stdout,demo?/端口已用/:/已有实例/);
    }
    await work(session,request);
  }finally{
    if(child.connected)child.send('close');
    const deadline=setTimeout(()=>child.kill(),10000);
    const [code]=await exit;
    clearTimeout(deadline);assert.equal(code,0);
  }
}
async function main(){
  for(const name of ['.env','.data','backup-check','node_modules'])assert.ok(!existsSync(name),'Use a disposable extraction');
  assert.equal(build.version,JSON.parse(readFileSync('package.json','utf8')).version);
  const platform=({win32:'windows',darwin:'macos',linux:'linux'})[process.platform];
  assert.equal(build.platform,platform+'-'+process.arch);
  if(!windows){
    const version=execFileSync('./niceapi',['--version'],{cwd,env,encoding:'utf8'});
    assert.equal(version.trim(),'NiceAPI v'+build.version);
  }
  for(const [name,hash] of Object.entries(build.sha256))assert.equal(sha(name),hash,name);
  console.log('Verified packaged files',Object.keys(build.sha256).length,build.commit);
  console.log('Verified manifest',sha('BUILD.json'));
  console.log(run('scripts/smoke.js').trim());
  await service(true,async(session,req)=>assert.equal((await req('/api/demo',{})).user.role,'admin'));
  assert.ok(!existsSync('.data'));
  await service(false,async(session,req)=>{
    assert.equal(session.setup,true);
    assert.equal((await req('/api/setup',{...account,token})).user.role,'admin');
    run('scripts/backup.js','create','backup-check');
  });
  assert.ok(existsSync('.data/niceapi.sqlite')&&existsSync('.data/master.key'));
  const backup=join('backup-check',readdirSync('backup-check')[0]);
  run('scripts/backup.js','verify',backup);
  run('scripts/backup.js','restore',backup,'recovery-check','.data/master.key');
  run('scripts/backup.js','verify','recovery-check');
  await service(false,async(session,req)=>{
    assert.equal(session.setup,false);
    assert.equal((await req('/api/login',account)).user.name,account.name);
  });
  console.log('Package OK: isolated demo, launcher, setup, live backup, restore, restart and login');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
