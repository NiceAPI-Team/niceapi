import assert from 'node:assert/strict'
import test from 'node:test'
import {
  adjustment,
  convertedRate,
  convertPrices,
  destinations,
  emptyConversion,
} from '../../web/src/price-convert-data.ts'
import {
  canEstimate,
  compareQuote,
  groupNotices,
  suggestion,
  warnings,
} from '../../web/src/price-sync-data.ts'

const calculate = (values, options = {}) => convertPrices({ ...emptyConversion, ...options, values })
const quote = { id: 'example', input: '3.000001', output: '6.04', flags: [], embedding: false }

test('四种单位对齐 USD / 百万，汇率方向固定，空白字段与显式零价分开', () => {
  const amounts = { single: '0.0000018', thousand: '0.0018', tenThousand: '0.018', million: '1.8' }
  for (const [unit, input] of Object.entries(amounts)) {
    const usd = calculate({ input, read: '0', write: '  ' }, { unit, exchange: '0' })
    assert.ok(usd.valid)
    assert.equal(usd.count, 2)
    assert.deepEqual(usd.cost, { input: '1.8', read: '0' })
    assert.deepEqual(usd.sale, usd.cost)
    assert.equal(usd.rounded, false)
    const cny = calculate({ input }, { currency: 'CNY', unit, exchange: '7.200000000000' })
    assert.deepEqual(cny.cost, { input: '0.25' })
  }
  const all = calculate(
    { input: '0.072', output: '0.144', read: '0.0036', write: '0.09', write1h: '0.144' },
    { currency: 'CNY', unit: 'tenThousand', exchange: '7.2', percent: '25' },
  )
  assert.deepEqual(all.cost, { input: '1', output: '2', read: '0.05', write: '1.25', write1h: '2' })
  assert.deepEqual(all.sale, {
    input: '1.25',
    output: '2.5',
    read: '0.0625',
    write: '1.5625',
    write1h: '2.5',
  })
})

test('成本加价与目标毛利各自精确计算，报价目录与换算器结果一致', () => {
  assert.equal(adjustment('markup', '25').equivalent, '20%')
  assert.equal(adjustment('margin', '20').equivalent, '25%')
  assert.equal(adjustment('markup', '20').equivalent, '≈ 16.6667%')
  assert.equal(adjustment('margin', '99.99').equivalent, '999900%')
  assert.equal(calculate({ input: '1' }, { method: 'markup', percent: '20' }).sale.input, '1.2')
  assert.equal(calculate({ input: '1' }, { method: 'margin', percent: '20' }).sale.input, '1.25')
  for (const method of ['margin', 'markup']) {
    for (const percent of ['0', '0.01', '20.00', '25', '33.33', '50', '99.99']) {
      const factor = adjustment(method, percent)
      const sale = calculate({ input: quote.input, output: quote.output }, { method, percent }).sale
      assert.deepEqual(suggestion(quote, factor), sale)
    }
  }
  const model = {
    name: 'example',
    version: 1,
    priceId: 1,
    kind: 'chat',
    rate: { mode: 'tokens', input: '1', output: '2', read: '0.02' },
  }
  const info = compareQuote(model, new Map([[quote.id, quote]]), adjustment('margin', '25'))
  assert.deepEqual(info.entry.rate, { mode: 'tokens', input: '4.000002', output: '8.053334', read: '0.02' })
})

test('仅在最终结果向上取整，先换算成本再乘系数会造成重复进位', () => {
  const result = calculate(
    { input: '1' },
    { currency: 'CNY', exchange: '3', method: 'markup', percent: '50' },
  )
  assert.equal(result.cost.input, '0.333334')
  assert.equal(result.sale.input, '0.5')
  assert.equal(result.rounded, true)
  assert.equal(calculate({ input: '0.000000000001' }, { unit: 'single' }).cost.input, '0.000001')
  assert.equal(calculate({ input: '0.000000000001000001' }, { unit: 'single' }).cost.input, '0.000002')
  assert.equal(calculate({ input: '999999.999999999999999999' }).cost.input, '1000000')
  assert.equal(
    calculate({ input: '100.000000' }, { method: 'margin', percent: '99.99' }).sale.input,
    '1000000',
  )
})

