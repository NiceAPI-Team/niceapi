import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { fresh } from './lab.mjs'
import { fixture } from '../provider.js'

const tokens = { mode: 'tokens', input: '1', read: '0.2', write: '2', write1h: '3', output: '4' }
const each = { mode: 'request', each: '0.01' }
const chat = (model, stream = false) => ({
  model,
  messages: [{ role: 'user', content: '你好！这是私人的输入。' }],
  stream,
  max_tokens: 80,
})
function client(svc, key) {
  async function api(path, data, extra = {}, status = 200) {
    const form = data instanceof FormData
    const resp = await svc.call('/v1/' + path, {
      headers: {
        ...(!form && { 'content-type': 'application/json' }),
        authorization: 'Bearer ' + key.token,
        ...extra,
      },
      method: data ? 'POST' : 'GET',
      body: data ? (form ? data : JSON.stringify(data)) : undefined,
    })
    const msg = resp.headers.get('content-type')?.includes('application/json')
      ? await resp.json()
      : await resp.text()
    assert.equal(
      resp.status,
      status,
      path +
        ' ' +
        resp.status +
        ' ' +
        (msg?.error?.code || '') +
        ' ' +
        (msg?.error?.message || '') +
        ' ' +
        svc.stderr().slice(-220),
    )
    return { v: msg, id: resp.headers.get('x-request-id'), h: resp.headers }
  }
  return api
}
async function setup(t, override) {
  const mock = await fixture({ capture: true, override })
  t.after(mock.close)
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const { root: a } = svc
  const key = await a.ok('keys', { name: 'SDK', project: 'default' })
  const api = client(svc, key)
  async function lane(scenario = 'ok', provider = 'openai', opts = {}) {
    const url = mock.url + '/' + scenario + (provider === 'gemini' ? '/v1beta' : '/v1')
    const channel = await a.ok('channels', {
      name: provider + ' ' + scenario,
      provider,
      url,
      apiKey: 'secret-for-local-fixture',
      ...opts,
    })
    return { channel: channel.id, upstream: 'private-' + scenario }
  }
  async function publish(name, lanes, extra = {}) {
    const model = {
      name,
      lanes,
      maxOutput: 512,
      rate: tokens,
      policy: 'adaptive',
      tuning: { allowPreference: true, explore: 0 },
      ...extra,
    }
    await a.ok('models/publish', { models: [model] })
  }
  return { mock, svc, a, key, api, lane, publish }
}
test('atomic admit, quote, alias preservation, price guard, scoped receipts, partial refund', async (t) => {
  const { mock, svc, a, key, api, lane, publish } = await setup(t)
  await publish('nice', [await lane()])
  const model = (await api('models')).v.data[0]
  assert.equal(model.id, 'nice')
  assert.equal(model.pricing.version, model.price_version)
  assert.equal(model.max_output_tokens, 512)
  const body = chat('nice')
  const quote = (await api('estimate', { request: body })).v
  assert.equal(quote.price_version, model.price_version)
  assert.equal(quote.route_available, true)
  assert.equal(mock.count, 0)
  await api('chat/completions', body, { 'x-niceapi-max-usd': '0.000001' }, 402)
  await api('chat/completions', body, { 'x-niceapi-price-version': '9999' }, 409)
  const guard = {
    'idempotency-key': 'order-1',
    'x-niceapi-max-usd': quote.reserve,
    'x-niceapi-price-version': String(quote.price_version),
    'x-niceapi-preference': 'latency',
  }
  const { v, h, id } = await api('chat/completions', body, guard)
  assert.equal(v.model, 'nice')
  assert.ok(v.choices[0].message.content)
  assert.equal(h.get('x-niceapi-status'), 'ok')
  assert.equal(h.get('x-niceapi-charge-nano-usd'), '292000')
  assert.equal(mock.calls[0].body.model, 'private-ok')
  assert.equal(mock.calls[0].headers.authorization, 'Bearer secret-for-local-fixture')
  assert.equal(mock.calls[0].headers['x-niceapi-max-usd'], undefined)
  await api('chat/completions', body, guard, 409)
  assert.equal(mock.count, 1)
  const record = (await api('requests/by-idempotency-key', null, guard)).v
  assert.equal(id, record.id)
  assert.equal(record.billing.charged, '0.000292')
  assert.equal((await api('usage')).v.spent, '0.000292')
  assert.equal(record.billing.held, '0')
  assert.equal(record.usage.read, 40)
  assert.doesNotMatch(JSON.stringify(record), /private-ok|secret-for|私人的输入/)
  const other = client(svc, await a.ok('keys', { name: 'other', project: 'default' }))
  await other('requests/' + id, null, {}, 404)
  const refund = { expected: 292000, amount: '0.000092', note: '调整' }
  await a.ok('logs/' + id + '/refund', refund)
  await a.expect(409, 'logs/' + id + '/refund', refund)
  assert.equal((await api('refunds')).v.data[0].amount, '0.000092')
  assert.equal((await api('requests/' + id)).v.billing.charged, '0.0002')
  assert.equal((await api('usage')).v.spent, '0.0002')
  assert.equal((await other('refunds')).v.data.length, 0)
  await a.ok('logs/' + id + '/refund', {
    expected: 200000,
    amount: '0.00005',
    note: '退款原因仅对管理员可见',
  })
  const first = (await api('refunds?request_id=' + id + '&limit=1')).v
  assert.equal(first.total_count, 2)
  assert.equal(first.total_amount, '0.000142')
  assert.equal(first.has_more, true)
  assert.equal(first.data[0].request_id, id)
  assert.equal(first.data[0].id, first.next_before)
  assert.equal(first.data[0].model, 'nice')
  assert.equal(first.data[0].object, 'refund')
  assert.equal(first.data[0].currency, 'USD')
  assert.ok(first.data[0].at_ms >= first.data[0].started_ms)
  assert.doesNotMatch(JSON.stringify(first), /仅对管理员可见|private-ok/)
  const next = (await api('refunds?model=nice&before=' + first.next_before)).v
  assert.equal(next.total_amount, first.total_amount)
  assert.equal(next.next_before, null)
  assert.equal(next.data.length, 1)
  assert.notEqual(next.data[0].id, first.next_before)
  assert.equal((await api('refunds?from_ms=' + (first.data[0].at_ms + 1))).v.total_amount, '0')
  await other('refunds?before=' + first.next_before, null, {}, 404)
  await api('refunds?model=hidden&before=' + first.next_before, null, {}, 404)
  await api('refunds?limit=0', null, {}, 400)
  await api('refunds?from_ms=4&to_ms=3', null, {}, 400)
  await api('refunds?to_ms=-1', null, {}, 400)
  await api('requests?status=unknown', null, {}, 400)
  await api('requests?limit=101', null, {}, 400)
  await other('requests?before=' + id, null, {}, 404)
  const browser = await a.ok('play', { key: key.id, project: 'default', request: body })
  assert.equal(browser.model, 'nice')
  assert.equal(mock.calls.at(-1).headers.cookie, undefined)
})
test('streaming commits only after visible content, switches slow or failed lanes once, never after output', async (t) => {
  const { a, api, mock, lane, publish } = await setup(t, async (c, r) => {
    if (c.scenario === 'stall') {
      r.writeHead(200, { 'content-type': 'text/event-stream' })
      r.write('data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n')
      await delay(500)
      r.end()
      return true
    }
  })
  const good = await lane('split')
  for (const name of ['rate', 'stall', 'pre-error', 'partial', 'truncate', 'invalid']) {
    const first = { ...(await lane(name)), priority: 10 }
    await publish(name, [first, good], { tuning: { firstContentMs: 140, explore: 0 } })
    const before = mock.count
    const broken = ['partial', 'truncate'].includes(name)
    const { v, id } = await api(
      'chat/completions',
      { ...chat(name, true), stream_options: { include_usage: true } },
      {},
      name === 'invalid' ? 400 : 200,
    )
    assert.equal(mock.count - before, broken || name === 'invalid' ? 1 : 2, name)
    const rec = (await api('requests/' + id)).v
    assert.equal(rec.status, broken ? 'review' : name === 'invalid' ? 'failed' : 'ok', name)
    if (name === 'invalid') continue
    if (name === 'stall') assert.equal(rec.first_content_switched, true)
    assert.match(v, /data: \[DONE\]/)
    assert.doesNotMatch(v, /�|private-|fixture error/)
    if (broken) {
      assert.match(v, /"error":/)
      assert.notEqual(rec.billing.held, '0')
      continue
    }
    assert.equal(v.match(/"role":"assistant"/g)?.length, 1)
    assert.equal(rec.billing.charged, '0.000292')
    assert.equal(rec.billing.held, '0')
    const log = await a.ok('logs/' + id)
    assert.match(
      JSON.stringify(log),
      new RegExp(
        name === 'stall' ? 'first_content_timeout' : name === 'rate' ? 'upstream_limited' : 'bad_upstream',
      ),
    )
  }
})
test('native and translated protocols preserve usage, route alias, streaming boundaries and continuation scope', async (t) => {
  const { a, svc, api, mock, lane, publish } = await setup(t)
  const claude = await lane('claude', 'anthropic'),
    google = await lane('google', 'gemini'),
    native = await lane()
  await publish('claude', [claude], { tuning: { allowCount: true } })
  await publish('google', [google], { tuning: { allowCount: true } })
  await publish('to-response', [{ ...native, dialect: 'responses' }])
  await publish('to-chat', [{ ...native, dialect: 'chat' }])
  await publish('stored', [native], { tuning: { continuationHours: 2, allowCount: true } })
  for (const name of ['claude', 'google', 'to-response']) {
    for (const stream of [false, true]) {
      const { v, id } = await api('chat/completions', {
        ...chat(name, stream),
        stream_options: { include_usage: true },
      })
      const rec = (await api('requests/' + id)).v
      assert.equal(rec.status, 'ok', name)
      if (name === 'to-response') assert.equal(rec.converted_to, 'responses')
      assert.equal(rec.usage.output, 51)
      assert.equal(rec.usage.read, 40)
      assert.equal(rec.usage.write1h, name === 'claude' ? 2 : 0)
      if (stream) {
        assert.match(v, /\[DONE\]/)
        assert.match(v, /"completion_tokens":51/)
        assert.doesNotMatch(v, /private-/)
      } else {
        assert.equal(v.model, name)
        assert.ok(v.choices[0].message.content)
      }
    }
  }
  const count = await api('messages/count_tokens', { model: 'claude', messages: chat('claude').messages })
  assert.equal(count.v.input_tokens, 14)
  assert.equal((await api('requests/' + count.id)).v.billing.charged, '0')
  assert.equal(mock.calls.at(-1).headers['x-api-key'], 'secret-for-local-fixture')
  const gem = await api('models/google:streamGenerateContent', {
    contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
  })
  assert.match(gem.v, /"modelVersion":"google"/)
  assert.equal(mock.calls.at(-1).headers['x-goog-api-key'], 'secret-for-local-fixture')
  assert.equal(mock.calls.at(-1).query, '?alt=sse')
  const anth = await api('messages', chat('claude', true))
  assert.match(anth.v, /event: message_stop/)
  const bridge = await api('responses', { model: 'to-chat', input: 'Hello', stream: true })
  assert.match(bridge.v, /event: response.completed/)
  assert.match(bridge.v, /event: response.output_text.delta/)
  assert.doesNotMatch(bridge.v, /\[DONE\]/)
  const saved = await api('responses', { model: 'stored', input: 'Hi', store: true })
  assert.match(saved.v.id, /^resp_nice_/)
  const next = { model: 'stored', input: 'next', previous_response_id: saved.v.id }
  const other = client(svc, await a.ok('keys', { name: 'other', project: 'default' }))
  await other('responses', next, {}, 404)
  const cont = await api('responses', next)
  assert.equal(cont.v.model, 'stored')
  assert.equal(mock.calls.at(-1).body.previous_response_id, 'resp_fixture')
  assert.equal((await api('responses/forget', { id: saved.v.id })).v.deleted, true)
  await api('responses', next, {}, 404)
})
test('unreported usage holds a reservation, operator settles once, parallel allocation and duplicate requests stay bounded', async (t) => {
  const { svc, a, api, mock, lane, publish } = await setup(t, async (c) => {
    if (c.scenario === 'ok') await delay(125)
  })
  await publish('no-usage', [await lane('missing')])
  const missing = await api('chat/completions', chat('no-usage'))
  assert.equal(missing.h.get('x-niceapi-status'), 'review')
  const record = (await api('requests/' + missing.id)).v
  assert.notEqual(record.billing.held, '0')
  const d = { action: 'confirm', usage: { input: 100, output: 30 }, note: '上游账单' }
  await a.ok('logs/' + missing.id + '/review', d)
  await a.expect(409, 'logs/' + missing.id + '/review', d)
  const done = (await api('requests/' + missing.id)).v
  assert.equal(done.billing.held, '0')
  assert.equal(done.billing.charged, '0.00022')
  await publish('fixed', [await lane()], { rate: each })
  const key = await a.ok('keys', { name: 'tiny', project: 'default', budget: '0.01', parallel: 10 })
  const before = mock.count
  const send = () =>
    svc.call('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key.token, 'content-type': 'application/json' },
      body: JSON.stringify(chat('fixed')),
    })
  const results = await Promise.all(Array.from({ length: 8 }, send))
  assert.equal(results.filter((r) => r.status === 200).length, 1)
  assert.equal(results.filter((r) => r.status === 402).length, 7)
  assert.equal(mock.count - before, 1)
  assert.equal((await client(svc, key)('usage')).v.remaining, '0')
})
test('vectors, file uploads, audio binary and other native endpoints', async (t) => {
  const { api, mock, lane, publish } = await setup(t)
  const native = await lane(),
    gem = await lane('vector', 'gemini')
  for (const [name, provider] of [
    ['embed', native],
    ['gembed', gem],
  ]) {
    await publish(name, [provider], { kind: 'embedding', tuning: { vectorSize: 4 } })
    const { v, id } = await api('embeddings', { model: name, input: ['a', 'b'] })
    assert.equal(v.data.length, 2)
    assert.equal(v.data[0].embedding.length, 4)
    assert.equal((await api('requests/' + id)).v.usage.input, 32)
  }
  for (const [kind, path, body] of [
    ['image', 'images/generations', { prompt: 'A' }],
    ['speech', 'audio/speech', { input: 'hello' }],
    ['moderation', 'moderations', { input: 'a' }],
    ['rerank', 'rerank', { query: 'a', documents: ['b'] }],
    ['completion', 'completions', { prompt: 'abc' }],
  ]) {
    await publish(kind, [native], { kind, rate: each })
    const { v, h } = await api(path, { model: kind, ...body })
    assert.equal(h.get('x-niceapi-charge-nano-usd'), '10000000')
    if (kind === 'speech') assert.match(v, /RIFFfixture/)
  }
  await publish('audio', [native], { kind: 'transcription', rate: each })
  const form = new FormData()
  form.set('model', 'audio')
  form.set('response_format', 'text')
  form.set('file', new Blob(['audio'], { type: 'audio/wav' }), 'private-name.wav')
  const upload = await api('audio/transcriptions', form)
  assert.match(upload.v, /演示/)
  assert.equal(mock.calls.at(-1).files[0].name, 'upload.wav')
})
test('machine-readable contract, effective budgets and conversion preflight', async (t) => {
  const { svc, a, publish, lane, mock } = await setup(t)
  const spec = await (await svc.call('/openapi.json')).json()
  const home = await svc.call('/')
  assert.equal(home.headers.get('cache-control'), 'no-cache')
  const html = await home.text()
  const preloads = [...html.matchAll(/href="\/(module-[A-Z0-9]{8}\.js)"/g)].map((m) => m[1])
  assert.ok(preloads.length > 0)
  const pending = new Set(['app.js'])
  for (const file of pending) {
    const resp = await svc.call('/' + file, { headers: { 'accept-encoding': 'gzip' } })
    assert.equal(resp.status, 200, file)
    assert.match(resp.headers.get('content-type'), /javascript/)
    assert.equal(resp.headers.get('content-encoding'), 'gzip')
    if (file !== 'app.js') assert.match(resp.headers.get('cache-control'), /immutable/)
    const body = await resp.text()
    for (const [, name] of body.matchAll(/\.\/(module-[A-Z0-9]{8}\.js)/g)) pending.add(name)
  }
  assert.ok(pending.size > preloads.length + 1 && preloads.every((k) => pending.has(k)))
  assert.equal((await svc.call('/module-00000000.js')).status, 404)
  const runtime = await (await svc.call('/healthz')).json()
  assert.equal(spec.info.version, runtime.version)
  assert.equal(spec.openapi, '3.1.1')
  assert.ok(spec.paths['/v1/refunds'].get)
  assert.ok(spec.paths['/v1beta1/publishers/google/models/{alias}:embedContent'].post)
  const key = await a.ok('keys', {
    name: 'model checks',
    project: 'default',
    period: 'month',
    budget: '2',
    windows: { week: '1', day: '0.5' },
  })
  const api = client(svc, key)
  const r = (await api('usage')).v
  assert.equal(r.subscription, null)
  assert.equal(r.windows.length, 3)
  for (const w of r.windows) {
    assert.equal(w.scope, 'key')
    assert.ok(w.reset_ms > Date.now())
    assert.ok(w.since_ms <= Date.now())
  }
  const laneA = await lane()
  await publish('pics', [laneA], {
    kind: 'image',
    rate: { mode: 'variants', unit: 'image', values: { 'auto:auto': '0.01' } },
  })
  assert.equal((await api('models/pics')).v.pricing.unit, 'image')
  await publish('limited', [{ ...laneA, constraints: { exclude: ['structured'] } }])
  const req = { ...chat('limited'), response_format: { type: 'json_object' } }
  const quote = (await api('estimate', { request: req })).v
  assert.ok(quote.required.includes('structured'))
  assert.equal(quote.route_available, false)
  assert.equal(quote.constraint.scope, 'key')
  assert.equal(quote.constraint.period, 'day')
  assert.equal(quote.constraint.reset_ms, r.windows.find((x) => x.period === 'day').reset_ms)
  await api('chat/completions', req, {}, 400)
  await publish('bridge', [{ ...laneA, dialect: 'responses' }])
  const good = (await api('estimate', { request: chat('bridge') })).v
  assert.deepEqual(good.conversions, ['responses'])
  const unsupported = { ...chat('bridge'), unknown_provider_property: true }
  const bad = (await api('estimate', { request: unsupported })).v
  assert.equal(bad.route_available, false)
  assert.ok(bad.conversion_issue)
  await api('chat/completions', unsupported, {}, 400)
  assert.equal((await api('requests')).v.data.length, 0)
  assert.equal(mock.count, 0)
})

