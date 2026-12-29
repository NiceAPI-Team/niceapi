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

test('empty successful responses and image placeholders release funds, tools remain useful, filtering never triggers replay', async (t) => {
  const { a, api, lane, publish, mock } = await setup(t, ({ scenario, body }, r) => {
    if (!scenario.startsWith('guard-')) return false
    r.setHeader(
      'x-request-id',
      scenario === 'guard-unsafe' ? 'secret-for-local-fixture' : 'trace-' + scenario,
    )
    if (scenario === 'guard-image') {
      r.setHeader('content-type', 'application/json')
      r.end(JSON.stringify({ data: [{ revised_prompt: 'x', url: '' }] }))
      return true
    }
    const stop = scenario === 'guard-filter' ? 'content_filter' : 'stop'
    const message =
      scenario === 'guard-tool'
        ? { content: null, tool_calls: [{ type: 'function', function: { name: 'clock', arguments: '{}' } }] }
        : { role: 'assistant', content: ' \n\t', tool_calls: [] }
    const usage = { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 }
    if (body.stream) {
      r.setHeader('content-type', 'text/event-stream')
      r.end(
        'data: ' +
          JSON.stringify({ choices: [{ index: 0, delta: message, finish_reason: stop }], usage }) +
          '\n\ndata: [DONE]\n\n',
      )
    } else {
      r.setHeader('content-type', 'application/json')
      r.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: stop }], usage }))
    }
    return true
  })
  const fallback = await lane()
  for (const [name, stream, status, retry] of [
    ['blank', false, 502, false],
    ['sse', true, 502, false],
    ['unsafe', false, 502, false],
    ['filter', true, 422, true],
    ['retry', true, 200, true],
    ['json', false, 200, true],
    ['tool', true, 200, false],
    ['image', false, 502, true],
  ]) {
    const img = name === 'image'
    await publish(name, [{ ...(await lane('guard-' + name)), priority: 20 }, fallback], {
      kind: img ? 'image' : 'chat',
      attempts: 2,
      rate: each,
      tuning: { emptyReply: retry ? 'retry' : 'stop', explore: 0 },
    })
    const before = mock.count
    const result = await api(
      img ? 'images/generations' : 'chat/completions',
      img ? { model: name, prompt: 'x' } : chat(name, stream),
      {},
      status,
    )
    assert.equal(mock.count - before, ['retry', 'json'].includes(name) ? 2 : 1, name)
    const receipt = (await api('requests/' + result.id)).v
    assert.equal(receipt.billing.charged, status === 200 ? '0.01' : '0', name)
    assert.equal(receipt.billing.held, '0', name)
    assert.doesNotMatch(JSON.stringify(receipt), /trace-guard|secret-for/)
    if (status !== 200)
      assert.equal(result.v.error.code, status === 422 ? 'content_filtered' : 'empty_response')
    const details = JSON.stringify(await a.ok('logs/' + result.id))
    if (name !== 'unsafe') assert.match(details, /trace-guard-/)
    assert.doesNotMatch(details, /secret-for-local-fixture/)
  }
})
test('SDK discovery respects route limits and encoded aliases, and never exposes private routing data', async (t) => {
  const { a, api, lane, publish } = await setup(t)
  const model = 'studio/family+chat',
    ch = await lane()
  await publish(model, [{ ...ch, constraints: { context: 2048, output: 256, exclude: ['vision', 'tools'] } }])
  await a.ok('models/card', { name: model, description: 'studio card' })
  for (const url of ['models/studio%2Ffamily%2Bchat', 'models/' + model]) {
    const { v } = await api(url)
    assert.equal(v.id, model)
    assert.equal(v.max_output_tokens, 256)
    assert.equal(v.context_window, 2048)
    assert.equal(v.card.description, 'studio card')
    assert.ok(v.blocked_capabilities.includes('vision'))
    assert.doesNotMatch(JSON.stringify(v), /private-|secret-for|upstream|channels/)
  }
})

