import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'
import { fixture } from '../provider.js'

async function setup(t, override) {
  const mock = await fixture({ capture: true, override })
  t.after(mock.close)
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const a = svc.root
  const key = await a.ok('keys', { name: 'Developer', project: 'default' })
  const channels = await Promise.all(
    ['east', 'west'].map((name) =>
      a.ok('channels', {
        name,
        provider: 'openai',
        url: mock.url + '/' + name + '/v1',
        apiKey: 'private-fixture-key',
      }),
    ),
  )
  const lanes = channels.map(({ id }) => ({ channel: id, upstream: 'live-chat' }))
  const item = { name: 'studio', lanes, maxOutput: 512, rate: { mode: 'tokens', input: '1', output: '3' } }
  await a.ok('models/publish', { models: [item, { ...item, name: 'solo', lanes: [lanes[0]] }] })
  const restricted = await a.ok('projects', {
    name: 'Studio only',
    models: ['studio'],
    protection: { channels: [channels[0].id] },
  })
  const member = svc.client()
  await member.ok('join', {
    token: (await a.ok('invitations', { role: 'member', project: restricted.id })).token,
    name: 'alex',
    password: password(),
  })
  const post = async (path, body, status = 200) => {
    const res = await svc.call('/v1/' + path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    assert.equal(res.status, status, [path, res.status, data.error?.code, data.error?.message].join(' '))
    return { id: res.headers.get('x-request-id'), data }
  }
  return { a, mock, member, svc, post, channels, key, restricted }
}

const rules = [
  { name: '常规采样', kind: 'temperature', value: 0.4, projects: ['default'], models: ['studio'] },
  { name: '温度上限', kind: 'temperatureLimit', value: 0.8 },
  { name: '回答长度', kind: 'outputLimit', value: 256 },
  { name: '禁用工具', kind: 'noTools' },
  { name: '只用文字', kind: 'textOnly' },
  { name: '阻止凭据', kind: 'secrets' },
  { name: '每次提交', kind: 'messageLimit', value: 2 },
  { name: '多轮留存', kind: 'stateless' },
]
const body = {
  model: 'studio',
  messages: [{ role: 'user', content: 'safe preview example' }],
  max_tokens: 128,
}
const sample = { project: 'default', model: 'studio', endpoint: 'chat', body }
const preview = 'extensions/preview',
  publish = 'extensions/publish'
test('extensions run in preview, estimate and relay without exposing request content or credentials', async (t) => {
  const { a, member, svc, post, mock } = await setup(t)
  const draft = { version: 0, rules }
  await svc.client().expect(401, 'extensions')
  await member.expect(403, 'extensions')
  await member.expect(403, publish, draft)
  await a.expect(403, publish, draft, { 'x-csrf-token': 'wrong' })
  for (const bad of [
    [{ name: 'Wrong', kind: 'script' }],
    [{ name: 'Wrong', kind: 'temperature', value: 1, headers: {} }],
    [{ name: 'Cost', kind: 'temperature', value: 1, price: '4' }],
    [{ ...rules[0], models: ['missing'] }],
    [{ ...rules[0], value: 3 }],
    [{ ...rules[0], endpoints: ['not-real'] }],
    [rules[1], rules[1]],
  ])
    await a.expect(400, preview, { ...draft, rules: bad })
  const p = await a.ok(preview, { ...draft, sample })
  assert.equal(p.sample.ok, true)
  assert.deepEqual(p.sample.trace.fields, ['temperature'])
  assert.equal(p.sample.trace.matched, rules.length)
  assert.equal(p.sample.trace.stateless, true)
  assert.doesNotMatch(JSON.stringify(p), /safe preview example|private-fixture/)
  assert.equal((await a.ok('extensions')).live.version, 0)
  await a.expect(409, publish, { ...draft, reason: 'no review' })
  await a.expect(409, publish, { ...draft, review: p.review, rules: rules.slice(1), reason: 'tamper' })
  const payload = { ...draft, review: p.review, reason: 'Introduce policy' }
  await a.ok(publish, payload)
  await a.expect(409, publish, payload)
  assert.equal(mock.count, 0)
  for (const [change, code] of [
    [{ temperature: 1.1 }, 'request_rule'],
    [{ max_tokens: 400 }, 'request_rule'],
    [{ tools: [{ type: 'function', function: { name: 'clock' } }] }, 'request_rule'],
    [
      {
        messages: [
          {
            role: 'user',
            content: [{ type: 'image_url', image_url: { url: 'https://example.invalid/image.jpg' } }],
          },
        ],
      },
      'request_rule',
    ],
    [{ messages: [{ role: 'user', content: 'Bearer thisisatesttoken123' }] }, 'sensitive_input'],
    [{ messages: Array(3).fill(body.messages[0]) }, 'request_rule'],
    [{ store: true }, 'stateless_required'],
  ]) {
    const changed = { ...body, ...change }
    const check = await a.ok(preview, { version: 1, rules, sample: { ...sample, body: changed } })
    assert.equal(check.sample.code, code)
    for (const [ep, d] of [
      ['estimate', { request: changed }],
      ['chat/completions', changed],
    ]) {
      const result = await post(ep, d, 403)
      assert.equal(result.data.error.code, code)
    }
  }
  assert.equal((await a.ok('state')).hasRequests, false)
  const quoted = (await post('estimate', { request: body })).data
  assert.deepEqual(quoted.request_rules, {
    version: 1,
    matched: rules.length,
    fields: ['temperature'],
    stateless: true,
  })
  assert.equal(mock.count, 0)
  const { id } = await post('chat/completions', body)
  assert.equal(mock.calls[0].body.temperature, 0.4)
  const log = await a.ok('logs/' + id)
  assert.deepEqual(log.trail.at(-1).requestRules, quoted.request_rules)
  assert.doesNotMatch(
    JSON.stringify(log),
    /safe preview example|Introduce policy|常规采样|private-fixture-key/,
  )
  await post('chat/completions', { ...body, temperature: 0 })
  assert.equal(mock.calls[1].body.temperature, 0)
  await post('chat/completions', { ...body, model: 'solo' })
  assert.equal(mock.calls[2].body.temperature, undefined)
  const snapshot = await a.ok('extensions')
  assert.equal(snapshot.versions[0].version, 0)
  const rollback = await a.ok(preview, { version: 1, target: 0 })
  await a.ok('extensions/rollback', { version: 1, target: 0, review: rollback.review, reason: 'Revert' })
  assert.equal((await a.ok('extensions')).live.version, 2)
  await post('chat/completions', { ...body, max_tokens: 300 })
  assert.equal(mock.calls[3].body.temperature, undefined)
  assert.equal((await a.ok('audit?q=extensions')).rows.length, 2)
})

test('bulk channel actions protect restricted projects, preserve unrelated settings and reject stale previews', async (t) => {
  const { a, channels, member, mock } = await setup(t)
  const preview = 'extensions/channels/preview',
    apply = 'extensions/channels/apply'
  const draft = { action: 'pause', items: [channels[0]] }
  await member.expect(403, preview, draft)
  const p = await a.ok(preview, draft)
  assert.deepEqual(p.impact.offline, ['solo'])
  assert.equal(p.impact.restrictedCount, 1)
  assert.equal(p.impact.restricted[0].model, 'studio')
  assert.equal(p.impact.needsConfirmation, true)
  await a.expect(400, apply, { ...draft, review: p.review })
  const single = (await a.ok('channels')).find((c) => c.id === channels[0].id)
  assert.equal(single.enabled, true)
  const path = 'channels/' + single.id
  const pause = { ...single, enabled: false, pauseReview: p.review }
  await a.expect(400, path, pause)
  assert.ok((await a.ok('channels')).every((c) => c.enabled))
  const label = { action: 'label', items: channels, label: 'Fast' }
  const lp = await a.ok(preview, label)
  assert.equal((await a.ok(apply, { ...label, review: lp.review })).updated, 2)
  assert.equal((await a.ok('extensions/channels')).labels[channels[0].id], 'Fast')
  assert.equal(
    (await a.ok('channels')).every((c) => c.version === 1),
    true,
  )
  await a.expect(409, apply, { ...draft, review: p.review, confirm: true })
  await a.expect(409, path, { ...pause, confirmImpact: true })
  const updated = await a.ok(preview, draft)
  await a.ok(apply, { ...draft, review: updated.review, confirm: true })
  await a.expect(409, apply, { ...draft, review: updated.review, confirm: true })
  const limits = { action: 'limits', items: channels, limits: { rpm: 129 } }
  await a.expect(409, preview, limits)
  const state = await a.ok('channels')
  const items = state.map(({ id, version }) => ({ id, version }))
  const live = { ...limits, items }
  await a.expect(400, preview, { ...live, limits: { timeout: 1 } })
  await a.expect(400, preview, { ...live, limits: { url: 'https://example.org' } })
  const plan = await a.ok(preview, live)
  await a.expect(409, apply, { ...live, review: plan.review, limits: { rpm: 1 } })
  await a.ok(apply, { ...live, review: plan.review })
  const after = await a.ok('channels')
  assert.ok(after.every((c) => c.limits.rpm === 129 && c.timeout === 90 && c.parallel === 32 && c.configured))
  assert.equal(after.find((c) => c.id === channels[0].id).enabled, false)
  const remaining = after.find((c) => c.id === channels[1].id)
  assert.equal(remaining.enabled, true)
  const next = await a.ok(preview, {
    action: 'pause',
    items: [{ id: remaining.id, version: remaining.version }],
  })
  assert.deepEqual(next.impact.offline, ['studio'])
  await a.ok('channels/' + remaining.id, {
    ...remaining,
    enabled: false,
    pauseReview: next.review,
    confirmImpact: true,
  })
  assert.ok((await a.ok('channels')).every((c) => !c.enabled))
  assert.equal(mock.count, 0)
  assert.doesNotMatch(JSON.stringify([p, plan, after, await a.ok('audit')]), /private-fixture-key/)
})

test('request rules apply to native protocols, support scoped precedence and respect explicit zeros and streams', async (t) => {
  const { a, mock, key, svc, post, restricted } = await setup(t)
  const models = []
  for (const provider of ['gemini', 'anthropic']) {
    const c = await a.ok('channels', {
      name: 'native-' + provider,
      url: mock.url + '/' + provider + '/v1',
      provider,
      apiKey: 'private-native-key',
    })
    models.push({
      name: 'native-' + provider,
      lanes: [{ channel: c.id, upstream: 'native-model' }],
      maxOutput: 512,
      tuning: { allowCount: true },
      rate: { mode: 'tokens', input: '1', output: '3' },
    })
  }
  await a.ok('models/publish', { models })
  const guard = [
    { name: 'Nucleus', kind: 'topP', value: 0.87, endpoints: ['generate', 'messages'] },
    { name: 'First', kind: 'temperature', value: 0.25, projects: ['default'] },
    { name: 'Last', kind: 'temperature', value: 0.45 },
    { name: 'Dormant', kind: 'temperatureLimit', value: 0, enabled: false },
    { name: 'Cap', kind: 'temperatureLimit', value: 0.8 },
    { name: 'No Tools', kind: 'noTools' },
    { name: 'Only short exchanges', kind: 'messageLimit', value: 2 },
    { name: 'No history', kind: 'stateless' },
  ]
  const draft = { version: 0, rules: guard }
  for (const wrong of [
    { name: 'Max', kind: 'temperature', value: 1.5 },
    { name: 'Max', kind: 'temperature', value: 1.5, endpoints: ['messages'] },
    { name: 'Max', kind: 'temperatureLimit', value: 1.5, endpoints: ['countGenerate'] },
    { name: 'Not a chat', kind: 'messageLimit', value: 5, endpoints: ['completion'] },
  ])
    await a.expect(400, preview, { version: 0, rules: [wrong] })
  await a.expect(400, preview, { ...draft, headers: { authorization: 'private-fixture-key' } })
  const p = await a.ok(preview, { ...draft, sample })
  assert.equal(p.sample.ok, true)
  assert.deepEqual(p.sample.trace.skipped, ['Nucleus', 'Dormant'])
  assert.deepEqual(p.notices, [])
  assert.equal(p.baseline.trace.matched, 0)
  const shadow = await a.ok(preview, { ...draft, rules: [guard[2], guard[1]], sample })
  assert.deepEqual(shadow.notices, [{ type: 'shadowed', rule: 'First', other: 'Last' }])
  assert.deepEqual(
    p.sample.trace.steps.slice(0, 2).map((s) => s.effect),
    ['set', 'kept'],
  )
  const other = await a.ok(preview, { ...draft, sample: { ...sample, project: restricted.id } })
  assert.equal(other.sample.trace.steps[0].name, 'Last')
  const order = await a.ok(preview, {
    ...draft,
    rules: [{ name: 'Strict', kind: 'temperatureLimit', value: 0.15 }, guard[1]],
    sample,
  })
  assert.equal(order.sample.code, 'request_rule')
  assert.equal(order.sample.rule, 'Strict')
  assert.equal(order.baseline.ok, true)
  assert.deepEqual(order.notices, [{ type: 'threshold', rule: 'First', other: 'Strict' }])
  await a.ok(publish, { ...draft, review: p.review, reason: 'Native and stream' })
  const gg = { contents: [{ role: 'user', parts: [{ text: 'Test' }] }] }
  const native = 'native-gemini'
  const url = '/v1beta/models/' + native + ':'
  const send = async (path, d, status = 200) => {
    const res = await svc.call(path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key.token, 'content-type': 'application/json' },
      body: JSON.stringify(d),
    })
    const v = await res.text()
    assert.equal(res.status, status, path + ' ' + v.slice(0, 130))
    return v
  }
  const quote = (await post('estimate', { model: native, endpoint: 'generate', request: gg })).data
  assert.deepEqual(quote.request_rules.fields, ['topP', 'temperature'])
  assert.equal(mock.count, 0)
  await send(url + 'generateContent', gg)
  assert.equal(mock.calls.at(-1).body.generationConfig.topP, 0.87)
  assert.equal(mock.calls.at(-1).body.generationConfig.temperature, 0.25)
  await send(url + 'generateContent', { ...gg, generationConfig: { temperature: 0, topP: 0 } })
  assert.equal(mock.calls.at(-1).body.generationConfig.temperature, 0)
  assert.equal(mock.calls.at(-1).body.generationConfig.topP, 0)
  await send(url + 'generateContent', { ...gg, generationConfig: { temperature: 1 } }, 403)
  await send(url + 'generateContent', { ...gg, generation_config: { temperature: 1 } }, 400)
  await send(
    url + 'countTokens',
    { generateContentRequest: { ...gg, cachedContent: 'private-history' } },
    403,
  )
  await send(
    url + 'countTokens',
    { generateContentRequest: { ...gg, tools: [{ functionDeclarations: [{ name: 'clock' }] }] } },
    403,
  )
  await send(url + 'countTokens', gg)
  assert.equal(mock.calls.at(-1).body.generationConfig, undefined)
  await post('messages', { ...body, model: 'native-anthropic' })
  assert.equal(mock.calls.at(-1).body.top_p, 0.87)
  assert.equal(mock.calls.at(-1).body.temperature, undefined)
  await post('messages', { ...body, model: 'native-anthropic', temperature: 0 })
  assert.equal(mock.calls.at(-1).body.temperature, 0)
  assert.equal(mock.calls.at(-1).body.top_p, undefined)
  await post(
    'responses',
    { model: 'studio', input: [{ type: 'web_search_call', id: 'private-request' }] },
    403,
  )
  await post(
    'chat/completions',
    { ...body, messages: [{ role: 'function', name: 'clock', content: 'time' }] },
    403,
  )
  const stream = await send('/v1/chat/completions', { ...body, stream: true })
  assert.match(stream, /\[DONE\]/)
  assert.equal(mock.calls.at(-1).body.temperature, 0.25)
  assert.equal(mock.calls.at(-1).body.model, 'live-chat')
})

