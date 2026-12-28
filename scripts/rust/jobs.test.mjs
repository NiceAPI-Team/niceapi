import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { fresh, launch } from './lab.mjs'
import { fixture } from '../provider.js'

const input = {
  duration: 5,
  resolution: '720p',
  generate_audio: false,
  content: [{ type: 'text', text: 'Warm light on a field of wheat' }],
}
const rate = { mode: 'variants', unit: 'second', values: { '720p:silent': '0.015' } }
test('video holds survive restart, bind to the original key and epoch, then settle once', async (t) => {
  const upstream = await fixture({ capture: true })
  t.after(upstream.close)
  const settings = { NICEAPI_ALLOW_ORIGINS: upstream.url }
  const first = await fresh(t, settings),
    a = first.root
  let instance = first
  const user = await a.ok('keys', { name: 'Studio', project: 'default' })
  const other = await a.ok('keys', { name: 'Separate', project: 'default' })
  const path = '/v1/video/tasks'
  const request = async (url, data, expected = 200, token = user.token, extras = {}) => {
    const resp = await instance.call(url, {
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...extras },
      method: data ? 'POST' : 'GET',
      body: data ? JSON.stringify(data) : undefined,
    })
    const body = await resp.json()
    assert.equal(
      resp.status,
      expected,
      url + ' ' + resp.status + ' ' + (body.error?.message || '') + ' ' + instance.stderr().slice(-140),
    )
    return body
  }
  const models = []
  let changing
  for (const scenario of ['ok', 'mismatch', 'rejected', 'no-id', 'rotate']) {
    const spec = {
      provider: 'openai',
      name: scenario,
      url: upstream.url + '/' + scenario + '/v3',
      apiKey: 'unique-test-' + scenario,
    }
    const c = await a.ok('channels', spec)
    if (scenario === 'rotate') changing = { spec, c }
    models.push({
      name: 'studio-' + scenario,
      kind: 'video',
      lanes: [{ channel: c.id, upstream: 'video-v2', cost: rate }],
      rate,
    })
  }
  await a.ok('models/publish', { models })
  const ok = { ...input, model: 'studio-ok' }
  const q = await request('/v1/estimate', { endpoint: 'video', request: ok })
  assert.equal(q.reserve, '0.075')
  for (const patch of [
    { duration: 2 },
    { generate_audio: true },
    { content: [{ type: 'text', text: 'Hello --duration 22' }] },
    { callback_url: upstream.url },
  ]) {
    await request(path, { ...ok, ...patch }, 400)
  }
  assert.equal(upstream.count, 0)
  await request(path, { ...ok, model: 'studio-no-id' }, 502)
  const jobs = []
  for (const [i, name] of ['ok', 'mismatch', 'rejected', 'rotate'].entries()) {
    const endpoint = [path, '/v1/contents/generations/tasks', '/api/v3/contents/generations/tasks', path][i]
    const job = await request(endpoint, { ...input, model: 'studio-' + name }, 200, user.token, {
      'idempotency-key': 'job-' + i,
    })
    assert.match(job.id, /^job_/)
    jobs.push(job.id)
    const item = await request(path + '/' + job.id)
    assert.equal(item.billing.held, '0.075')
    assert.equal(item.billing.charged, '0')
    await request(path + '/' + job.id, null, 404, other.token)
  }
  await request(path, ok, 409, user.token, { 'idempotency-key': 'job-0' })
  const list = await request(path + '?page_num=1&page_size=2')
  assert.equal(list.total, 4)
  assert.equal(list.items.length, 2)
  await a.ok('channels/' + changing.c.id, { ...changing.spec, version: 1, apiKey: 'changed-only-for-test' })
  await first.close()
  instance = await launch(t, first.dir, settings)
  let rows = []
  for (let i = 0; i < 45; i++) {
    rows = await Promise.all(jobs.map((id) => request(path + '/' + id)))
    if (rows.every((j) => !['queued', 'running'].includes(j.status))) break
    await wait(375)
  }
  const [good, changed, failed, rotated] = rows
  assert.equal(good.billing.charged, '0.075')
  assert.equal(good.billing.held, '0')
  assert.equal(good.status, 'succeeded')
  assert.equal(good.content.video_url, 'https://example.invalid/demo-video?signature=private-url')
  assert.equal(changed.notice, 'task_spec_changed')
  assert.equal(changed.billing.status, 'review')
  assert.equal(changed.billing.held, '0.075')
  assert.equal(failed.billing.charged, '0')
  assert.equal(failed.billing.held, '0')
  assert.equal(rotated.billing.status, 'review')
  assert.equal(rotated.notice, 'task_account_changed')
  const page = await request(path)
  assert(!JSON.stringify(page).includes('signature='))
  assert.equal((await request(path + '?filter.status=review')).total, 1)
  assert.equal(upstream.count, 11)
})
