import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'
import { fixture } from '../provider.js'

const manage = 'identity/automation/'
const base = '/api/management/v1/'
const auth = (token) => ({ authorization: 'Bearer ' + token })
async function get(svc, token, action, status = 200) {
  const r = await svc.call(base + action, { headers: auth(token) })
  assert.equal(r.status, status, action + ' returned ' + r.status)
  const row = await r.json()
  assert.ok(!JSON.stringify(row).includes(token))
  return row
}

test('management credentials need web re-authentication, are distinct from inference and rotate with version checks', async (t) => {
  const svc = await fresh(t),
    { root: a, pass } = svc
  const d = { name: 'monitor', project: 'default', current: pass }
  await a.expect(401, manage + 'issue', { ...d, current: password() })
  await a.expect(403, manage + 'issue', d, { 'x-csrf-token': 'bad' })
  await a.expect(400, manage + 'issue', { ...d, hours: 0 })
  await a.expect(400, manage + 'issue', { ...d, hours: 2161 })
  const { token, item } = await a.ok(manage + 'issue', d)
  assert.match(token, /^nmg_[\w-]{16}\.[\w-]{43}$/)
  assert.equal(item.expires - item.created, 7 * 86400000)
  assert.deepEqual(item.scopes, ['usage'])
  const who = await get(svc, token, 'whoami')
  assert.equal(who.id, item.id)
  assert.equal(who.project, 'default')
  assert.equal((await get(svc, token, 'usage')).count, 0)
  await get(svc, token, 'ledger', 403)
  await get(svc, token, 'keys', 403)
  await get(svc, token, 'usage?project=other', 400)
  await get(svc, token, 'usage?limit=1001', 400)
  await get(svc, token, 'usage?window=all', 400)
  await get(svc, token, 'audit', 403)
  await get(svc, token, 'health', 403)
  await get(svc, token, 'state', 404)
  assert.equal((await svc.call(base + 'usage', { headers: a.headers() })).status, 401)
  assert.equal((await svc.call(base + 'usage?token=ignored')).status, 401)
  assert.equal((await svc.call('/v1/models', { headers: auth(token) })).status, 401)
  assert.equal((await svc.call('/api/state', { headers: auth(token) })).status, 401)
  assert.equal((await svc.call('/api/' + manage + 'list', { headers: auth(token) })).status, 401)
  const write = await svc.call(base + 'usage', {
    method: 'POST',
    headers: { ...auth(token), 'x-niceapi': '1' },
    body: '{}',
  })
  assert.equal(write.status, 405)
  const key = await a.ok('keys', { name: 'inference', project: 'default' })
  await get(svc, key.token, 'usage', 401)
  const r = await a.ok(manage + 'list')
  assert.equal(
    r.tokens[0].events.some((e) => e.status === 403),
    true,
  )
  assert.ok(r.tokens[0].lastUsed > 0)
  for (const raw of [r, await a.ok('audit'), who]) {
    assert.ok(!JSON.stringify(raw).includes(token))
    assert.ok(!JSON.stringify(raw).includes(pass))
    assert.doesNotMatch(JSON.stringify(raw), /digest|sessionHash/)
  }
  const change = { id: item.id, version: 1, current: pass }
  const next = await a.ok(manage + 'rotate', change)
  assert.notEqual(next.token, token)
  assert.equal(next.item.expires, item.expires)
  assert.equal(next.item.id, item.id)
  await get(svc, token, 'usage', 401)
  await get(svc, next.token, 'usage')
  await a.expect(409, manage + 'revoke', change)
  const stopped = await a.ok(manage + 'revoke', { ...change, version: 2 })
  assert.equal(stopped.token, null)
  assert.equal(stopped.item.reason, 'owner')
  await get(svc, next.token, 'usage', 401)
})

test('a project identity cannot widen scopes, inspect another credential, or regain old access after reassignment', async (t) => {
  const svc = await fresh(t),
    a = svc.root
  const other = await a.ok('projects', { name: 'isolated' })
  const creds = { name: 'member', password: password(), project: 'default', role: 'member' }
  const person = await a.ok('users', creds)
  const member = svc.client()
  await member.ok('login', creds)
  const d = { name: 'daily', current: creds.password, project: 'default' }
  await member.expect(403, manage + 'issue', { ...d, project: other.id })
  await member.expect(403, manage + 'issue', { ...d, scopes: ['health'] })
  await member.expect(403, manage + 'issue', { ...d, scopes: ['audit'] })
  await member.expect(403, manage + 'issue', { ...d, scopes: ['usage', 'credentials'] })
  await member.expect(400, manage + 'issue', { ...d, scopes: [] })
  const r = await member.ok(manage + 'issue', { ...d, scopes: ['usage', 'ledger', 'keys'] })
  assert.equal((await a.ok(manage + 'list')).tokens.length, 0)
  await a.expect(404, manage + 'revoke', { id: r.item.id, version: 1, current: svc.pass })
  await get(svc, r.token, 'usage')
  await a.ok('users/' + person.id, { role: 'member', project: other.id })
  await get(svc, r.token, 'usage', 401)
  await a.ok('users/' + person.id, { role: 'viewer', project: 'default' })
  await get(svc, r.token, 'usage', 401)
  await member.ok('login', creds)
  const info = await member.ok(manage + 'list')
  assert.deepEqual(info.scopes, ['usage'])
  assert.equal(info.tokens[0].reason, 'account')
  await member.expect(403, manage + 'issue', { ...d, scopes: ['keys'] })
})

