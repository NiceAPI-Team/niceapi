import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { fresh, password } from './lab.mjs'
import { fixture } from '../provider.js'

function otp(secret) {
  const bits = [...secret]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('')
  const key = Buffer.from(bits.match(/.{8}/g).map((v) => parseInt(v, 2)))
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const digest = createHmac('sha1', key).update(b).digest()
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0')
}
test('real setup, device revocation, MFA enrollment, single-use recovery and password rotation', async (t) => {
  const { root: a, client, pass } = await fresh(t)
  const b = client(),
    creds = { name: 'operator', password: pass }
  await b.ok('login', creds)
  const devices = (await a.ok('security')).devices
  assert.equal(devices.length, 2)
  await a.ok('security/logout', { id: devices.find((x) => !x.current).id })
  await b.expect(401, 'state')
  const enroll = await a.ok('security/enroll', { current: pass })
  const code = otp(enroll.secret)
  const saved = await a.ok('security/confirm', { code })
  assert(saved.codes.length >= 4)
  const next = client()
  assert.equal((await next.expect(401, 'login', creds)).code, 'factor_required')
  await next.expect(401, 'login', { ...creds, code })
  await next.ok('login', { ...creds, code: saved.codes[0] })
  await client().expect(401, 'login', { ...creds, code: saved.codes[0] })
  await a.expect(401, 'state')
  const updated = password()
  const oldSession = next.headers().cookie
  await next.ok('password', { current: pass, password: updated, code: saved.codes[1] })
  assert.notEqual(next.headers().cookie, oldSession)
  assert.equal((await next.ok('security')).remaining, saved.codes.length - 2)
  await next.ok('security/disable', { current: updated, code: saved.codes[2] })
  await client().ok('login', { name: 'operator', password: updated })
})
test('discovery cannot publish or reprice, and stale operations conflict', async (t) => {
  const mock = await fixture({ capture: true })
  t.after(mock.close)
  const { root: a } = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const c = await a.ok('channels', {
    name: 'Private provider',
    provider: 'openai',
    url: mock.url + '/ok/v1',
    apiKey: 'upstream-for-inventory',
  })
  const name = 'local/chat'
  const model = {
    name,
    lanes: [{ channel: c.id, upstream: 'nova' }],
    rate: { mode: 'tokens', input: '2', output: '8' },
  }
  await a.ok('models/publish', { models: [model] })
  const before = await a.ok('models')
  await a.ok('channels/' + c.id + '/discover', { version: 1 })
  const inventory = await a.ok('inventory?channel=' + c.id)
  assert(inventory.models.includes('nova'))
  assert.equal(inventory.missing.length, 0)
  assert.deepEqual(await a.ok('models'), before)
  const cfg = { version: 1, channel: c.id, minutes: 0, revision: inventory.revision, ack: true }
  await a.ok('inventory/configure', cfg)
  await a.expect(409, 'inventory/configure', cfg)
  const changes = {
    models: [{ ...before[0], rate: { mode: 'tokens', input: '1.5', output: '4' } }],
    sample: { input: 1000, output: 300 },
  }
  const preview = await a.ok('models/preview', changes)
  assert.equal(preview.changes[0].after, 2700000)
  assert.equal(preview.changes[0].before, 4400000)
  assert.deepEqual(await a.ok('models'), before)
  await a.ok('models/publish', changes)
  await a.expect(409, 'models/publish', changes)
  await a.ok('models/rollback', { name, version: 2, revision: 1 })
  const now = (await a.ok('models'))[0]
  assert.equal(now.version, 3)
  assert.deepEqual(now.rate, before[0].rate)
})
test('public status projects only approved labels, requires matching previews and hides small samples', async (t) => {
  const mock = await fixture()
  t.after(mock.close)
  const { root: a, call } = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  assert.equal((await call('/status.json')).status, 404)
  const c = await a.ok('channels', {
    name: 'Private provider',
    provider: 'openai',
    url: mock.url + '/ok/v1',
    apiKey: 'private-credential',
  })
  const name = 'internal-alias'
  await a.ok('models/publish', {
    models: [{ name, lanes: [{ channel: c.id, upstream: 'hidden-upstream' }], rate: { mode: 'free' } }],
  })
  let version = 0
  const publish = async (change) => {
    const input = { version, change }
    const { revision, snapshot } = await a.ok('status-page/preview', input)
    assert(
      !/internal-alias|Private provider|private-credential|hidden-upstream|operator|charged|channel|project/i.test(
        JSON.stringify(snapshot),
      ),
    )
    if (change.enabled) await a.expect(400, 'status-page/publish', { ...input, revision })
    await a.expect(409, 'status-page/publish', { ...input, confirmed: true, revision: 'incorrect' })
    await a.ok('status-page/publish', { ...input, confirmed: true, revision })
    version++
    return snapshot
  }
  const page = {
    action: 'settings',
    title: 'Demo & Team',
    services: [{ model: name, label: '创作助手' }],
    enabled: true,
    timing: true,
  }
  const snap = await publish(page)
  assert.equal(snap.services[0].history.length, 30)
  assert.equal(snap.services[0].recent, null)
  assert.equal(snap.services[0].status, 'unknown')
  const status = async () => await (await call('/status.json')).json()
  await publish({
    action: 'post',
    kind: 'incident',
    title: '异常 <处理中>',
    message: '正在核查 & 调整',
    targets: [name],
    severity: 'degraded',
  })
  const post = (await status()).notices[0]
  assert.deepEqual(post.labels, ['创作助手'])
  assert.equal((await status()).status, 'degraded')
  const feed = await (await call('/status.atom')).text()
  assert(feed.includes('Demo &amp; Team') && feed.includes('&lt;处理中&gt;'))
  await publish({ action: 'update', id: post.id, stage: 'resolved', message: '已恢复' })
  assert.equal((await status()).notices[0].ongoing, false)
  await publish({ ...page, enabled: false })
  assert.equal((await call('/api/status')).status, 404)
  assert.equal((await call('/status.atom')).status, 404)
})

