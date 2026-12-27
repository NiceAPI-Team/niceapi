import { check, choice, integer, record, str, flag, id, list, uniq, modelName, now, json, parse } from './lib.js';
import { price, invoice, counts, usd, selection, sampleModel } from './money.js';
import { baseURL } from './transport.js';
import { thresholds } from './performance.js';
import { modelKinds, flatKinds } from './protocol.js';
import { permitted } from './teams.js';
import { constraints } from './capabilities.js';
import { allowedChannel } from './policy.js';
import { policies,priced,hasCost } from './preferences.js';
import {formats} from './openai-format.js';

export function exists(row, name = '记录') {
  check(row, name + '不存在', 'not_found', 404);
  return row;
}
export function current(old, data) {
  check(Number(data.version ?? 0) === (old?.version ?? 0), '内容已经变化，请刷新后重试', 'conflict', 409);
}

export function saveChannel(ctx, actor, data, cid) {
  const { db, allow } = ctx;
  const old = cid ? exists(db.get('SELECT * FROM channels WHERE id=? AND archived=0', cid), '渠道') : null;
  current(old, data);
  const name = str(data.name, '渠道名称');
  const url = baseURL(data.url, allow);
  const provider = choice(data.provider, ['openai','anthropic','gemini'], '协议');
  const timeout = integer(data.timeout ?? 90, '超时', 2, 600);
  const parallel = integer(data.parallel ?? 32, '并发上限', 1, 512);
  const cap = record(data.limits ?? (old?parse(old.limits):{}));
  const limits = json({rpm:integer(cap.rpm??0,'渠道 RPM',0,1000000),tpm:integer(cap.tpm??0,'渠道 TPM',0,1000000000)});
  const enabled = +flag(data.enabled);
  const channel = cid || id('ch');
  if (ctx.demo) check(allow.has(new URL(url).origin), '演示环境仅允许内置模拟渠道', 'demo_only', 403);
  check(!old || old.provider === provider || !linkedModels(db, channel).length, '该渠道已关联模型，请先移除路由再切换协议');
  let secret = old?.secret;
  if (data.apiKey || data.noKey === true) {
    const raw = data.noKey === true ? '' : str(data.apiKey, '上游密钥', 8192);
    check(/^[\x21-\x7e]*$/.test(raw), '密钥必须为可打印 ASCII 字符');
    check(!ctx.demo || !raw, '演示环境请勿填写任何真实密钥');
    if(!old?.secret||old.url!==url||old.provider!==provider||db.vault.open(old.secret,channel)!==raw)secret=db.vault.seal(raw,channel);
  } else {
    check(!old || old.secret,'迁入渠道请先填写凭据，或明确选择无需认证','credential_required');
    check(secret && old.url === url && old.provider === provider, '新建或更改上游时请重新填写密钥，或明确选择无需认证');
  }
  return db.tx(() => {
    if (old) db.run('UPDATE channels SET name=?,provider=?,url=?,secret=?,enabled=?,timeout=?,parallel=?,version=version+1 WHERE id=?', name, provider, url, secret, enabled, timeout, parallel, channel);
    else db.run('INSERT INTO channels(id,name,provider,url,secret,enabled,timeout,parallel,version,created) VALUES(?,?,?,?,?,?,?,?,1,?)', channel, name, provider, url, secret, enabled, timeout, parallel, now());
    db.run('UPDATE channels SET limits=? WHERE id=?',limits,channel);
    db.log(actor, old ? 'channel.update' : 'channel.create', channel, { name, enabled: !!enabled, provider, credentialsChanged: secret !== old?.secret });
    if (old && (old.url!==url || old.secret!==secret || old.provider!==provider || !old.enabled && enabled)) {
      db.set('channel_epoch:'+channel,old.version+1);
      db.run('DELETE FROM response_links WHERE channel=?',channel);
      db.run('DELETE FROM inventory WHERE channel=? AND minutes=0',channel);
      db.run("UPDATE inventory SET revision=revision+1,checked=NULL,latency=NULL,error=NULL,failures=0,confirmed=NULL,latest=NULL,added=0,removed=0,history='[]',items=NULL,due=?+minutes*60000 WHERE channel=?",now(),channel);
      ctx.router.clear(channel);
    }
    if(old)ctx.checks?.schedule();
    return { id: channel };
  });
}
function linkedModels(db, cid) {
  const active=db.all('SELECT name,lanes FROM models WHERE archived=0').filter(row=>parse(row.lanes).some(l=>l.channel===cid));
  const drafts=db.all('SELECT name,spec FROM model_drafts').filter(row=>parse(row.spec).lanes.some(l=>l.channel===cid));
  return [...active,...drafts].map(m=>m.name);
}
export function archiveChannel(db, actor, cid, data) {
  const old = exists(db.get('SELECT * FROM channels WHERE id=? AND archived=0', cid));
  current(old, data);
  const linked = linkedModels(db, cid);
  check(!linked.length, '仍在以下模型的路由中，请先解除关联 · ' + linked.join(', '));
  check(!db.all("SELECT value FROM config WHERE key LIKE 'policy:%'").some(r=>parse(r.value)?.channels?.includes(cid)),'该渠道仍在项目允许范围内，请在项目设置中解除关联');
  db.tx(() => {
    db.run('DELETE FROM inventory WHERE channel=?',cid);
    db.run('DELETE FROM response_links WHERE channel=?',cid);
    db.run("UPDATE channels SET enabled=0,archived=1,secret='',name=name||' / '||id,version=version+1 WHERE id=?", cid);
    db.log(actor, 'channel.archive', cid, { name: old.name });
  });
}

