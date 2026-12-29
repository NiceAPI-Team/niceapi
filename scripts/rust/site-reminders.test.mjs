import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'

const route = 'profile/reminders'
const day = 86_400_000
const defaults = { percent: 80, wallet: null, keyDays: 7, planDays: 3, review: true }
const read = async (c) => (await c.ok('state')).reminders
const write = (snapshot, changes) => ({
  project: snapshot.project,
  version: snapshot.version,
  action: 'save',
  prefs: { ...snapshot.prefs, ...changes },
})
const delay = (snapshot, action = 'later') => ({
  project: snapshot.project,
  version: snapshot.version,
  action,
  event: snapshot.items[0].event,
})

async function user(svc, name, role = 'member') {
  const credentials = { name, password: password() }
  const { id } = await svc.root.ok('users', { ...credentials, role, project: 'default' })
  const login = async () => {
    const c = svc.client()
    await c.ok('login', credentials)
    return c
  }
  return { id, login, client: await login() }
}

test('member reminders: project-specific preferences, versioning, roles and public isolation', async (t) => {
  const svc = await fresh(t),
    a = svc.root
  const { id, client: alice, login } = await user(svc, 'Alice')
  const { client: bob } = await user(svc, 'Bob')
  const { client: viewer } = await user(svc, 'Observer', 'viewer')
  const other = await a.ok('projects', { name: 'Other' })
  const mine = await read(alice)
  assert.deepEqual(mine.prefs, defaults)
  assert.equal(mine.wallet, false)
  assert.deepEqual(mine.items, [])
  const data = write(mine, { percent: 91, wallet: '7.25', review: false, planDays: 20, keyDays: 3 })
  for (const c of [a, viewer]) {
    assert.equal(await read(c), undefined)
    await c.expect(403, route, data)
  }
  await alice.expect(403, route, data, { 'x-csrf-token': 'invalid' })
  await alice.expect(403, route, { ...data, project: other.id })
  await alice.expect(400, route, { ...data, user: 'bob' })
  for (const changes of [
    { percent: 101 },
    { planDays: -1 },
    { keyDays: 0.5 },
    { wallet: '-0.01' },
    { review: 1 },
    { push: true },
  ])
    await alice.expect(400, route, write(mine, changes))
  await alice.ok(route, data)
  await alice.expect(409, route, data)
  const saved = await read(alice)
  assert.deepEqual(saved.prefs, data.prefs)
  assert.deepEqual(saved.items, [], 'no wallet row does not mean depleted')
  assert.deepEqual((await read(bob)).prefs, defaults)
  await bob.ok('profile', {
    version: 0,
    budgetAlert: 64,
    balanceAlert: '8.25',
    expiryDays: 13,
    planDays: 4,
    review: false,
  })
  const inherited = await read(bob)
  assert.deepEqual(inherited.prefs, { percent: 64, wallet: '8.25', keyDays: 13, planDays: 4, review: false })
  assert.deepEqual(inherited.items, [])
  await bob.ok(route, write(inherited, { keyDays: 9 }))
  await bob.ok('profile', { version: 1, expiryDays: 15 })
  assert.equal((await read(bob)).prefs.keyDays, 9)
  // The preferences form sends the whole profile back, including the selected project.
  await a.ok('profile', { version: 0, project: other.id })
  assert.equal((await a.ok('state')).profile.project, other.id)
  await alice.ok('profile', { version: 0, project: 'default', theme: 'light' })
  assert.equal((await alice.ok('profile')).project, 'default')
  await a.ok('users/' + id, { role: 'member', project: other.id })
  const moved = await login()
  const { profile, reminders: source } = await moved.ok('state')
  assert.equal(profile.project, '')
  assert.equal(profile.theme, 'light')
  await moved.expect(403, 'profile', { ...profile, project: 'default' })
  await moved.ok('profile', { ...profile, theme: 'dark' })
  const updated = await moved.ok('profile')
  assert.equal(updated.theme, 'dark')
  assert.equal(updated.project, '')
  assert.equal(source.project, other.id)
  assert.deepEqual(source.prefs, defaults)
  await moved.ok(route, write(source, { percent: 23 }))
  await a.ok('users/' + id, { role: 'member', project: 'default' })
  const restored = await (await login()).ok('state')
  assert.deepEqual(restored.reminders.prefs, data.prefs)
  assert.equal(restored.profile.theme, 'dark')
  for (const document of [
    await svc.client().ok('site'),
    await bob.ok('site'),
    await a.ok('site/news'),
    await bob.ok('site/news'),
  ]) {
    assert.equal(document.reminders, undefined)
    assert.ok(!JSON.stringify(document).includes('7.25'))
  }
})

