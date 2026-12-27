import {DatabaseSync, backup} from 'node:sqlite';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createReadStream,existsSync,readFileSync,writeFileSync,mkdirSync,chmodSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {check,rand,secretKey,vault,parse} from '../src/lib.js';
import {Store} from '../src/store.js';
import {recoverBatches} from '../src/batch-store.js';
import {verifyServiceDaily} from '../src/service-health.js';
import {pauseMonitors} from '../src/check-plans.js';
import {verifyRefunds} from '../src/refunds.js';
import {verifyWindows} from '../src/windows.js';

async function digest(path) {
  const hash=createHash('sha256');
  for await (const block of createReadStream(path))hash.update(block);
  return hash.digest('hex');
}
function open(path) {
  check(existsSync(path),'找不到数据库文件');
  const db=new DatabaseSync(path,{readOnly:true});
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; PRAGMA query_only=ON');
  return db;
}
export function verify(db) {
  db.exec('BEGIN');
  try {
    check(db.prepare('PRAGMA integrity_check').get()?.integrity_check==='ok','SQLite 完整性检查失败');
    check(!db.prepare('PRAGMA foreign_key_check').get(),'存在关联异常');
    const version=db.prepare('PRAGMA user_version').get().user_version;
    check(version>=1,'无效的 NiceAPI 数据文件');
    if(version>=12)check(verifyServiceDaily(db),'每日服务表现与请求记录不一致');
    if(version>=13)check(verifyRefunds(db),'退款流水与请求收据不一致');
    if(version>=15)check(verifyWindows(db),'套餐多周期支出与原始请求不一致');
    check(db.prepare("SELECT value FROM config WHERE key='check'").get(),'缺少密钥校验信息');
    if (version>=4) {
      const mismatch=db.prepare(
        'SELECT count(*) n FROM (SELECT project,key,model,accountDay,sum(charged) c,sum(hold) h FROM ('+
        'SELECT project,key,model,accountDay,charged,hold FROM requests UNION ALL '+
        'SELECT project,key,model,accountDay,-charged,-hold FROM usage_daily) '+
        'GROUP BY project,key,model,accountDay HAVING c!=0 OR h!=0)').get().n;
      check(!mismatch,'逐笔记录与汇总表不一致');
      if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='wallets' AND type='table'").get()) {
        const inconsistent=db.prepare('SELECT count(*) n FROM wallets w WHERE '+
          'w.balance!=COALESCE((SELECT sum(m.amount) FROM movements m WHERE m.project=w.project),0) OR '+
          (version>=5?'w.held!=COALESCE((SELECT sum(max(0,r.hold-coalesce(c.reserved,0))) FROM requests r JOIN reservations v ON v.request=r.id LEFT JOIN coverage c ON c.request=r.id WHERE v.project=w.project),0)':
            'w.held!=COALESCE((SELECT sum(r.hold) FROM requests r JOIN reservations v ON v.request=r.id WHERE v.project=w.project),0)')).get().n;
        check(!inconsistent,'预付余额与资金流水不一致');
        if(version>=16) {
          const wrong=db.prepare(`SELECT count(*) n FROM reward_accounts a WHERE
            balance!=(SELECT coalesce(sum(amount),0) FROM reward_entries e WHERE e.user=a.user) OR
            earned!=(SELECT coalesce(sum(amount),0) FROM reward_entries e WHERE e.user=a.user AND amount>0) OR
            version!=(SELECT count(*) FROM reward_entries e WHERE e.user=a.user)`).get().n;
          const orphan=db.prepare(`SELECT 1 FROM reward_entries e LEFT JOIN reward_accounts a ON a.user=e.user
            WHERE a.user IS NULL OR (e.kind='transfer' AND NOT EXISTS(SELECT 1 FROM movements m WHERE
              m.kind='reward' AND m.ref=e.ref AND m.project=e.project AND m.amount=-e.amount)) LIMIT 1`).get();
          const mismatch=db.prepare(`SELECT 1 FROM movements m WHERE kind='reward' AND NOT EXISTS(
            SELECT 1 FROM reward_entries e WHERE e.kind='transfer' AND e.ref=m.ref AND e.project=m.project AND e.amount=-m.amount) LIMIT 1`).get();
          check(!wrong&&!orphan&&!mismatch,'个人奖励与划转流水不一致');
          const deposits=db.prepare(`SELECT 1 FROM deposits d LEFT JOIN movements m ON m.ref=d.id AND m.kind='deposit'
            WHERE (status='settled' AND (m.id IS NULL OR m.project!=d.project OR m.amount!=d.amount))
              OR (status!='settled' AND m.id IS NOT NULL) LIMIT 1`).get();
          const sales=db.prepare(`SELECT 1 FROM purchases b JOIN subscriptions s ON s.id=b.id
            LEFT JOIN movements m ON m.ref=b.id AND m.kind='purchase'
            WHERE m.id IS NULL OR m.project!=s.project OR m.amount!=-b.amount LIMIT 1`).get();
          const missing=db.prepare(`SELECT 1 FROM movements WHERE
            (kind='deposit' AND NOT EXISTS(SELECT 1 FROM deposits WHERE id=ref)) OR
            (kind='purchase' AND NOT EXISTS(SELECT 1 FROM purchases WHERE id=ref)) LIMIT 1`).get();
          check(!deposits&&!sales&&!missing,'订单与项目钱包流水不一致');
        }
        if(version>=5) {
          const orphan=db.prepare('SELECT count(*) n FROM coverage c JOIN requests r ON r.id=c.request JOIN subscriptions s ON s.id=c.subscription WHERE r.project!=s.project OR c.reserved>r.reserved').get().n;
          const diff=db.prepare('SELECT count(*) n FROM cycles a WHERE (a.charged,a.held)!=(SELECT coalesce(sum(min(r.charged,c.reserved)),0),coalesce(sum(min(r.hold,c.reserved)),0) FROM coverage c JOIN requests r ON r.id=c.request WHERE c.subscription=a.subscription AND c.start=a.start)').get().n;
          check(!orphan&&!diff,'套餐周期与逐笔抵扣不一致');
        }
      }
    }
    const state=db.prepare("SELECT count(*) requests,coalesce(sum(charged),0) charged,coalesce(sum(hold),0) held,coalesce(sum(status='pending'),0) pending FROM requests").get();
    return {version,...state};
  } finally {db.exec('ROLLBACK');}
}
export async function snapshot(dir,out) {
  const src=join(resolve(dir),'niceapi.sqlite');
  const source=open(src);
  const dest=resolve(out||'backups',new Date().toISOString().replaceAll(':','-')+'-'+rand(4));
  const file=join(dest,'niceapi.sqlite');
  try {
    mkdirSync(dirname(dest),{recursive:true,mode:0o700});
    mkdirSync(dest,{mode:0o700});
    await backup(source,file,{rate:200});
  } finally {source.close();}
  chmodSync(file,0o600);
  const clone=open(file);
  let stats;
  try {stats=verify(clone);} finally {clone.close();}
  const meta={format:'niceapi-sqlite-1',at:new Date().toISOString(),sha256:await digest(file),...stats};
  writeFileSync(join(dest,'manifest.json'),JSON.stringify(meta,null,2)+'\n',{mode:0o600,flag:'wx'});
  return {dest,meta};
}
export async function inspect(dir) {
  const file=join(resolve(dir),'niceapi.sqlite');
  const metaPath=join(resolve(dir),'manifest.json');
  if(existsSync(metaPath)) {
    const meta=JSON.parse(readFileSync(metaPath,'utf8'));
    check(meta.format==='niceapi-sqlite-1' && await digest(file)===meta.sha256,'备份摘要不匹配');
  }
  const source=open(file);
  try {return verify(source);} finally {source.close();}
}
export async function restore(dir,out,keyFile,master=process.env.NICEAPI_MASTER_KEY) {
  check(!!dir && !!out && dir!==out,'请指定备份目录和新的目标目录');
  check(existsSync(join(dir,'manifest.json')),'缺少备份清单');
  check(!existsSync(out),'为防止覆盖现有数据，请使用不存在的目标目录');
  const info=await inspect(dir);
  const key=master?secretKey('',master):keyFile?readFileSync(keyFile):null;
  check(key?.length===32,'请通过第三个参数传入原 master.key 文件，或设置原 NICEAPI_MASTER_KEY');
  const source=open(join(dir,'niceapi.sqlite'));
  try {
    const probe=parse(source.prepare("SELECT value FROM config WHERE key='check'").get().value);
    let valid=false;
    try{valid=vault(key).open(probe,'installation')==='niceapi';}catch{}
    check(valid,'主密钥与备份不匹配，未创建恢复目录');
    mkdirSync(out,{mode:0o700});
    if(!master) writeFileSync(join(out,'master.key'),key,{mode:0o600,flag:'wx'});
    await backup(source,join(out,'niceapi.sqlite'));
  } finally {source.close();}
  const db=new Store({dir:out,master:master||undefined});
  try {
    db.recover();
    db.tx(()=>{
      db.run('DELETE FROM sessions');
      // Restoring yesterday's queue must never redispatch a request that
      // might have completed in the original installation after backup.
      const t=Date.now();
      const batches=db.run("UPDATE batches SET status='cancelling',cancelling=?,restored=1 WHERE ended IS NULL",t).changes;
      recoverBatches(db);
      const releases=db.run("UPDATE price_releases SET status='conflict',finished=?,issue=? WHERE status='scheduled'",t,'从备份恢复，原调价计划已停止，请核对后重新排期').changes;
      const site=db.setting('statusPage');
      if(site?.enabled)db.set('statusPage',{...site,enabled:false,updated:t,version:site.version+1});
      const landing=db.setting('landingPage');
      if(landing?.published)db.set('landingPage',{...landing,published:false,updated:t,version:landing.version+1});
      const rules=db.setting('rewardRules');
      if(rules)db.set('rewardRules',{...rules,referrals:false,daily:0,version:rules.version+1});
      db.run('DELETE FROM referral_links');
      let checkouts=0;
      for(const {key,value} of db.all("SELECT key,value FROM config WHERE key GLOB 'commerce:*'")){
        const policy=parse(value);
        if(!policy?.checkout)continue;
        db.set(key,{...policy,checkout:false,provider:null,version:policy.version+1});
        checkouts++;
      }
      const monitors=pauseMonitors(db,'backup');
      db.log('system','backup.restore','database',{monitors,checkouts,version:info.version,records:info.requests,batches,releases,unpublished:!!site?.enabled,homepageHidden:!!landing?.published});
    });
    return verify(db.db);
  } finally {db.close();}
}
async function main() {
  process.umask(0o077);
  const [command='create',...args]=process.argv.slice(2);
  const source=process.env.NICEAPI_DATA||'.data';
  if(command==='create') {
    const {dest,meta}=await snapshot(source,args[0]);
    console.log('备份已核验  '+dest+'\n'+meta.requests+' 条请求，'+meta.pending+' 条在途。请单独保管主密钥。');
  } else if(command==='verify') console.log(await inspect(args[0]||source));
  else if(command==='restore') console.log('已恢复并核验',await restore(args[0],args[1],args[2]));
  else throw new Error('用法  node scripts/backup.js create [备份父目录] | verify [目录] | restore <备份> <新目录> [原主密钥文件]');
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) main().catch(error=>{console.error(error.message);process.exitCode=1;});
