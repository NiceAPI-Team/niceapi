import test from 'node:test'
import assert from 'node:assert/strict'
import { planBulk } from '../../web/src/price-bulk.ts'
import { extras, fees } from '../../web/src/rate-options.ts'

const labels = { extras, fees }
const routes = ['North', 'South', 'Off', 'Empty'].map((id) => ({
  id,
  name: id,
  enabled: id !== 'Off',
  configured: id !== 'Empty',
}))
const model = (name, rate, ...costs) => ({
  name,
  rate,
  priceId: 42,
  version: 3,
  lanes: costs.map((cost, i) => ({ channel: routes[i].id, weight: 1, cost })),
})
const tokens = (input = '1', output = '4') => ({
  mode: 'tokens',
  input,
  output,
  read: '0.1',
  write: '1',
  write1h: '2',
})
const request = (each) => ({ mode: 'request', each })
const schedule = (peak) => ({ zone: 'UTC', days: [1, 2], periods: ['09:00-16:00'], offDates: [], peak })
const tiers = (above = 1000) => ({
  ...tokens(),
  extra: { reasoning: '11' },
  tier: { ...tokens(), above },
  extraTiers: [{ ...tokens(), above: 3000 }],
})
const speech = {
  mode: 'metered',
  each: '0.5',
  unit: 'audioSecond',
  basis: 60,
  step: 1,
  minQuantity: 1,
  maxQuantity: 600,
}
const image = { mode: 'variants', unit: 'image', maxQuantity: 2, values: { 'auto:high': '0.05' } }
const purchase = (models, value) => planBulk(models, routes, 'purchase', value, labels)
const sheet = (models, value = '') => planBulk(models, routes, 'sheet', value, labels)

function blocked(plan, regex) {
  assert.match(plan.errors.join('\n'), regex)
  assert.deepEqual(plan.entries, [])
  assert.deepEqual(plan.changes, [])
}

test('采购基价逐项取最高，向上保留 6 位，保留销售条件，草稿不改原价', () => {
  const sale = {
    ...tokens(),
    fees: { webSearch: '0.01', minimum: '0.002', toolLimit: 5 },
    batch: { bps: 5000, cache: 'input' },
    serviceBps: { fast: 15000 },
  }
  const row = model(
    'model-1',
    sale,
    { ...tokens('2.000001', '3'), fees: { minimum: '0.1' }, serviceBps: { fast: 25000 } },
    tokens('1', '10'),
    tokens('99'),
    null,
  )
  row.lanes.push({ ...row.lanes[0], cost: null, weight: 0 })
  const before = structuredClone(row)
  const result = purchase([row], '12.50')
  assert.deepEqual(result.errors, [])
  assert.equal(result.routes, 2)
  assert.equal(result.excluded, 3)
  assert.deepEqual(result.entries, [
    {
      name: row.name,
      version: 3,
      rate: {
        ...sale,
        input: '2.250002',
        output: '11.25',
        read: '0.1125',
        write: '1.125',
        write1h: '2.25',
      },
    },
  ])
  assert.match(result.changes[0].source, /North/)
  assert.match(result.changes.at(-1).source, /South/)
  assert.deepEqual(row, before)
  assert.equal(
    purchase([model('one', request('1'), request('0.000001'))], '0.01').entries[0].rate.each,
    '0.000002',
  )
  assert.equal(purchase([model('one', request('1'), request('2'))], '0').entries[0].rate.each, '2')
})

test('分时价、阶梯、规格及实际计量均按原单位分别计算', () => {
  const timed = { ...tiers(), schedule: schedule(tiers()) }
  const cost = structuredClone(timed)
  cost.schedule.peak.extraTiers[0].input = '3'
  const result = purchase(
    [model('clock', timed, cost), model('voice', speech, speech), model('img', image, image)],
    '10',
  )
  assert.deepEqual(result.errors, [])
  const [clock, voice, img] = result.entries.map((e) => e.rate)
  assert.equal(clock.schedule.peak.extraTiers[0].input, '3.3')
  assert.equal(clock.extraTiers[0].input, '1.1')
  assert.equal(clock.extra.reasoning, '12.1')
  assert.equal(clock.tier.above, 1000)
  assert.equal(voice.each, '0.55')
  assert.equal(img.values['auto:high'], '0.055')
})