test('batch previews and workers apply the live request rules before reserving quota', async (t) => {
  const { a, svc, key, mock, post } = await setup(t)
  const project = (await a.ok('projects')).find((p) => p.id === 'default')
  await a.ok('projects/default', {
    name: project.name,
    version: project.version,
    protection: { batches: true },
  })
  const draft = { version: 0, rules: [rules[0], rules[1]] }
  const review = (await a.ok(preview, draft)).review
  await a.ok(publish, { ...draft, review, reason: 'Batch policy' })
  const headers = { authorization: 'Bearer ' + key.token }
  const upload = async (payload) => {
    const form = new FormData()
    const endpoint = '/v1/chat/completions'
    form.append('purpose', 'batch')
    form.append(
      'file',
      new Blob([JSON.stringify({ custom_id: 'row-1', method: 'POST', url: endpoint, body: payload }) + '\n']),
      'rows.jsonl',
    )
    const response = await svc.call('/v1/files', { method: 'POST', headers, body: form })
    assert.equal(response.status, 200)
    return { endpoint, input_file_id: (await response.json()).id, completion_window: '24h' }
  }
  const bad = await upload({ ...body, temperature: 1.5 })
  for (const path of ['batches/preview', 'batches']) {
    const r = (await post(path, bad, 403)).data
    assert.equal(r.error.code, 'request_rule')
  }
  assert.equal(mock.count, 0)
  assert.equal((await a.ok('state')).hasRequests, false)
  const good = await upload(body)
  const quote = (await post('batches/preview', good)).data
  assert.equal(quote.route_ready, 1)
  assert.equal(mock.count, 0)
  const { data: job } = await post('batches', good)
  let status = ''
  for (let i = 0; i < 100; i++) {
    const res = await svc.call('/v1/batches/' + job.id, { headers })
    const result = await res.json()
    status = result.status
    if (status !== 'in_progress') break
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  assert.equal(status, 'completed')
  assert.equal(mock.count, 1)
  assert.equal(mock.calls[0].body.temperature, 0.4)
})

test('catalog checks preserve order, aggregate private results and retain the last complete snapshot', async (t) => {
  let phase = 'ok',
    inFlight = 0,
    peak = 0
  let open
  const barrier = new Promise((resolve) => {
    open = resolve
  })
  const { a, mock, channels, member } = await setup(t, async (call, res) => {
    if (call.method !== 'GET' || !call.path.endsWith('/models')) return false
    if (phase === 'ok') {
      inFlight++
      peak = Math.max(peak, inFlight)
      if (peak === 3) open()
      await barrier
      inFlight--
    }
    const valid = { data: [{ id: 'live-chat' }, { id: 'aux-model' }, { id: 'private-fixture-key' }] }
    const broken = { models: [{ name: 'aux-model' }], nextPageToken: 'x'.repeat(2050) }
    const changed = { data: [{ id: 'another-name' }, { id: 'aux-model' }] }
    const out = phase === 'ok' ? valid : phase === 'changed' ? changed : broken
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(out))
    return true
  })
  const timer = setTimeout(open, 4500)
  t.after(() => clearTimeout(timer))
  for (const name of ['edge-a', 'edge-b'])
    channels.push(
      await a.ok('channels', {
        name,
        apiKey: 'private-fixture-key',
        provider: 'gemini',
        url: mock.url + '/' + name + '/v1',
      }),
    )
  const ids = channels.map((c) => c.id)
  const versions = Object.fromEntries(channels.map((c) => [c.id, c.version]))
  const payload = { channels: ids, versions, compact: true }
  await member.expect(403, 'extensions/channels')
  await member.expect(403, 'inventory/check', payload)
  await a.expect(409, 'inventory/check', { ...payload, versions: { ...versions, [ids[2]]: 0 } })
  assert.equal(mock.count, 0)
  const first = await a.ok('inventory/check', payload)
  clearTimeout(timer)
  assert.equal(peak, 3)
  assert.deepEqual(
    first.results.map((r) => r.channel),
    ids,
  )
  assert.ok(first.results.every((r) => r.items === 2 && r.addedCount === 0 && r.missingCount === 0))
  const meta = await a.ok('extensions/channels')
  assert.equal(meta.inventory[ids[2]].items, 2)
  assert.doesNotMatch(
    JSON.stringify([first, meta]),
    /live-chat|aux-model|fixture-key|extensions.live|apiKey|private/,
  )
  phase = 'changed'
  const second = await a.ok('inventory/check', payload)
  assert.equal(second.results[0].missingCount, 1)
  assert.equal(second.results[0].removedCount, 1)
  assert.equal(second.results[0].addedCount, 1)
  const detail = await a.ok('inventory?channel=' + ids[0])
  assert.deepEqual(detail.missing, ['live-chat'])
  assert.deepEqual(detail.added, ['another-name'])
  assert.deepEqual(detail.removed, ['live-chat'])
  assert.equal(detail.history.length, 2)
  phase = 'incomplete'
  const bad = await a.ok('inventory/check', { ...payload, channels: [ids[2]] })
  assert.equal(typeof bad.results[0].error, 'string')
  const retained = await a.ok('inventory?channel=' + ids[2])
  assert.deepEqual(retained.models, ['another-name', 'aux-model'])
  assert.equal(retained.failures, 1)
  assert.equal((await a.ok('extensions/channels')).inventory[ids[2]].error, bad.results[0].error)
  assert.equal(mock.calls.filter((c) => c.method !== 'GET').length, 0)
})

