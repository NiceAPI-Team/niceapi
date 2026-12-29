import test from 'node:test'
import assert from 'node:assert/strict'
import { initialLength, outputLength, plotModels, rankModels } from '../../web/src/model-rank-metrics.ts'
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