test('key and project call ceilings share transactions with admission, including zero-priced routes', async (t) => {
  const { mock, api, a, key, svc, lane, publish } = await setup(t)
  await publish('free', [await lane()], { rate: { mode: 'free' } })
  const body = chat('free')
  await a.ok('projects/default', { version: 1, name: 'Default', capacity: { calls: { week: 2 } } })
  await a.ok('keys/' + key.id, {
    version: 1,
    capacity: { networks: ['127.0.0.0/8'], calls: { day: 1, month: 2, lifetime: 3 }, tpm: 9000 },
  })
  const q = (await api('estimate', { request: body })).v
  assert.equal(q.capacity_ok, true)
  const send = (key) =>
    svc.call('/v1/chat/completions', {
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key.token },
      method: 'POST',
      body: JSON.stringify(body),
    })
  const replies = await Promise.all([send(key), send(key), send(key)])
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 429, 429])
  const u = (await api('usage')).v
  assert.equal(u.capacity.key.calls.day.remaining, 0)
  assert.equal(u.capacity.project.calls.week.used, 1)
  assert.ok(u.capacity.key.tpm.used > 0)
  const no = (await api('estimate', { request: body })).v
  assert.equal(no.capacity_ok, false)
  assert.match(no.capacity_reason, /密钥当日/)
  assert.equal((await api('chat/completions', body, {}, 429)).v.code, 'key_call_limit')
  const other = await a.ok('keys', { name: 'other', project: 'default' })
  assert.equal((await send(other)).status, 200)
  assert.equal((await client(svc, other)('chat/completions', body, {}, 429)).v.code, 'project_call_limit')
  assert.equal(mock.count, 2)
})
test('TPM reserves maximum completion before sending, and requests obey source and crossing-midnight windows', async (t) => {
  const { mock, api, a, key, lane, publish } = await setup(t)
  await publish('meter', [await lane()])
  const body = chat('meter')
  const edit = (version, capacity) => a.ok('keys/' + key.id, { version, capacity })
  await edit(1, { networks: ['192.0.2.0/24'] })
  assert.equal((await api('models', undefined, {}, 403)).v.code, 'key_source_denied')
  const weekday = new Date().getUTCDay() || 7
  await edit(2, { zone: 'UTC', hours: [{ days: [((weekday + 2) % 7) + 1], start: '21:00', end: '06:00' }] })
  assert.equal((await api('models', undefined, {}, 403)).v.code, 'key_outside_hours')
  await edit(3, { tpm: 64 })
  assert.equal((await api('estimate', { request: body })).v.capacity_ok, false)
  assert.equal((await api('chat/completions', body, {}, 429)).v.code, 'key_token_limit')
  assert.equal(mock.count, 0)
  await edit(4, {})
  await api('chat/completions', body)
  assert.equal(mock.count, 1)
})
test('bulk key creation and lifecycle are atomic and scoped, including stale versions, retries and rotation', async (t) => {
  const { a, key, svc } = await setup(t)
  const issue = {
    project: 'default',
    names: ['App A', 'App B'],
    action: 'create',
    capacity: { calls: { day: 9 } },
  }
  const out = await a.ok('keys/bulk', issue)
  assert.equal(out.keys.length, 2)
  for (const k of out.keys) {
    assert.match(k.token, /^nk_/)
    await client(svc, k)('models')
  }
  await a.expect(409, 'keys/bulk', { ...issue, names: ['App C', 'App A'] })
  const ids = out.keys.map((k) => ({ id: k.id, version: 1 }))
  const [first, last] = ids
  await a.expect(409, 'keys/bulk', {
    project: 'default',
    action: 'pause',
    keys: [first, { ...last, version: 9 }],
  })
  const list = await a.ok('keys')
  assert.equal(list.length, 3)
  assert.equal(list.find((k) => k.id === first.id).version, 1)
  assert.doesNotMatch(JSON.stringify(list), new RegExp(out.keys[0].token))
  const apply = (action, version) =>
    a.ok('keys/bulk', { project: 'default', action, keys: ids.map(({ id }) => ({ id, version })) })
  await apply('pause', 1)
  for (const k of out.keys) {
    await client(svc, k)('models', undefined, {}, 401)
  }
  await apply('enable', 2)
  const v = (await client(svc, out.keys[0])('usage')).v
  assert.equal(v.capacity.key.calls.day.limit, 9)
  const team = await a.ok('projects', { name: 'Other' })
  const invite = await a.ok('invitations', { project: team.id, role: 'member' })
  const m = svc.client()
  await m.ok('join', { token: invite.token, name: 'member2', password: 'Long-exercise-419!' })
  await m.expect(403, 'keys/bulk', issue)
  await m.expect(409, 'keys/bulk', { project: team.id, action: 'revoke', keys: [{ id: key.id, version: 1 }] })
  await apply('revoke', 3)
  for (const k of out.keys) {
    await client(svc, k)('models', undefined, {}, 401)
  }
  await client(svc, key)('models')
})

test('traffic overview counts a multi-channel recovery once, filters by path, omits private upstream details', async (t) => {
  const { a, svc, api, lane, publish } = await setup(t)
  const primary = { ...(await lane('rate')), priority: 10 }
  const backup = await lane('ok')
  await publish('public-alias', [primary, backup])
  const rid = (await api('chat/completions', chat('public-alias'))).id
  const data = await a.ok('pulse')
  assert.equal(data.total.requests, 1)
  assert.equal(data.total.retries, 1)
  assert.equal(data.total.saved, 1)
  assert.equal(data.total.first, null)
  assert.equal(data.total.latest, rid)
  assert.equal(data.incidents[0].id, rid)
  assert.equal(data.total.success, 100)
  assert.deepEqual(data.paths, [['default', 'public-alias', backup.channel, 1]])
  assert.equal(data.groups[1][0].charged, data.total.charged)
  assert.doesNotMatch(JSON.stringify(data), /private-|secret-for|Bearer|你好|127\.0\.0\.1/)
  assert.equal((await a.ok('pulse?range=15m&by=channel&id=' + primary.channel)).total.requests, 0)
  assert.equal((await a.ok('pulse?range=1h&by=project&id=default')).total.requests, 1)
  await a.expect(400, 'pulse?range=12m')
  await a.expect(400, 'pulse?by=user&id=default')
  const invitation = await a.ok('invitations', { project: 'default', role: 'viewer' })
  const member = svc.client()
  await member.ok('join', { name: 'watch', token: invitation.token, password: 'Test-scope-watch-2026!' })
  await member.expect(403, 'pulse')
  await svc.client().expect(401, 'pulse')
})