test('scheduled USD price, cached subtotals, threshold, quote guards and immutable receipts', async (t) => {
  const { a, api, mock, lane, publish } = await setup(t, async (c, r) => {
    if (c.scenario !== 'metered') return
    const usage = {
      prompt_tokens: 10000,
      prompt_cache_hit_tokens: 8000,
      prompt_cache_miss_tokens: 2000,
      completion_tokens: 1000,
      completion_tokens_details: { reasoning_tokens: 400 },
    }
    r.writeHead(200, { 'content-type': 'application/json' })
    r.end(
      JSON.stringify({
        id: 'test',
        object: 'chat.completion',
        model: c.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage,
      }),
    )
    return true
  })
  const low = { mode: 'tokens', input: '0.15', read: '0.003', output: '0.6' }
  const high = { mode: 'tokens', input: '0.30', read: '0.006', output: '1.20' }
  const rate = {
    ...low,
    schedule: { zone: 'Asia/Shanghai', days: [1, 2, 3, 4, 5, 6, 7], periods: ['00:00-24:00'], peak: high },
  }
  const l = { ...(await lane('metered')), cost: { ...rate, schedule: { ...rate.schedule, peak: low } } }
  await publish('priced', [l], { rate, maxOutput: 4096 })
  const model = (await api('models')).v.data[0]
  assert.deepEqual(model.routing_preferences, [])
  assert.equal(model.pricing.current_window, 'peak')
  const body = {
    ...chat('priced'),
    messages: [{ role: 'user', content: 'x'.repeat(10000) }],
    max_tokens: 1500,
  }
  const stop = { 'x-niceapi-price-window': 'off_peak' }
  const q = (await api('estimate', { request: body }, { ...stop, 'x-niceapi-max-usd': '0.00000001' })).v
  assert.equal(q.price_window, 'peak')
  assert.equal(q.price_ok, false)
  assert.equal(q.limit_ok, false)
  await api('chat/completions', body, stop, 409)
  await api('chat/completions', body, { 'x-niceapi-price-window': 'invalid' }, 400)
  assert.equal(mock.count, 0)
  const current = await api('chat/completions', body, {
    'x-niceapi-price-version': String(q.price_version),
    'x-niceapi-price-window': q.price_window,
    'x-niceapi-max-usd': q.reserve,
  })
  const invoice = (await api('requests/' + current.id)).v.billing
  assert.equal(invoice.price_window, 'peak')
  assert.equal(invoice.time_zone, 'Asia/Shanghai')
  assert.equal(invoice.charged, '0.001848')
  assert.equal(
    invoice.lines.reduce((a, v) => a + Math.round(Number(v.amount) * 1e9), 0),
    1848000,
  )
  assert.equal(invoice.rate.schedule, undefined)
  const log = await a.ok('logs/' + current.id)
  assert.equal(log.cost, 924000)
  assert.equal(log.receipt.priceWindow, 'peak')
  const m = (await a.ok('models'))[0]
  const change = async (rate) => ({
    entries: [{ name: m.name, version: m.version, rate }],
    reason: 'new clock',
  })
  const patch = await change({ ...rate, schedule: { ...rate.schedule, offDates: ['2027-01-01'] } })
  const preview = await a.ok('pricing/preview', {
    ...patch,
    sample: { input: 2000, read: 8000, output: 1000 },
  })
  assert.equal(preview.items[0].calendarChanged, true)
  assert.equal(preview.items[0].example.peak, 1848000)
  assert.equal(preview.items[0].example.base, 924000)
  const next = await change({
    ...low,
    fees: { perRequest: '0.0001' },
    tier: { above: 5000, ...low },
    extraTiers: [{ above: 9000, ...high }],
    extra: { reasoning: '1' },
  })
  const check = await a.ok('pricing/preview', next)
  assert.equal(check.impact.after, '1868000')
  await a.ok('pricing/submit', { ...next, revision: check.revision, confirmed: true })
  assert.equal((await api('requests/' + current.id)).v.billing.charged, '0.001848')
  const changed = await api('chat/completions', body)
  const bill = (await api('requests/' + changed.id)).v.billing
  assert.equal(bill.charged, '0.001868')
  assert.equal(bill.input_above, 9000)
  assert.equal(bill.lines.find((x) => x.kind === 'output').quantity, 600)
  assert.equal(bill.lines.find((x) => x.kind === 'reasoning').quantity, 400)
  assert.equal(bill.lines.find((x) => x.kind === 'perRequest').quantity, 1)
})