test('management reports use projected data and bounded keyset pagination only for the assigned project', async (t) => {
  const mock = await fixture()
  t.after(mock.close)
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url }),
    a = svc.root
  const channel = await a.ok('channels', {
    name: 'private-channel',
    provider: 'openai',
    url: mock.url + '/ok/v1',
    apiKey: 'sensitive-upstream-test',
  })
  await a.ok('models/publish', {
    models: [
      { name: 'private-model', lanes: [{ channel: channel.id, upstream: 'nova' }], rate: { mode: 'free' } },
    ],
  })
  const project = await a.ok('projects', { name: 'project', prepaid: true, budget: '5' })
  const key = await a.ok('keys', { name: 'sensitive-key-name', project: project.id, budget: '3' })
  await a.ok('keys', { name: 'second', project: project.id })
  await a.ok('keys', { name: 'outside', project: 'default' })
  await a.ok('adjust', {
    direction: 'credit',
    project: project.id,
    amount: '2.125',
    note: 'private-remark',
    version: 1,
  })
  await a.ok('adjust', {
    direction: 'debit',
    project: project.id,
    amount: '0.25',
    note: 'private-debit',
    version: 2,
  })
  for (let i = 0; i < 3; i++) {
    const r = await svc.call('/v1/chat/completions', {
      method: 'POST',
      headers: { ...auth(key.token), 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'private-model',
        messages: [{ role: 'user', content: 'private-message' }],
        max_tokens: 10,
      }),
    })
    assert.equal(r.status, 200)
    await r.arrayBuffer()
  }
  const { token } = await a.ok(manage + 'issue', {
    name: 'operations',
    current: svc.pass,
    project: project.id,
    scopes: ['usage', 'keys', 'health', 'ledger', 'audit'],
  })
  const keys = await get(svc, token, 'keys?limit=1')
  const second = await get(svc, token, 'keys?limit=1&cursor=' + keys.nextCursor)
  assert.notEqual(keys.items[0].id, second.items[0].id)
  assert.equal(second.nextCursor, null)
  assert.equal(second.items[0].budgetUsd, '3')
  const ledger = await get(svc, token, 'ledger')
  assert.equal(ledger.wallet.availableUsd, '1.875')
  assert.equal(
    ledger.items.some((m) => m.amountUsd === '-0.25'),
    true,
  )
  const health = await get(svc, token, 'health')
  assert.equal(health.items[0].id, channel.id)
  assert.equal(health.items[0].enabled, true)
  const audit = await get(svc, token, 'audit?window=1h&limit=2')
  assert.equal(audit.count, 2)
  assert.ok(audit.nextCursor)
  const usage = await get(svc, token, 'usage?limit=2')
  assert.equal(usage.count, 2)
  assert.ok(usage.nextCursor)
  const rest = await get(svc, token, 'usage?limit=2&cursor=' + usage.nextCursor)
  assert.equal(rest.count, 1)
  assert.equal(rest.through, usage.through)
  assert.equal(rest.nextCursor, null)
  assert.equal(rest.chargedUsd, '0')
  await get(svc, token, 'usage?window=7d&cursor=' + usage.nextCursor, 400)
  await get(svc, token, 'ledger?project=default', 400)
  const safe = JSON.stringify({ keys, second, ledger, health, audit, usage, rest })
  assert.doesNotMatch(
    safe,
    /private-|sensitive-|127\.0\.0|digest|nk_|prefix|secret|apiKey|actor|note|trail|receipt|wholesale|detail/,
  )
  assert.ok(!safe.includes(key.token))
  await a.ok('projects/' + project.id, { name: 'project', enabled: false, version: 1 })
  await get(svc, token, 'usage', 401)
})

test('changing passwords and starting administrative recovery revoke independent script credentials', async (t) => {
  const svc = await fresh(t),
    a = svc.root
  const credentials = { name: 'alice', password: password(), role: 'member', project: 'default' }
  const { id } = await a.ok('users', credentials)
  const member = svc.client()
  await member.ok('login', credentials)
  const r = await member.ok(manage + 'issue', {
    name: 'one',
    current: credentials.password,
    project: 'default',
  })
  const p = password()
  await member.ok('password', { current: credentials.password, password: p })
  await get(svc, r.token, 'usage', 401)
  const next = await member.ok(manage + 'issue', { name: 'two', current: p, project: 'default' })
  await a.ok('identity/reset/issue', { id, name: credentials.name, current: svc.pass })
  await get(svc, next.token, 'usage', 401)
})