test('supplier-confirmed service tiers determine settlement and purchase cost, never a requested discount', async (t) => {
  const { a, api, lane, publish, mock } = await setup(t, ({ scenario, body }, r) => {
    if (!scenario.startsWith('tier-')) return false
    const tier = scenario.replace('tier-', '')
    const service_tier = tier === 'unknown' ? undefined : tier
    const usage = { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens: 5 }
    if (body.stream) {
      r.setHeader('content-type', 'text/event-stream')
      const event = (v) => 'data: ' + JSON.stringify(v) + '\n\n'
      r.end(
        event({
          service_tier,
          choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }],
        }) +
          event({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
          event({ usage, choices: [] }) +
          'data: [DONE]\n\n',
      )
    } else {
      r.setHeader('content-type', 'application/json')
      r.end(
        JSON.stringify({
          service_tier,
          usage,
          choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
        }),
      )
    }
    return true
  })
  const rate = {
    mode: 'tokens',
    input: '1',
    read: '0.5',
    output: '2',
    serviceBps: { priority: 20000, flex: 5000, fast: 15000 },
    fees: { perRequest: '0.0001' },
  }
  let calls = 0
  for (const [actual, code, ratio] of [
    ['default', 'standard', 10000],
    ['priority', 'priority', 20000],
    ['flex', 'flex', 5000],
    ['fast', 'fast', 15000],
    ['unknown', 'unreported', 10000],
  ]) {
    const name = 'service-' + actual
    const entry = {
      ...(await lane('tier-' + actual)),
      cost: { ...rate, fees: {}, serviceBps: { priority: 13000 } },
    }
    await publish(name, [entry], { rate })
    for (const stream of [false, true]) {
      const body = { ...chat(name, stream), service_tier: actual === 'default' ? 'priority' : 'flex' }
      const q = (await api('estimate', { request: body })).v
      assert.equal(q.service_reserve_bps, 20000)
      assert.equal(mock.count, calls)
      const response = await api('chat/completions', body)
      calls++
      const receipt = (await api('requests/' + response.id)).v.billing
      assert.equal(receipt.service_bps, ratio)
      assert.equal(receipt.service_tier, code)
      const expected = 100000 + (18000 * ratio) / 10000
      assert.equal(Math.round(Number(receipt.charged) * 1e9), expected)
      assert.equal(
        receipt.lines.reduce((n, v) => n + Math.round(Number(v.amount) * 1e9), 0),
        expected,
      )
      assert.equal(receipt.lines.at(-1).factorBps, undefined)
      assert.equal((await a.ok('logs/' + response.id)).cost, actual === 'priority' ? 23400 : 18000)
    }
  }
  const sample = { input: 6, read: 4, output: 5, detail: { serviceTier: 'priority' } }
  const result = await a.ok('pricing/simulate', {
    rate: {
      ...rate,
      batch: { bps: 5000 },
      schedule: {
        zone: 'UTC',
        periods: ['00:00-12:00'],
        days: [1, 2],
        peak: { mode: 'tokens', input: '2', read: '1', output: '4' },
      },
    },
    sample,
    batch: true,
  })
  assert.equal(result.base, 118000)
  assert.equal(result.peak, 136000)
  for (const serviceBps of [
    { default: 5000 },
    { priority: -1 },
    { fast: 1e8 },
    { wrong: 1 },
    { scale: 0 },
    { flex: 1.1 },
  ]) {
    await a.expect(400, 'pricing/simulate', { rate: { ...rate, serviceBps }, sample })
  }
})

