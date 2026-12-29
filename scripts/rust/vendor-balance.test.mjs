import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'
import { fixture } from '../provider.js'

const check = 'extensions/balances/check'
const configure = 'extensions/balances/configure'
const panel = 'extensions/channels'

// No authorized query of an official endpoint. Provider success bodies and
// failure retention are covered by offline unit tests in vendor_balance*.rs.
test('balances are admin-only, read-only by default and bound to exact channels', async (t) => {
  const mock = await fixture({ capture: true })
  t.after(mock.close)
  const app = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const { root } = app
  const add = (name, url, opt = {}) =>
    root.ok('channels', { name, provider: 'openai', url, apiKey: 'fixture-only-token', ...opt })
  const local = await add('Local', mock.url + '/v1')
  const unsupported = await add('Lookalike', 'https://api.deepseek.com.example.org/v1')
  const retired = await add('Retired', 'https://api.siliconflow.cn/v1')
  const customPath = await add('Path', 'https://api.moonshot.cn/v1/custom')
  const account = await add('Kimi', 'https://api.moonshot.cn/v1')
  const cloud = await add('Router', 'https://openrouter.ai/api/v1', { limits: { profile: 'openrouter' } })
  const item = ({ id, version }) => ({ id, version })
  const doc = await root.ok(panel)
  assert.deepEqual(Object.keys(doc.balances).sort(), [account.id, cloud.id].sort())
  assert.equal(doc.balances[account.id].last, null)
  assert.equal(doc.balances[account.id].schedule, null)
  assert.equal(doc.balances[account.id].canSchedule, false)
  assert.equal(doc.balances[cloud.id].vendor, 'OpenRouter')
  assert.doesNotMatch(JSON.stringify(doc), /fixture-only-token|secret|apiKey|Bearer/)
  const unauthorized = app.client()
  await unauthorized.expect(401, panel)
  const member = app.client()
  const { token } = await root.ok('invitations', { role: 'member', project: 'default' })
  await member.ok('join', { token, name: 'balanceuser', password: password() })
  await member.expect(403, panel)
  await member.expect(403, check, { items: [item(local)] })
  await member.expect(403, configure, { ...item(account), revision: 0, threshold: null })
  const schedule = { ...item(account), revision: 0, minutes: 60 }
  await member.expect(403, configure, schedule)
  await root.expect(403, configure, schedule, { 'x-csrf-token': 'stale' })
  await root.expect(400, configure, schedule)
  for (const extra of [
    { minutes: 29 },
    { minutes: 1441 },
    { minutes: '60' },
    { minutes: null, threshold: null },
    { minutes: null, manualVersion: 1 },
    { minutes: null, schedule: { nextAt: 1 } },
    { minutes: null, url: mock.url },
  ])
    await root.expect(400, configure, { ...schedule, ...extra })
  await root.expect(403, check, { items: [item(local)] }, { 'x-csrf-token': 'stale' })
  for (const ch of [local, unsupported, retired, customPath]) {
    const err = await root.expect(400, check, { items: [item(ch)] })
    assert.equal(err.code, 'balance_unsupported')
  }
  await root.expect(400, check, { items: [] })
  await root.expect(400, check, { items: [{ ...item(local), url: 'https://api.deepseek.com' }] })
  await root.expect(400, check, { items: [item(local)], apiKey: 'forbidden' })
  await root.expect(400, configure, {
    ...item(account),
    revision: 0,
    threshold: { scope: 'account', currency: 'CNY', amount: '1' },
  })
  const noAlert = await root.ok(configure, { ...item(account), revision: 0, threshold: null })
  assert.equal(noAlert.revision, 1)
  const off = await root.ok(configure, { ...schedule, revision: 1, minutes: null })
  assert.equal(off.schedule, null)
  assert.equal(off.canSchedule, false)
  assert.equal(off.revision, 2)
  await root.expect(409, configure, { ...item(account), revision: 0, threshold: null })
  await root.expect(409, check, { items: [{ ...item(local), version: 99 }] })
  assert.equal(mock.count, 0)
  assert.doesNotMatch(JSON.stringify(await root.ok('audit')), /fixture-only-token/)
})
