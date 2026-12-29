import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fresh, launch, binary, scratch } from './lab.mjs'
import { fixture } from '../provider.js'

const endpoint = '/v1/chat/completions'
const row = (custom_id, model = 'studio') => ({
  custom_id,
  method: 'POST',
  url: endpoint,
  body: {
    model,
    messages: [{ role: 'user', content: 'A-test-invoice-38472 contact@internal.example' }],
    max_tokens: 80,
  },
})
const form = (rows) => {
  const data = new FormData()
  data.append('purpose', 'batch')
  data.append('file', new Blob([rows.map((r) => JSON.stringify(r)).join('\n') + '\n']), 'messages.jsonl')
  return data
}
const until = async (f) => {
  for (let i = 0; i < 100; i++) {
    const v = await f()
    if (v) return v
    await wait(70)
  }
  assert.fail('batch timeout')
}
async function suite(t) {
  const upstream = await fixture({ capture: true })
  t.after(upstream.close)
  const env = { NICEAPI_ALLOW_ORIGINS: upstream.url }
  const first = await fresh(t, env),
    a = first.root
  let instance = first
  const user = await a.ok('keys', { name: 'Studio', project: 'default' })
  const other = await a.ok('keys', { name: 'Separate', project: 'default' })
  const request = async (path, data, expected = 200, token = user.token, extras = {}) => {
    const headers = { authorization: 'Bearer ' + token, ...extras }
    let method = 'GET',
      body
    if (data === 'delete') method = 'DELETE'
    else if (data) {
      method = 'POST'
      if (data instanceof FormData) body = data
      else {
        headers['content-type'] = 'application/json'
        body = JSON.stringify(data)
      }
    }
    const resp = await instance.call('/v1/' + path, { headers, method, body })
    const v = await resp.text()
    assert.equal(
      resp.status,
      expected,
      path + ' ' + resp.status + ' ' + v.slice(0, 176) + ' ' + instance.stderr().slice(-200),
    )
    return resp.headers.get('content-type')?.includes('jsonl')
      ? v
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((v) => JSON.parse(v))
      : JSON.parse(v)
  }
  assert.equal((await request('files', form([row('a')]), 403)).error.code, 'batch_disabled')
  const p = (await a.ok('projects')).find((p) => p.id === 'default')
  await a.ok('projects/default', {
    name: p.name,
    version: p.version,
    protection: { batches: true, contact: 'mask' },
  })
  const models = []
  for (const [name, scenario] of [
    ['studio', 'ok'],
    ['long', 'slow'],
  ]) {
    const c = await a.ok('channels', {
      name,
      provider: 'openai',
      url: upstream.url + '/' + scenario + '/v1',
      apiKey: 'local-test',
    })
    models.push({
      name,
      lanes: [{ channel: c.id, upstream: 'nova' }],
      maxOutput: 512,
      rate: { mode: 'tokens', input: '2', output: '6' },
    })
  }
  await a.ok('models/publish', { models })
  const submit = async (name = 'long') => {
    const f = await request('files', form([row('x', name), row('y', name)]))
    const b = await request('batches', { endpoint, input_file_id: f.id, completion_window: '24h' })
    await until(() => upstream.count > 0)
    return b
  }
  const done = async (id) =>
    until(async () => {
      const v = await request('batches/' + id)
      return !['in_progress', 'cancelling'].includes(v.status) && v
    })
  return {
    upstream,
    user,
    other,
    request,
    submit,
    done,
    a,
    first,
    env,
    relaunch: async (dir) => {
      instance = await launch(t, dir, env)
      return instance
    },
  }
}
test('batches validate all input, estimate and limit charges, isolate files and settle only once', async (t) => {
  const { upstream, user, other, request, done, first } = await suite(t)
  await request('files', form([row('a'), row('a')]), 400)
  await request('files', form([row('a'), row('b', 'long')]), 400)
  const streamed = row('b')
  streamed.body.stream = true
  await request('files', form([row('a'), streamed]), 400)
  assert.equal((await request('files')).data.length, 0)
  const f = await request('files', form([row('x'), row('y')]))
  assert.equal(f.niceapi.count, 2)
  assert.equal(f.niceapi.redactions, 2)
  const path = 'files/' + f.id
  await request(path, null, 404, other.token)
  const [x, y] = await request(path + '/content')
  assert.match(x.body.messages[0].content, /\[EMAIL\]/)
  assert.equal(y.custom_id, 'y')
  const payload = { endpoint, input_file_id: f.id, completion_window: '24h', metadata: { name: 'weekly' } }
  const q = await request('batches/preview', payload)
  assert.equal(q.route_ready, 2)
  assert.ok(Number(q.reserve_usd) > 0)
  await request('batches', { ...payload, max_total_usd: '0.000001' }, 402)
  await request('batches', { ...payload, price_version: q.price_version + 1 }, 409)
  assert.equal(upstream.count, 0)
  const create = (metadata = payload.metadata) =>
    request(
      'batches',
      { ...payload, metadata, max_total_usd: q.reserve_usd, price_version: q.price_version },
      metadata === payload.metadata ? 200 : 409,
      user.token,
      { 'idempotency-key': 'submit-1' },
    )
  const [one, again] = await Promise.all([create(), create()])
  assert.equal(one.id, again.id)
  await create({ name: 'changed' })
  await request('batches/' + one.id, null, 404, other.token)
  const final = await done(one.id)
  assert.equal(final.status, 'completed')
  assert.equal(final.request_counts.completed, 2)
  assert.equal(final.error_file_id, null)
  assert.equal(final.niceapi.admitted, 2)
  assert.equal(upstream.count, 2)
  assert.deepEqual(final.metadata, payload.metadata)
  const output = 'files/' + final.output_file_id
  const result = await request(output + '/content')
  assert.equal(result.length, 2)
  assert.equal(result[0].response.body.model, 'studio')
  assert.ok(Number(result[0].niceapi.charged_usd) > 0)
  assert.equal(result[1].custom_id, 'y')
  assert.equal((await request('files?limit=1')).has_more, true)
  assert.equal((await request('batches')).data[0].id, one.id)
  assert.equal((await request(output, 'delete')).deleted, true)
  await request(output, null, 404)
  assert.equal((await request(path, 'delete')).deleted, true)
  await first.close()
  assert.equal(readFileSync(join(first.dir, 'niceapi.sqlite')).includes('A-test-invoice-38472'), false)
})
test('cancellation excludes admitted rows from the safe retry file', async (t) => {
  const { request, submit, upstream, done } = await suite(t)
  const b = await submit()
  await request('files/' + b.input_file_id, 'delete', 409)
  await request('batches/' + b.id + '/remaining', null, 409)
  await request('batches/' + b.id + '/cancel', {})
  const result = await done(b.id)
  assert.equal(result.status, 'cancelled')
  assert.equal(result.niceapi.admitted, 1)
  assert.equal(upstream.count, 1)
  const unsent = await request('batches/' + b.id + '/remaining')
  assert.deepEqual(
    unsent.map((x) => x.custom_id),
    ['y'],
  )
})
test('restart moves a sent row to review, a clone never resumes pending sends', async (t) => {
  const { first, request, submit, done, relaunch, upstream } = await suite(t)
  const b = await submit()
  await first.close()
  const copy = join(scratch(t), 'copy')
  const clone = spawnSync(binary, ['--clone', first.dir, copy], { encoding: 'utf8', windowsHide: true })
  assert.equal(clone.status, 0, clone.stderr?.slice(-240))
  const saved = await relaunch(copy)
  const offline = await done(b.id)
  assert.equal(offline.status, 'cancelled')
  assert.equal(offline.niceapi.restored, true)
  await request('batches/' + b.id + '/remaining', null, 409)
  await saved.close()
  assert.equal(upstream.count, 1)
  await relaunch(first.dir)
  const result = await done(b.id)
  assert.equal(result.status, 'completed')
  assert.equal(result.request_counts.failed, 1)
  assert.equal(result.request_counts.completed, 1)
  assert.equal(upstream.count, 2)
  const [error] = await request('files/' + result.error_file_id + '/content')
  assert.equal(error.custom_id, 'x')
  assert.equal(error.niceapi.billing, 'review')
  assert.equal(error.response.body.error.code, 'restart_unknown')
  const [response] = await request('files/' + result.output_file_id + '/content')
  assert.equal(response.custom_id, 'y')
  assert.equal((await request('batches/' + b.id + '/remaining')).length, 0)
})

