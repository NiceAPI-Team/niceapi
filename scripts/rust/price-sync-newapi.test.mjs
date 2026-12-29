import assert from 'node:assert/strict'
import test from 'node:test'
import { adjustment } from '../../web/src/price-convert-data.ts'
import {
  canEstimate,
  compareQuote,
  migrateCatalog,
  parseCatalog,
  snapshot,
  suggestion,
  trial,
  trialRate,
  warnings,
} from '../../web/src/price-sync-data.ts'

// Synthetic public responses only. No application credentials, servers or network.
const sample = {
  model_name: 'claude-demo',
  quota_type: 0,
  model_ratio: 1,
  model_price: 0,
  completion_ratio: 3,
  cache_ratio: 0.1,
  create_cache_ratio: 1.25,
  enable_groups: ['normal', 'club'],
  supported_endpoint_types: ['anthropic'],
}
const fixed = {
  model_name: 'fixed-demo',
  quota_type: 1,
  model_price: 0.025,
  model_ratio: 0,
  completion_ratio: 0,
  enable_groups: ['all'],
  supported_endpoint_types: ['openai'],
}
const pricing = (items, extra = {}) =>
  JSON.stringify({ success: true, data: items, group_ratio: { normal: 1, club: 0.8 }, ...extra })
const table = (data) => JSON.stringify({ success: true, message: '', data })
const base = { quota: '500000', group: 'base' }
const club = { ...base, group: 'g:club' }
const imported = (payload, selection = base) => migrateCatalog(parseCatalog(payload), selection)
const alias = {
  name: 'alias',
  kind: 'chat',
  version: 7,
  priceId: 10,
  lanes: [{ weight: 1, upstream: sample.model_name }],
  rate: {
    mode: 'tokens',
    input: '2.8',
    output: '6.5',
    read: '0.3',
    write: '4.5',
    write1h: '6',
    batch: { bps: 6000, cache: 'normal' },
    extra: { reasoning: '9' },
    fees: { minimum: '0.001' },
    serviceBps: { fast: 10500 },
    schedule: { zone: 'UTC', peak: { mode: 'tokens', input: '5', output: '8' } },
  },
}
const compare = (model, q, cache = false, factor = 0n) =>
  compareQuote(model, new Map([[q.id, q]]), factor, q.id, cache)

test('New API 迁入须选择口径，组倍率只乘一次，额度只影响按量报价', () => {
  const text = pricing([sample, fixed])
  const pending = parseCatalog(text)
  assert.equal(pending.source, 'newapi')
  assert.equal(pending.migration.kind, 'pricing')
  assert.equal(pending.items.length, 0)
  assert.throws(() => migrateCatalog(pending, { quota: '500000', group: '' }), /口径/)
  assert.throws(() => migrateCatalog(pending, { ...base, group: 'custom', custom: '1' }), /口径/)
  for (const quota of ['0', '-1', 'NaN', ' 1', '1e40'])
    assert.throws(() => migrateCatalog(pending, { ...base, quota }), /额度/)
  const chosen = migrateCatalog(pending, club)
  assert.equal(chosen.items[0].input, '1.6')
  assert.equal(chosen.items[0].output, '4.8')
  assert.equal(chosen.items[0].read, '0.16')
  assert.equal(chosen.items[0].write, '2')
  assert.equal(chosen.items[0].write1h, '3.2')
  assert.equal(chosen.items[1].each, '0.02')
  assert.deepEqual(
    imported(text, { ...club, quota: '1000000' }).items.map((q) => q.each || q.input),
    ['0.8', '0.02'],
  )
  assert.deepEqual(
    imported(text).items.map((q) => q.each || q.input),
    ['2', '0.025'],
  )
  assert.throws(() => snapshot(chosen), /快照/)
})

test('分组可见范围、普通计费范围和折扣为零的分组各自处理', () => {
  const raw = pricing(
    [
      { ...sample, model_name: 'a', enable_groups: ['normal'] },
      { ...sample, model_name: 'b', enable_groups: undefined },
      { ...sample, model_name: 'c', enable_groups: ['all'], ordinary_pricing_groups: ['normal'] },
      { ...sample, model_name: 'd', enable_groups: ['all'], ordinary_pricing_groups: ['club'] },
      { ...fixed, model_name: 'e', enable_groups: [] },
    ],
    {
      group_ratio: { normal: 1, club: 0.8, hidden: 0.3, auto: 1 },
      usable_group: { normal: 'N', club: 'C', auto: 'A' },
    },
  )
  assert.deepEqual(imported(raw, club).items.map(canEstimate), [false, false, false, true, false])
  for (const group of ['g:hidden', 'g:auto']) assert.throws(() => imported(raw, { ...base, group }), /口径/)
  assert.throws(() => imported(pricing([sample], { group_ratio: { club: -1 } })), /分组倍率/)
  for (const q of imported(pricing([sample, fixed], { group_ratio: { club: 0 } }), club).items) {
    assert.equal(q.each || q.input, '0')
    assert.equal(compare(alias, q).entry, undefined)
    assert.equal(trialRate(q, 0n), null)
  }
})

