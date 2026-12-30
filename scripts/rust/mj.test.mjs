import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from '../provider.js'
import { fresh } from './lab.mjs'

import { mjResponse } from './mj-fixture.mjs'

test('async MJ · one settlement, task ownership, no callback and same-channel follow-up', async (t) => {
  const mock = await fixture({ capture: true, override: mjResponse })
  t.after(mock.close)
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const a = svc.root
  const key = await a.ok('keys', { project: 'default', name: 'test' })
  const other = await a.ok('keys', { project: 'default', name: 'peer' })
  const c = await a.ok('channels', {
    name: 'MJ',
    provider: 'openai',
    apiKey: 'private-mj-secret',
    url: mock.url + '/mj',
    limits: { profile: 'mj' },
  })
  const rate = { mode: 'request', each: '0.01' }
  const lanes = [{ channel: c.id, upstream: 'midjourney' }]
  await a.ok('models/publish', { models: [{ name: 'midjourney', kind: 'mj', rate, lanes }] })
  const send = async (path, d, expected = 200, token = key.token) => {
    const r = await svc.call('/mj/' + path, {
      method: d ? 'POST' : 'GET',
      headers: { 'mj-api-secret': token, 'content-type': 'application/json' },
      body: d && JSON.stringify(d),
    })
    const v = await r.json()
    assert.equal(
      r.status,
      expected,
      path + ' ' + r.status + ' ' + (v.error?.code || '') + ' ' + (v.error?.message || ''),
    )
    assert.doesNotMatch(JSON.stringify(v), /provider_parent|private-mj-secret|ignored/)
    return v
  }
  await send('submit/imagine', { prompt: 'sample', notifyHook: 'https://disabled.example.org' }, 400)
  const id = (await send('submit/imagine', { prompt: 'sample' })).result
  assert.match(id, /^job_/)
  assert.equal(mock.calls[0].headers['mj-api-secret'], 'private-mj-secret')
  assert.deepEqual(mock.calls[0].body, { prompt: 'sample' })
  const get = 'task/' + id + '/fetch'
  await send(get, null, 404, other.token)
  const change = { action: 'VARIATION', index: 2, taskId: id }
  await send('submit/change', change, 409)
  let result
  for (let i = 0; i < 25; i++) {
    result = await send(get)
    if (result.status === 'SUCCESS') break
    await wait(300)
  }
  assert.equal(result.status, 'SUCCESS')
  assert.equal(result.billing.charged, '0.01')
  assert.equal(result.imageUrl, 'https://cdn.example.org/illustration.png')
  await send('submit/change', change, 404, other.token)
  await send('submit/change', { ...change, index: 5 }, 400)
  const child = await send('submit/change', change)
  assert.notEqual(child.result, id)
  assert.deepEqual(mock.calls.at(-1).body, { action: 'VARIATION', index: 2, taskId: 'provider_parent' })
})
