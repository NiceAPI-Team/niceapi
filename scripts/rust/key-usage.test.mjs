// All sites, credentials and provider responses are temporary local fixtures.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { fresh, launch } from './lab.mjs'
import { fixture } from '../provider.js'

const path = '/v1/usage/key'
const compat = '/api/usage/token'
function queries(svc) {
  return async (key, endpoint = path, status = 200, headers = {}, overrides = {}) => {
    const response = await svc.call(endpoint, {
      redirect: 'manual',
      headers: { ...(key ? { authorization: 'Bearer ' + key.token } : {}), ...headers },
      ...overrides,
    })
    assert.equal(response.status, status, endpoint + ' status ' + response.status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.has('set-cookie'), false)
    const raw = await response.text()
    if (key) assert.ok(!raw.includes(key.token), 'key material in response')
    assert.doesNotMatch(
      raw,
      /NeverShow|operator|nk_|held-project|fixture-auth|upstream.example|projectBudget/,
    )
    return JSON.parse(raw)
  }
}

test('key-only usage isolates sibling spend and project funds, distinguishes holds, tracks refunds and lists authorized aliases', async (t) => {
  const atProvider = Promise.withResolvers(),
    release = Promise.withResolvers()
  const mock = await fixture({
    override: async ({ body }) => {
      if (body.messages[0].content === 'pause') {
        atProvider.resolve()
        await release.promise
      }
    },
  })
  t.after(() => {
    release.resolve()
    return mock.close()
  })
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url }),
    api = svc.root,
    read = queries(svc)
  const lane = await api.ok('channels', {
    name: 'NeverShow provider',
    url: mock.url + '/ok/v1',
    provider: 'openai',
    apiKey: 'fixture-auth',
  })
  const models = ['light', 'hidden', 'free'].map((name) => ({
    name,
    rate: name === 'free' ? { mode: 'free' } : { mode: 'request', each: '0.01' },
    maxOutput: 512,
    lanes: [{ channel: lane.id, upstream: 'NeverShow-upstream' }],
  }))
  await api.ok('models/publish', { models })
  await api.ok('projects/default', {
    name: 'NeverShow project',
    version: 1,
    prepaid: true,
    budget: '32.0147',
    perKey: { day: '0.25' },
  })
  const voucher = await api.ok('vouchers', { amount: '6.25', project: 'default' })
  await api.ok('redeem', { project: 'default', token: voucher.codes[0].token })
  const expires = Date.now() + 86_400_000
  const key = await api.ok('keys', {
    name: 'NeverShow named key',
    project: 'default',
    models: ['light'],
    modelCaps: { light: '0.20' },
    period: 'month',
    budget: '2',
    windows: { week: '0.5' },
    expires,
  })
  const sibling = await api.ok('keys', { name: 'NeverShow sibling', project: 'default' })
  const chat = async (key, content, model = 'light') => {
    const r = await svc.call('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key.token },
      body: JSON.stringify({ model, messages: [{ role: 'user', content }], max_tokens: 100 }),
    })
    await r.arrayBuffer()
    assert.equal(r.status, 200)
    return r.headers.get('x-request-id')
  }
  await chat(sibling, 'NeverShow private text', 'hidden')
  const empty = await read(key)
  assert.equal(empty.object, 'key_usage')
  assert.equal(empty.currency, 'USD')
  assert.equal(empty.spent, '0')
  assert.equal(empty.limit, '2')
  assert.equal(empty.remaining, '2')
  assert.equal(empty.unlimited, false)
  assert.equal(empty.effective_remaining, '0.25')
  assert.equal(empty.binding_period, 'day')
  assert.equal(empty.expires, expires)
  assert.equal(empty.rotated, false)
  assert.ok(empty.since_ms <= empty.as_of && empty.reset_ms > empty.as_of)
  assert.deepEqual(empty.available_models, ['light'])
  assert.deepEqual(empty.models, { light: { limit: '0.2', spent: '0', held: '0', remaining: '0.2' } })
  assert.deepEqual(
    empty.windows.map((w) => w.period),
    ['day', 'week', 'month'],
  )
  assert.equal(empty.daily.length, 7)
  assert.equal(new Set(empty.daily.map((d) => d.date)).size, 7)
  assert.ok(empty.daily.every((d) => d.spent === '0' && d.held === '0' && /^\d{4}-\d{2}-\d{2}$/.test(d.date)))
  assert.ok(
    empty.daily.every(
      (d) => d.requests === 0 && d.tokens === 0 && d.reported_requests === 0 && d.truncated === false,
    ),
  )
  const pending = chat(key, 'pause')
  try {
    await Promise.race([atProvider.promise, pending.then(() => assert.fail('provider did not pause'))])
    const held = await read(key)
    assert.equal(held.spent, '0')
    assert.equal(held.held, '0.01')
    assert.equal(held.effective_remaining, '0.24')
    assert.equal(held.daily.at(-1).held, '0.01')
    assert.equal(held.daily.at(-1).requests, 1)
    assert.equal(held.daily.at(-1).tokens, 0)
    assert.equal(held.daily.at(-1).reported_requests, 0)
    assert.equal(held.models.light.remaining, '0.19')
    const c = await read(key, compat + '/')
    assert.equal(c.data.total_used, 0)
    assert.equal(c.data.total_available, 120000)
  } finally {
    release.resolve()
  }
  const id = await pending
  const settled = await read(key)
  assert.equal(settled.spent, '0.01')
  assert.equal(settled.held, '0')
  assert.equal(settled.daily.at(-1).spent, '0.01')
  assert.equal(settled.daily.at(-1).requests, 1)
  assert.equal(settled.daily.at(-1).tokens, 171)
  assert.equal(settled.daily.at(-1).reported_requests, 1)
  assert.equal(settled.effective_remaining, '0.24')
  assert.equal(settled.models.light.remaining, '0.19')
  assert.deepEqual(await read(key, compat), {
    code: true,
    success: true,
    message: 'ok',
    data: {
      object: 'token_usage',
      name: 'NiceAPI',
      total_granted: 125000,
      total_used: 5000,
      total_available: 120000,
      unlimited_quota: false,
      model_limits: { light: true },
      model_limits_enabled: true,
      expires_at: Math.floor(expires / 1000),
    },
  })
  await api.ok('logs/' + id + '/refund', {
    expected: 10_000_000,
    amount: '0.000001999',
    note: 'NeverShow refund',
  })
  const adjusted = await read(key)
  assert.equal(adjusted.spent, '0.009998001')
  assert.equal(adjusted.daily.at(-1).spent, '0.009998001')
  assert.equal(adjusted.daily.at(-1).requests, 1)
  assert.equal(adjusted.daily.at(-1).tokens, 171)
  assert.equal(adjusted.effective_remaining, '0.240001999')
  assert.equal((await read(key, compat)).data.total_available, 120000)
  assert.equal((await read(sibling)).spent, '0.01')
  for (const sensitive of [
    key.id,
    sibling.id,
    key.token,
    sibling.token,
    lane.id,
    'hidden',
    'capacity',
    'subscription',
    'user_quota',
    'wallet',
    'project',
    '32.0147',
    '6.25',
  ]) {
    assert.ok(
      !JSON.stringify([empty, settled, adjusted]).includes(sensitive),
      'shared or private information in usage',
    )
  }
  const free = await api.ok('keys', { name: 'NeverShow free', project: 'default', models: ['free'] })
  const source = await chat(free, 'NeverShow free text', 'free')
  const activity = (await read(free)).daily.at(-1)
  assert.equal(activity.spent, '0')
  assert.equal(activity.requests, 1)
  assert.equal(activity.reported_requests, 1)
  assert.equal(activity.tokens, 171)
  assert.equal(activity.truncated, false)
  assert.equal(mock.count, 3)
  assert.equal((await api.ok('logs')).rows.length, 3)

  // Seed high-volume days offline in this disposable fixture. No model
  // requests or live writes are needed to exercise the bounded scan.
  await svc.close()
  const db = new DatabaseSync(join(svc.dir, 'niceapi.sqlite'))
  try {
    db.prepare(
      `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<2048),
       days(diff) AS (VALUES(0),(86400000))
       INSERT INTO requests(id,started,ended,key,project,model,endpoint,stream,status,outcome,http,reserved,price,rate,usage,input,output,cached,accountDay)
       SELECT 'sample-'||diff||'-'||i,started-diff,ended-diff,key,project,model,endpoint,stream,status,outcome,http,reserved,price,rate,usage,input,output,cached,accountDay-diff
       FROM requests,n,days WHERE id=?`,
    ).run(source)
  } finally {
    db.close()
  }
  const copy = await launch(t, svc.dir, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const after = await queries(copy)(free)
  const today = after.daily.find((d) => d.date === activity.date)
  const previous = after.daily[after.daily.indexOf(today) - 1]
  assert.equal(today.requests, 2048)
  assert.equal(today.reported_requests, 2048)
  assert.equal(today.truncated, true)
  assert.equal(today.tokens, 2048 * 171)
  assert.equal(previous.requests, 2048)
  assert.equal(previous.truncated, false)
  assert.equal(previous.tokens, 2048 * 171)
  assert.equal((await queries(copy)(key)).daily.at(-1).requests, 1)
  assert.equal(mock.count, 3)
})