test('固定价按请求试算、调价和分时保留，拒绝把按次价套到会话、按量或免费模型', () => {
  const q = imported(pricing([fixed]), club).items[0]
  assert.equal(trial(q, '3', '0'), '0.06')
  assert.equal(trial(q, '2.5', '0'), null)
  assert.equal(trial(q, '100000001', '0'), null)
  const factor = adjustment('margin', '20')
  assert.deepEqual(suggestion(q, factor), { each: '0.025' })
  assert.deepEqual(trialRate(q, factor), { mode: 'request', each: '0.025' })
  const model = {
    ...alias,
    rate: { mode: 'request', each: '0.5', schedule: { zone: 'UTC', peak: { mode: 'request', each: '0.6' } } },
  }
  assert.deepEqual(compare(model, q, false, factor).entry.rate, { ...model.rate, each: '0.025' })
  const rerank = imported(pricing([{ ...fixed, supported_endpoint_types: ['jina-rerank'] }])).items[0]
  assert.equal(compare(model, rerank).entry, undefined)
  assert.equal(compare({ ...model, kind: 'rerank' }, rerank).entry.rate.each, '0.025')
  assert.equal(compare({ ...model, kind: 'rerank' }, q).entry, undefined)
  for (const m of [
    alias,
    { ...alias, rate: { mode: 'free' } },
    ...['realtime', 'video', 'image', 'imageEdit', 'speech', 'embedding'].map((kind) => ({ ...model, kind })),
  ])
    assert.equal(compare(m, q).entry, undefined)
  assert.equal(compare({ ...model, rate: { mode: 'request', each: '0.02' } }, q).entry, undefined)
})

test('缓存同步须另选，按明确的字段更新，GPT 的扩展 TTL 遇到阶梯继承时不自动套用', () => {
  const before = structuredClone(alias)
  const [q, gpt, missing] = imported(
    pricing([
      sample,
      { ...sample, model_name: 'gpt-demo' },
      { ...sample, model_name: 'third', cache_ratio: 0, create_cache_ratio: undefined },
    ]),
    club,
  ).items
  assert.deepEqual(compare(alias, q).entry.rate, { ...alias.rate, input: '1.6', output: '4.8' })
  const incl = compare(alias, q, true, adjustment('markup', '25'))
  assert.deepEqual(incl.entry.rate, {
    ...alias.rate,
    input: '2',
    output: '6',
    read: '0.2',
    write: '2.5',
    write1h: '4',
  })
  assert.equal(incl.cacheChanges.length, 3)
  assert.equal(compare(alias, missing, true).entry.rate.read, '0')
  assert.equal(compare(alias, missing, true).entry.rate.write, alias.rate.write)
  assert.equal(compare(alias, missing, true).entry.rate.write1h, alias.rate.write1h)
  assert.deepEqual(compare(alias, gpt, true).entry.rate.extra, {
    reasoning: '9',
    write30m: '2',
    write12h: '4',
  })
  assert.deepEqual(trialRate(gpt, 0n).extra, { write30m: '2', write12h: '4' })
  assert.equal(
    compare({ ...alias, rate: { ...alias.rate, tier: { above: 128000 } } }, gpt, true).entry,
    undefined,
  )
  const same = { ...alias, rate: { ...alias.rate, input: '1.6', output: '4.8' } }
  assert.equal(compare(same, q).entry, undefined)
  assert.equal(compare(same, q, true).entry.rate.write1h, '3.2')
  assert.deepEqual(alias, before)
})

