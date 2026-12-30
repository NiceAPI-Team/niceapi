import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fresh } from './lab.mjs'
import { fixture } from '../provider.js'

const base = { mode: 'tokens', input: '1', read: '0.1', output: '2' }
const conditions = [
  {
    name: '推理请求',
    when: [
      { metric: 'total', op: 'gt', value: 900 },
      { metric: 'reasoning', op: 'gte', value: 20 },
    ],
    rates: { read: '0.5', reasoning: '5' },
    fee: '0.001',
    bands: [
      { metric: 'total', after: 950, through: 975, unit: '3' },
      { metric: 'total', after: 975, unit: '6' },
    ],
  },
  { name: '其余请求', when: [], rates: { input: '1.25' } },
]
const rate = {
  ...base,
  conditions,
  serviceBps: { priority: 15000 },
  batch: { bps: 5000, cache: 'normal' },
  schedule: {
    zone: 'UTC',
    days: [1, 2, 3, 4, 5, 6, 7],
    periods: ['00:00-24:00'],
    peak: { ...base, input: '2', read: '0.2', output: '4' },
  },
}
const sample = { input: 750, read: 250, output: 120, detail: { reasoning: 20, serviceTier: 'priority' } }
const evidence = (lines) => lines.find((l) => l.kind === 'condition')

test('bounded pricing rejects impossible, hidden, invalid and overlapping branches before simulation', async (t) => {
  const { root: a } = await fresh(t)
  const simulate = (r, s = sample) => a.ok('pricing/simulate', { rate: r, sample: s })
  const trial = await simulate(rate)
  // Off peak: (750 + 125 + 200 + 100 + 75 + 150) × 1.5, then add $0.001.
  assert.equal(trial.base, 3100000)
  assert.equal(trial.peak, 4525000)
  assert(trial.reserve >= trial.base && trial.peakReserve >= trial.peak)
  assert.equal(trial.peakLines.filter((l) => l.kind === 'progressive').length, 2)
  assert.deepEqual(
    evidence(trial.lines).checks.map((c) => c.actual),
    [1000, 20],
  )
  const boundary = await simulate(rate, { ...sample, input: 650 })
  assert.equal(evidence(boundary.lines).name, '其余请求')
  const batch = await a.ok('pricing/simulate', { rate, sample, batch: true })
  assert.equal(batch.peak, 2762500)
  const [one, fallback] = conditions
  const invalid = [
    { ...rate, conditions: [] },
    { ...rate, conditions: Array.from({ length: 9 }, (_, i) => ({ ...one, name: 'test ' + i })) },
    { ...rate, conditions: [fallback, one] },
    { ...rate, conditions: [{ ...one, eval: 'return 1' }] },
    { ...rate, conditions: [{ ...one, rates: { output: '-2' } }] },
    { ...rate, conditions: [{ ...one, fee: '0.0000001' }] },
    { ...rate, conditions: [{ ...one, when: [{ metric: 'total', op: 'eq', value: '1' }] }] },
    { ...rate, conditions: [{ ...one, when: [{ metric: 'headers', op: 'eq', value: 0 }] }] },
    {
      ...rate,
      conditions: [
        {
          ...one,
          when: [
            { metric: 'output', op: 'lt', value: 5 },
            { metric: 'reasoning', op: 'gt', value: 10 },
          ],
        },
      ],
    },
    { ...rate, conditions: [{ ...one, bands: [one.bands[1], one.bands[0]] }] },
    { ...rate, schedule: { ...rate.schedule, peak: { ...base, conditions } } },
    { ...base, tier: { ...base, above: 10, conditions } },
    { mode: 'request', each: '0.2', conditions },
  ]
  for (const r of invalid) await a.expect(400, 'pricing/simulate', { rate: r, sample })
  const tiny = {
    ...base,
    input: '0.000001',
    output: '0.000001',
    conditions: [{ name: '累加', when: [], bands: [{ metric: 'tokens', after: 0, unit: '0.000001' }] }],
  }
  const cents = await simulate(tiny, { input: 100, output: 200 })
  assert.equal(cents.base, 1)
  assert.equal(
    cents.lines.reduce((n, l) => n + l.amount, 0),
    1,
  )
})

