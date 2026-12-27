import {dateKey,dateStart,day} from './lib.js';
import {getModel,expandLanes} from './catalog.js';
import {sampleModel} from './money.js';

// Count the final outcome exactly once. A channel rejected before a successful
// retry is not a second request. Reconciliation and refunds don't alter this.
const eligible=x=>`${x}endpoint NOT IN ('countMessages','countGenerate','countResponses') AND
  (${x}outcome IN ('ok','partial') OR (${x}outcome='failed' AND (${x}http>=500 OR ${x}http IN (408,429))))`;
const insert=`INSERT INTO service_daily VALUES(NEW.model,NEW.accountDay,1,NEW.outcome='ok')
   ON CONFLICT(model,accountDay) DO UPDATE SET n=n+1,ok=ok+(NEW.outcome='ok');`;
export function serviceRollups(db,v) {
  db.exec(`CREATE TABLE IF NOT EXISTS service_daily (
    model TEXT NOT NULL,accountDay INTEGER NOT NULL,n INTEGER NOT NULL,ok INTEGER NOT NULL,
    PRIMARY KEY(model,accountDay), CHECK(n>=0 AND ok>=0 AND n>=ok)
  ) STRICT, WITHOUT ROWID;`);
  if(v<12)db.exec(`INSERT OR REPLACE INTO service_daily SELECT model,accountDay,count(*),sum(outcome='ok')
    FROM requests WHERE ${eligible('')} GROUP BY model,accountDay`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS service_insert AFTER INSERT ON requests WHEN ${eligible('NEW.')} BEGIN ${insert} END;
    CREATE TRIGGER IF NOT EXISTS service_add AFTER UPDATE OF outcome,http ON requests WHEN ${eligible('NEW.')} BEGIN ${insert} END;
    CREATE TRIGGER IF NOT EXISTS service_revert AFTER UPDATE OF outcome,http ON requests WHEN ${eligible('OLD.')} BEGIN
      UPDATE service_daily SET n=n-1,ok=ok-(OLD.outcome='ok') WHERE model=OLD.model AND accountDay=OLD.accountDay;
    END;`);
}
export function verifyServiceDaily(db) {
  const delta=db.prepare(`SELECT 1 FROM (
    SELECT model,accountDay,1 AS n,outcome='ok' AS passed FROM requests WHERE ${eligible('')}
    UNION ALL SELECT model,accountDay,-n,-ok FROM service_daily
  ) GROUP BY model,accountDay HAVING sum(n)!=0 OR sum(passed)!=0 LIMIT 1`).get();
  return !delta;
}
export const minimum=10;
const pct=(n,ok)=>n<minimum?null:Math.floor(ok*10000/n)/100;
export function serviceDates(t,zone) {
  const today=Date.parse(dateKey(t,zone)+'T00:00:00Z');
  return Array.from({length:30},(_,i)=>{
    const key=new Date(today-day*(29-i)).toISOString().slice(0,10);
    return {date:key,stamp:dateStart(key,zone)};
  });
}
export function measure(ctx,service,days,t,timing){
  const {model,label}=service,{db,router}=ctx;
  const m=getModel(db,model);
  const sums=new Map(db.all('SELECT accountDay,n,ok FROM service_daily WHERE model=? AND accountDay>=?',model,days[0].stamp).map(r=>[r.accountDay,r]));
  let total=0,passed=0;
  const history=days.map(({stamp})=>{
    const row=sums.get(stamp);
    if(!row)return null;
    total+=row.n;passed+=row.ok;
    return pct(row.n,row.ok);
  });
  // Bound the live query independently of overall traffic, including cancels.
  const rows=db.all(`SELECT outcome,ttft,stream FROM (
    SELECT outcome,ttft,stream,endpoint,http FROM requests WHERE model=? AND started>=? AND started<=? ORDER BY started DESC LIMIT 200
    ) WHERE ${eligible('')}`,model,t-2*3600000,t);
  const good=rows.filter(r=>r.outcome==='ok');
  const recent=pct(rows.length,good.length);
  const ttft=good.filter(r=>r.stream&&r.ttft!=null).map(r=>r.ttft).sort((a,b)=>a-b);
  // Coarse timing only, never raw samples or the name of an upstream.
  const p90=timing&&ttft.length>=minimum?Math.ceil(ttft[Math.ceil(ttft.length*.9)-1]/10)*10:null;
  const live=m?.enabled&&router.plan(sampleModel(m),expandLanes(db,m),{
    preview:true,stream:['chat','responses','completion'].includes(m.kind)
  }).some(l=>!l.reason);
  const status=!live?'unavailable':recent==null?'unknown':recent<50?'unavailable':recent<98?'degraded':'operational';
  return {label,status,success:pct(total,passed),history,recent,ttft_p90_ms:p90};
}