test('任一有效线路缺价、字段不明或计费维度不兼容时整批阻断', () => {
  const good = model('good', request('1'), request('2'))
  for (const [row, reason] of [
    [model('bad', tokens(), tokens(), null), /South.*未填写采购价/],
    [model('bad', tokens()), /没有权重/],
    [model('bad', tokens(), { ...tokens(), read: undefined }), /缓存命中/],
    [model('bad', tiers(), tiers(2000)), /阶梯阈值/],
    [model('bad', tiers(), { ...tiers(), extra: {} }), /细分价格/],
    [model('bad', { ...tokens(), schedule: schedule(tokens()) }, tokens()), /分时日历/],
    [
      model(
        'bad',
        { ...request('1'), schedule: schedule(request('2')) },
        { ...request('1'), schedule: { ...schedule(request('2')), days: [7] } },
      ),
      /分时日历/,
    ],
    [model('bad', speech, { ...speech, step: 2 }), /步长/],
    [model('bad', image, { ...image, values: { 'auto:low': '1' } }), /规格/],
    [model('bad', { ...tokens(), futureFee: '2' }, tokens()), /无法识别字段/],
    [model('bad', tokens(), { ...tokens(), extra: { future: '23' } }), /无法识别字段/],
    [model('bad', request('1'), request('1000000')), /金额上限/],
  ])
    blocked(purchase([good, row], '10'), reason)
  for (const bad of ['1e2', '1.001', '-1', '10000.01', '0x20', '+2'])
    blocked(purchase([good], bad), /加成比例/)
  assert.deepEqual(purchase([good], '').entries, [])
})

test('TSV 仅导出售价，允许换行风格和行序变化，跳过未改模型，保留附加费次数', () => {
  const timed = { ...tiers(), schedule: schedule(tiers()), fees: { webSearch: '0.02', toolLimit: 4 } }
  const rows = [model('=literal', timed, tokens('993.45')), model('voice', speech), model('img', image)]
  const { template, errors } = sheet(rows)
  assert.deepEqual(errors, [])
  assert.doesNotMatch(template, /993\.45|North|toolLimit/)
  assert.match(template, /\nM:=literal\tv3\/p42/)
  const [headers, first, second, third] = template.split('\n').map((line) => line.split('\t'))
  first[headers.findIndex((c) => c.startsWith('高峰 · 输入超过 3000 · 输出'))] = '4.000001'
  first[headers.findIndex((c) => c.startsWith('联网搜索'))] = '0.04'
  second[headers.findIndex((c) => c.endsWith('(USD/分钟)'))] = '0.600000'
  const edited = '\uFEFF' + [headers, third, second, first].map((r) => r.join('\t')).join('\r\n') + '\r\n'
  const result = sheet(rows, edited)
  assert.deepEqual(result.errors, [])
  assert.equal(result.entries.length, 2)
  assert.equal(result.unchanged, 1)
  assert.equal(result.count, 3)
  const [cost, voice] = result.entries.map((e) => e.rate)
  assert.equal(cost.schedule.peak.extraTiers[0].output, '4.000001')
  assert.deepEqual(cost.fees, { webSearch: '0.04', toolLimit: 4 })
  assert.equal(voice.each, '0.6')
  assert.equal(sheet(rows, template).unchanged, 3)
})

test('TSV 拒绝公式、未知和重复模型、版本冲突、单位变化、越界或缺失数值', () => {
  const rows = [model('a', request('1')), model('b', request('2'))]
  const valid = sheet(rows).template.replace('\t1\n', '\t3\n')
  assert.equal(sheet(rows, valid).entries.length, 1)
  for (const [bad, reason] of [
    [valid.replace('M:b', 'M:a'), /重复模型/],
    [valid.replace('M:b', 'M:x'), /未知/],
    [valid.replace('v3/p42', 'v3/p43'), /版本/],
    [valid.replace('USD/次', 'USD/张'), /表头/],
    [valid.replace('M:b', '=B1'), /公式/],
    [valid.split('\n').slice(0, 2).join('\n'), /缺少模型/],
    [valid + '\t1', /应有/],
    [valid + '\n\n', /应有/],
  ])
    blocked(sheet(rows, bad), reason)
  for (const value of [
    '=A1',
    ' +1',
    '@cmd',
    '-1',
    '',
    '0',
    '1e3',
    '0.0000001',
    '01',
    '1000000.000001',
    '2%',
    '2 ',
    '1,234',
  ])
    blocked(sheet(rows, valid.replace(/\t2$/, '\t' + value)), /公式|金额|大于零|单价/)
  const mixed = [...rows, model('image', image)]
  blocked(sheet(mixed, sheet(mixed).template.replace('—', '1')), /不适用/)
  const rounded = [model('audio', { ...speech, maxQuantity: 595, step: 60 })]
  blocked(sheet(rounded, sheet(rounded).template.replace(/\t0\.5$/, '\t100001')), /金额上限/)
  const tokenRow = [model('tokens', tokens())]
  const [header, id] = sheet(tokenRow).template.split('\n')
  blocked(
    sheet(tokenRow, [header, [...id.split('\t').slice(0, 2), 0, 0, 0, 0, 0].join('\t')].join('\n')),
    /全部为零/,
  )
})
