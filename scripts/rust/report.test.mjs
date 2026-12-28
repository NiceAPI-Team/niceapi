import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'
import { fixture } from '../provider.js'

test('reports share scope, calendar, posted refunds and cost attribution across CSV and details', async (t) => {
  const mock = await fixture()
  t.after(mock.close)
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url }),
    a = svc.root
  await a.ok('projects/default', { version: 1, name: 'account', prepaid: true })
  const initial = (await a.ok('commerce?project=default')).wallet
  await a.ok('adjust', {
    project: 'default',
    version: initial.version,
    direction: 'credit',
    amount: '10',
    note: 'administrative note',
  })
  const member = svc.client(),
    v = await a.ok('invitations', { project: 'default', role: 'member' })
  await member.ok('join', { name: 'member01', password: password(), token: v.token })
  const ch = await a.ok('channels', {
    name: 'Hidden channel',
    provider: 'openai',
    url: mock.url + '/ok/v1',
    apiKey: 'local',
  })
  const lanes = [{ upstream: 'only-hidden', channel: ch.id, cost: { mode: 'request', each: '0.001' } }]
  const models = ['one', 'two'].map((name) => ({
    name,
    lanes,
    maxOutput: 512,
    rate: { mode: 'request', each: '0.05' },
  }))
  await a.ok('models/publish', { models })
  const key = await member.ok('keys', { project: 'default', name: '=sample()' })
  const request = async (model, stream = false) => {
    const r = await svc.call('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key.token, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        stream,
        messages: [{ role: 'user', content: 'private context' }],
        max_tokens: 80,
      }),
    })
    assert.equal(r.status, 200)
    await r.text()
    return r.headers.get('x-request-id')
  }
  const [id] = await Promise.all([request('one'), request('one'), request('two', true)])
  const refund = await a.ok('logs/' + id + '/refund', {
    expected: 50000000,
    amount: '0.02',
    note: 'internal reason',
  })
  const paths = [
    'logs',
    'overview',
    'movements',
    'insights',
    'refunds',
    'logs.csv',
    'export.csv',
    'movements.csv',
    'refunds.csv',
  ]
  for (const p of paths) await member.expect(403, p + '?project=unrelated')
  await member.expect(403, 'insights?group=channel')
  await member.expect(403, 'logs.csv?channel=' + ch.id)
  await member.expect(400, 'logs?range=custom&from=2025-02-29&to=2026-03-01')
  const q = 'range=7d&group=model'
  const [full, safe, logs, detail, refunds, moves, statement, charges, credits, wallet] = await Promise.all([
    a.ok('insights?' + q),
    member.ok('insights?' + q),
    member.ok('logs?totals=1&limit=2'),
    member.ok('logs/' + id),
    member.ok('refunds?range=all'),
    member.ok('movements'),
    member.ok('movements.csv'),
    member.ok('logs.csv'),
    member.ok('refunds.csv?range=all'),
    member.ok('wallet'),
  ])
  assert.equal(full.summary.requests, 3)
  assert.equal(full.summary.charged, 130000000)
  assert.equal(full.summary.cost, 3000000)
  assert.equal(full.summary.margin, 127000000)
  assert.equal(full.summary.successRate, 1)
  assert.equal(full.quality.elapsed.n, 3)
  assert.equal(full.quality.ttft.n, 1)
  assert.equal(
    full.traffic.reduce((a, b) => a + b),
    3,
  )
  assert.equal(
    full.points.reduce((a, b) => a + b.charged, 0),
    full.summary.charged,
  )
  assert.equal(full.previous.summary.requests, 0)
  assert.equal(full.groups[0].growth, 80000000)
  assert.equal(full.posted.amount, 20000000)
  assert.equal(safe.summary.cost, undefined)
  assert.equal(safe.summary.margin, undefined)
  assert.equal(logs.more, true)
  assert.equal(logs.totals.refunded, 20000000)
  assert.equal(detail.funding.charged.wallet, 30000000)
  assert.equal(detail.receipt.credits[0].note, undefined)
  assert.equal(refunds.rows[0].id, refund.refundId)
  assert.equal(refunds.amount, 20000000)
  assert.equal(moves.totals.incoming - moves.totals.outgoing, moves.wallet.balance)
  assert.ok(charges.includes("'=sample()"))
  assert.match(credits, /0\.02/)
  assert.match(statement, /usage/)
  assert.doesNotMatch(
    JSON.stringify([safe, logs, detail, refunds, moves, statement, charges, credits, wallet]),
    /Hidden channel|only-hidden|administrative note|internal reason|private context|operator/,
  )
  const subset = await member.ok('logs?charge=refunded&model=one&range=24h')
  assert.equal(subset.rows.length, 1)
  assert.equal((await a.ok('insights?range=all&group=channel')).groups[0].name, 'Hidden channel')
})