test('only internal batch admission applies the configured sale discount and price window', async (t) => {
  const { a, request, done, upstream } = await suite(t)
  const model = (await a.ok('models')).find((m) => m.name === 'studio')
  const base = { mode: 'tokens', input: '2', read: '0.1', output: '6' }
  const rate = {
    ...base,
    batch: { bps: 5000, cache: 'input' },
    schedule: { zone: 'UTC', days: [1, 2, 3, 4, 5, 6, 7], periods: ['00:00-24:00'], peak: base },
  }
  await a.ok('models/publish', { models: [{ ...model, rate }] })
  const file = await request('files', form([row('x')]))
  const payload = { endpoint, input_file_id: file.id, completion_window: '24h' }
  const q = await request('batches/preview', payload)
  assert.equal(q.batch_bps, 5000)
  assert.equal(q.price_window, 'peak')
  await request('batches', { ...payload, price_window: 'off_peak' }, 409)
  assert.equal(upstream.count, 0)
  const b = await request('batches', {
    ...payload,
    price_window: q.price_window,
    max_total_usd: q.reserve_usd,
  })
  const final = await done(b.id)
  assert.equal(final.status, 'completed')
  const [item] = await request('files/' + final.output_file_id + '/content')
  assert.equal(item.niceapi.charged_usd, '0.000273')
  const stored = await request('requests/' + item.response.request_id)
  assert.equal(stored.billing.batch_bps, 5000)
  assert.equal(stored.billing.price_window, 'peak')
  const normal = await request('estimate', { request: { ...row('x').body, metadata: { batch: true } } })
  assert.equal(normal.batch_bps, null)
})

