import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'
import { fixture } from '../provider.js'

const status = 'status-page'
const probe = status + '/external/check'
const preview = status + '/preview'
const publish = status + '/publish'
const redact = (value) =>
  assert.doesNotMatch(
    JSON.stringify(value),
    /internal-model|secret-upstream|fixture-key|private-host|127\.0\.0\.1|monitor|model|credentials|8765432109|8765432110|heartbeatList|uptimeList|bindings|probe|source|\.internal/i,
  )

test('Kuma manual mapping is admin-only, independent, private and removable', async (t) => {
  const mock = await fixture({ capture: true })
  t.after(mock.close)
  const { root, client, call, url } = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  assert.equal((await root.ok(status)).external.network, 'off')
  const c = await root.ok('channels', {
    name: 'private-host',
    provider: 'openai',
    url: mock.url + '/ok/v1',
    apiKey: 'fixture-key',
  })
  const names = ['internal-model-one', 'internal-model-two']
  await root.ok('models/publish', {
    models: names.map((name) => ({
      name,
      lanes: [{ channel: c.id, upstream: 'secret-upstream' }],
      rate: { mode: 'free' },
    })),
  })
  const page = {
    action: 'settings',
    enabled: true,
    title: '服务状态',
    services: names.map((model, i) => ({ model, label: ['语音', '对话'][i] })),
  }
  let version = 0
  const apply = async (change) => {
    const d = { version, change }
    const { revision, snapshot } = await root.ok(preview, d)
    redact(snapshot)
    await root.expect(400, publish, { ...d, revision })
    await root.expect(409, publish, { ...d, revision: 'old', confirmed: true })
    await root.ok(publish, { ...d, revision, confirmed: true })
    version++
    return snapshot
  }
  const a = {
    model: names[0],
    monitor: '8765432109',
    sample: { at: Date.now() - 5000, status: 0, ratio: 0.98765 },
  }
  const b = {
    model: names[1],
    monitor: '8765432110',
    sample: { at: Date.now() - 1000 * 60 * 20, status: 1, ratio: 1 },
  }
  const external = (...bindings) => ({ action: 'external', mode: 'offline', bindings })
  const initial = external(a)
  await root.expect(400, preview, { version, change: initial })
  const page0 = await apply(page)
  assert.equal(page0.services[0].external, undefined)
  await client().expect(401, probe, { version })
  const member = client()
  const { token } = await root.ok('invitations', { role: 'member', project: 'default' })
  await member.ok('join', { name: 'externalviewer', password: password(), token })
  await member.expect(403, status)
  await member.expect(403, probe, { version })
  await member.expect(403, preview, { version, change: initial })
  await root.expect(403, probe, { version }, { 'x-csrf-token': 'stale' })
  await root.expect(400, probe, { version })
  await root.expect(400, probe, { version, url: mock.url })
  await root.expect(409, probe, { version: 0 })
  for (const bad of [
    { ...initial, url: mock.url },
    { ...initial, apiKey: 'never-store' },
    { action: 'external', mode: 'live', probe: 'fake', bindings: [{ model: names[0], monitor: '1' }] },
    external(),
    external(a, a),
    external(a, { ...b, monitor: a.monitor }),
    external({ ...a, model: 'not-published' }),
    external({ ...a, monitor: '__proto__' }),
    external({ ...a, monitor: 1 }),
    external({ ...a, name: 'private-host' }),
    ...[
      { status: 4 },
      { status: '1' },
      { at: Date.now() + 600000 },
      { ratio: 20 },
      { ratio: '1' },
      { msg: 'never-store' },
    ].map((extra) => external({ ...a, sample: { ...a.sample, ...extra } })),
  ])
    await root.expect(400, preview, { version, change: bad })
  const pub = async () => await (await call('/status.json')).json()
  const first = await apply(initial)
  assert.equal(first.status, page0.status)
  assert.equal(first.services[0].status, page0.services[0].status)
  assert.deepEqual(first.services[0].external, {
    mode: 'offline',
    state: 'down',
    observedAt: a.sample.at,
    uptime24: 98.77,
  })
  assert.equal(first.services[1].external.state, 'unconfigured')
  assert.equal((await root.ok(status)).external.bindings[0].monitor, a.monitor)
  const next = await apply(external(a, b))
  assert.equal(next.services[1].external.state, 'stale')
  assert.equal(next.services[1].external.uptime24, null)
  assert.equal(next.services[1].external.observedAt, b.sample.at)
  const live = await pub()
  assert.deepEqual(live.services, next.services)
  redact(live)
  redact(await client().ok('status'))
  redact((await (await call('/status.atom')).text()).replaceAll(url + '/status.atom', ''))
  const missing = await apply(external({ ...a, sample: null }))
  assert.equal(missing.services[0].external.state, 'unavailable')
  const renamed = await apply({ ...page, services: [{ ...page.services[0], label: '新名称' }] })
  assert.equal(renamed.services[0].external, undefined)
  const removed = await apply(external(a))
  assert.equal(removed.services[0].external.state, 'down')
  await apply({ action: 'external', mode: 'off' })
  assert.equal((await pub()).services[0].external, undefined)
  await apply(external(a))
  const off = { ...page, enabled: false }
  const saved = await root.ok(preview, { version, change: off })
  await root.ok(publish, { version, change: off, revision: saved.revision })
  assert.equal((await call('/status.json')).status, 404)
  assert.equal((await root.ok(status)).external.mode, 'off')
  assert.doesNotMatch(JSON.stringify(await root.ok('audit')), /never-store|8765432109|8765432110|fixture-key/)
  assert.equal(mock.count, 0)
})

test('Kuma ignores the inference allow list, blocked environment cannot trigger HTTP', async (t) => {
  const mock = await fixture({ capture: true })
  t.after(mock.close)
  const { root } = await fresh(t, {
    NICEAPI_ALLOW_ORIGINS: mock.url,
    NICEAPI_UPTIME_KUMA_PAGE: mock.url + '/status/main',
  })
  const cfg = await root.ok(status)
  assert.equal(cfg.external.network, 'invalid')
  assert.equal(cfg.external.mode, 'off')
  assert.doesNotMatch(JSON.stringify(cfg), /127\.0\.0\.1/)
  await root.expect(400, probe, { version: 0 })
  assert.equal(mock.count, 0)
})