export const modelSelect = 'SELECT m.*,p.id priceId,p.rate FROM models m JOIN prices p ON p.id=(SELECT id FROM prices WHERE model=m.name ORDER BY id DESC LIMIT 1)';
function unpack(row) {
  return { ...row, enabled: !!row.enabled, rate: parse(row.rate), lanes: parse(row.lanes), tuning:thresholds(parse(row.tuning)) };
}
export function models(db) {
  return db.all(modelSelect + ' WHERE m.archived=0 ORDER BY m.name').map(unpack);
}
export function getModel(db, name) {
  const row = db.get(modelSelect + ' WHERE m.name=? AND m.archived=0', name);
  return row && unpack(row);
}
export function validateModel(db, data, previous) {
  record(data);
  const name = modelName(data.name);
  const kind = choice(data.kind ?? 'chat', modelKinds, '模型类型');
  check(!previous || previous.kind === kind, '已有模型不能更换类型');
  const policy = choice(data.policy ?? 'adaptive', policies, '选路偏好');
  const tuning = thresholds(data.tuning ?? previous?.tuning);
  const rate = price(data.rate);
  if(rate.mode==='variants')check(rate.unit==='image'?['image','imageEdit'].includes(kind):kind==='video','规格价表应匹配图片或视频模型');
  if (flatKinds.has(kind)) check(rate.mode !== 'tokens', '此类模型请选择按请求计价或免费');
  const lanes = list(data.lanes, 32, '渠道线路').map(raw => {
    record(raw);
    const channel = str(raw.channel, '渠道');
    const target = exists(db.get('SELECT provider,enabled FROM channels WHERE id=? AND archived=0', channel), '渠道');
    check(kind === 'chat' || target.provider === 'openai' || kind==='embedding' && target.provider==='gemini', '此类模型需要 OpenAI 兼容渠道');
    const upstream = modelName(raw.upstream);
    if (target.provider === 'gemini') check(/^[\w.-]+$/.test(upstream), 'Gemini 请只填不带路径的模型名');
    const cost = raw.cost != null ? price(raw.cost) : null;
    if(cost?.mode==='variants'){
      check(rate.mode==='variants'&&cost.unit===rate.unit,'按规格采购时需配置同类型对外规格价表');
      check(Object.keys(rate.values).every(k=>Object.hasOwn(cost.values,k)),'该线路缺少部分在售规格对应的采购单价');
    }
    check(!cost || !flatKinds.has(kind) || cost.mode !== 'tokens', '此类模型的采购成本需按请求计算');
    const dialect=choice(raw.dialect??'native',formats,'上游对话协议');
    check(dialect==='native'||kind==='chat'&&target.provider==='openai','仅 OpenAI 兼容的对话线路可指定转换协议');
    return { ...(dialect==='native'?{}:{dialect}), channel, upstream, priority: integer(raw.priority ?? 1, '优先级', 1, 1000), weight: integer(raw.weight ?? 100, '权重', 0, 10000), cost,
      constraints:constraints(raw.constraints) };
  });
  uniq(lanes.map(l => l.channel), '同一模型的渠道');
  const enabled = flag(data.enabled);
  check(!enabled || lanes.some(l => l.weight), '发布前需有至少一条权重大于零的线路');
  check(!priced(policy) || hasCost({lanes}), '按成本选路需要填写每条可用线路的采购单价');
  return { name, kind, policy, rate, enabled, lanes, tuning,
    attempts: integer(data.attempts ?? 2, '最多尝试次数', 1, 8),
    maxOutput: integer(data.maxOutput ?? 4096, '输出上限', 1, 1000000) };
}
function replay(db,old,model,limit) {
  if (!old) return null;
  const rows=db.all("SELECT usage,rate,cost FROM requests WHERE model=? AND started>=? AND receipt IS NOT NULL AND endpoint NOT IN ('countMessages','countResponses','countGenerate') AND status NOT IN ('released','review') ORDER BY started DESC LIMIT ?",old.name,now()-7*86400000,limit+1);
  const result={matched:0,skipped:0,more:rows.length>limit,before:0,after:0,knownCost:0,knownSale:0,withCosts:0};
  for (const row of rows.slice(0,limit)) {
    if (!row.usage && (old.rate.mode==='tokens'||model.rate.mode==='tokens')) {result.skipped++;continue;}
    const usage=row.usage?parse(row.usage):{};
    const {spec,quantity}=parse(row.rate);
    if([old,model].some(m=>m.rate.mode==='variants'&&(!spec||!Object.hasOwn(m.rate.values,spec)))){result.skipped++;continue;}
    const a=invoice(selection(old.rate,spec,quantity),usage).amount,b=invoice(selection(model.rate,spec,quantity),usage).amount;
    check(Number.isSafeInteger(result.before+a) && Number.isSafeInteger(result.after+b),'估算金额过大，请减小单价');
    result.before+=a;result.after+=b;result.matched++;
    if(row.cost!=null){
      check(Number.isSafeInteger(result.knownCost+row.cost),'历史采购金额过大，请缩小回放范围');
      result.knownCost+=row.cost;result.knownSale+=b;result.withCosts++;
    }
  }
  return result;
}
export function batch(db, actor, input, preview = false) {
  const rows = list(input.models, 200, '模型');
  check(rows.length, '没有需要保存的模型');
  const reason = str(input.reason || '更新模型', '变更说明', 140);
  const sample = counts(input.sample ?? { input: 1000, output: 300 });
  return db.tx(() => {
    const changes = rows.map(raw => {
      const name = modelName(record(raw).name);
      const old = getModel(db, name);
      current(old, raw);
      const model = validateModel(db, raw, old);
      const priceChanged = json(old?.rate) !== json(model.rate);
      const offer=sampleModel(model,input.sample);
      const match=old?.rate.mode!=='variants'||Object.hasOwn(old.rate.values,offer.rate.spec);
      const before=old&&match?invoice(selection(old.rate,offer.rate.spec,offer.rate.quantity),sample).amount:null;
      const after=invoice(offer.rate,sample);
      const history=preview && priceChanged?replay(db,old,model,Math.floor(2000/rows.length)):null;
      const warnings=[];
      if (model.enabled && !model.lanes.some(l=>l.weight>0 && db.get('SELECT enabled FROM channels WHERE id=?',l.channel)?.enabled)) warnings.push('所有线路均不可用');
      if(!match)warnings.push('旧价表缺少相同规格，已跳过单笔对比');
      if(history?.skipped)warnings.push('历史中有 '+history.skipped+' 笔缺少可比规格或用量，已跳过');
      if (offer.lanes.some(l=>l.weight>0 && l.cost && invoice(l.cost,sample).amount>after.amount)) warnings.push('本次样例中有线路采购成本高于售价');
      if(model.rate.mode==='variants'){
        const removed=Object.keys(old?.rate.values||{}).filter(k=>!Object.hasOwn(model.rate.values,k));
        if(removed.length)warnings.push('移除 '+removed.length+' 项规格，后续请求将被拒绝');
        const losses=Object.keys(model.rate.values).filter(k=>{
          const m=sampleModel(model,{spec:k,quantity:4});
          return m.lanes.some(l=>l.weight&&l.cost&&invoice(l.cost,{}).amount>invoice(m.rate,{}).amount);
        });
        if(losses.length)warnings.push('存在售价低于采购成本的规格 '+losses.join('、'));
      }
      if (old?.enabled && !model.enabled) warnings.push('将暂停该模型的新请求');
      if (old && old.rate.mode!==model.rate.mode) warnings.push('计费方式发生变化');
      check(!db.get('SELECT archived FROM models WHERE name=?', name)?.archived, '该模型已归档，请使用新标识以免旧密钥获得新权限');
      if (!preview) {
        const { kind, policy, attempts, maxOutput, lanes, enabled, rate } = model;
        if (old) db.run('UPDATE models SET policy=?,attempts=?,maxOutput=?,lanes=?,enabled=?,version=version+1 WHERE name=?',
          policy, attempts, maxOutput, json(lanes), +enabled, name);
        else db.run('INSERT INTO models(name,kind,policy,attempts,maxOutput,lanes,enabled,version,created) VALUES(?,?,?,?,?,?,?,1,?)',
          name, kind, policy, attempts, maxOutput, json(lanes), +enabled, now());
        db.run('UPDATE models SET tuning=? WHERE name=?',json(model.tuning),name);
        if(!model.tuning.continuationHours)db.run('DELETE FROM response_links WHERE model=?',name);
        if (!old) db.run('DELETE FROM model_drafts WHERE name=?',name);
        if (priceChanged) db.run('INSERT INTO prices(model,rate,at,actor,reason) VALUES(?,?,?,?,?)', name, json(rate), now(), actor, reason);
        db.run('INSERT INTO model_versions VALUES(?,?,?,?,?,?)',name,(old?.version??0)+1,json(model),now(),actor,reason);
        db.log(actor, old ? 'model.update' : 'model.create', name, { priceChanged, reason, policy, enabled, lanes: lanes.length, version: (old?.version ?? 0) + 1 });
      }
      return { name, priceChanged, history, warnings, before, after: after.amount, delta: before == null ? null : after.amount - before, lines: after.lines, tier: after.tier, version: old?.version ?? 0 };
    });
    uniq(changes.map(x => x.name), '模型');
    return { changes, sample, preview };
  });
}
export function rollback(db, actor, data) {
  const model = exists(getModel(db, modelName(data.name)), '模型');
  current(model, data);
  const entry = exists(db.get('SELECT * FROM prices WHERE id=? AND model=?', integer(data.priceId, '价格版本', 1, 2e9), model.name), '价格版本');
  return batch(db, actor, { models: [{ ...model, rate: parse(entry.rate) }], reason: '恢复价格版本 #' + entry.id });
}
export function archiveModel(db, actor, data) {
  const model = exists(getModel(db, modelName(data.name)), '模型');
  current(model, data);
  db.tx(() => {
    db.run('UPDATE models SET archived=1,enabled=0,version=version+1 WHERE name=?', model.name);
    db.run('DELETE FROM response_links WHERE model=?',model.name);
    db.log(actor, 'model.archive', model.name);
  });
}
export function listChannels(ctx) {
  return ctx.db.all("SELECT id,name,provider,url,enabled,timeout,parallel,version,created,limits,secret='' AS missing,(SELECT root FROM pool_members WHERE channel=id) pool FROM channels WHERE archived=0 ORDER BY created").map(c => ({
    ...c, enabled: !!c.enabled, missing:!!c.missing,limits:parse(c.limits), health: ctx.router.health(c.id)
  }));
}
export function expandLanes(db, model) {
  return model.lanes.map(l => {
    const target = db.get('SELECT * FROM channels WHERE id=? AND archived=0', l.channel);
    if (target) target.limits = parse(target.limits);
    return {...l,target};
  });
}
export function visibleModels(db, key) {
  const live = new Set(db.all('SELECT id FROM channels WHERE enabled=1 AND archived=0').map(c => c.id));
  return models(db).filter(m => m.enabled && permitted(key,m.name) && m.lanes.some(l => l.weight > 0 && live.has(l.channel)&&allowedChannel(key,l.channel)));
}
