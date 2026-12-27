import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { check, integer } from './lib.js';

// Separate advisory SQLite lock. The OS releases it even after an unclean exit.
// The actual database remains available for online backups.
export function exclusive(dir) {
  mkdirSync(dir,{recursive:true,mode:0o700});
  const db = new DatabaseSync(join(dir,'instance.lock'));
  try { db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); }
  catch { db.close(); throw new Error('已有实例正在使用此目录，无法重复启动。'); }
  return () => db.close();
}
export function options(env=process.env) {
  const host=env.NICEAPI_HOST||'127.0.0.1';
  check(['127.0.0.1','localhost','::1'].includes(host)||env.NICEAPI_ORIGIN,'绑定外部网卡需设置 NICEAPI_ORIGIN');
  return {
    dir:resolve(env.NICEAPI_DATA||'.data'),zone:env.NICEAPI_TIMEZONE||'Asia/Shanghai',
    master:env.NICEAPI_MASTER_KEY||undefined,setup:env.NICEAPI_SETUP_TOKEN,
    origin:env.NICEAPI_ORIGIN,metricsToken:env.NICEAPI_METRICS_TOKEN,
    alertURL:env.NICEAPI_ALERT_URL,alertSecret:env.NICEAPI_ALERT_SECRET,
    stripeMode:env.NICEAPI_STRIPE_MODE,stripeKey:env.NICEAPI_STRIPE_KEY,stripeSecret:env.NICEAPI_STRIPE_WEBHOOK_SECRET,
    allow:(env.NICEAPI_ALLOW_ORIGINS||'').split(',').map(s=>s.trim()).filter(Boolean),
    trusted:(env.NICEAPI_TRUSTED_PROXIES||'').split(',').map(s=>s.trim()).filter(Boolean),
    host,port:integer(Number(env.NICEAPI_PORT||4198),'NICEAPI_PORT',1,65535),
    maxBody:integer(Number(env.NICEAPI_MAX_BODY_MB||8),'NICEAPI_MAX_BODY_MB',1,64)*1024*1024
  };
}
export function shutdown(app,after) {
  let closing=false;
  async function close() {
    if (closing) return;
    closing=true;
    const timer=setTimeout(()=>app.server.closeAllConnections(),30000);
    timer.unref();
    try { await app.close(); }
    finally { clearTimeout(timer); await after?.(); }
  }
  process.once('SIGTERM',close);
  process.once('SIGINT',close);
  if (process.send) process.on('message',msg=>{if (msg==='close') close().then(()=>process.disconnect());});
  return close;
}