test('context sizing is separate from money reservation and route issues are actionable', async (t) => {
  const { api, mock, lane, publish } = await setup(t)
  await publish('small', [{ ...(await lane()), constraints: { context: 2048, output: 256 } }])
  const predict = async (count, max = 200) =>
    (
      await api('estimate', {
        request: {
          ...chat('small'),
          messages: [{ role: 'user', content: '法'.repeat(count) }],
          max_tokens: max,
        },
      })
    ).v
  const ok = await predict(600)
  assert(ok.input_estimate < 800 && ok.reservation_input > 1900)
  assert(ok.route_available)
  const large = await predict(2100)
  assert(!large.route_available)
  assert.match(large.route_reason, /缩短消息/)
  assert.doesNotMatch(JSON.stringify(large), /private-ok/)
  assert.match((await predict(1, 400)).route_reason, /降低最大输出/)
  assert.equal(mock.count, 0)
})

test('administrator can try arbitrary price templates before publishing even one model', async (t) => {
  const { root } = await fresh(t)
  const first = await root.ok('state')
  assert.equal(first.models.length, 0)
  const rate = {
    mode: 'tokens',
    input: '0.15',
    output: '0.6',
    read: '0.003',
    schedule: {
      zone: 'Asia/Shanghai',
      days: [2],
      periods: ['09:00-12:00'],
      peak: { mode: 'tokens', input: '0.3', read: '0.006', output: '1.2' },
    },
  }
  const sample = { input: 2000, read: 8000, output: 1000 }
  const plain = await root.ok('pricing/simulate', { rate, sample })
  assert.equal(plain.base, 924000)
  assert.equal(plain.peak, 1848000)
  assert.equal(
    plain.peakLines.reduce((sum, x) => sum + x.amount, 0),
    plain.peak,
  )
  const custom = { ...rate, batch: { bps: 5000 }, fees: { minimum: '0.003', webSearch: '0.001' } }
  const test = await root.ok('pricing/simulate', {
    rate: custom,
    sample: { ...sample, detail: { webSearch: 2 } },
    batch: true,
  })
  assert.equal(test.base, 3000000)
  assert.equal(test.lines.at(-1).kind, 'minimum')
  await root.expect(400, 'pricing/simulate', { rate: { mode: 'free' }, sample })
  await root.expect(400, 'pricing/simulate', { rate, sample: { ...sample, detail: { reasoning: 1001 } } })
  assert.equal((await root.ok('state')).models.length, 0)
  assert.equal((await root.ok('logs?range=all')).rows.length, 0)
})