async function prepare(t, scenario = 'ok') {
  const mock = await fixture({ capture: true })
  t.after(mock.close)
  const { root: a } = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const c = await a.ok('channels', {
    name: 'Core',
    provider: 'openai',
    url: mock.url + '/' + scenario + '/v1',
    apiKey: 'upstream-owner-a',
  })
  const cost = { mode: 'tokens', input: '2', output: '6' }
  const m = {
    name: 'creative',
    lanes: [{ channel: c.id, upstream: 'nova', cost, weight: 100, priority: 4 }],
    rate: cost,
  }
  await a.ok('models/publish', { models: [m] })
  return { a, c, m, mock }
}
test('account provisioning keeps an independent key isolated even after adding backup routes', async (t) => {
  const { a, c, m } = await prepare(t)
  const input = { amount: 1, mode: 'separate', enabled: true, source: c.id, version: 1 }
  let plan = await a.ok('pools/preview', input)
  await a.expect(409, 'pools/provision', {
    ...input,
    revision: plan.revision,
    credentials: ['upstream-owner-a'],
  })
  const independent = await a.ok('pools/provision', {
    ...input,
    revision: plan.revision,
    credentials: ['upstream-owner-b'],
  })
  assert.equal((await a.ok('models/simulate', { model: m.name })).rows.length, 1)
  const standby = { ...input, amount: 2, mode: 'standby', models: [m.name] }
  plan = await a.ok('pools/preview', standby)
  assert.equal(plan.changes[0].priority, 1)
  await a.ok('pools/provision', {
    ...standby,
    revision: plan.revision,
    credentials: ['upstream-owner-c', 'upstream-owner-d'],
  })
  const preview = await a.ok('models/simulate', { model: m.name })
  assert.equal(preview.rows.length, 3)
  assert.equal(preview.selected, c.id)
  assert.equal(preview.rows[0].priority, 5)
  assert(!preview.rows.some((r) => r.channel === independent.channels[0]))
  assert(!JSON.stringify(await a.ok('audit')).includes('upstream-owner-'))
  const model = (await a.ok('models'))[0]
  assert.equal(model.priceId, 1)
  const input2 = { ...standby, mode: 'split', amount: 2 }
  const split = await a.ok('pools/preview', input2)
  assert.deepEqual(split.changes[0].weights, [34, 33, 33])
  await a.ok('models/publish', { models: [model] })
  await a.expect(409, 'pools/provision', {
    ...input2,
    revision: split.revision,
    credentials: ['upstream-owner-e', 'upstream-owner-f'],
  })
})
test('opt-in probes are pinned, serialized, budgeted and isolated from customer settlement', async (t) => {
  const { a, c, m, mock } = await prepare(t)
  const input = {
    model: m.name,
    channel: c.id,
    dailyRuns: 1,
    dailyBudget: '0.01',
    participate: true,
    minutes: 0,
    stream: true,
  }
  const plan = await a.ok('monitor/preview', input)
  assert.equal(mock.count, 0)
  await a.expect(409, 'monitor/configure', { ...input, revision: plan.revision })
  const p = await a.ok('monitor/configure', { ...input, revision: plan.revision, confirmed: true })
  assert.equal(mock.count, 0)
  await a.expect(400, 'monitor/run', p)
  const results = await Promise.all([1, 2].map(() => a.req('monitor/run', { ...p, confirmed: true })))
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const result = results.find((r) => r.status === 200).data
  assert.equal(result.status, 'ok')
  assert.equal(result.cost, 546000)
  assert(result.applied)
  assert.equal(mock.count, 1)
  assert.equal((await a.ok('state')).desk.today.requests, 0)
  assert.equal((await a.ok('models/simulate', { model: m.name })).rows[0].metrics.samples, 1)
  const {
    plans: [row],
  } = await a.ok('monitor')
  assert.equal(row.stats.accounted, result.cost)
  assert.equal(row.stats.unknown, 0)
  await a.expect(409, 'monitor/run', { ...p, latest: result.id, confirmed: true })
  await a.ok('models/publish', { models: [{ ...m, version: 1, maxOutput: 50 }] })
  const changed = (await a.ok('monitor?id=' + p.id)).plans[0]
  assert.equal(changed.enabled, false)
  assert.equal(changed.reason, 'model_changed')
  assert.equal((await a.ok('models/simulate', { model: m.name })).rows[0].metrics.samples, 0)
  assert.equal(mock.count, 1)
})
test('a missing usage report spends the full probe estimate without touching user funds', async (t) => {
  const { a, c, m } = await prepare(t, 'missing')
  const input = {
    model: m.name,
    channel: c.id,
    dailyRuns: 3,
    dailyBudget: '0.01',
    participate: false,
    stream: false,
  }
  const plan = await a.ok('monitor/preview', input)
  const p = await a.ok('monitor/configure', { ...input, revision: plan.revision, confirmed: true })
  const result = await a.ok('monitor/run', { ...p, confirmed: true })
  assert.equal(result.status, 'ok')
  assert.equal(result.cost, null)
  assert.equal(result.accounted, plan.planned)
  assert.equal((await a.ok('monitor')).plans[0].stats.unknown, 1)
  assert(!result.applied)
  await a.ok('monitor/pause', p)
  await a.expect(409, 'monitor/run', { ...p, latest: result.id, confirmed: true })
})