test('physical units charge usable images, Unicode TTS and reported audio seconds, with no guess on missing duration', async (t) => {
  const { api, a, lane, publish, mock } = await setup(t, ({ body, path }, r) => {
    const answer = (value) => {
      r.writeHead(200, { 'content-type': 'application/json' })
      r.end(JSON.stringify(value))
      return true
    }
    if (path.endsWith('/images/generations'))
      return answer({
        data: [{ b64_json: 'eA==' }, { url: '  ' }, { url: 'https://fixture.example/image.png' }],
      })
    if (path.endsWith('/audio/transcriptions'))
      return answer({
        text: 'Sample',
        duration: 81,
        ...(body.prompt === 'unknown'
          ? { duration: undefined }
          : { usage: { type: 'duration', seconds: body.prompt === 'over' ? 135 : 17.1 } }),
      })
  })
  const source = await lane()
  const metered = (unit, each, opts) => ({ mode: 'metered', unit, each, ...opts })
  const speech = metered('character', '15', { maxQuantity: 16 })
  await publish('tts', [{ ...source, cost: { ...speech, each: '5' } }], { kind: 'speech', rate: speech })
  const txt = { model: 'tts', input: 'A你🚲' }
  assert.equal((await api('estimate', { endpoint: 'speech', request: txt })).v.reserve, '0.000045')
  const audio = await api('audio/speech', txt)
  assert.equal(audio.h.get('x-niceapi-charge-nano-usd'), '45000')
  assert.equal((await a.ok('logs/' + audio.id)).cost, 15000)
  await api('audio/speech', { model: 'tts', input: 'x'.repeat(17) }, {}, 400)
  const pics = { mode: 'variants', unit: 'image', maxQuantity: 4, values: { 'auto:auto': '0.015' } }
  await publish('poster', [source], { kind: 'image', rate: pics })
  const img = { model: 'poster', prompt: 'poster', n: 3 }
  const count = mock.count
  await api('images/generations', { ...img, n: 5 }, {}, 400)
  assert.equal(mock.count, count)
  assert.equal((await api('estimate', { endpoint: 'image', request: img })).v.reserve, '0.045')
  const gen = await api('images/generations', img)
  assert.equal(gen.h.get('x-niceapi-charge-nano-usd'), '30000000')
  assert.equal((await a.ok('logs/' + gen.id)).receipt.lines[0].quantity, 2)
  const single = metered('image', '0.008', { maxQuantity: 3 })
  await publish('flat-pic', [source], { kind: 'image', rate: single })
  const out = await api('images/generations', { ...img, model: 'flat-pic' })
  assert.equal(out.h.get('x-niceapi-charge-nano-usd'), '16000000')
  const price = metered('audioSecond', '0.006', { minQuantity: 10, step: 5, maxQuantity: 60 })
  await publish('asr', [{ ...source, cost: { ...price, each: '0.003' } }], {
    kind: 'transcription',
    rate: price,
  })
  const q = await a.ok('pricing/simulate', { rate: price, quantity: 18 })
  assert.equal(q.base, 2000000)
  assert.equal(q.lines[0].quantity, 20)
  assert.equal(q.lines[0].observed, 18)
  const request = (prompt = '', format = 'json', status = 200) => {
    const f = new FormData()
    f.set('model', 'asr')
    f.set('file', new Blob(['audio'], { type: 'audio/wav' }), 'test.wav')
    f.set('response_format', format)
    if (prompt) f.set('prompt', prompt)
    return api('audio/transcriptions', f, {}, status)
  }
  const start = mock.count
  await request('', 'text', 400)
  assert.equal(mock.count, start)
  const ok = await request()
  assert.equal(ok.h.get('x-niceapi-reserve-usd'), '0.006')
  assert.equal(ok.h.get('x-niceapi-charge-nano-usd'), '2000000')
  const log = await a.ok('logs/' + ok.id)
  assert.equal(log.cost, 1000000)
  assert.equal(log.usage.detail.audioSeconds, 18)
  const above = await request('over')
  assert.equal(above.h.get('x-niceapi-charge-nano-usd'), '6000000')
  assert.equal((await a.ok('logs/' + above.id)).receipt.uncovered, 7500000)
  const unsure = await request('unknown')
  assert.equal(unsure.h.get('x-niceapi-status'), 'review')
  const verify = 'logs/' + unsure.id + '/review'
  await a.expect(400, verify, { action: 'confirm', note: 'usage missing', usage: {} })
  await a.ok(verify, {
    action: 'confirm',
    note: 'verified 26 seconds',
    usage: { detail: { audioSeconds: 26 } },
  })
  const end = await a.ok('logs/' + unsure.id)
  assert.equal(end.charged, 3000000)
  assert.equal(end.hold, 0)
  await a.expect(409, verify, {
    action: 'confirm',
    note: 'duplicate',
    usage: { detail: { audioSeconds: 26 } },
  })
})

