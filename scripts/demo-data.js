import { saveChannel, batch, models } from '../src/catalog.js';
import { saveKey, saveProject } from '../src/access.js';
import { invoice, totalIn, counts, usd } from '../src/money.js';
import {refund} from '../src/ledger.js';
import { json, now, day, dateKey, id, rand, check, periodStart } from '../src/lib.js';
import {statusChange} from '../src/status.js';
import {saveSite} from '../src/portal.js';
import {adjust} from '../src/teams.js';
import {savePlan} from '../src/subscriptions.js';
import {saveCommerce} from '../src/commerce.js';
import {setProgram,signDay} from '../src/rewards.js';

const actor={name:'Lin',role:'admin'};
const token=(input,output,read=input)=>({mode:'tokens',input:String(input),output:String(output),read:String(read)});
const lane=(channel,upstream,cost,priority=1,weight=100)=>({channel,upstream,cost,priority,weight});
export function seed(ctx,origin) {
  const {db}=ctx;
  check(ctx.demo && db.userCount()===0,'只能在空白演示环境使用样例');
  const owner={...actor,id:db.newUser(actor.name,rand(64))};
  const ch=(name,provider,part)=>saveChannel(ctx,actor.name,{name,provider,url:origin+'/'+part+(provider==='gemini'?'/v1beta':'/v1'),noKey:true,limits:{rpm:500,tpm:2000000}}).id;
  const e=ch('Aurora · 华东','openai','east'),w=ch('Atlas · 亚太','openai','west');
  const c=ch('Lumen · 东京','anthropic','claude'),g=ch('Orbit · 新加坡','gemini','gemini');
  const setting=[
    {name:'nova-chat',tuning:{allowPreference:true},rate:token(1.5,6,.15),lanes:[lane(e,'nova',token(1,4,.1)),lane(w,'nova',token(1.2,4.8,.12)),lane(c,'lumen',token(1.3,5,.13))]},
    {name:'nova-mini',rate:token(.32,1.2,.08),policy:'throughput',lanes:[lane(e,'nova-mini',token(.25,1,.04),1,65),lane(g,'orbit-flash',token(.2,.9,.04),1,35)]},
    {name:'lumen-pro',rate:{...token(3,15,.3),write:'3.75',write1h:'6',tier:{above:200000,...token(6,22.5,.6)}},policy:'sticky',lanes:[lane(c,'lumen',token(2,10,.2),2),lane(w,'nova',token(2,9,.2))]},
    {name:'orbit-flash',rate:token(.45,1.8,.12),policy:'latency',lanes:[lane(g,'orbit-flash',token(.28,1.5,.1)),lane(e,'nova-mini',token(.32,1.2,.08))]},
    {name:'vector-3',kind:'embedding',rate:token(.03,0),policy:'cost',lanes:[lane(w,'vector-3',token(.017,0)),lane(e,'vector-3',token(.02,0)),lane(g,'vector-3',token(.02,0))]},
    {name:'sample/complete',kind:'completion',rate:token(.3,1),lanes:[lane(w,'complete',token(.2,.8))]},
    {name:'sample/respond',kind:'responses',rate:token(1,3),lanes:[lane(e,'respond',token(.7,2))],tuning:{allowCount:true}},
    {name:'sample/video',kind:'video',rate:{mode:'variants',unit:'second',values:{'720p:silent':'0.05','720p:audio':'0.08','1080p:silent':'0.09','1080p:audio':'0.12'}},
      lanes:[lane(w,'video-demo',{mode:'variants',unit:'second',values:{'720p:silent':'0.04','720p:audio':'0.065','1080p:silent':'0.07','1080p:audio':'0.1'}})]},
    ...Object.entries({image:'0.04',imageEdit:'0.05',rerank:'0.001',speech:'0.015',transcription:'0.01',translation:'0.02',moderation:'0.001'})
      .map(([kind,each])=>({name:'sample/'+kind,kind,rate:{mode:'request',each},lanes:[lane(w,kind,{mode:'request',each:String(Number(each)/2)})]}))
  ];
  for(const m of setting) if(!m.kind)m.tuning={...m.tuning,allowCount:true};
  batch(db,actor.name,{models:setting,reason:'建立演示模型目录'});
  batch(db,actor.name,{models:[{...setting[0],version:1,rate:token(1.25,5,.12)}],reason:'同步最新采购折扣'});
  saveProject(db,actor,{name:'研发工作区',version:1,budget:'450',prepaid:true,protection:{batches:true}},'default');
  const p=saveProject(db,actor,{name:'客户支持',budget:'160'}).id;
  const q=saveProject(db,actor,{name:'探索实验室',budget:'65'}).id;
  const issue=(name,project,budget)=>({project,...saveKey(db,actor,{name,project,budget,rpm:240})});
  const keys=[issue('Studio 生产环境','default','180'),issue('代码助手','default','120'),issue('问答机器人',p,'120'),issue('模型评估',q,'45')];
  const aliases=models(db);
  const catalog=Object.fromEntries(aliases.map(m=>[m.name,m]));
  const channels=new Map(db.all('SELECT id,name,provider FROM channels').map(ch=>[ch.id,ch]));
  let rng=1337;
  const random=()=>((rng=rng*16807%2147483647)/2147483647);
  const int=n=>Math.floor(random()*n);
  const t=now()-12000;
  const rows=9600;
  const targets=[0,0,0,1,0,2,3,1,4,2];
  const stmt='INSERT INTO requests(id,started,ended,key,project,model,provider,channel,endpoint,stream,upstream,returned,status,outcome,http,error,hold,reserved,charged,cost,price,rate,wholesale,usage,receipt,trail,input,output,cached,ttft,elapsed,accountDay) VALUES('+Array(32).fill('?').join(',')+')';
  db.tx(()=>{
    for(let i=0;i<rows;i++) {
      const age=i<35?i*36000:i<5750?random()*7*day:7*day+random()*22*day;
      // Add daily periods of high traffic without tying the chart to a screenshot.
      const wave=.95+.34*Math.sin(age/13751000)+.16*Math.cos(age/5200000)-.24*(age/(7*day));
      if(i>35 && random()>.78*(i<5750?wave:.94)) continue;
      const started=Math.trunc(t-age);
      // The newest synthetic requests illustrate a short TTFT vs sustained
      // speed trade-off. Feed them through the same observations as live data.
      const showcase=i<18;
      const key=keys[int(4)],m=catalog[showcase?'nova-chat':setting[targets[int(targets.length)]].name];
      const path=m.lanes[showcase?i%3:int(m.lanes.length)];
      const live=channels.get(path.channel);
      const miss=i===7 || i===45,fail=!miss && (i===12||i>30 && random()<.012);
      const sse=m.kind==='chat' && (showcase||random()<.85);
      const total=counts({input:100+int(1650),output:m.kind==='embedding'?0:20+int(640),write:i%7===0?54:0,write1h:i%11===0?92:0,read:random()>.35?int(640):0});
      const bill=invoice(m.rate,total);
      const reserved=bill.amount+int(2500000);
      const ttft=showcase?[125,470,260][i%3]+int(70):120+int(450)+(live.id===w?210:0);
      const tps=showcase?[38,139,74][i%3]+int(14):40+int(90);
      const elapsed=fail?301:sse?ttft+Math.round(total.output/tps*1000):ttft+int(240);
      const trace={id:live.id,name:live.name,upstream:path.upstream,priority:path.priority,policy:m.policy,
        elapsed,http:fail?503:200,outcome:fail?'stop':'ok',sample:fail?'failed':'ok',ttft:sse?ttft:null,tps:sse?tps:null};
      const cost=invoice(path.cost,total).amount;
      const unknown=fail||miss;
      db.run(stmt,id('req'),started,started+elapsed,key.id,key.project,m.name,live.provider,live.id,m.kind,+sse,path.upstream,path.upstream,
        miss?'review':fail?'failed':'ok',fail?'failed':'ok',trace.http,miss?'missing_usage':fail?'upstream_503':null,miss?reserved:0,reserved,
        unknown?0:bill.amount,unknown?null:cost,m.priceId,json(m.rate),json(path.cost),unknown?null:json(total),
        unknown?null:json({...bill,reserved,uncovered:0}),json([trace]),unknown?0:totalIn(total),unknown?0:total.output,unknown?0:total.read,fail||!sse?null:ttft,elapsed,periodStart(started,db.zone,'day'));
    }
    db.run('UPDATE keys SET lastUsed=(SELECT max(started) FROM requests r WHERE r.key=keys.id)');
    db.run('UPDATE prices SET at=?-id*1000',t-30*day);
    db.run('UPDATE prices SET at=? WHERE id=(SELECT max(id) FROM prices)',t-29*day);
    db.run('UPDATE models SET created=?',t-30*day);
    db.run('UPDATE keys SET created=?',t-30*day);
  });
  // Real credits against synthetic rows, using the same transaction as operators.
  const examples=db.all("SELECT id,charged FROM requests WHERE status='ok' AND charged>100000 ORDER BY started DESC LIMIT 7 OFFSET 40");
  for(const [i,row] of examples.entries())refund(db,actor.name,row.id,
    {expected:row.charged,note:'本机退款示例',amount:usd(Math.floor(row.charged/(i%3+1)))});
  ctx.router.observed.restore(db);
  saveSite(db,actor,{version:0,published:true,models:['nova-chat','lumen-pro','orbit-flash','vector-3','sample/video','sample/image']});
  adjust(db,actor.name,{version:1,project:'default',direction:'credit',amount:'48',note:'体验空间预付示例'});
  saveCommerce(db,owner,{project:'default',requests:true,plans:true,billing:'auto',version:0});
  savePlan(db,actor.name,{name:'轻享周包',length:7,unit:'days',quota:'10',cycle:'term',price:'8',overage:'wallet'});
  savePlan(db,actor.name,{name:'灵感月包',length:1,unit:'months',quota:'2',cycle:'day',price:'28',overage:'stop'});
  setProgram(db,owner,{version:0,daily:'0.05',bonus:'1',gift:'0.5',cap:'100',referrals:true,
    limit:8,capacity:80,models:['nova-chat','nova-mini'],monthly:'10',confirmed:true});
  for(const days of [8,7,5,4,3,2,1]){
    const ts=now()-days*day;
    signDay(db,owner,{day:dateKey(ts,db.zone),expected:5e7},ts);
  }
  for(const [id] of channels) ctx.router.finish(id,'ok',230+int(260));
  const apply=change=>{
    const data={version:db.setting('statusPage')?.version||0,change};
    const {revision}=statusChange(ctx,actor.name,data,true);
    statusChange(ctx,actor.name,{...data,revision,confirmed:true});
  };
  apply({action:'settings',title:'NiceAPI',intro:'本机演示 · 以下为模拟请求和示例公告。',enabled:true,timing:true,
    services:[{model:'nova-chat',label:'Nova Chat · 通用对话'},{model:'nova-mini',label:'Nova Mini · 快速响应'},
      {model:'vector-3',label:'Vector 3 · 文本向量'}]});
  apply({action:'post',title:'新增批处理支持',kind:'notice',message:'可在体验台上传多条请求。任务结束后，请在保留期限内下载结果文件。'});
  const tomorrow=Date.now()+86400000;
  apply({action:'post',kind:'maintenance',title:'向量检索线路例行维护',message:'维护期间向量请求可能需要额外的等待时间。对话服务正常提供。',
    start:tomorrow,end:tomorrow+30*60000,targets:['vector-3']});
  return {models:aliases.length,rows:db.get('SELECT count(*) n FROM requests').n};
}