test('member reminders: one key digest, bounded snooze, cross-account replay and stale event checks', async (t) => {
  const svc = await fresh(t),
    a = svc.root
  const { client: alice } = await user(svc, 'Alice')
  const { client: bob } = await user(svc, 'Bob')
  const soon = Date.now() + 3 * day
  const key = (name, expires, extra = {}) => a.ok('keys', { project: 'default', name, expires, ...extra })
  const old = await key('private-key-name', soon)
  await key('later-key', soon + day)
  await key('stopped', soon, { enabled: false })
  await key('outside-window', soon + 30 * day)
  const revoked = await key('revoked', soon)
  await a.ok('keys/' + revoked.id + '/revoke', { version: 1 })
  const snap = await read(alice)
  assert.equal(snap.items.length, 1)
  const row = snap.items[0]
  assert.equal(row.kind, 'keys')
  assert.equal(row.count, 2)
  assert.equal(row.expires, soon)
  assert.equal(row.delayMinutes, 1440)
  assert.equal(row.laterUntil, null)
  assert.ok(!JSON.stringify(snap).includes('private-key-name'))
  assert.ok(!JSON.stringify(snap).includes(old.id))
  assert.ok(!JSON.stringify(await alice.ok('site/news')).includes(row.event))
  assert.ok(!JSON.stringify(await svc.client().ok('site')).includes(row.event))
  assert.notEqual((await read(bob)).items[0].event, row.event)
  await bob.expect(409, route, delay(snap))
  await alice.ok(route, delay(snap))
  await alice.expect(409, route, delay(snap))
  const muted = await read(alice)
  assert.ok(muted.items[0].laterUntil > muted.clock)
  assert.equal((await read(bob)).items[0].laterUntil, null)
  await alice.expect(409, route, delay(muted))
  await alice.ok(route, delay(muted, 'resume'))
  const restored = await read(alice)
  assert.equal(restored.items[0].laterUntil, null)
  await alice.ok(route, delay(restored))
  await key('urgent', Date.now() + 4 * 60_000)
  const urgent = await read(alice)
  assert.notEqual(urgent.items[0].event, row.event)
  assert.equal(urgent.items[0].laterUntil, null)
  assert.equal(urgent.items[0].urgent, true)
  assert.equal(urgent.items[0].delayMinutes, 0)
  await alice.expect(409, route, delay(urgent))
  await alice.expect(409, route, { ...delay(urgent), event: row.event })
  await alice.ok(route, write(urgent, { keyDays: 0 }))
  assert.deepEqual((await read(alice)).items, [])
})

test('member reminders: wallet opt-in and recovery, plan expiry versus cycle resets and queued renewal', async (t) => {
  const svc = await fresh(t),
    a = svc.root
  await a.ok('projects/default', { name: 'workspace', version: 1, budget: '100', prepaid: true })
  await a.ok('commerce', { project: 'default', version: 0, requests: true, plans: true, billing: 'auto' })
  const { client: c } = await user(svc, 'Alice')
  const base = await read(c)
  assert.equal(base.wallet, true)
  assert.deepEqual(base.items, [])
  await c.ok(route, write(base, { wallet: '0' }))
  const empty = await read(c)
  assert.equal(empty.items[0].kind, 'wallet')
  assert.equal(empty.items[0].urgent, true)
  const voucher = await a.ok('vouchers', { amount: '20', project: 'default' })
  await a.ok('redeem', { project: 'default', token: voucher.codes[0].token })
  assert.deepEqual((await read(c)).items, [])
  await c.ok(route, write(await read(c), { wallet: '20' }))
  const low = await read(c)
  assert.equal(low.items[0].kind, 'wallet')
  assert.equal(low.items[0].urgent, false)
  const plan = await a.ok('plans', {
    name: 'Starter',
    price: '3',
    quota: '5',
    unit: 'months',
    length: 1,
    cycle: 'day',
    overage: 'wallet',
  })
  async function purchase(queued) {
    const preview = await a.ok('purchase/preview', { project: 'default', plan: plan.id, planVersion: 1 })
    await a.ok('purchase/confirm', { ...preview, confirmed: true, queued, intent: password() })
  }
  await purchase(false)
  const active = await read(c)
  assert.deepEqual(active.items, [], 'daily reset is not expiry, and plan funds take priority')
  await c.ok(route, write(active, { planDays: 60 }))
  const expiring = await read(c)
  assert.equal(expiring.items.length, 1)
  assert.equal(expiring.items[0].kind, 'plan')
  assert.ok(expiring.items[0].expires > expiring.clock + 20 * day)
  await purchase(true)
  assert.deepEqual((await read(c)).items, [], 'continuous renewal should suppress expiry')
  await c.expect(409, route, delay(expiring))
  await a.ok('commerce', {
    project: 'default',
    version: 1,
    requests: true,
    plans: true,
    billing: 'prefer_wallet',
  })
  assert.deepEqual(
    (await read(c)).items.map((i) => i.kind),
    ['wallet'],
  )
  await a.ok('commerce', { project: 'default', version: 2, requests: true, plans: true, billing: 'plan' })
  assert.deepEqual((await read(c)).items, [])
})
