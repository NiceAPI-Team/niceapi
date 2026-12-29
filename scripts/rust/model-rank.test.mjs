import test from 'node:test'
import assert from 'node:assert/strict'
import {
  forecastLengths,
  estimateDuration,
  initialLength,
  outputLength,
  plotModels,
  rankModels,
} from '../../web/src/model-rank-metrics.ts'
const model = (id, extra = {}) => ({ id, name: id, kind: 'chat', maxOutput: 4096, available: true, ...extra })
const entry = (name, extra = {}) => [
  name,
  {
    name,
    requests: 10,
    success: 8,
    streams: 7,
    first: 125,
    decoded: 5,
    speed: 100,
    ...extra,
  },
]
const finish = { metric: 'finish', ascending: true }
const sample = (extra = {}, length = 101, chart = {}) =>
  rankModels([model('x', chart)], new Map([entry('x', extra)]), length, finish)[0]

test('初始长度适配小模型输出上限，只有首字样本时只看首字', () => {
  const models = [
    model('a', { maxOutput: 64 }),
    model('b', { maxOutput: 128 }),
    model('c', { available: false }),
  ]
  assert.equal(initialLength(models, new Map([entry('a'), entry('b'), entry('c')])), '64')
  assert.equal(initialLength(models, new Map([entry('a', { speed: null, decoded: 0 })])), '1')
  assert.equal(initialLength(models, new Map()), '512')
})

test('预测滑块只提供可完成的长度，时间和费用面板沿用同一份估算', () => {
  const rows = [
    model('a', { maxOutput: 256 }),
    model('b', { contextLimit: 257 }),
    model('c', { available: false }),
    model('d'),
  ]
  const scores = new Map([entry('a'), entry('b'), entry('c'), entry('d', { speed: 0 })])
  const options = forecastLengths(rows, scores)
  assert.deepEqual(options, { initial: '256', max: 256, presets: [32, 64, 128, 256] })
  assert.equal(estimateDuration(rows[0], scores.get('a'), 256), 2675)
  assert.equal(estimateDuration(rows[0], scores.get('a'), 257), null)
  assert.deepEqual(forecastLengths([model('a', { contextLimit: 4 })], scores).presets, [1, 2, 3])
  assert.deepEqual(forecastLengths([model('d')], scores).presets, [1])
  assert.deepEqual(forecastLengths([model('a')], scores).presets, [128, 512, 1024, 4096])
  assert.deepEqual(forecastLengths([rows[2]], scores).presets, [])
})

test('首字只需首字样本，完成时间仅按其后 N−1 个 token 计入生成时间', () => {
  assert.equal(sample().finish, 1125)
  assert.equal(sample({ speed: null, decoded: 0 }, 1).finish, 125)
  assert.equal(sample({ first: 0, speed: 1 }, 1).finish, 0)
  assert.equal(sample({ streams: 2, decoded: 1 }).samples, 1)
  assert.equal(sample({ speed: 0 }).finish, null)
  assert.equal(sample({ speed: 0 }).issue, '速率不足')
  assert.equal(sample({ decoded: 0 }).issue, '缺解码样本')
  assert.equal(sample({ streams: 0 }).issue, '缺首字样本')
  assert.equal(sample({ first: null }).finish, null)
  assert.equal(sample({ requests: 0 }).issue, '暂无记录')
})

test('长度边界、上下文空间、超限、非文本、离线不作错误估算', () => {
  for (const value of ['', '1.2', '1e2', '-1', '0', '4097', 'NaN']) assert.equal(outputLength(value), null)
  for (const value of ['1', '256', '4096']) assert.equal(outputLength(value), Number(value))
  assert.equal(sample({}, null).issue, '待填写长度')
  assert.equal(sample({}, 1024, { maxOutput: 16 }).issue, '上限 16')
  assert.equal(sample({}, 1024, { contextLimit: 1024 }).issue, '输入空间不足')
  assert.equal(sample({}, 512, { contextLimit: 1024 }).finish, 5235)
  assert.equal(sample({}, 1, { kind: 'image' }).issue, '非文本生成')
  assert.equal(sample({}, 1, { available: false }).issue, '暂不可用')
})

test('按独立指标排序，零成功率有效，缺失、停用和错误项目记录不参与排名', () => {
  const models = [
    model('a'),
    model('b'),
    model('c'),
    model('off', { available: false }),
    model('empty'),
    model('other'),
  ]
  const scores = new Map([
    entry('a', { first: 500, speed: 200 }),
    entry('b', { first: 20, speed: 50 }),
    entry('c', { requests: 30, success: 0, streams: 0, decoded: 0, first: null, speed: null }),
    entry('off', { requests: 500, first: 1, speed: 1000 }),
    ['other', entry('different-model')[1]],
  ])
  const list = (metric, ascending) => rankModels(models, scores, 256, { metric, ascending })
  assert.equal(list('finish', true)[0].model.id, 'a')
  assert.equal(list('first', true)[0].model.id, 'b')
  assert.equal(list('speed', false)[0].model.id, 'a')
  assert.equal(list('calls', false)[0].model.id, 'c')
  assert.equal(list('success', true)[0].score, 0)
  assert.deepEqual(
    list('success', false).map((r) => r.rank),
    [1, 1, 3, 0, 0, 0],
  )
  assert.deepEqual(
    list('finish', false).map((r) => r.rank),
    [1, 2, 0, 0, 0, 0],
  )
  const limited = rankModels(models.slice(0, 2), scores, 256, finish)
  assert.deepEqual(
    plotModels(limited, ['off', 'b', 'c']).map((r) => r.model.id),
    ['b', 'a'],
  )
  assert.equal(plotModels(rankModels(models, new Map(), 10, finish), []).length, 0)
})