test('拒绝精度下溢、极大数、无效输入、未填人民币汇率和非法比例', () => {
  assert.equal(calculate({}).valid, false)
  for (const exchange of ['', '0', '-1', 'NaN', '0.0000000000001', '7.1x', '1e2']) {
    const result = calculate({ input: '1' }, { currency: 'CNY', exchange })
    assert.equal(result.valid, false)
    assert.ok(result.exchangeError)
    assert.deepEqual(result.cost, {})
  }
  for (const raw of [
    '-1',
    '1,234',
    '1e12',
    '0.'.padEnd(20, '0') + '1',
    '+10',
    '9'.repeat(200),
    '=1+1',
    'Infinity',
  ]) {
    assert.equal(calculate({ input: raw, output: '3' }).valid, false)
  }
  for (const percent of ['', '-1', '2.534', '10000.01', '1e2'])
    assert.equal(adjustment('markup', percent), null)
  for (const percent of ['', '100', '101', '-1', '99.991']) assert.equal(adjustment('margin', percent), null)
  assert.equal(adjustment('markup', '10000').n, 1_010_000n)
  const small = calculate({ input: '0.0000000000009' }, { unit: 'single' })
  assert.equal(small.valid, false)
  assert.match(small.rows[0].error, /低于最小单价/)
  assert.deepEqual(small.sale, {})
  assert.match(calculate({ input: '1000000.000000000000000001' }).rows[0].error, /上限/)
  const big = calculate({ input: '100.000001' }, { method: 'margin', percent: '99.99' })
  assert.equal(big.valid, false)
  assert.match(big.rows[0].error, /售价超过/)
  assert.equal(big.sale.input, undefined)
})

test('只改所选价档的已填字段，保留已有缓存、特殊规则、未来字段和原始对象', () => {
  const card = {
    mode: 'tokens',
    input: '1',
    output: '3',
    read: '0.1',
    write: '2',
    extra: { reasoning: '6' },
    tier: { above: 100, input: '2', output: '6', read: '0.2' },
    extraTiers: [{ above: 200, input: '3', output: '9', extra: { reasoning: '12' } }],
  }
  const rate = {
    ...card,
    fees: { minimum: '0.01' },
    batch: { bps: 5000, cache: 'normal' },
    serviceBps: { fast: 12000 },
    future: { flag: 1 },
    schedule: { zone: 'Asia/Shanghai', peak: structuredClone(card) },
  }
  const before = structuredClone(rate)
  const patch = calculate({ input: '2.50', read: '', write1h: '0' }).sale
  assert.deepEqual(
    destinations(rate).map((d) => d.id),
    ['base', 'base-0', 'base-1', 'peak', 'peak-0', 'peak-1'],
  )
  for (const target of destinations(rate)) {
    const expected = structuredClone(rate)
    const page = target.high ? expected.schedule.peak : expected
    Object.assign(target.index === -1 ? page : target.index === 0 ? page.tier : page.extraTiers[0], patch)
    assert.deepEqual(convertedRate(rate, target.id, { ...patch, mode: 'free', future: null }), expected)
    assert.deepEqual(rate, before)
  }
  assert.equal(convertedRate(rate, 'missing', patch), null)
  assert.equal(convertedRate(rate, 'base', {}), null)
  assert.equal(convertedRate(rate, 'base', { input: '0.0000001' }), null)
  assert.equal(convertedRate({ mode: 'tokens' }, 'base', { input: '0', output: '0' }), null)
  for (const mode of ['free', 'request', 'metered', 'variants'])
    assert.equal(convertedRate({ mode }, 'base', patch), null)
})

test('目录仅合并确实共用的提示，缺价、别名、动态与非标准风险保持可识别', () => {
  const cache = { ...quote, flags: ['cache'] }
  const special = { ...quote, flags: ['cache', 'other'] }
  const missing = { ...quote, input: undefined }
  for (const q of [special, missing, { ...quote, flags: ['dynamic'] }, { ...quote, flags: ['precision'] }])
    assert.equal(canEstimate(q), false)
  assert.equal(canEstimate(cache), true)
  const page = [warnings(cache), warnings(special), warnings(cache)]
  assert.deepEqual(groupNotices(page, true), {
    summary: ['3 款 · 缓存报价不完整'],
    details: [[], ['非标准文本计费'], []],
  })
  const partial = [...page, warnings(missing)]
  assert.equal(groupNotices(partial, false).summary.length, 0)
  assert.deepEqual(groupNotices(partial, true).summary, ['3 款 · 缓存报价不完整'])
  assert.deepEqual(groupNotices([['别名 → a'], ['别名 → a']]).summary, [])
})
