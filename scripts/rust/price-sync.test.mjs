import assert from 'node:assert/strict'
import test from 'node:test'
import {
  compareQuote,
  markupBps,
  parseCatalog,
  perToken,
  snapshot,
  suggestion,
  trial,
  warnings,
} from '../../web/src/price-sync-data.ts'

const sample = {
  id: 'vendor/model',
  pricing: {
    prompt: '0.000002',
    completion: '0.000008',
    input_cache_read: '0.0000002',
    input_cache_write: '0.000003',
    input_cache_write_1h: '0.000005',
  },
}
const router = (...rows) => JSON.stringify({ data: rows })
const quote = parseCatalog(router(sample)).items[0]
const prices = new Map([[sample.id, quote]])
const model = {
  name: 'alias',
  version: 4,
  priceId: 2,
  kind: 'chat',
  lanes: [{ upstream: sample.id, weight: 1 }],
  rate: {
    mode: 'tokens',
    input: '1',
    output: '3',
    read: '0.11',
    write: '1.2',
    write1h: '1.5',
    fees: { minimum: '0.01' },
    serviceBps: { fast: 13000 },
    batch: { bps: 7000, cache: 'input' },
    schedule: { zone: 'UTC', peak: { input: '8' } },
    tier: { above: 1024, input: '9' },
  },
}

test('两种按 token 报价精确归一，保留显式零价，导出不携带供应商元数据', () => {
  assert.deepEqual(quote, {
    id: sample.id,
    input: '2',
    output: '8',
    read: '0.2',
    write: '3',
    write1h: '5',
    embedding: false,
    flags: [],
  })
  assert.equal(perToken('0.2'), '0.0000002')
  const raw = parseCatalog(
    '{"sample_spec":{"mode":"x"},"sample/model":{"input_cost_per_token":2.5e-7,"output_cost_per_token":0,"cache_read_input_token_cost":1e-12,"cache_creation_input_token_cost":3e-6,"input_cost_per_token_above_200k_tokens":9e-7,"notes":"metadata-test"}}',
  )
  assert.equal(raw.source, 'litellm')
  assert.equal(raw.skipped, 1)
  const item = raw.items[0]
  assert.equal(item.input, '0.25')
  assert.equal(item.output, '0')
  assert.equal(item.read, '0.000001')
  assert.equal(item.write, '3')
  assert.ok(item.flags.includes('special'))
  const content = snapshot(raw)
  assert.doesNotMatch(content, /metadata-test|sample_spec|above_200k/)
  assert.deepEqual(parseCatalog(content).items, [item])
  assert.throws(() => parseCatalog(content.replace('USD/1M tokens', 'USD/token')), /快照/)
})

test('加成向上保留六位，试算只算未命中输入及输出，分清无价格、零价与动态价', () => {
  assert.deepEqual(suggestion(quote, markupBps('12.50')), { input: '2.25', output: '9' })
  assert.equal(trial(quote, '1000', '500'), '0.006')
  assert.equal(trial(quote, '1.5', '10'), null)
  assert.equal(suggestion({ ...quote, input: '0.000001' }, markupBps('0.01')).input, '0.000002')
  for (const bad of ['', '-1', '+1', '20.777', '1e2', '10000.01']) assert.equal(markupBps(bad), null)
  for (const pricing of [
    { prompt: '-1', completion: '-1' },
    { prompt: '0' },
    { prompt: 1e-13, completion: 5e-7 },
    { prompt: '-3', completion: '0' },
  ]) {
    const q = parseCatalog(router({ id: 'x', pricing })).items[0]
    assert.ok(warnings(q).length)
    assert.equal(suggestion(q, 0n), null)
  }
  const zero = { ...quote, input: '0', output: '0' }
  assert.equal(trial(zero, '12', '100'), '0')
  assert.equal(compareQuote(model, new Map([[sample.id, zero]]), 0n).entry, undefined)
})

test('LiteLLM 的 alias_of 使用确切目标，循环引用和无目标的别名不能发布', () => {
  const catalog = parseCatalog(
    JSON.stringify({
      'team/latest': { alias_of: 'team/v1' },
      'team/v1': {
        input_cost_per_token: 2e-6,
        output_cost_per_token: 4e-6,
        cache_read_input_token_cost: '0.0000000416666666666667',
      },
      'team/x': { alias_of: 'team/y' },
      'team/y': { alias_of: 'team/x' },
      'team/missing': { alias_of: 'unknown' },
    }),
  )
  const [alias, model, ...invalid] = catalog.items
  assert.equal(alias.aliasOf, 'team/v1')
  assert.equal(alias.input, model.input)
  assert.deepEqual(suggestion(alias, 0n), { input: '2', output: '4' })
  assert.ok(alias.flags.includes('cachePrecision'))
  for (const item of invalid) assert.equal(suggestion(item, 0n), null)
  assert.deepEqual(parseCatalog(snapshot(catalog)).items.slice(0, 2), [alias, model])
})

test('别名按上游精确匹配，遇到冲突须手选，仅改已收费模型的两项基础价', () => {
  const before = structuredClone(model)
  const match = compareQuote(model, prices, 0n)
  assert.equal(match.via, '上游同名')
  assert.deepEqual(match.entry, {
    name: 'alias',
    version: 4,
    rate: { ...model.rate, input: '2', output: '8' },
  })
  assert.deepEqual(model, before)
  const many = new Map([...prices, ['alias', { ...quote, id: 'alias', input: '7' }]])
  assert.equal(compareQuote(model, many, 0n).entry, undefined)
  assert.equal(compareQuote(model, many, 0n, 'alias').entry.rate.input, '7')
  assert.equal(compareQuote(model, many, 0n, 'missing').entry, undefined)
  assert.equal(compareQuote({ ...model, lanes: [] }, prices, 0n).entry, undefined)
  for (const mode of ['free', 'request', 'metered'])
    assert.equal(compareQuote({ ...model, rate: { mode } }, prices, 0n).entry, undefined)
  assert.equal(
    compareQuote(model, new Map([[sample.id, { ...quote, input: '1', output: '3' }]]), 0n).entry,
    undefined,
  )
})

test('拒绝凭据、配置文件、原始负载泄漏、重复键、超限和非预期来源', () => {
  for (const secret of [
    { api_key: 'masked' },
    { credentials: { key: 'x' } },
    { accessToken: 'x' },
    { auth_token: 'x' },
    { private_key: 'invalid' },
    { nested: { secret: 'x' } },
    { note: 'Bearer Demo1234567890' },
  ]) {
    assert.throws(() => parseCatalog(router({ ...sample, ...secret })), /敏感内容/)
  }
  assert.throws(() => parseCatalog('{"a":1,"\\u0061":2}'), /重复键/)
  assert.throws(() => parseCatalog(router(sample, sample)), /重复模型/)
  assert.throws(() => parseCatalog(router(sample), 'litellm'))
  assert.throws(() => parseCatalog('{"data":[{"unrelated":"abc"}]}'))
  assert.throws(() => parseCatalog(' '.repeat(8 * 1024 * 1024 + 1)), /8 MiB/)
  assert.throws(
    () => parseCatalog('{"id":secret-unparseable}'),
    (error) => !error.message.includes('secret-unparseable'),
  )
})
