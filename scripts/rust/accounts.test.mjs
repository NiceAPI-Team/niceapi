import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fresh, password, scratch, launch, clone } from './lab.mjs'
import { Store } from '../../src/store.js'
import { passwordHash, matchesPassword } from '../../src/lib.js'
import { saveChannel, batch } from '../../src/catalog.js'
import { saveKey } from '../../src/access.js'
import { admit, complete, authorise } from '../../src/ledger.js'

test('Rust reads an Alpha.2 clone, old password and channel; original data is untouched', async (t) => {
  const parent = scratch(t),
    src = join(parent, 'v16'),
    dst = join(parent, 'rust')
  const secret = password(),
    auth = password(),
    db = new Store({ dir: src })
  db.newUser('original', await passwordHash(auth))
  const channel = saveChannel({ db, allow: new Set() }, 'original', {
    name: 'Mock',
    provider: 'openai',
    url: 'https://example.org/v1',
    apiKey: secret,
  }).id
  const model = {
    name: 'test',
    rate: { mode: 'request', each: '0.125' },
    lanes: [{ channel, upstream: 'real' }],
  }
  batch(db, 'original', { models: [model] })
  const key = saveKey(db, { name: 'original', role: 'admin' }, { name: 'original key', project: 'default' })
  const ticket = admit(db, {
    key: authorise(db, key.token, '127.0.0.1'),
    model: { ...model, priceId: 1 },
    endpoint: 'chat',
    stream: false,
    input: 200,
    output: 10,
  })
  complete(db, ticket, { status: 'ok', code: 200, usage: { input: 2, output: 1 } })
  db.close()
  clone(src, dst)
  const svc = await launch(t, dst),
    a = svc.client()
  assert.equal((await a.ok('session')).setup, false)
  await a.ok('login', { name: 'original', password: auth })
  const state = await a.ok('state')
  assert.equal(state.channels[0].id, channel)
  assert.equal(state.keys[0].id, key.id)
  assert.equal(state.desk.today.charged, 125000000)
  assert.ok(!JSON.stringify(state).includes(secret))
  assert.ok(!JSON.stringify(state).includes(key.token))
  await a.ok('profile', { version: 0, displayName: 'verified' })
  await svc.close()
  const old = new Store({ dir: src })
  assert.equal(old.setting('profile:' + state.user.id), null)
  old.close()
  const next = new Store({ dir: dst })
  assert.equal(next.setting('profile:' + state.user.id).displayName, 'verified')
  assert.equal(
    next.vault.open(next.get('SELECT secret FROM channels WHERE id=?', channel).secret, channel),
    secret,
  )
  next.close()
})
test('login, project authorization, csrf, rotation, disabled account and rollback', async (t) => {
  const { root, client, pass, dir, close, call } = await fresh(t)
  await root.expect(403, 'profile', { version: 0 }, { 'x-csrf-token': 'invalid' })
  await root.expect(403, 'profile', { version: 0 }, { 'x-niceapi': '' })
  assert.equal((await call('/api/state', { headers: { origin: 'https://example.org' } })).status, 403)
  await root.expect(409, 'projects/default', { name: 'default', version: 99 })
  const team = await root.ok('projects', { name: 'Team', budget: '5', models: [] })
  const invite = await root.ok('invitations', { project: team.id, role: 'member' })
  const member = client(),
    pw = password()
  const join = { name: 'dev01', password: pw, token: invite.token }
  await member.ok('join', join)
  await client().expect(403, 'join', { ...join, name: 'dev02' })
  await member.expect(403, 'audit')
  await member.expect(403, 'pricing/simulate', { rate: { mode: 'request', each: '1' }, sample: {} })
  await member.expect(403, 'keys', { project: 'default', name: 'no' })
  const key = await member.ok('keys', { project: team.id, name: 'CI', budget: '2' })
  assert.ok(key.token.startsWith('nk_'))
  const rotated = await member.ok('keys/' + key.id + '/rotate', { version: 1, graceMinutes: 1 })
  assert.ok(rotated.token && rotated.token !== key.token)
  await member.expect(409, 'keys/' + key.id + '/revoke', { version: 1 })
  await member.ok('keys/' + key.id + '/retire', { version: 2 })
  const account = await member.ok('state')
  assert.equal(account.projects.length, 1)
  assert.equal(account.users, undefined)
  await root.ok('users/' + account.user.id, { role: 'member', project: team.id, enabled: false })
  await member.expect(401, 'state')
  const me = await root.ok('session')
  await root.ok('logout', {})
  await root.expect(401, 'state')
  await root.ok('login', { name: me.user.name, password: pass })
  await close()
  const old = new Store({ dir })
  assert.ok(await matchesPassword(pass, old.get("SELECT password FROM users WHERE role='admin'").password))
  old.close()
})
test('rewards, wallet, deposit race, voucher, plan purchase, stale balance', async (t) => {
  const { root: a } = await fresh(t)
  await a.ok('projects/default', { name: 'workspace', version: 1, budget: '100', prepaid: true })
  await a.ok('commerce', { project: 'default', version: 0, requests: true, plans: true, billing: 'auto' })
  const req = { project: 'default', amount: '25.00', note: 'test invoice', intent: password() }
  const [first, replay] = await Promise.all([a.ok('deposits', req), a.ok('deposits', req)])
  assert.equal(first.id, replay.id)
  const approve = {
    id: first.id,
    status: 'settled',
    decision: '已核对凭证',
    project: 'default',
    expected: 25e9,
  }
  const attempts = await Promise.all([a.req('deposits/decide', approve), a.req('deposits/decide', approve)])
  assert.deepEqual(attempts.map((x) => x.status).sort(), [200, 409])
  const voucher = await a.ok('vouchers', { amount: '5', project: 'default' })
  const claim = { project: 'default', token: voucher.codes[0].token }
  await a.ok('redeem', claim)
  await a.expect(400, 'redeem', claim)
  await a.ok('reward-program', { version: 0, daily: '0.10', cap: '5' })
  const before = await a.ok('rewards'),
    q = { expected: before.daily, day: before.today }
  await a.ok('rewards/daily', q)
  await a.expect(409, 'rewards/daily', q)
  await a.ok('rewards/transfer', { project: 'default', version: 1, amount: '0.10' })
  const plan = await a.ok('plans', {
    name: 'Starter',
    price: '3',
    quota: '5',
    unit: 'months',
    length: 1,
    cycle: 'day',
    overage: 'wallet',
  })
  const preview = await a.ok('purchase/preview', { project: 'default', plan: plan.id, planVersion: 1 })
  const confirm = { ...preview, confirmed: true, queued: false, intent: password() }
  await a.ok('purchase/confirm', confirm)
  assert.ok((await a.ok('purchase/confirm', confirm)).repeated)
  const wallet = await a.ok('commerce?project=default')
  assert.equal(wallet.wallet.balance, 271e8)
  assert.equal(wallet.current.available, 5e9)
  await a.expect(409, 'adjust', {
    project: 'default',
    version: 1,
    amount: '4',
    direction: 'debit',
    note: 'stale',
  })
})

test('wallet, budget and per-project spending capacity stay distinct', async (t) => {
  const { root: a } = await fresh(t)
  const project = async () => (await a.ok('state')).projects.find((p) => p.id === 'default')
  await a.ok('projects/default', { name: 'workspace', version: 1, budget: '5', prepaid: true })
  const voucher = await a.ok('vouchers', { amount: '5.10', project: 'default' })
  await a.ok('redeem', { project: 'default', token: voucher.codes[0].token })
  const p = await project()
  assert.equal(p.wallet.available, 5100000000)
  assert.equal(p.allowance.remaining, 5000000000)
  assert.equal(p.allowance.constraint.scope, 'project')
  assert.equal(p.allowance.constraint.period, 'month')
  await a.ok('projects/default', {
    name: 'workspace',
    version: p.version,
    budget: '8',
    prepaid: false,
    windows: { day: '4' },
  })
  const next = await project()
  assert.equal(next.allowance.wallet, false)
  assert.equal(next.allowance.remaining, 4000000000)
  assert.equal(next.allowance.constraint.period, 'day')
})
