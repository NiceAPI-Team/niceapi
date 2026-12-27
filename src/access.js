import { check, str, integer, flag, choice, uniq, list, record, now, rand, sha, id, json, parse, modelName, periodStart } from './lib.js';
import { budget, usd } from './money.js';
import { current, exists } from './catalog.js';
import { spent } from './ledger.js';
import { projectRules, setRules, wallet } from './teams.js';
import { subscription } from './subscriptions.js';

export function admin(user) { check(user.role === 'admin', '需要管理员权限', 'forbidden', 403); }
export function scope(user, project) {
  check(user.role === 'admin' || (project && user.project === project), '项目权限不足', 'forbidden', 403);
}
export function canEditKeys(user) {
  check(user.role !== 'viewer', '只读成员无法管理密钥', 'forbidden', 403);
}
export function projects(db, user) {
  const from = periodStart(now(), db.zone);
  const rows = user.role === 'admin' ? db.all('SELECT * FROM projects ORDER BY created') : db.all('SELECT * FROM projects WHERE id=?', user.project);
  return rows.map(p => ({ ...p, enabled: !!p.enabled, ...spent(db, 'project=?', [p.id], from),...projectRules(db,p.id),wallet:wallet(db,p.id),subscription:subscription(db,p.id) }));
}
export function saveProject(db, user, data, pid) {
  admin(user);
  const old = pid ? exists(db.get('SELECT * FROM projects WHERE id=?', pid), '项目') : null;
  current(old, data);
  const name = str(data.name, '项目名称');
  const amount = budget(data.budget);
  const project = pid || id('p');
  const enabled = +flag(data.enabled);
  return db.tx(() => {
    if (old) db.run('UPDATE projects SET name=?,budget=?,enabled=?,version=version+1 WHERE id=?', name, amount, enabled, pid);
    else db.run('INSERT INTO projects VALUES(?,?,?,?,1,?)', project, name, amount, enabled, now());
    const rules=setRules(db,project,data);
    db.log(user.name, old ? 'project.update' : 'project.create', project, { name, before: usd(old?.budget), budget: usd(amount), enabled: !!enabled, rules });
    return { id: project };
  });
}

export function listKeys(db, user) {
  const cond = user.role === 'admin' ? '' : ' WHERE project=?';
  const rows = db.all('SELECT id,name,project,prefix,models,budget,period,modelCaps,rpm,parallel,expires,enabled,version,created,revoked,lastUsed FROM keys' + cond + ' ORDER BY created DESC', ...(cond ? [user.project] : []));
  const ts = now();
  const starts = { lifetime: 0, month: periodStart(ts, db.zone), day: periodStart(ts, db.zone, 'day') };
  return rows.map(k => ({ ...k, models: parse(k.models), modelCaps: parse(k.modelCaps), enabled: !!k.enabled, ...spent(db, 'key=?', [k.id], starts[k.period]) }));
}
export function saveKey(db, user, data, kid) {
  canEditKeys(user);
  const old = kid ? exists(db.get('SELECT * FROM keys WHERE id=? AND revoked IS NULL', kid), '密钥') : null;
  const project = old?.project ?? str(data.project, '项目');
  scope(user, project);
  current(old, data);
  exists(db.get('SELECT id FROM projects WHERE id=? AND enabled=1', project), '可用项目');
  const name = str(data.name, '密钥名称');
  const models = uniq(list(data.models ?? [], 500, '允许模型').map(modelName), '模型');
  const caps = {};
  for (const [k, v] of Object.entries(record(data.modelCaps ?? {}))) {
    check(!models.length || models.includes(k), '模型子预算需属于可用模型');
    caps[modelName(k)] = budget(v);
  }
  check(Object.keys(caps).length <= 200, '模型子预算最多 200 项');
  const allowed=projectRules(db,project).models;
  for (const m of new Set([...models, ...Object.keys(caps)])) {
    check(!allowed.length || allowed.includes(m),'模型不在该项目的授权范围内');
    exists(db.get('SELECT name FROM models WHERE name=? AND archived=0', m), '模型 ' + m);
  }
  const period = choice(data.period ?? 'month', ['month','day','lifetime'], '预算周期');
  const limit = budget(data.budget);
  const parallel = integer(data.parallel ?? 8, '并发上限', 1, 256);
  const rpm = integer(data.rpm ?? 60, '每分钟请求数', 1, 100000);
  const expires = data.expires == null ? null : integer(data.expires, '有效期', 1, 8640000000000000);
  const enabled = +flag(data.enabled);
  const key = kid ?? id('k');
  const plain = old ? null : 'nk_' + rand(32);
  return db.tx(() => {
    if (old) db.run('UPDATE keys SET name=?,models=?,budget=?,period=?,modelCaps=?,rpm=?,parallel=?,expires=?,enabled=?,version=version+1 WHERE id=?',
      name, json(models), limit, period, json(caps), rpm, parallel, expires, enabled, key);
    else db.run('INSERT INTO keys(id,name,project,hash,prefix,models,budget,period,modelCaps,rpm,parallel,expires,enabled,version,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)',
      key, name, project, sha(plain), plain.slice(0, 10), json(models), limit, period, json(caps), rpm, parallel, expires, enabled, now());
    db.log(user.name, old ? 'key.update' : 'key.create', key, { project, name, enabled: !!enabled, budget: usd(limit), period, models });
    return { id: key, token: plain };
  });
}
export function changeSecret(db, user, kid, data, rotate) {
  canEditKeys(user);
  const old = exists(db.get('SELECT * FROM keys WHERE id=? AND revoked IS NULL', kid));
  scope(user, old.project);
  current(old, data);
  const plain = rotate ? 'nk_' + rand(32) : null;
  return db.tx(() => {
    if (rotate) db.run('UPDATE keys SET hash=?,prefix=?,version=version+1 WHERE id=?', sha(plain), plain.slice(0, 10), kid);
    else db.run('UPDATE keys SET enabled=0,revoked=?,version=version+1 WHERE id=?', now(), kid);
    db.log(user.name, rotate ? 'key.rotate' : 'key.revoke', kid, { project: old.project });
    return { id: kid, token: plain };
  });
}
