import { DatabaseSync } from 'node:sqlite';
import { teamsSchema } from './teams.js';
import { securitySchema } from './security.js';
import { subscriptionSchema } from './subscriptions.js';
import { importSchema } from './imports.js';
import { continuitySchema } from './continuity.js';
import { jobSchema } from './video.js';
import { inventorySchema } from './inventory.js';
import { alertSchema } from './alerts.js';
import { calendarSchema } from './pricing.js';
import { batchSchema } from './batch-store.js';
import { serviceRollups } from './service-health.js';
import {refundIndex} from './refunds.js';
import {monitorSchema} from './check-plans.js';
import {installWindows} from './windows.js';
import {rewardSchema} from './rewards.js';
import {commerceSchema} from './commerce.js';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { check, secretKey, vault, json, parse, id, now, dateKey, periodStart } from './lib.js';

const schema = `
CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  budget INTEGER, enabled INTEGER NOT NULL, version INTEGER NOT NULL, created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','member','viewer')), project TEXT REFERENCES projects(id),
  enabled INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id), csrf TEXT NOT NULL, expires INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, provider TEXT NOT NULL, url TEXT NOT NULL,
  secret TEXT NOT NULL, enabled INTEGER NOT NULL, timeout INTEGER NOT NULL, parallel INTEGER NOT NULL,
  version INTEGER NOT NULL, created INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, limits TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE TABLE IF NOT EXISTS models (
  name TEXT PRIMARY KEY, kind TEXT NOT NULL, policy TEXT NOT NULL, attempts INTEGER NOT NULL, maxOutput INTEGER NOT NULL,
  lanes TEXT NOT NULL, enabled INTEGER NOT NULL, version INTEGER NOT NULL, created INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0, tuning TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE TABLE IF NOT EXISTS prices (
  id INTEGER PRIMARY KEY, model TEXT NOT NULL REFERENCES models(name), rate TEXT NOT NULL,
  at INTEGER NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS price_lookup ON prices(model, id DESC);
CREATE TABLE IF NOT EXISTS model_versions (
  model TEXT NOT NULL REFERENCES models(name), revision INTEGER NOT NULL, spec TEXT NOT NULL,
  at INTEGER NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (model,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS keys (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, project TEXT NOT NULL REFERENCES projects(id), hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL, models TEXT NOT NULL, budget INTEGER, period TEXT NOT NULL, modelCaps TEXT NOT NULL,
  rpm INTEGER NOT NULL, parallel INTEGER NOT NULL, expires INTEGER, enabled INTEGER NOT NULL,
  version INTEGER NOT NULL, created INTEGER NOT NULL, revoked INTEGER, lastUsed INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS keys_by_project ON keys(project);
CREATE TABLE IF NOT EXISTS key_grace (
  key TEXT PRIMARY KEY REFERENCES keys(id), hash TEXT NOT NULL UNIQUE, prefix TEXT NOT NULL,
  expires INTEGER NOT NULL, lastUsed INTEGER, accepted INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS grace_expiry ON key_grace(expires);
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY, started INTEGER NOT NULL, ended INTEGER, key TEXT NOT NULL REFERENCES keys(id),
  project TEXT NOT NULL REFERENCES projects(id), model TEXT NOT NULL, provider TEXT, channel TEXT,
  endpoint TEXT NOT NULL, stream INTEGER NOT NULL, upstream TEXT, returned TEXT,
  status TEXT NOT NULL, outcome TEXT, http INTEGER, error TEXT, hold INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL,
  charged INTEGER NOT NULL DEFAULT 0, cost INTEGER, price INTEGER NOT NULL REFERENCES prices(id),
  rate TEXT NOT NULL, wholesale TEXT, usage TEXT, receipt TEXT, trail TEXT NOT NULL DEFAULT '[]',
  input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0,
  ttft INTEGER, elapsed INTEGER, dedup TEXT, note TEXT, accountDay INTEGER NOT NULL, UNIQUE(key,dedup)
) STRICT;
CREATE INDEX IF NOT EXISTS request_time ON requests(started DESC);
CREATE INDEX IF NOT EXISTS request_project ON requests(project,started DESC);
CREATE INDEX IF NOT EXISTS request_key ON requests(key,started DESC);
CREATE INDEX IF NOT EXISTS request_key_model ON requests(key,model,started DESC);
CREATE INDEX IF NOT EXISTS request_status ON requests(status,started DESC);
CREATE INDEX IF NOT EXISTS request_model ON requests(model,started DESC);
CREATE INDEX IF NOT EXISTS request_channel ON requests(channel,started DESC);
CREATE INDEX IF NOT EXISTS request_pending ON requests(key) WHERE status='pending';
CREATE TABLE IF NOT EXISTS usage_daily (
  project TEXT NOT NULL,key TEXT NOT NULL,model TEXT NOT NULL,accountDay INTEGER NOT NULL,
  charged INTEGER NOT NULL CHECK(charged>=0),hold INTEGER NOT NULL CHECK(hold>=0),
  PRIMARY KEY (key,accountDay,model)
) STRICT;
CREATE INDEX IF NOT EXISTS daily_project ON usage_daily(project,accountDay);
CREATE INDEX IF NOT EXISTS daily_model ON usage_daily(key,model,accountDay);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL,
  detail TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS audit_time ON audit(at DESC);
`;

