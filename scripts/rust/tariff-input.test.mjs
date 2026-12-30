import test from 'node:test'
import assert from 'node:assert/strict'
import {
  migrateExpression,
  migrateCatalog,
  parseCatalog,
  compareQuote,
  canEstimate,
} from '../../web/src/price-sync-data.ts'
import { probe, criteria, evidenceDetail, interval } from '../../web/src/condition-data.ts'

const formula =
  'v1: len <= 1000 ? tier("intro", p * 1 + cr * 0.5 + c * 4 + cc * 2) : tier("full", p * 2 + cr * 1 + c * 8 + cc * 3)'
test('safe v1 quote migration uses the group multiplier once, never imports arbitrary names, and requires manual repricing', () => {
  const text = JSON.stringify({
    success: true,
    group_ratio: { standard: 1, club: 0.8 },
    data: [
      {
        model_name: 'safe',
        quota_type: 0,
        billing_mode: 'tiered_expr',
        billing_expr: formula,
        enable_groups: ['club'],
      },
    ],
  })
  const data = parseCatalog(text)
  assert(!JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v)).includes('intro'))
  const q = migrateCatalog(data, { quota: '10', group: 'g:club' }).items[0]
  assert.equal(q.formula.input, '1.6')
  assert.equal(q.formula.output, '6.4')
  assert.equal(q.formula.read, '0.8')
  assert.equal(q.formula.write1h, '3.84')
  assert.equal(q.formula.extra.write12h, '4.8')
  assert.equal(q.formula.conditions[0].rates.write1h, '2.56')
  assert.equal(q.formula.conditions[0].rates.write12h, '3.2')
  assert.deepEqual(migrateExpression(formula, '0.8'), q.formula)
  assert.equal(canEstimate(q), false)
  const target = {
    name: 'safe',
    lanes: [],
    kind: 'chat',
    version: 1,
    priceId: 1,
    rate: { mode: 'tokens', input: '5', output: '1' },
  }
  assert.equal(compareQuote(target, new Map([[q.id, q]]), 0n).entry, undefined)
  assert.equal(migrateCatalog(data, { quota: '1', group: 'g:standard' }).items[0].formula, undefined)
})
test('only closed, monotone, consistently metered formula branches with exact money migrate', () => {
  const b = 'tier("next", p * 1 + c * 2)'
  const valid = 'c >= 900 ? ' + b + ' : c > 450 ? ' + b + ' : ' + b
  const r = migrateExpression(valid, '1')
  assert.equal(r.conditions[0].when[0].value, 899)
  assert.equal(r.conditions[1].when[0].value, 450)
  assert.equal(r.extra.write12h, '2')
  for (const source of [
    formula + '; other()',
    formula + ' * 2',
    formula.replace('len', 'header'),
    formula.replace('v1', 'v2'),
    formula.replace('p * 2', 'p * 2 + p * 2'),
    formula.replace('cr * 0.5 + ', ''),
    formula.replace('1 + cr', '-1 + cr'),
    formula.replace('0.5', '0.5000001'),
    formula.replace('cc * 2', 'fixed(2)'),
    valid.replace('450', '1200'),
    valid.replace('c > 450', 'len > 450'),
    ('c > 1 ? ' + b + ' : ').repeat(10) + b,
    'x'.repeat(5000),
  ])
    assert.throws(() => migrateExpression(source, '1'))
  assert.throws(() => migrateExpression(formula, '0'))
})
test('boundary samples preserve cache partitions and separate total output from reasoning', () => {
  const rule = {
    name: 'test',
    when: [
      { metric: 'total', op: 'gt', value: 11000 },
      { metric: 'read', op: 'gte', value: 5000 },
      { metric: 'reasoning', op: 'gte', value: 20 },
      { metric: 'tokens', op: 'lte', value: 11100 },
    ],
  }
  const left = probe(rule, { index: 0, n: 11000 }),
    right = probe(rule, { index: 0, n: 11001 })
  assert.deepEqual([left.total, left.read, left.reasoning, left.output], ['11000', '5000', '20', '100'])
  assert.deepEqual([right.total, right.output], ['11001', '99'])
  assert.equal(probe(rule, { index: 0, n: 15000 }), null)
  assert.match(criteria(rule.when), /总输入/)
  assert.match(
    evidenceDetail({ kind: 'condition', checks: [{ ...rule.when[1], actual: 5100 }], unit: '0.01' }),
    /5,100 ≥ 5,000/,
  )
  assert.match(interval({ metric: 'output', after: 10, through: 20 }), /11 至 20/)
})
