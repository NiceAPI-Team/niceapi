import { Fault, check, id, integer, str, now, json, parse, periodStart, sha } from './lib.js';
import { counts, totalIn, invoice, ceiling, budget, usd } from './money.js';
import { projectRules, permitted } from './teams.js';
import {funding,reserveCoverage} from './subscriptions.js';
import {accountWindows,captions,narrowest} from './windows.js';
export {spent} from './windows.js';
import { enforceSource } from './policy.js';

// One read path for admission, the sandbox, API estimates and batch previews.
// A subscription hard limit counts the whole request including wallet money.
const origin={project:'项目',project_key:'项目规定的单密钥',key:'密钥',model:'模型',subscription:'套餐'};
export function budgetForecast(db,key,name,ts=now()){
  const funds=funding(db,key,ts);
  const limits=accountWindows(db,key,name,ts);
  if(funds.s?.active)limits.push(...funds.s.windows);
  const hard=narrowest(limits);
  let binding=hard;
  if(funds.available!=null&&(!hard||funds.available<hard.remaining)){
    binding={source:funds.paused?'expired':funds.s?.active&&funds.billing!=='wallet'?(funds.wallet?'plan_wallet':'plan'):'wallet',
      remaining:funds.available,period:funds.s?.terms?.cycle??null,until:funds.s?.end??null};
  }
  const constraint=binding?{scope:binding.source,period:binding.period,reset_ms:binding.until}:null;
  return {funds,hard,available:binding?.remaining??null,constraint};
}
function allowBudget(report,amount){
  const {hard,funds,constraint}=report;
  check(!funds.paused,funds.reason||'项目套餐已到期，服务暂停','subscription_expired',403);
  if(hard&&amount>hard.remaining&&(funds.available==null||hard.remaining<=funds.available)){
    const name=origin[hard.source]+(hard.period==='lifetime'&&hard.source==='subscription'?'整期':captions[hard.period]);
    throw new Fault(402,'budget_exceeded',name+'预算不足以预留本次上限',
      {limit:hard.limit,available:hard.remaining,required:amount,constraint});
  }
  if(funds.available!=null&&amount>funds.available)
    throw new Fault(402,funds.s?.active?'subscription_limit':'insufficient_balance',
      funds.s?.active?'本期套餐与可用补差额度不足':'项目余额不足以预留本次请求上限',
      {available:funds.available,required:amount,constraint});
}
export function authorise(db, token, address) {
  check(typeof token === 'string' && /^nk_[\w-]{30,90}$/.test(token), '缺少有效的访问密钥', 'invalid_api_key', 401);
  return authoriseDigest(db,sha(token),address);
}
// Background work revalidates the exact submitted credential, never its replacement.
export function authoriseDigest(db,digest,address) {
  const base='SELECT k.*,p.budget projectBudget,p.enabled projectActive FROM keys k JOIN projects p ON p.id=k.project';
  let k=db.get(base+' WHERE k.hash=?',digest);
  let grace;
  if(!k) {
    grace=db.get('SELECT key,expires,prefix FROM key_grace WHERE hash=? AND expires>?',digest,now());
    if(grace)k=db.get(base+' WHERE k.id=?',grace.key);
  }
  check(k && k.enabled && !k.revoked && k.projectActive && (k.expires === null || k.expires > now()), '密钥无效、过期或已停用', 'invalid_api_key', 401);
  const rules=projectRules(db,k.project);
  enforceSource(rules.protection,address);
  check(!rules.expires||rules.expires>now(),'项目服务已到期','project_expired',403);
  return { ...k, windows:parse(k.windows), models: parse(k.models), modelCaps: parse(k.modelCaps), projectModels:rules.models, rules,grace };
}
export function admit(db, { key, model, endpoint, stream, input, output, idem, requestId = id('req') }) {
  const ts = now();
  const amount = ceiling(model.rate, input, output);
  const dedup = idem ? sha(str(idem, 'Idempotency-Key', 160)) : null;
  return db.tx(() => {
    check(permitted(key,model.name),'模型不在密钥或项目范围内','model_not_found',404);
    if (key.rules?.parallel) check(db.get("SELECT count(*) n FROM requests WHERE project=? AND status='pending'",key.project).n<key.rules.parallel,'项目并发数已达上限','project_concurrency',429);
    if (key.rules?.rpm) check(db.get('SELECT count(*) n FROM requests WHERE project=? AND started>?',key.project,ts-60000).n<key.rules.rpm,'项目请求频率已达上限','project_rate_limit',429);
    if (dedup) {
      const old = db.get('SELECT id,status FROM requests WHERE key=? AND dedup=?', key.id, dedup);
      if (old) throw new Fault(409, 'duplicate_request', '该幂等标识已使用，原请求 ' + old.id, { original: old.id });
    }
    const load = db.get("SELECT count(*) n FROM requests WHERE key=? AND status='pending'", key.id);
    check(load.n < key.parallel, '密钥并发数已达上限', 'concurrency_limit', 429);
    const recent = db.get('SELECT count(*) n FROM requests WHERE key=? AND started>?', key.id, ts - 60000);
    check(recent.n < key.rpm, '每分钟请求次数已达上限', 'rate_limit', 429);
    const report=budgetForecast(db,key,model.name,ts);
    allowBudget(report,amount);
    db.run("INSERT INTO requests(id,started,key,project,model,endpoint,stream,status,hold,reserved,price,rate,dedup,accountDay) VALUES(?,?,?,?,?,?,?,'pending',?,?,?,?,?,?)",
      requestId, ts, key.id, key.project, model.name, endpoint, +stream, amount, amount, model.priceId, json(model.rate), dedup,periodStart(ts,db.zone,'day'));
    reserveCoverage(db,key,requestId,amount,ts,report.funds);
    db.run('UPDATE keys SET lastUsed=? WHERE id=?', ts, key.id);
    if(key.grace)check(db.run('UPDATE key_grace SET lastUsed=?,accepted=accepted+1 WHERE key=? AND expires>? AND expires=?',ts,key.id,ts,key.grace.expires).changes===1,
      '旧密钥过渡期已结束','invalid_api_key',401);
    return { requestId, ts, amount, rate: model.rate };
  });
}

