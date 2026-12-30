// Destructive only inside randomly named scopes in a disposable CI database.
// Requires a sql-store binary. Never set NICEAPI_TEST_SQL to a production URL.
import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { fixture } from '../provider.js'
import { binary, env, fresh, launch, scratch } from './lab.mjs'

const url = process.env.NICEAPI_TEST_SQL
if (!url) throw Error('Provide a disposable PostgreSQL or MySQL database via NICEAPI_TEST_SQL')
const master = () => randomBytes(32).toString('base64url')
const config = () => ({
  NICEAPI_DATABASE_URL: url,
  NICEAPI_MASTER_KEY: master(),
  NICEAPI_DATABASE_SCOPE: 'ci_' + randomBytes(10).toString('hex'),
})
function command(dir, extra, args, succeeds = true) {
  const result = spawnSync(binary, args, {
    env: env(dir, extra),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 18000,
  })
  assert.equal(result.error, undefined)
  assert.equal(result.status === 0, succeeds, args[0] + ' ' + result.stderr.slice(-240))
  assert.ok(!result.stderr.includes(url) && !result.stderr.includes(extra.NICEAPI_MASTER_KEY))
  return result.stdout
}
test('shared admission and settlement using control + relay, isolated failover and snapshot', async (t) => {
  const mock = await fixture({ capture: true })
  t.after(mock.close)
  const cfg = { ...config(), NICEAPI_ALLOW_ORIGINS: mock.url }
  const control = await fresh(t, cfg)
  const a = control.root
  const dir = scratch(t)
  const relay = await launch(t, dir, { ...cfg, NICEAPI_NODE_ROLE: 'relay' })
  assert.equal((await relay.call('/healthz')).status, 200)
  assert.equal((await relay.call('/api/state')).status, 404)
  await assert.rejects(launch(t, scratch(t), cfg), /在线控制节点/)
  command(dir, { ...cfg, NICEAPI_MASTER_KEY: master() }, ['--check'], false)
  const channel = await a.ok('channels', {
    name: 'local fixture',
    provider: 'openai',
    url: mock.url + '/ok/v1',
    apiKey: 'fixture-only',
  })
  const model = 'sql-example'
  await a.ok('models/publish', {
    models: [
      {
        name: model,
        maxOutput: 512,
        rate: { mode: 'request', each: '0.01' },
        lanes: [{ channel: channel.id, upstream: 'fixture' }],
      },
    ],
  })
  for (const [name, limits, rejected] of [
    ['budget', { budget: '0.01' }, 402],
    ['rpm', { rpm: 1 }, 429],
    ['dedupe', {}, 409],
  ]) {
    const key = await a.ok('keys', { project: 'default', name, parallel: 16, ...limits })
    const before = mock.count
    const headers = { authorization: 'Bearer ' + key.token, 'content-type': 'application/json' }
    const send = async (server) => {
      const r = await server.call('/v1/chat/completions', {
        method: 'POST',
        headers: { ...headers, ...(name === 'dedupe' ? { 'idempotency-key': 'same-job' } : {}) },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hello' }], max_tokens: 80 }),
      })
      const body = await r.json()
      if (r.status !== 200 && r.status !== rejected)
        throw Error(name + ': ' + r.status + ' ' + body.error?.code + ' ' + server.stderr().slice(-150))
      return r.status
    }
    const status = await Promise.all(Array.from({ length: 8 }, (_, i) => send(i % 2 ? control : relay)))
    assert.equal(status.filter((n) => n === 200).length, 1, name)
    assert.equal(status.filter((n) => n === rejected).length, 7, name)
    assert.equal(mock.count - before, 1, name)
    for (const server of [control, relay]) {
      const usage = await (await server.call('/v1/usage', { headers })).json()
      assert.equal(usage.spent, '0.01')
    }
  }
  const snap = join(dir, 'online')
  assert.match(command(dir, cfg, ['--check']), /3 笔请求，0 笔在途/)
  command(dir, cfg, ['--backup', snap])
  command(dir, cfg, ['--verify', snap])
  await relay.close()
  await control.close()
  if (process.platform !== 'win32') {
    const next = await launch(t, scratch(t), { ...cfg, NICEAPI_NODE_ROLE: 'standby' })
    assert.equal((await next.call('/healthz')).status, 200)
    await next.close()
  }
})

test('offline migration preserves access, rejects writes to a populated namespace', async (t) => {
  const cfg = config()
  const src = await fresh(t, { NICEAPI_MASTER_KEY: cfg.NICEAPI_MASTER_KEY })
  await src.root.ok('keys', { name: 'from-sqlite', project: 'default' })
  await src.close()
  const dir = scratch(t)
  command(dir, cfg, ['--sql-import', src.dir])
  command(dir, cfg, ['--sql-import', src.dir], false)
  const dest = await launch(t, dir, cfg)
  const user = dest.client()
  await user.ok('login', { name: 'operator', password: src.pass })
  const keys = await user.ok('keys?project=default')
  assert.ok(keys.some((k) => k.name === 'from-sqlite'))
  command(dir, cfg, ['--check'])
})

test(
  'a waiting standby takes over after abrupt control loss and retains accounts',
  {
    skip: process.env.NICEAPI_TEST_FAILOVER !== '1',
  },
  async (t) => {
    const cfg = config()
    const first = await fresh(t, cfg)
    const second = launch(t, scratch(t), { ...cfg, NICEAPI_NODE_ROLE: 'standby' })
    process.kill(first.pid, 'SIGKILL')
    const control = await second
    const c = control.client()
    await c.ok('login', { name: 'operator', password: first.pass })
    assert.equal((await control.call('/healthz')).status, 200)
    command(first.dir, cfg, ['--check'])
  },
)
