import { check, choice, integer, record, str } from './lib.js';

// External prices are decimal strings in USD. Persist balances in nanodollars.
// Token rates have six decimal places per million. Accumulate in picodollars
// using BigInt, then round once at the request boundary.
const MAX = 1000000000000000n;
export const fields = ['input', 'read', 'write', 'write1h', 'output'];
function units(value, digits = 6) {
  check(typeof value === 'string' || typeof value === 'number', '请输入十进制价格');
  const s = String(value);
  check(/^(0|[1-9]\d{0,6})(\.\d+)?$/.test(s), '价格须为非负十进制数');
  const [whole, tail = ''] = s.split('.');
  check(tail.length <= digits, '最多保留 ' + digits + ' 位小数');
  return BigInt(whole + tail.padEnd(digits, '0'));
}
function safe(n) {
  check(n >= 0n && n <= MAX, '金额超过单笔上限', 'amount_out_of_range');
  return Number(n);
}
export const nanodollars=value=>units(value,9);
export const budget = value => value == null || value === '' ? null : safe(nanodollars(value));
export function usd(n) {
  if (n == null) return null;
  const signed = BigInt(n);
  const a = signed < 0n ? -signed : signed;
  const fraction = (a % 1000000000n).toString().padStart(9, '0').replace(/0+$/, '');
  return (signed < 0n ? '-' : '') + (a / 1000000000n) + (fraction ? '.' + fraction : '');
}
function canonical(v) {
  const u = units(v);
  check(u <= 1000000000000n, '单价超出范围');
  return (u / 1000000n).toString() + ((u % 1000000n) ? '.' + (u % 1000000n).toString().padStart(6, '0').replace(/0+$/, '') : '');
}
function tokenRate(data) {
  record(data);
  const input = canonical(data.input);
  const write = canonical(data.write ?? input);
  const r = { input, read: canonical(data.read ?? input), write, write1h: canonical(data.write1h ?? write), output: canonical(data.output) };
  check(Object.values(r).some(x => x !== '0'), '全部为零时，请明确选择免费');
  return r;
}
export function price(raw) {
  record(raw);
  const mode = choice(raw.mode, ['tokens', 'request', 'free','variants'], '计价方式');
  if (mode === 'free') return { mode };
  if(mode==='variants'){
    const unit=choice(raw.unit,['image','second'],'规格单价单位');
    const entries=Object.entries(record(raw.values));
    check(entries.length>=1&&entries.length<=64,'请填写 1 至 64 个规格的价格');
    const values={};
    for(const [spec,value] of entries.sort(([a],[b])=>a<b?-1:1)){
      const valid=unit==='image'?/^(?:auto|[1-9]\d{1,4}x[1-9]\d{1,4}):(?:auto|low|medium|high|standard|hd)$/:
        /^(?:480p|720p|1080p|4k):(?:audio|silent)$/;
      check(valid.test(spec),'规格应为尺寸和质量，或分辨率和声音选项');
      const each=canonical(value);
      check(each!=='0','规格单价需大于零，免费模型请单独配置');
      safe(units(each)*1000n*(unit==='second'?30n:1n));
      values[spec]=each;
    }
    return {mode,unit,values};
  }
  if (mode === 'request') {
    const each = canonical(raw.each);
    check(each !== '0', '按次价格需大于零，或者明确选择免费');
    return { mode, each };
  }
  const output = { mode, ...tokenRate(raw) };
  if (raw.tier != null) output.tier = {
    above: integer(record(raw.tier).above, '长上下文门槛', 1, 10000000),
    ...tokenRate(raw.tier)
  };
  return output;
}
export function counts(value) {
  record(value);
  return Object.fromEntries(fields.map(k => [k, integer(value[k] ?? 0, k, 0, 100000000)]));
}
export const totalIn = usage => usage.input + usage.read + usage.write + usage.write1h;

