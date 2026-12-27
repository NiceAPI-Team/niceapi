import {createApp} from '../src/app.js';
import {saveChannel,batch,getModel} from '../src/catalog.js';
import {saveKey} from '../src/access.js';
import {shutdown} from '../src/runtime.js';
import {check,now,periodStart} from '../src/lib.js';
import {invoice} from '../src/money.js';

const [upstream,dir,total]=process.argv.slice(2);
check(new URL(upstream).hostname==='127.0.0.1','bench must use local fixture');
const app=createApp({memory:dir==='memory',dir,allow:[upstream]});
const {ctx}=app,{db}=ctx;
const owner={name:'bench',role:'admin'};
const ch=saveChannel(ctx,'bench',{name:'Local',url:upstream+'/v1',provider:'openai',apiKey:'benchmark-only',parallel:256}).id;
const name='gpt-4o-mini';
batch(db,'bench',{models:[{name,rate:{mode:'tokens',input:'0.15',output:'0.6',read:'0.075'},lanes:[{channel:ch,upstream:name}]}]});
db.run('UPDATE projects SET budget=?',5000000000000);
const issued=saveKey(db,owner,{project:'default',name:'SDK',budget:'5000',period:'lifetime',modelCaps:{[name]:'5000'},rpm:100000,parallel:256});
if (+total>0) {
  const m=getModel(db,name);
  const amount=invoice(m.rate,{input:80,read:40,output:51}).amount;
  const time=now()-90000;
  db.tx(()=>{
    for(let i=0;i<+total;i++) {
      db.run("INSERT INTO requests(id,started,ended,key,project,model,endpoint,stream,status,outcome,reserved,charged,price,rate,accountDay) VALUES(?,?,?,?,'default',?,'chat',0,'ok','ok',?,?,?,?,?)",
        'sample_'+i,time-i,time-i+100,issued.id,name,amount,amount,m.priceId,JSON.stringify(m.rate),periodStart(time-i,db.zone,'day'));
    }
  });
}
const url=await app.listen();
shutdown(app);
process.on('message',msg=>{if(msg==='stats')process.send({rss:process.memoryUsage().rss,rows:db.get('SELECT count(*) n FROM requests').n});});
process.send({url,token:issued.token,rss:process.memoryUsage().rss});