test('project agreements are private, previewed, price locked, scoped and reversible', async (t) => {
  const { a, svc, api, lane, publish, mock } = await setup(t)
  const main = { ...(await lane()), cost: { mode: 'request', each: '0.009' } }
  await publish('partner', [main], { rate: each })
  await publish('regular', [main], { rate: each })
  await a.ok('homepage', { version: 0, published: true, models: ['partner'], name: 'Market' })
  const project = 'default'
  const quote = { models: ['partner'], usage: { input: 18, output: 7 }, requests: 2 }
  const guest = svc.client(),
    member = svc.client()
  const invitation = await a.ok('invitations', { project, role: 'viewer' })
  await member.ok('join', { name: 'observer', token: invitation.token, password: 'Test-scope-viewer-2026!' })
  const baseline = await api('chat/completions', chat('partner'))
  assert.equal(baseline.h.get('x-niceapi-agreement-version'), '0')
  const path = 'pricing/agreements',
    preview = path + '/preview',
    save = path + '/publish'
  const original = await a.ok(path + '?project=default')
  assert.equal(original.version, 0)
  const rule = { label: 'Partner ONLY', bps: 8000, models: ['partner'], expires: null }
  const draft = { project, version: 0, rule }
  await member.expect(403, path + '?project=default')
  await member.expect(403, save, draft)
  await a.expect(400, preview, { ...draft, rule: { ...rule, bps: 0 } })
  await a.expect(400, preview, { ...draft, rule: { ...rule, models: [] } })
  await a.expect(400, preview, { ...draft, rule: { ...rule, expires: Date.now() - 100 } })
  const view = await a.ok(preview, draft)
  assert.deepEqual(
    [view.history.matched, view.history.losses, view.history.before, view.history.after, view.history.delta],
    [1, 1, '10000000', '8000000', '-2000000'],
  )
  await a.expect(409, save, { ...draft, confirmed: true })
  const request = { ...draft, revision: view.revision }
  await a.expect(400, save, request)
  await a.expect(409, save, { ...request, confirmed: true })
  await a.expect(409, save, { ...request, rule: { ...rule, bps: 500 }, confirmed: true, acceptLoss: true })
  const result = await a.ok(save, { ...request, confirmed: true, acceptLoss: true })
  assert.equal(result.version, 1)
  await a.expect(409, save, { ...request, confirmed: true, acceptLoss: true })
  assert.doesNotMatch(JSON.stringify(await guest.ok('site')), /Partner ONLY/)
  assert.equal((await guest.ok('site/compare', quote)).items[0].totalNano, '20000000')
  assert.equal((await member.ok('market/compare', quote)).items[0].totalNano, '16000000')
  const models = (await member.ok('state')).models
  assert.equal(models.find((m) => m.name === 'partner').rate.agreement.bps, 8000)
  assert.equal(models.find((m) => m.name === 'regular').rate.agreement, undefined)
  assert.equal((await api('models/partner')).v.pricing.agreement.version, 1)
  const q = (await api('estimate', { request: chat('partner') })).v
  assert.deepEqual([q.reserve, q.agreement_version, q.agreement?.label], ['0.008', 1, 'Partner ONLY'])
  assert.equal((await api('estimate', { request: chat('regular') })).v.agreement_version, 0)
  const guard = { 'x-niceapi-agreement-version': '1' }
  await api('chat/completions', chat('partner'), { 'x-niceapi-agreement-version': '0' }, 409)
  await api('chat/completions', chat('partner'), { 'x-niceapi-agreement-version': '-1' }, 400)
  assert.equal(mock.count, 1)
  const done = await api('chat/completions', chat('partner'), guard)
  assert.equal(done.h.get('x-niceapi-agreement-version'), '1')
  const bill = (await api('requests/' + done.id)).v.billing
  assert.deepEqual([bill.charged, bill.savings, bill.agreement?.bps], ['0.008', '0.002', 8000])
  assert.equal((await api('requests/' + baseline.id)).v.billing.charged, '0.01')
  const stop = { project, version: 1, rule: null }
  const off = await a.ok(preview, stop)
  assert.equal(off.history.delta, '2000000')
  const end = await a.ok(save, { ...stop, revision: off.revision, confirmed: true })
  assert.equal(end.previous.label, rule.label)
  await api('chat/completions', chat('partner'), guard, 409)
  assert.equal((await api('estimate', { request: chat('partner') })).v.reserve, '0.01')
  assert.equal((await api('requests/' + done.id)).v.billing.savings, '0.002')
  assert.equal(mock.count, 2)
})