// Versioned variants use an exact lookup. Only admin examples may select a
// sample. Live traffic must derive the SKU from the validated request.
export function selection(rate,spec,quantity=1) {
  if(rate?.mode!=='variants')return rate;
  check(typeof spec==='string'&&Object.hasOwn(rate.values,spec),'此规格未定价，请核对尺寸、质量或音频选项','unpriced_variant',400);
  integer(quantity,'计费数量',rate.unit==='image'?1:4,rate.unit==='image'?1:30);
  return {mode:'variant',unit:rate.unit,spec,quantity,each:rate.values[spec]};
}
export function selectModel(model,spec,quantity) {
  if(model.rate.mode!=='variants')return model;
  return {...model,rate:selection(model.rate,spec,quantity),lanes:model.lanes.map(l=>({...l,cost:selection(l.cost,spec,quantity)}))};
}
export function sampleModel(model,sample={}) {
  if(model.rate.mode!=='variants')return model;
  sample=record(sample??{});
  const spec=sample.spec!=null?str(sample.spec,'价格规格',48):Object.keys(model.rate.values)[0];
  return selectModel(model,spec,model.rate.unit==='image'?1:sample.quantity??5);
}

export function invoice(rate, usage) {
  check(rate.mode!=='variants','计价前需选定具体规格','unpriced_variant');
  if(rate.mode==='variant') {
    const amount=safe(units(rate.each)*1000n*BigInt(rate.quantity));
    return {amount,tier:false,lines:[{kind:rate.unit,spec:rate.spec,quantity:rate.quantity,unit:rate.each,amount}]};
  }
  const u = counts(usage);
  const tier = Boolean(rate.tier && totalIn(u) > rate.tier.above);
  const card = tier ? rate.tier : rate;
  if (rate.mode !== 'tokens') {
    const amount = rate.mode === 'free' ? 0 : safe(units(rate.each) * 1000n);
    return { amount, tier: false, lines: [{ kind: rate.mode, quantity: 1, unit: rate.each ?? '0', amount }] };
  }
  let sum = 0n, billed = 0;
  const lines = [];
  for (const k of fields) {
    if (!u[k]) continue;
    sum += BigInt(u[k]) * units(card[k]);
    const subtotal = safe((sum + 500n) / 1000n);
    lines.push({ kind: k, quantity: u[k], unit: card[k], amount: subtotal - billed });
    billed = subtotal;
  }
  return { amount: billed, tier, lines };
}

// A hold is a customer-side ceiling. Never silently debit above it, even if
// the upstream reports more than the limits in the submitted request.
export function ceiling(rate, input, output) {
  if (rate.mode !== 'tokens') return invoice(rate, {}).amount;
  let max = 0n;
  const choices = rate.tier && input>rate.tier.above ? [rate, rate.tier] : [rate];
  for (const card of choices) {
    const pr = fields.slice(0, 4).reduce((v, k) => units(card[k]) > v ? units(card[k]) : v, 0n);
    const bound=card===rate && rate.tier ? Math.min(input,rate.tier.above) : input;
    const exposure = BigInt(bound) * pr + BigInt(output) * units(card.output);
    if (exposure > max) max = exposure;
  }
  return safe((max + 999n) / 1000n);
}

export function readUsage(family, data) {
  if (!data || typeof data !== 'object') return null;
  const u = data.billing_usage && typeof data.billing_usage === 'object' ? data.billing_usage : data;
  const valid = v => Number.isSafeInteger(v) && v >= 0 && v <= 100000000;
  let input, output, read, write, write1h;
  if (family === 'anthropic') {
    input = u.input_tokens; output = u.output_tokens; read = u.cache_read_input_tokens ?? 0;
    write1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const total = u.cache_creation_input_tokens;
    if (total != null && !valid(total)) return null;
    write = total != null ? total - write1h : (u.cache_creation?.ephemeral_5m_input_tokens ?? 0);
  } else if (family === 'gemini') {
    const prompt = u.promptTokenCount;
    read = u.cachedContentTokenCount ?? 0;
    if (![prompt, read, u.candidatesTokenCount ?? 0, u.thoughtsTokenCount ?? 0, u.toolUsePromptTokenCount ?? 0].every(valid)) return null;
    input = prompt - read + (u.toolUsePromptTokenCount ?? 0);
    output = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
  } else {
    const prompt = u.prompt_tokens ?? u.input_tokens;
    const details = u.prompt_tokens_details ?? u.input_tokens_details ?? {};
    read = details.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cache_read_input_tokens ?? 0;
    write = details.cache_creation_tokens ?? u.cache_creation_input_tokens ?? 0;
    if (![prompt, read, write].every(valid)) return null;
    input = prompt - read - write;
    output = u.completion_tokens ?? u.output_tokens ?? (family === 'embedding' ? 0 : undefined);
  }
  const result = { input, read, write: write ?? 0, write1h: write1h ?? 0, output };
  return Object.values(result).every(valid) ? result : null;
}
