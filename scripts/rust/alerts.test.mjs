import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password, launch } from './lab.mjs'
import { fixture } from '../provider.js'

test('operator alerts track open, assignment, mute, stale change, recovery and reopen', async (t) => {
  const token = password()
  const instance = await fresh(t, { NICEAPI_METRICS_TOKEN: token })
  const a = instance.root
  const poll = () => a.ok('alerts?refresh=1')
  assert.equal((await poll()).signed, false)
  await a.ok('projects/default', { name: 'Private project name', version: 1, prepaid: true })
  const now = await poll()
  const issue = now.items.find((v) => v.code === 'wallet_empty')
  assert.equal(issue.state, 'open')
  const one = await a.ok('alerts/change', { ...issue, action: 'ack' })
  assert.equal(one.events.length, 2)
  assert.equal(one.state, 'ack')
  await a.expect(409, 'alerts/change', { ...issue, action: 'ack' })
  await a.expect(400, 'alerts/change', { ...one, action: 'mute', minutes: 3 })
  const muted = await a.ok('alerts/change', { ...one, action: 'mute', minutes: 60 })
  assert.equal(muted.state, 'muted')
  assert.ok(muted.muted > Date.now())
  assert.equal((await a.ok('alerts?state=quiet')).total, 1)
  const resume = await a.ok('alerts/change', { ...muted, action: 'resume' })
  assert.equal(resume.state, 'open')
  assert.equal((await instance.call('/metrics')).status, 401)
  const response = await instance.call('/metrics', { headers: { authorization: 'Bearer ' + token } })
  assert.equal(response.status, 200)
  const data = await response.text()
  assert.match(data, /niceapi_incidents_open 1\n/)
  assert.doesNotMatch(data, /Private project name|operator|default/)
  const inv = await a.ok('invitations', { project: 'default', role: 'member' })
  const member = instance.client()
  await member.ok('join', { token: inv.token, name: 'member01', password: password() })
  await member.expect(403, 'alerts')
  await member.expect(403, 'alerts/' + issue.id)
  await member.expect(403, 'alerts/change', { ...resume, action: 'ack' })
  const w = (await a.ok('wallet?project=default')).wallet
  await a.ok('adjust', {
    project: 'default',
    version: w.version,
    direction: 'credit',
    amount: '5',
    note: 'local fixture',
  })
  assert.equal((await poll()).counts.opened, 0)
  const closed = await a.ok('alerts/' + issue.id)
  assert.equal(closed.state, 'resolved')
  assert.deepEqual(
    closed.events.map((v) => v.event),
    ['resolved', 'reopened', 'muted', 'acknowledged', 'opened'],
  )
  assert.ok(closed.events.every((e) => e.delivery === 'local'))
  await a.expect(409, 'alerts/change', { ...closed, action: 'ack' })
  const w2 = (await a.ok('wallet?project=default')).wallet
  await a.ok('adjust', {
    project: 'default',
    version: w2.version,
    direction: 'debit',
    amount: '5',
    note: 'local fixture',
  })
  const again = await poll()
  assert.notEqual(again.items.find((r) => r.state === 'open').id, issue.id)
  assert.equal((await poll()).total, again.total)
})
test('routing samples survive restart only for unchanged channel revisions', async (t) => {
  const upstream = await fixture()
  t.after(upstream.close)
  const env = { NICEAPI_ALLOW_ORIGINS: upstream.url }
  const first = await fresh(t, env),
    a = first.root
  const ch = { name: 'home', provider: 'openai', url: upstream.url + '/ok/v1', apiKey: 'test' }
  const c = await a.ok('channels', ch)
  await a.ok('models/publish', {
    models: [{ name: 'chat-test', lanes: [{ channel: c.id, upstream: 'sky' }], rate: { mode: 'free' } }],
  })
  const k = await a.ok('keys', { project: 'default', name: 'team' })
  const response = await first.call('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + k.token, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'chat-test', messages: [{ role: 'user', content: 'Hello' }] }),
  })
  assert.equal(response.status, 200)
  await response.json()
  await first.close()
  const next = await launch(t, first.dir, env),
    admin = next.client()
  const credentials = { name: 'operator', password: first.pass }
  await admin.ok('login', credentials)
  const health = await admin.ok('health')
  assert.equal(health[c.id].models['chat-test'].samples, 1)
  await admin.ok('channels/' + c.id, { ...ch, apiKey: 'rotated', version: 1 })
  await next.close()
  const last = await launch(t, first.dir, env),
    admin2 = last.client()
  await admin2.ok('login', credentials)
  const after = await admin2.ok('health')
  assert.equal(after[c.id]?.models?.['chat-test'], undefined)
})
