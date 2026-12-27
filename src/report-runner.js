import {Worker,workerData,parentPort} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {Fault,check} from './lib.js';
import {report,overview,csv} from './reports.js';
import {creditReport,creditCSV,insights} from './insights.js';
import {movements,statementCSV} from './statements.js';

const queries=new Map([
  ['overview',overview],['logs',report],['insights',insights],['refunds',creditReport],
  ['movements',movements],['movements.csv',statementCSV],
  ['export.csv',(db,q,user)=>{
    const rows=report(db,q,user,true);
    return {kind:'requests',filename:'usage',body:csv(rows,user.role==='admin'),count:rows.length};
  }],
  ['refunds.csv',(db,q,user)=>{
    const rows=creditReport(db,q,user,true);
    return {kind:'refunds',filename:'refunds',body:creditCSV(rows,user.role==='admin'),count:rows.length};
  }]
]);
export const reportPaths=new Set(queries.keys());
function execute(db,path,q,user){
  try{return queries.get(path)(db,q,user);}
  catch(e){
    if(e.code==='ERR_OUT_OF_RANGE'||e.code==='ERR_SQLITE_ERROR'&&/integer overflow/.test(e.message))
      throw new Fault(400,'summary_overflow','汇总数值过大，请缩小范围');
    throw e;
  }
}

// Readers see one coherent snapshot, even if a charge posts while the
// distribution or second page is being calculated. No vault key is needed.
if(parentPort&&workerData?.role==='niceapi-reader'){
  const raw=new DatabaseSync(workerData.path,{readOnly:true});
  raw.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
  const db={zone:workerData.zone,stmt:sql=>raw.prepare(sql),
    get:(sql,...args)=>raw.prepare(sql).get(...args),all:(sql,...args)=>raw.prepare(sql).all(...args)};
  parentPort.on('message',({path,query,user})=>{
    try{
      raw.exec('BEGIN');
      let value;
      try{value=execute(db,path,new URLSearchParams(query),user);}
      finally{raw.exec('ROLLBACK');}
      parentPort.postMessage({value});
    }catch(e){
      const {code,status,message}=e instanceof Fault?e:new Fault(500,'report_error','暂时无法生成报表，请稍后重试');
      parentPort.postMessage({error:{code,status,message}});
    }
  });
}

const busy=()=>new Fault(503,'report_busy','报表正在生成，请稍后重试或缩小范围');
export class ReportRunner {
  constructor(db){this.db=db;this.queue=[];}
  run(path,q,user,res){
    check(queries.has(path),'报表不存在');
    if(!this.db.path)return execute(this.db,path,q,user);
    if(this.queue.length>=6)throw busy();
    return new Promise((resolve,reject)=>{
      this.queue.push({path,query:q.toString(),user,res,resolve,reject});
      this.next();
    });
  }
  start(){
    const worker=new Worker(new URL('./report-runner.js',import.meta.url),{
      workerData:{role:'niceapi-reader',path:this.db.path,zone:this.db.zone},
      env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:192}
    });
    this.worker=worker;
    worker.on('error',()=>this.fail(worker));
    worker.on('exit',()=>this.fail(worker));
    worker.on('message',({value,error})=>{
      if(this.worker!==worker)return;
      const active=this.active;
      clearTimeout(this.deadline);
      this.active=null;
      if(error)active.reject(new Fault(error.status,error.code,error.message));
      else active.resolve(value);
      this.next();
    });
  }
  fail(worker){
    if(!worker||worker!==this.worker)return;
    this.worker=null;
    clearTimeout(this.deadline);
    this.active?.reject(busy());
    this.active=null;
    void worker.terminate();
    this.next();
  }
  next(){
    if(this.active)return;
    clearTimeout(this.idle);
    while(this.queue[0]?.res?.destroyed)this.queue.shift().resolve();
    if(!this.queue.length){
      if(this.worker)this.idle=setTimeout(()=>this.close(),30000).unref();
      return;
    }
    const job=this.active=this.queue.shift();
    try{
      if(!this.worker)this.start();
      const worker=this.worker;
      this.deadline=setTimeout(()=>this.fail(worker),30000).unref();
      worker.postMessage({path:job.path,query:job.query,user:job.user});
    }catch {
      job.reject(busy());
      this.active=null;
      this.next();
    }
  }
  async close(){
    clearTimeout(this.idle);
    clearTimeout(this.deadline);
    const worker=this.worker;
    this.worker=null;
    this.active?.reject(busy());
    this.active=null;
    for(const job of this.queue.splice(0))job.reject(busy());
    await worker?.terminate();
  }
}