test('batch admission freezes project terms for every row and refuses stale agreement versions', async (t) => {
  const { a, request, done, upstream } = await suite(t)
  async function apply(rule, version) {
    const body = { rule, version, project: 'default' }
    const { revision } = await a.ok('pricing/agreements/preview', body)
    await a.ok('pricing/agreements/publish', { ...body, revision, confirmed: true })
  }
  const f = await request('files', form(Array.from({ length: 6 }, (_, i) => row('item' + i))))
  const payload = { endpoint, input_file_id: f.id, completion_window: '24h' }
  const initial = await request('batches/preview', payload)
  assert.equal(initial.agreement_version, 0)
  await apply({ label: 'Early batch', bps: 7500, all: true, models: [] }, 0)
  const q = await request('batches/preview', payload)
  assert.equal(q.agreement_version, 1)
  assert.ok(Number(q.reserve_usd) < Number(initial.reserve_usd))
  await request('batches', { ...payload, agreement_version: initial.agreement_version }, 409)
  assert.equal(upstream.count, 0)
  const job = await request('batches', {
    ...payload,
    agreement_version: q.agreement_version,
    max_total_usd: q.reserve_usd,
  })
  await apply(null, 1)
  const final = await done(job.id)
  assert.equal(final.status, 'completed')
  const output = await request('files/' + final.output_file_id + '/content')
  assert.equal(output.length, 6)
  for (const item of output) {
    assert.equal(item.niceapi.charged_usd, '0.0004095')
    const stored = await request('requests/' + item.response.request_id)
    assert.equal(stored.billing.agreement.version, 1)
  }
  assert.equal((await request('estimate', { request: row('n').body })).agreement_version, 0)
})