test('pricing journal pins all changes, requires risk confirmation, supports undo, rolls back conflicts and honors effective time', async (t) => {
  const { a, m } = await prepare(t)
  await a.ok('models/publish', { models: [{ ...m, name: 'second' }] })
  const prices = async (input) =>
    (await a.ok('models')).map(({ name, rate, version }) => ({ name, version, rate: { ...rate, input } }))
  const data = { entries: await prices('1.4'), reason: 'Lower input' }
  const p = await a.ok('pricing/preview', data)
  assert.equal(p.needsReview, true)
  assert(p.items[0].losses.includes('输入'))
  await a.expect(400, 'pricing/submit', { ...data, revision: p.revision })
  await a.expect(409, 'pricing/submit', {
    ...data,
    revision: p.revision,
    reason: 'wrong reason',
    confirmed: true,
  })
  const release = await a.ok('pricing/submit', { ...data, revision: p.revision, confirmed: true })
  assert.equal(release.status, 'applied')
  const prior = await a.ok('pricing/' + release.id)
  assert(prior.canUndo)
  const undo = {
    undo: release.id,
    entries: prior.items.map((r) => ({ name: r.name, rate: r.from, version: r.liveVersion })),
    reason: 'Restore original',
  }
  const reversal = await a.ok('pricing/preview', undo)
  const status = await a.ok('pricing/submit', { ...undo, revision: reversal.revision, confirmed: true })
  assert.equal(status.status, 'applied')
  assert(!(await a.ok('pricing/' + release.id)).canUndo)
  const future = { entries: await prices('2.8'), reason: 'Next release', scheduled: Date.now() + 1800 }
  const planned = await a.ok('pricing/preview', future)
  const delayed = await a.ok('pricing/submit', { ...future, revision: planned.revision })
  assert.equal(delayed.status, 'scheduled')
  await a.expect(409, 'pricing/preview', { ...future, scheduled: null })
  const second = (await a.ok('models')).find((row) => row.name === 'second')
  await a.ok('models/publish', { models: [{ ...second, policy: 'throughput' }] })
  await new Promise((r) => setTimeout(r, 1860))
  assert.equal((await a.ok('pricing/' + delayed.id)).status, 'conflict')
  assert((await a.ok('models')).every((r) => r.rate.input === '2'))
  await a.ok('pricing/ack', { id: delayed.id })
  const next = { ...future, entries: await prices('2.9'), scheduled: Date.now() + 1800 }
  const { revision } = await a.ok('pricing/preview', next)
  const final = await a.ok('pricing/submit', { ...next, revision })
  assert((await a.ok('models')).every((r) => r.rate.input === '2'))
  await new Promise((r) => setTimeout(r, 1850))
  assert((await a.ok('models')).every((r) => r.rate.input === '2.9'))
  assert.equal((await a.ok('pricing/' + final.id)).status, 'applied')
  assert.equal((await a.ok('pricing?state=applied')).total, 3)
})