// These triggers run inside the originating SQLite write transaction. A
// reservation, settlement or refund can never be committed without its rollup.
const rollups = [
  "CREATE TRIGGER IF NOT EXISTS daily_insert AFTER INSERT ON requests BEGIN "+
    "INSERT INTO usage_daily VALUES(NEW.project,NEW.key,NEW.model,NEW.accountDay,NEW.charged,NEW.hold) "+
    "ON CONFLICT(key,accountDay,model) DO UPDATE SET charged=charged+NEW.charged,hold=hold+NEW.hold; END;",
  "CREATE TRIGGER IF NOT EXISTS daily_update AFTER UPDATE OF charged, hold ON requests BEGIN "+
    "UPDATE usage_daily SET charged=charged+(NEW.charged-OLD.charged),hold=hold+(NEW.hold-OLD.hold) "+
    "WHERE key=OLD.key AND model=OLD.model AND accountDay=OLD.accountDay; "+
    "SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'missing usage rollup') END; END;",
  "CREATE TRIGGER IF NOT EXISTS request_identity BEFORE UPDATE OF started,project,key,model,accountDay ON requests BEGIN "+
    "SELECT RAISE(ABORT,'immutable usage dimensions'); END;"
].join('\n');
export class Store {
  constructor({ dir = '.data', master, memory = false, zone = 'Asia/Shanghai' } = {}) {
    if (!memory) mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.vault = vault(memory ? randomBytes(32) : secretKey(dir, master));
    this.path = memory ? null : join(dir, 'niceapi.sqlite');
    this.db = new DatabaseSync(this.path ?? ':memory:');
    this.statements = new Map();
    this.queue = [];
    this.depth = 0;
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
      const v = this.get('PRAGMA user_version').user_version;
      check(v <= 16, '数据版本高于当前程序，请使用匹配版本');
      this.tx(() => {
        this.db.exec(schema);
        if (v===1 && !this.all('PRAGMA table_info(requests)').some(c=>c.name==='outcome')) {
          this.db.exec("ALTER TABLE requests ADD COLUMN outcome TEXT; UPDATE requests SET outcome=CASE WHEN status IN ('ok','failed','partial','cancelled') THEN status WHEN status='review' THEN note END");
        }
        if (v>0 && v<3) {
          this.db.exec("ALTER TABLE channels ADD COLUMN limits TEXT NOT NULL DEFAULT '{}'; ALTER TABLE models ADD COLUMN tuning TEXT NOT NULL DEFAULT '{}'");
        }
        const probe = this.setting('check');
        if (probe) {
          try { check(this.vault.open(probe, 'installation') === 'niceapi', '主密钥不匹配'); }
          catch { throw new Error('主密钥与数据不匹配，请恢复原密钥。'); }
        } else {
          this.set('check', this.vault.seal('niceapi', 'installation'));
          this.set('zone', zone);
          this.run('INSERT INTO projects VALUES(?,?,NULL,1,1,?)', 'default', '默认项目', now());
        }
        this.zone = this.setting('zone');
        dateKey(now(), this.zone);
        if (v>0 && v<4) {
          this.db.function('billing_day',ts=>periodStart(ts,this.zone,'day'));
          this.db.exec("ALTER TABLE requests ADD COLUMN accountDay INTEGER NOT NULL DEFAULT 0; "+
            "UPDATE requests SET accountDay=billing_day(started); INSERT INTO usage_daily "+
            "SELECT project,key,model,accountDay,sum(charged),sum(hold) FROM requests GROUP BY key,accountDay,model");
        }
        this.db.exec(rollups);
        this.db.exec(teamsSchema);
        this.db.exec(securitySchema);
        if (v<5) this.db.exec('DROP TRIGGER IF EXISTS prepaid_move');
        this.db.exec(subscriptionSchema);
        this.db.exec(importSchema);
        this.db.exec(continuitySchema);
        this.db.exec(jobSchema);
        this.db.exec(inventorySchema);
        this.db.exec(alertSchema);
        this.db.exec(calendarSchema);
        this.db.exec(batchSchema);
        serviceRollups(this.db,v);
        refundIndex(this.db,v);
        this.db.exec(monitorSchema);
        installWindows(this.db,v);
        this.db.exec(rewardSchema);
        this.db.exec(commerceSchema);
        this.db.exec('PRAGMA user_version=16');
      });
    } catch (error) { this.close(); throw error; }
  }
  stmt(sql) {
    if (this.statements.has(sql)) return this.statements.get(sql);
    if (this.statements.size >= 320) this.statements.delete(this.statements.keys().next().value);
    const stmt = this.db.prepare(sql);
    this.statements.set(sql, stmt);
    return stmt;
  }
  get(sql, ...args) { return this.stmt(sql).get(...args); }
  all(sql, ...args) { return this.stmt(sql).all(...args); }
  run(sql, ...args) { return this.stmt(sql).run(...args); }
  tx(fn) {
    const nested=this.db.isTransaction;
    const name='w'+this.depth;
    this.db.exec(nested?'SAVEPOINT '+name:'BEGIN IMMEDIATE');
    this.depth++;
    try {
      const out = fn();
      if (out?.then) throw new TypeError('Async operation inside SQLite transaction');
      this.db.exec(nested?'RELEASE '+name:'COMMIT');
      return out;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec(nested?'ROLLBACK TO '+name+'; RELEASE '+name:'ROLLBACK');
      throw error;
    } finally {this.depth--;}
  }
  // One disk sync per event-loop group, even with synchronous=FULL. Savepoints
  // isolate individual validation failures. Resolve only after the outer COMMIT.
  write(fn) {
    return new Promise((resolve,reject)=>{
      if (!this.queue.length) setImmediate(()=>this.flush());
      this.queue.push({fn,resolve,reject});
    });
  }
  flush() {
    const queue=this.queue.splice(0,64);
    if (this.queue.length) setImmediate(()=>this.flush());
    if (!queue.length) return;
    try {
      this.tx(()=>{
        for (const work of queue) {
          try {work.result=this.tx(work.fn);}
          catch (error) {
            if (!this.db.isTransaction) throw error;
            work.error=error;
          }
        }
      });
    } catch (error) {
      for (const work of queue) work.reject(error);
      return;
    }
    for (const work of queue) work.error ? work.reject(work.error) : work.resolve(work.result);
  }
  log(actor, action, subject, detail = {}) {
    this.run('INSERT INTO audit(at,actor,action,subject,detail) VALUES(?,?,?,?,?)', now(), actor, action, subject, json(detail));
  }
  setting(k) { const s = this.get('SELECT value FROM config WHERE key=?', k); return s ? parse(s.value) : null; }
  set(k, v) { this.run('INSERT INTO config VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, json(v)); }
  userCount() { return this.get('SELECT count(*) n FROM users').n; }
  newUser(name, password, role = 'admin', project = null) {
    const uid = id('u');
    this.run('INSERT INTO users VALUES(?,?,?,?,?,1,?)', uid, name, password, role, project, now());
    return uid;
  }
  // Called only when the exclusive process lock has been acquired.
  recover() {
    const ts = now();
    this.tx(() => {
      const changed = this.run("UPDATE requests SET status='review', ended=?,elapsed=?-started,error='restart_unknown' WHERE status='pending' AND NOT EXISTS (SELECT 1 FROM video_tasks j WHERE j.request=requests.id AND j.next IS NOT NULL)", ts, ts).changes;
      if (changed) this.log('system', 'recover', 'requests', { count: changed });
      this.run('DELETE FROM sessions WHERE expires <= ?', ts);
      this.run('DELETE FROM response_links WHERE expires <= ?',ts);
      this.run('DELETE FROM key_grace WHERE expires<=?',ts);
      this.run('DELETE FROM enrollments');
    });
  }
  close() { this.db.close(); }
}