test('rule packs merge only in the chosen project and retain the preview/publish boundary', async (t) => {
  const { a, member, restricted, mock } = await setup(t)
  const path = 'extensions/packages/preview'
  const info = { id: 'studio', name: 'Studio', version: 2 }
  const entry = { name: 'Sample rule', kind: 'temperature', value: 0.6 }
  const pack = { format: 'niceapi.rules/v1', info, rules: [entry] }
  const request = { version: 0, rules: [], project: 'default', package: pack }
  await member.expect(403, path, request)
  for (const scope of [{ script: 'test' }, { models: ['studio'] }, { projects: [restricted.id] }]) {
    await a.expect(400, path, { ...request, package: { ...pack, rules: [{ ...entry, ...scope }] } })
  }
  const draft = await a.ok(path, request)
  assert.equal(draft.changed, true)
  assert.deepEqual(draft.rules[0].projects, ['default'])
  assert.deepEqual(draft.rules[0].models, [])
  assert.deepEqual(draft.rules[0].package, info)
  const same = { ...request, rules: draft.rules }
  assert.equal((await a.ok(path, same)).changed, false)
  await a.expect(409, path, { ...same, package: { ...pack, info: { ...info, version: 1 } } })
  const other = await a.ok(path, { ...same, project: restricted.id })
  assert.equal(other.rules.length, 2)
  assert.deepEqual(other.rules[1].projects, [restricted.id])
  assert.equal((await a.ok('extensions')).live.version, 0)
  const data = { version: 0, rules: other.rules }
  const { review } = await a.ok(preview, { ...data, sample })
  await a.ok(publish, { ...data, review, reason: 'Scope a bundle' })
  assert.deepEqual((await a.ok('extensions')).live.rules[1].package, info)
  await a.expect(409, path, same)
  assert.equal(mock.count, 0)
})