test('Messages over Chat is opt-in, checks portability before billing, and preserves parallel tools', async (t) => {
  const { api, a, mock, lane, publish } = await setup(t, ({ scenario, body }, res) => {
    if (scenario !== 'cross') return false
    const usage = { prompt_tokens: 32, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 2 } }
    const calls = [
      { id: 'call_one', type: 'function', function: { name: 'sum', arguments: '{"x":12}' } },
      { id: 'call_two', type: 'function', function: { name: 'today', arguments: '{}' } },
    ]
    if (body.stream) {
      res.setHeader('content-type', 'text/event-stream')
      const packet = (delta, reason = null) =>
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'hidden',
              model: 'origin',
              choices: [{ index: 0, delta, finish_reason: reason }],
            }) +
            '\n\n',
        )
      packet({ role: 'assistant', content: '' })
      packet({ content: '消息' })
      packet({
        tool_calls: calls.map((c, index) => ({
          ...c,
          index,
          function: { name: c.function.name, arguments: index ? '' : '{"x":' },
        })),
      })
      packet({
        tool_calls: [
          { index: 1, function: { arguments: '{}' } },
          { index: 0, function: { arguments: '12}' } },
        ],
      })
      packet({ tool_calls: [{ index: 1, function: { arguments: '' } }] }, 'tool_calls')
      res.end('data: ' + JSON.stringify({ choices: [], usage }) + '\n\ndata: [DONE]\n\n')
    } else {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          model: 'origin',
          id: 'hidden',
          usage,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '消息', tool_calls: calls },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      )
    }
    return true
  })
  const old = await lane('cross')
  const cross = { ...old, constraints: { messagesViaChat: true } }
  await publish('plain', [old])
  await publish('compat', [cross], { tuning: { allowCount: true } })
  const req = {
    model: 'compat',
    max_tokens: 100,
    system: [{ type: 'text', text: 'Use available tools.' }],
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'a1', name: 'sum', input: { x: 1 } }] },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'a1', content: [{ type: 'text', text: '1' }] },
          { type: 'text', text: 'continue' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } },
        ],
      },
    ],
    tools: [
      { name: 'sum', description: 'Add', input_schema: { type: 'object' } },
      { name: 'today', input_schema: { type: 'object' } },
    ],
    tool_choice: { type: 'tool', name: 'sum', disable_parallel_tool_use: false },
  }
  assert.deepEqual((await api('models/plain')).v.endpoints, ['chat', 'responses'])
  const list = (await api('models/compat')).v.endpoints
  assert.ok(list.includes('messages') && !list.includes('countMessages'))
  await a.expect(400, 'models/preview', {
    models: [{ name: 'no', lanes: [{ ...cross, dialect: 'responses' }], rate: tokens }],
  })
  await api('messages', { ...req, model: 'plain' }, {}, 400)
  await api('messages/count_tokens', req, {}, 400)
  const q = (await api('estimate', { endpoint: 'messages', request: req })).v
  assert.equal(q.route_available, true)
  assert.deepEqual(q.conversions, ['chat'])
  assert.ok(q.required.includes('vision') && q.required.includes('tools'))
  const invalids = [
    { thinking: { type: 'enabled', budget_tokens: 100 } },
    { system: [{ type: 'text', text: 'x', cache_control: { type: 'ephemeral' } }] },
    { tools: [{ type: 'web_search_20250305', name: 'web_search' }] },
    { tool_choice: { type: 'tool', name: 'missing' } },
    { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'out' }] }] },
  ]
  for (const extra of invalids) {
    const body = { ...req, ...extra }
    const before = (await api('estimate', { endpoint: 'messages', request: body })).v
    assert.equal(before.route_available, false)
    assert.ok(before.conversion_issue)
    assert.equal((await api('messages', body, {}, 400)).v.error.code, 'unsupported_conversion')
  }
  assert.equal(mock.count, 0)
  for (const stream of [false, true]) {
    const { id, v } = await api('messages', { ...req, stream })
    const forwarded = mock.calls.at(-1)
    assert.equal(forwarded.path, '/cross/v1/chat/completions')
    assert.equal(forwarded.body.messages[0].role, 'system')
    assert.equal(forwarded.body.messages[3].role, 'tool')
    assert.equal(forwarded.body.messages[4].content[1].image_url.url, 'data:image/png;base64,AQID')
    assert.equal(forwarded.body.tool_choice.function.name, 'sum')
    assert.equal(forwarded.body.parallel_tool_calls, true)
    assert.equal(forwarded.body.tools[0].function.parameters.type, 'object')
    assert.equal(forwarded.body.system, undefined)
    assert.doesNotMatch(JSON.stringify(v), /hidden|origin|private-cross/)
    if (stream) {
      assert.doesNotMatch(v, /\[DONE\]/)
      const events = v
        .trim()
        .split('\n\n')
        .map((block) => JSON.parse(block.split('data: ')[1]))
      assert.equal(events[0].type, 'message_start')
      assert.equal(events[0].message.model, 'compat')
      assert.deepEqual(
        events.filter((e) => e.type === 'content_block_start').map((e) => e.index),
        [0, 1, 2],
      )
      assert.deepEqual(
        events.filter((e) => e.type === 'content_block_stop').map((e) => e.index),
        [0, 1, 2],
      )
      assert.deepEqual(
        events.filter((e) => e.delta?.type === 'input_json_delta').map((e) => e.delta.partial_json),
        ['{"x":12}', '{}'],
      )
      assert.equal(events.at(-2).delta.stop_reason, 'tool_use')
      assert.equal(events.at(-2).usage.output_tokens, 8)
      assert.equal(events.at(-1).type, 'message_stop')
    } else {
      assert.equal(v.model, 'compat')
      assert.deepEqual(v.content[1], { type: 'tool_use', input: { x: 12 }, id: 'call_one', name: 'sum' })
      assert.equal(v.usage.input_tokens, 30)
      assert.equal(v.usage.cache_read_input_tokens, 2)
      assert.equal(v.stop_reason, 'tool_use')
    }
    const receipt = (await api('requests/' + id)).v
    assert.equal(receipt.converted_to, 'chat')
    assert.equal(receipt.billing.charged, '0.0000624')
  }
  assert.equal(mock.count, 2)
  // A native alternative must remain available when conversion is impossible.
  const native = await lane('primary', 'anthropic')
  await publish('mixed', [cross, native])
  const extra = { ...req, model: 'mixed', ...invalids[1] }
  const nativeQuote = (await api('estimate', { endpoint: 'messages', request: extra })).v
  assert.equal(nativeQuote.route_available, true)
  assert.equal(nativeQuote.conversion_issue, undefined)
  await api('messages', extra)
  assert.equal(mock.calls.at(-1).path, '/primary/v1/messages')
  assert.equal(mock.calls.at(-1).body.system[0].cache_control.type, 'ephemeral')
})
test('Gemini paths, endpoint discovery and internal model names agree for namespaced aliases', async (t) => {
  const { api, lane, publish } = await setup(t)
  const name = 'org/gem+fast'
  await publish(name, [await lane('google', 'gemini')])
  const one = await api('models/' + encodeURIComponent(name))
  assert.deepEqual(one.v.endpoints, ['chat', 'generate'])
  const body = { contents: [{ role: 'user', parts: [{ text: 'x' }] }] }
  const reply = await api('models/' + encodeURIComponent(name) + ':generateContent', body)
  assert.equal(reply.v.modelVersion, name)
})
test('adaptive sessions remember successes per caller, never override gating, and recover once on failure', async (t) => {
  let reject = ''
  const { a, api, svc, lane, mock, publish } = await setup(t, (call, r) => {
    if (call.scenario !== reject) return false
    r.writeHead(503, { 'content-type': 'application/json' })
    r.end(JSON.stringify({ error: { message: 'temporary' } }))
    return true
  })
  const alt = client(svc, await a.ok('keys', { name: 'Other', project: 'default' }))
  const pair = [await lane('north'), await lane('south')]
  const tuning = { allowPreference: true, sessionMinutes: 15, sessionSlack: 20, explore: 0, minSamples: 10 }
  await publish('follow', pair, { tuning, attempts: 2 })
  const payload = chat('follow')
  const h = { 'X-NiceAPI-Session': 'session-must-remain-internal' }
  const estimate = async (call = api, headers = h, request = payload) =>
    (await call('estimate', { request }, headers)).v
  await api('estimate', { request: payload }, { 'X-NiceAPI-Session': 'x'.repeat(161) }, 400)
  const cold = await estimate()
  assert.equal(cold.session_route, 'new')
  assert.equal((await estimate()).session_route, 'new')
  assert.equal(mock.count, 0)
  await api('chat/completions', payload, h)
  const first = mock.calls[0].scenario
  assert.match((await estimate()).session_route, /^(optimal|reused)$/)
  assert.equal((await estimate(alt)).session_route, 'new')
  assert.equal((await estimate(api, { 'x-niceapi-session': 'other-session' })).session_route, 'new')
  assert.equal((await estimate(api, h, { ...payload, stream: true })).session_route, 'new')
  assert.equal((await estimate(api, {})).session_route, null)
  assert.equal((await estimate(api, { ...h, 'x-niceapi-preference': 'latency' })).session_route, null)
  const { id } = await api('chat/completions', payload, h)
  assert.equal(mock.calls[1].scenario, first)
  const audit = await a.ok('logs/' + id)
  assert.doesNotMatch(JSON.stringify([audit, mock.calls]), /session-must-remain-internal|x-niceapi-session/i)
  reject = first
  const bounced = await api('chat/completions', payload, h)
  assert.equal(mock.count, 4)
  assert.equal(mock.calls[2].scenario, first)
  assert.notEqual(mock.calls[3].scenario, first)
  assert.equal((await a.ok('logs/' + bounced.id)).trail.length, 2)
  const after = await estimate()
  assert.equal(cold.reserve, after.reserve)
  assert.match(after.session_route, /^(optimal|reused)$/)
  assert.doesNotMatch(JSON.stringify(after), /private-north|private-south|session-must-remain-internal/)
  const preview = await a.ok('models/simulate', {
    model: 'follow',
    previousLane: pair[1].channel,
    exclude: [pair[1].channel],
    tuning,
  })
  assert.equal(preview.selected, pair[0].channel)
  assert.equal(preview.continuity.state, 'unavailable')
  await a.expect(400, 'models/simulate', { model: 'follow', tuning: { sessionMinutes: 121 } })
  await a.expect(400, 'models/simulate', { model: 'follow', tuning: { sessionSlack: 51 } })
  await a.ok('projects/default', { version: 1, name: 'P', protection: { stateless: true } })
  assert.equal((await estimate()).session_route, null)
})