test('key-only reads honor origin, lifecycle, project and key policies, and share a read limit across aliases', async (t) => {
  const svc = await fresh(t),
    api = svc.root,
    read = queries(svc)
  const create = (name, extra = {}) => api.ok('keys', { project: 'default', name, ...extra })
  const key = await create('NeverShow unrestricted', { period: 'lifetime' })
  const basic = await read(key)
  assert.equal(basic.unlimited, true)
  assert.equal(basic.binding_period, null)
  assert.equal(basic.effective_remaining, null)
  assert.equal(basic.reset_ms, null)
  assert.equal(basic.expires, null)
  assert.equal(basic.since_ms, 0)
  assert.deepEqual(basic.available_models, [])
  const unlimited = (await read(key, compat + '/')).data
  assert.equal(unlimited.unlimited_quota, true)
  assert.equal(unlimited.expires_at, 0)
  assert.equal(unlimited.model_limits_enabled, false)
  assert.deepEqual(unlimited.model_limits, {})
  const depleted = await create('NeverShow zero', { budget: '0' })
  assert.equal((await read(depleted)).effective_remaining, '0')
  assert.equal((await read(depleted, compat)).data.unlimited_quota, false)
  for (const endpoint of [path, compat]) {
    await read(null, endpoint, 401, api.headers())
    await read({ token: 'nk_invalid' }, endpoint, 401)
    await read({ token: 'na_management' }, endpoint, 401)
    await read(key, endpoint + '?key=not-a-real-credential', 400)
    await read(key, endpoint + '?model=demo', 400)
    await read(key, endpoint, 400, { 'x-api-key': 'other' })
    await read(key, endpoint, 403, { origin: 'https://not-this-site.invalid' })
    await read(key, endpoint, 405, {}, { method: 'POST' })
  }
  const disabled = await create('NeverShow disabled', { enabled: false })
  const expired = await create('NeverShow expired', { expires: Date.now() - 1 })
  const restricted = await create('NeverShow local', { capacity: { networks: ['192.0.2.0/24'] } })
  for (const endpoint of [path, compat + '/']) {
    await read(disabled, endpoint, 401)
    await read(expired, endpoint, 401)
    await read(restricted, endpoint, 403)
  }
  const rotated = await api.ok('keys/' + key.id + '/rotate', { version: 1, graceMinutes: 2 })
  const old = await read(key)
  assert.equal(old.rotated, true)
  assert.equal(old.expires, rotated.graceUntil)
  assert.equal((await read(rotated)).rotated, false)
  await api.ok('keys/' + key.id + '/retire', { version: 2 })
  await read(key, path, 401)
  assert.equal((await read(rotated, compat)).success, true)
  await api.ok('keys/' + key.id + '/revoke', { version: 3 })
  await read(rotated, path, 401)
  assert.equal((await read(rotated, compat, 401)).success, false)
  const slow = await create('NeverShow slow', { rpm: 1 })
  await read(slow)
  const next = await api.ok('keys/' + slow.id + '/rotate', { version: 1, graceMinutes: 1 })
  await read(next, compat, 429)
  await read(slow, path, 429)
  const sibling = await create('NeverShow sibling')
  await read(sibling, path)
  await api.ok('projects/default', {
    version: 1,
    name: 'NeverShow network',
    protection: { networks: ['192.0.2.0/24'] },
  })
  await read(sibling, path, 403)
  await read(sibling, compat, 403)
  assert.deepEqual((await api.ok('logs')).rows, [])
  assert.ok(!svc.stderr().includes(key.token))
})