test('未定价、疑似回退、表达式、插件、其他单位与缺失字段拒绝按普通报价应用', () => {
  const risks = [
    { price_unavailable: true },
    { ordinary_pricing: false },
    { quota_type: undefined },
    { quota_type: 2 },
    { billing_mode: 'tiered_expr', billing_expr: 'local-marker-only' },
    { billing_mode: 'tiered_expr' },
    { billing_expr: 'inactive-rule' },
    { billing_plugin_variants: [{ billing_mode: 'ratio' }] },
    { billing_usage_schema: { frames: {} } },
    { model_ratio: 37.5, completion_ratio: 1 },
    { model_ratio: -1 },
    { completion_ratio: undefined },
    { model_ratio: undefined },
    { model_price: 0.5 },
    { model_ratio: 'NaN' },
    { audio_ratio: 2 },
    { image_ratio: 1.2 },
    { extra_surcharge: 1 },
    { billing_formula: 'unknown' },
    { cache_tiers: [] },
    { supported_endpoint_types: ['openai', 'embeddings'] },
    { supported_endpoint_types: ['image-generation'] },
    { supported_endpoint_types: ['openai-video'] },
    { currency: 'CNY' },
    { quota_type: 1, model_price: undefined },
  ]
  const result = imported(
    pricing(risks.map((patch, index) => ({ ...sample, ...patch, model_name: 'case-' + index }))),
  )
  for (const q of result.items) {
    assert.equal(canEstimate(q), false, q.id)
    assert.ok(warnings(q).length)
    assert.equal(compare(alias, q).entry, undefined)
  }
  assert.doesNotMatch(JSON.stringify(result), /local-marker-only|inactive-rule|billing_usage_schema/)
  for (const id of ['gpt-image-1', 'dall-e-3', 'provider/flux.1-basic', 'sora-2', 'wan2.5-t2i']) {
    const q = imported(pricing([{ ...fixed, model_name: id }])).items[0]
    assert.equal(canEstimate(q), false, id)
  }
})

test('ratio_config 映射按完整模型名合并，固定价优先，缺输出倍率不猜测，表达式不可执行', () => {
  const raw = table({
    model_ratio: { m: 0.5, both: 5, missing: 1, expr: 1 },
    completion_ratio: { m: 4, both: 3, expr: 2 },
    cache_ratio: { m: 0.125 },
    model_price: { both: 0.08 },
    billing_mode: { expr: 'tiered_expr' },
    billing_expr: { expr: 'external-text' },
  })
  const info = imported(raw, { ...base, group: 'custom', custom: '1.25' })
  assert.equal(info.basis.kind, 'ratio_config')
  const records = Object.fromEntries(info.items.map((q) => [q.id, q]))
  assert.equal(records.m.input, '1.25')
  assert.equal(records.m.output, '5')
  assert.equal(records.m.read, '0.15625')
  assert.equal(records.both.each, '0.1')
  assert.equal(records.both.input, undefined)
  assert.ok(records.both.flags.includes('fixedFirst'))
  assert.equal(canEstimate(records.missing), false)
  assert.equal(canEstimate(records.expr), false)
  assert.throws(() => imported(table({ model_ratio: { x: 1 }, extra_price: { x: 2 } })), /未知计费/)
})

test('十进制原值精确处理，拒绝超过定价精度的倍率组合和价格上溢', () => {
  const raw = pricing([sample]).replace('"model_ratio":1', '"model_ratio":0.50000000000000000001')
  assert.ok(imported(raw).items[0].flags.includes('precision'))
  const original = JSON.parse
  try {
    JSON.parse = (txt, revive) => original(txt, revive ? (key, value) => revive(key, value) : undefined)
    assert.ok(imported(raw).items[0].flags.includes('precision'))
    assert.equal(imported(pricing([{ ...sample, model_name: 'first-120e4' }])).items[0].id, 'first-120e4')
  } finally {
    JSON.parse = original
  }
  const q = imported(pricing([{ ...sample, cache_ratio: '1e-8' }])).items[0]
  assert.equal(canEstimate(q), true)
  assert.equal(compare(alias, q, true).entry, undefined)
  assert.equal(compare(alias, q, false).entry.rate.read, alias.rate.read)
  assert.equal(trialRate(q, 0n), null)
  assert.equal(canEstimate(imported(pricing([sample]), { ...base, quota: '3' }).items[0]), false)
  assert.equal(canEstimate(imported(pricing([{ ...fixed, model_price: 1000001 }])).items[0]), false)
  assert.equal(suggestion(imported(pricing([{ ...fixed, model_price: '900000' }])).items[0], 2500n), null)
})

test('迁入仅接收脱敏本地文件，不能把两种固定在线源切换成任意地址', () => {
  for (const field of [
    { access_token: 'fake' },
    { base_url: 'https://example.invalid' },
    { credentials: { user: 'local' } },
    { headers: {} },
  ]) {
    assert.throws(() => parseCatalog(pricing([{ ...sample, ...field }])), /敏感/)
  }
  for (const remote of ['openrouter', 'litellm']) assert.throws(() => parseCatalog(pricing([sample]), remote))
  assert.throws(() => parseCatalog(pricing([sample, sample])), /重复/)
  assert.throws(() => parseCatalog(pricing([sample], { success: false })), /成功/)
  assert.throws(() => parseCatalog(pricing([sample], { currency: 'CNY' })), /单位/)
  assert.throws(() => parseCatalog('{"data":{"prices":{"m":{"current":{},"upstreams":{}}}}}'))
  assert.throws(() => parseCatalog('{"model_ratio":{"x":1,"x":2}}'), /重复/)
})