test('conditional pricing debits the real local ledger, replays frozen evidence and stacks agreement and internal batch factors only once', async (t) => {
  const mock = await fixture({
    capture: true,
    override: async (c, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'conditional-fixture',
          object: 'chat.completion',
          model: c.model,
          service_tier: 'priority',
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: 1000,
            prompt_tokens_details: { cached_tokens: 250 },
            completion_tokens: 120,
            completion_tokens_details: { reasoning_tokens: 20 },
          },
        }),
      )
      return true
    },
  })
  t.after(mock.close)
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const a = svc.root
  const p = (await a.ok('projects')).find((p) => p.id === 'default')
  await a.ok('projects/default', { name: p.name, version: p.version, protection: { batches: true } })
  const key = await a.ok('keys', { project: 'default', name: 'conditional audit' })
  const c = await a.ok('channels', {
    name: 'conditional local',
    provider: 'openai',
    url: mock.url + '/ok/v1',
    apiKey: 'local-fixture-only',
  })
  const model = 'rule-demo'
  const cost = {
    ...base,
    conditions: [{ name: '采购加收', when: [{ metric: 'output', op: 'gt', value: 100 }], fee: '0.0001' }],
  }
  const lanes = [{ channel: c.id, upstream: 'local-measure', cost }]
  await a.ok('models/publish', { models: [{ name: model, lanes, rate, maxOutput: 512 }] })
  const draft = {
    project: 'default',
    version: 0,
    rule: { label: 'Local contract', models: [model], bps: 8000, expires: null },
  }
  const plan = await a.ok('pricing/agreements/preview', draft)
  await a.ok('pricing/agreements/publish', {
    ...draft,
    revision: plan.revision,
    confirmed: true,
    acceptLoss: true,
  })
  const call = async (path, data, extra = {}, expected = 200) => {
    const form = data instanceof FormData
    const res = await svc.call('/v1/' + path, {
      headers: {
        authorization: 'Bearer ' + key.token,
        ...(!form && { 'content-type': 'application/json' }),
        ...extra,
      },
      method: data ? 'POST' : 'GET',
      body: data ? (form ? data : JSON.stringify(data)) : undefined,
    })
    const msg = path.endsWith('/content') ? JSON.parse((await res.text()).trim()) : await res.json()
    assert.equal(res.status, expected, path + ' ' + (msg.error?.code || ''))
    return { ...msg, rid: res.headers.get('x-request-id') }
  }
  const body = {
    model,
    messages: [{ role: 'user', content: 'x'.repeat(3000) }],
    max_tokens: 256,
    metadata: { batch: true, conditions: [] },
  }
  const quote = await call('estimate', { request: body })
  assert.equal(quote.price_window, 'peak')
  assert(Number(quote.reserve) >= 0.00382)
  await call('chat/completions', body, { 'x-niceapi-max-usd': '0.00001' }, 402)
  assert.equal(mock.count, 0)
  const item = await call('chat/completions', body, {
    'x-niceapi-max-usd': quote.reserve,
    'x-niceapi-price-version': String(quote.price_version),
  })
  const bill = (await call('requests/' + item.rid)).billing
  const log = await a.ok('logs/' + item.rid)
  assert.equal(log.charged, 3820000)
  assert.equal(log.cost, 1115000)
  assert.equal(log.receipt.uncovered, 0)
  assert.equal(log.receipt.savings, 705000)
  assert.equal(evidence(log.receipt.lines).name, '推理请求')
  assert.equal(evidence(bill.lines).checks[1].actual, 20)
  assert.equal(bill.charged, '0.00382')
  assert.equal(bill.held, '0')
  const file = new FormData()
  const endpoint = '/v1/chat/completions'
  file.append('purpose', 'batch')
  file.append(
    'file',
    new Blob([JSON.stringify({ custom_id: 'local', method: 'POST', url: endpoint, body }) + '\n']),
    'local.jsonl',
  )
  const payload = { endpoint, input_file_id: (await call('files', file)).id, completion_window: '24h' }
  const preview = await call('batches/preview', payload)
  const job = await call('batches', { ...payload, max_total_usd: preview.reserve_usd })
  let done
  for (let i = 0; i < 100; i++) {
    done = await call('batches/' + job.id)
    if (done.status !== 'in_progress') break
    await wait(80)
  }
  assert.equal(done.status, 'completed')
  const row = await call('files/' + done.output_file_id + '/content')
  assert.equal(row.niceapi.charged_usd, '0.00241')
  const second = (await call('requests/' + row.response.request_id)).billing
  assert.equal(second.batch_bps, 5000)
  assert.equal(evidence(second.lines).name, '推理请求')
  const m = (await a.ok('models'))[0]
  const next = { ...rate, conditions: [{ ...conditions[0], fee: '0.002' }, conditions[1]] }
  const patch = {
    entries: [{ name: model, version: m.version, rate: next }],
    reason: 'Apply reviewed formula',
    sample,
  }
  const check = await a.ok('pricing/preview', patch)
  assert.equal(check.needsReview, true)
  assert.equal(check.items[0].history.matched, 2)
  assert.equal(BigInt(check.items[0].history.after) - BigInt(check.items[0].history.before), 2000000n)
  await a.expect(400, 'pricing/submit', { ...patch, revision: check.revision })
  const live = await a.ok('pricing/submit', { ...patch, revision: check.revision, confirmed: true })
  assert.equal((await call('requests/' + item.rid)).billing.charged, '0.00382')
  assert.equal(
    (await a.ok('logs/' + item.rid)).receipt.lines.find((l) => l.kind === 'condition').unit,
    '0.001',
  )
  const updated = await call('chat/completions', body)
  assert.equal((await call('requests/' + updated.rid)).billing.charged, '0.00482')
  const journal = await a.ok('pricing/' + live.id)
  const undo = {
    undo: live.id,
    reason: 'Restore previous formula',
    entries: journal.items.map((v) => ({ name: v.name, version: v.liveVersion, rate: v.from })),
  }
  const rollback = await a.ok('pricing/preview', undo)
  await a.ok('pricing/submit', { ...undo, revision: rollback.revision, confirmed: true })
  assert.equal((await a.ok('models'))[0].rate.conditions[0].fee, '0.001')
})