test('standalone compaction is opt-in, quoted, billed once, isolated by grant and does not persist context', async (t) => {
  const sent = 'client private context',
    opaque = 'ctx_fixture_2e01dffe3'
  const { a, api, svc, lane, publish, mock } = await setup(t, (call, res) => {
    if (!call.path.endsWith('/responses/compact')) return false
    const { body } = call
    const output =
      body.input === 'invalid' ? [] : [{ type: 'compaction', id: 'cmp_opaque_id', encrypted_content: opaque }]
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        id: 'resp_should_not_leak',
        object: 'response.compaction',
        created_at: 1611111111,
        model: call.model,
        previous_response_id: body.previous_response_id,
        output,
        usage:
          body.input === 'no-usage'
            ? undefined
            : {
                input_tokens: 120,
                input_tokens_details: { cached_tokens: 40 },
                output_tokens: 51,
                total_tokens: 171,
              },
      }),
    )
    return true
  })
  const upstream = await lane('native')
  const uri = 'responses/compact',
    tuning = { allowCompact: true, continuationHours: 2 }
  const request = { model: 'journal', input: sent }
  await publish('disabled', [upstream], { tuning: { allowCount: true } })
  await publish('journal', [upstream], { tuning })
  await publish('journal-fee', [upstream], { kind: 'responses', tuning, rate: each })
  const {
    v: { data },
  } = await api('models')
  assert.ok(data.find((m) => m.id === 'journal').endpoints.includes('compactResponses'))
  assert.ok(!data.find((m) => m.id === 'disabled').endpoints.includes('compactResponses'))
  await api(uri, { ...request, model: 'disabled' }, {}, 403)
  for (const extra of [
    { stream: true },
    { store: true },
    { max_output_tokens: 1 },
    { input: [] },
    { input: [{ type: 'item_reference', id: 'tried' }] },
    { instructions: 7 },
    { tools: [{ type: 'file_search' }] },
  ]) {
    await api(uri, { ...request, ...extra }, {}, 400)
  }
  const q = (await api('estimate', { endpoint: 'compactResponses', request })).v
  assert.ok(q.route_available && Number(q.reserve) > 0)
  await api(uri, request, { 'x-niceapi-max-usd': '0.000001' }, 402)
  assert.equal(mock.count, 0)
  const headers = { 'idempotency-key': 'compress-1', 'x-niceapi-max-usd': q.reserve }
  const { v, id } = await api(uri, { ...request, stream: false, store: false }, headers)
  assert.match(v.id, /^cmp_nice_/)
  assert.equal(v.output[0].encrypted_content, opaque)
  assert.equal(v.model, 'journal')
  assert.deepEqual(mock.calls.at(-1).body, { model: 'private-native', input: sent })
  assert.equal(mock.calls.at(-1).path, '/native/v1/responses/compact')
  await api(uri, request, headers, 409)
  assert.equal(mock.count, 1)
  const receipt = (await api('requests/' + id)).v
  assert.equal(receipt.billing.charged, '0.000292')
  assert.equal(receipt.billing.held, '0')
  const log = JSON.stringify(await a.ok('logs/' + id))
  for (const needle of [sent, opaque, 'resp_should_not_leak']) assert.ok(!log.includes(needle))
  await api('responses', { model: 'journal', input: v.output })
  assert.equal(mock.calls.at(-1).body.input[0].encrypted_content, opaque)
  const base = (await api('responses', { model: 'journal', input: sent, store: true })).v
  const follow = { ...request, previous_response_id: base.id }
  const other = client(svc, await a.ok('keys', { name: 'second', project: 'default' }))
  await other(uri, follow, {}, 404)
  const compacted = (await api(uri, follow)).v
  assert.equal(mock.calls.at(-1).body.previous_response_id, 'resp_fixture')
  assert.equal(compacted.previous_response_id, base.id)
  await api(uri, { ...request, previous_response_id: compacted.id }, {}, 404)
  const flat = await api(uri, { ...request, model: 'journal-fee' })
  assert.equal((await api('requests/' + flat.id)).v.billing.charged, '0.01')
  const bad = await api(uri, { ...request, input: 'invalid' }, {}, 502)
  assert.equal((await api('requests/' + bad.id)).v.billing.charged, '0')
  const missing = await api(uri, { ...request, input: 'no-usage' })
  assert.equal(missing.h.get('x-niceapi-status'), 'review')
})
test('engine embedding alias respects encoded names, pricing, authorization and path conflicts', async (t) => {
  const { a, api, svc, lane, publish, mock } = await setup(t)
  const name = 'vector/english+math',
    path = 'engines/' + encodeURIComponent(name) + '/embeddings'
  await publish(name, [await lane('vector')], { kind: 'embedding', tuning: { vectorSize: 4 } })
  const input = ['a', 'b']
  await api(path, { model: 'different', input }, {}, 400)
  await api(path, { input, stream: true }, {}, 400)
  assert.equal(mock.count, 0)
  const standard = await api('embeddings', { model: name, input })
  const old = await api(path, { input })
  assert.deepEqual(old.v.data, standard.v.data)
  assert.equal(
    (await api('requests/' + standard.id)).v.billing.charged,
    (await api('requests/' + old.id)).v.billing.charged,
  )
  assert.equal(mock.calls.at(-1).path, '/vector/v1/embeddings')
  assert.equal(mock.calls.at(-1).body.model, 'private-vector')
  assert.equal(mock.calls.at(-1).body.dimensions, 4)
  await publish('unrelated', [await lane('other')])
  const client2 = client(
    svc,
    await a.ok('keys', { name: 'limited', project: 'default', models: ['unrelated'] }),
  )
  const denied = await client2(path, { input }, {}, 404)
  assert.equal(denied.v.error.code, 'model_not_found')
  assert.equal(mock.count, 2)
})