function receipt(rate, usage, reserved) {
  const due = invoice(rate, usage);
  return { ...due, amount: Math.min(reserved, due.amount), uncovered: Math.max(0, due.amount - reserved), reserved };
}

// A provider can omit usage, or upstream acceptance can be ambiguous. Keep
// a visible hold in that case. Never convert an estimate into an actual debit.
export function complete(db, ticket, result) {
  const { requestId, rate, amount, ts } = ticket;
  const { channel, upstream, returned, trail = [], error, code, ttft, usage, wholesale } = result;
  const successful = result.status === 'ok';
  const billable = successful || result.delivered;
  const uncertain = result.uncertain && !usage;
  const needsUsage = rate.mode === 'tokens' && billable && !usage;
  let review = !!result.forceReview || needsUsage || (uncertain && amount > 0);
  const actual = usage ? counts(usage) : null;
  let detail=null, cost=null, issue;
  try {
    if (wholesale && (actual || (wholesale.mode !== 'tokens' && successful))) cost=invoice(wholesale,actual??{}).amount;
    if (billable && !review) detail=receipt(rate,actual??{},amount);
  } catch (e) {
    if (e.code!=='amount_out_of_range') throw e;
    // Implausible vendor totals need review. They must not occupy a pending
    // concurrency slot, debit the wallet or cause the client to retry.
    review=true;
    issue='amount_out_of_range';
  }
  const state = review ? 'review' : result.status;
  const ended = now();
  const changed = db.run('UPDATE requests SET ended=?,provider=?,channel=?,upstream=?,returned=?,status=?,http=?,error=?,hold=?,charged=?,cost=?,wholesale=?,usage=?,receipt=?,trail=?,input=?,output=?,cached=?,elapsed=?,ttft=?,outcome=? WHERE id=? AND status=?',
    ended, channel?.provider ?? null, channel?.id ?? null, upstream ?? null, returned ?? null, state, code ?? null,
    error ?? issue ?? (review ? 'missing_usage' : null), review ? amount : 0, detail?.amount ?? 0, cost, wholesale ? json(wholesale) : null,
    actual ? json(actual) : null, detail ? json(detail) : null, json(trail), actual ? totalIn(actual) : 0, actual?.output ?? 0, actual?.read ?? 0,
    ended - ts, ttft ?? null, result.status, requestId, 'pending').changes;
  check(changed === 1, '请求已完成，无法重复结算', 'already_settled', 409);
  return { status: state, charged: detail?.amount ?? 0, held: review ? amount : 0 };
}

export function reconcile(db, actor, requestId, input) {
  const note = str(input.note, '核对依据', 260, 2);
  return db.tx(() => {
    const row = db.get('SELECT * FROM requests WHERE id=?', requestId);
    check(row?.status === 'review', '该请求无需核对或已处理', 'already_settled', 409);
    check(['release', 'confirm'].includes(input.action), '请选择释放或确认用量');
    const release = input.action === 'release';
    const data = release ? null : counts(input.usage);
    const detail = release ? null : receipt(parse(row.rate), data, row.reserved);
    const charge = detail?.amount ?? 0;
    const cost = data && row.wholesale ? invoice(parse(row.wholesale), data).amount : null;
    db.run("UPDATE requests SET status=?,hold=0,charged=?,cost=?,usage=?,receipt=?,input=?,output=?,cached=?,note=? WHERE id=? AND status='review'",
      release ? 'released' : 'confirmed', charge, cost, data ? json(data) : null, detail ? json(detail) : null, data ? totalIn(data) : 0, data?.output ?? 0, data?.read ?? 0, note, requestId);
    db.log(actor, 'review.' + input.action, requestId, { note, charged: usd(charge), reserved: usd(row.reserved), original: row.outcome });
    return { charged: charge, released: row.hold - charge };
  });
}

// Credits are explicit, linked to an existing receipt, and cannot exceed it.
export function refund(db, actor, requestId, input) {
  const note = str(input.note, '退款原因', 260, 2);
  const amount = budget(input.amount);
  check(amount > 0, '退款金额必须大于零');
  return db.tx(() => {
    const row = db.get('SELECT * FROM requests WHERE id=?', requestId);
    check(row && row.charged === integer(input.expected, '原实付', 0, 1e15), '记录已变动，请刷新', 'conflict', 409);
    check(row.charged >= amount, '退款不能超过实付');
    const bill = parse(row.receipt);
    const at=now(),refundId=id('rf');
    bill.credits = [...(bill.credits || []), { amount, note, at }];
    db.run('UPDATE requests SET charged=charged-?,receipt=? WHERE id=?', amount, json(bill), requestId);
    db.run('INSERT INTO refunds VALUES(?,?,?,?,?)',refundId,requestId,bill.credits.length-1,at,amount);
    db.log(actor, 'request.refund', requestId, { note, amount: usd(amount), refundId });
    return { charged: row.charged - amount, refundId };
  });
}
