import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { fresh } from './lab.mjs'
import { fixture } from '../provider.js'

// Node 24 includes WebSocket with a headers option. Never put keys in URLs.
async function scene(t) {
  const mock = await fixture({
    capture: true,
    override: async ({ body }) => {
      if (body.input === 'slow') await delay(140)
    },
  })
  t.after(mock.close)
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url }),
    root = svc.root
  const key = await root.ok('keys', { name: 'socket', project: 'default' })
  const publish = async (name, scenario, dialect) => {
    const { id } = await root.ok('channels', {
      name,
      url: mock.url + '/' + scenario + '/v1',
      provider: 'openai',
      apiKey: 'private-fixture',
    })
    await root.ok('models/publish', {
      models: [
        {
          name,
          lanes: [{ channel: id, upstream: 'private-' + name, ...(dialect ? { dialect } : {}) }],
          policy: 'adaptive',
          rate: { mode: 'request', each: '0.01' },
          maxOutput: 512,
          tuning: { continuationHours: 1, explore: 0 },
        },
      ],
    })
  }
  await publish('native', 'split')
  const url = svc.url.replace(/^http/, 'ws') + '/v1/responses'
  async function connect(header = {}, path = '') {
    const ws = new WebSocket(url + path, { headers: { authorization: 'Bearer ' + key.token, ...header } })
    t.after(() => ws.close())
    const events = []
    ws.onmessage = (e) => events.push(JSON.parse(e.data))
    await once(ws, 'open', { signal: AbortSignal.timeout(5000) })
    const send = (obj) => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj))
    const create = (body = {}) => send({ type: 'response.create', model: 'native', input: 'hi', ...body })
    const read = async (
      test = (m) =>
        ['response.completed', 'response.incomplete', 'error', 'response.cancelled'].includes(m.type),
    ) => {
      for (let n = 0; n < 800; n++) {
        const i = events.findIndex(test)
        if (i !== -1) return events.splice(i, 1)[0]
        if (ws.readyState > 1) break
        await delay(10)
      }
      throw Error(
        'no terminal event ' +
          events
            .map((e) => e.type)
            .slice(-6)
            .join(' ') +
          ' ' +
          svc.stderr().slice(-120),
      )
    }
    return { ws, events, send, create, read }
  }
  const denied = async (headers = {}, suffix = '') => {
    const ws = new WebSocket(url + suffix, { headers: { authorization: 'Bearer ' + key.token, ...headers } })
    t.after(() => ws.close())
    const refused = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('handshake did not finish')), 5000)
      ws.onopen = () => {
        clearTimeout(timer)
        resolve(false)
      }
      ws.onerror = () => {
        clearTimeout(timer)
        resolve(true)
      }
    })
    assert.ok(refused)
  }
  return { svc, root, mock, key, publish, connect, denied }
}
test('Responses WS authenticates before accepting, preflights without usage, rechecks revoked keys per turn', async (t) => {
  const { denied, connect, root, mock, key } = await scene(t)
  await denied({ authorization: 'Bearer nk_invalid' })
  await denied({}, '?key=no')
  await denied({ Origin: 'https://unrelated.example' })
  await denied({ 'Idempotency-Key': 'not-a-turn' })
  const { create, read, send, events } = await connect()
  send('{')
  assert.equal((await read()).error.code, 'invalid_json')
  create({ stream_id: '' })
  assert.equal((await read()).error.code, 'invalid_stream_id')
  create({ stream_id: 'denied', model: 'none' })
  const no = await read()
  assert.equal(no.stream_id, 'denied')
  assert.equal(no.error.code, 'model_not_found')
  create({ generate: false, input: 'seed', store: false })
  const warm = await read()
  assert.equal(warm.type, 'response.completed')
  assert.deepEqual(warm.response.output, [])
  assert.equal(mock.count, 0)
  assert.equal((await root.ok('logs')).rows.length, 0)
  create({ previous_response_id: warm.response.id, input: 'one', stream_id: 'main.1' })
  const ok = await read()
  assert.equal(ok.type, 'response.completed', JSON.stringify(ok.error))
  assert.equal(ok.stream_id, 'main.1')
  assert.equal(ok.response.model, 'native')
  assert.match(ok.response.id, /^resp_ws_/)
  assert.ok(events.some((e) => e.type === 'response.created' && e.response.id === ok.response.id))
  assert.ok(events.every((e) => e.stream_id === 'main.1'))
  assert.equal(mock.calls.at(-1).body.input[0].content, 'seed')
  assert.equal(mock.calls.at(-1).body.stream_id, undefined)
  const line = await root.ok('logs/' + ok.niceapi_request_id)
  assert.equal(line.charged, 10000000)
  await root.ok('keys/bulk', { project: 'default', action: 'revoke', keys: [{ id: key.id, version: 1 }] })
  create()
  assert.equal((await read()).status, 401)
  assert.equal(mock.count, 1)
})
test('Responses WS interleaves lanes, serializes each, supports forks, stored handles and chat conversion', async (t) => {
  const { connect, publish, mock } = await scene(t)
  await publish('bridge', 'ok', 'chat')
  const { create, read, events } = await connect()
  create({ input: 'slow', stream_id: 'alpha' })
  create({ input: 'last', stream_id: 'alpha' })
  create({ input: 'fast', stream_id: 'beta', model: 'bridge' })
  const fast = await read()
  assert.equal(fast.stream_id, 'beta', JSON.stringify(fast.error))
  assert.equal(fast.response.model, 'bridge')
  const first = await read()
  assert.equal(first.stream_id, 'alpha')
  assert.equal((await read()).stream_id, 'alpha')
  assert.deepEqual(
    mock.calls.filter((x) => x.body.input).map((x) => x.body.input),
    ['slow', 'last'],
  )
  assert.ok(events.every((e) => !JSON.stringify(e).includes('private-')))
  create({ stream_id: 'fork', model: 'bridge', previous_response_id: fast.response.id })
  assert.equal((await read()).type, 'response.completed')
  const turns = mock.calls.at(-1).body.messages
  assert.deepEqual(
    turns.map((t) => t.role),
    ['user', 'assistant', 'user'],
  )
  assert.equal(turns[0].content, 'fast')
  create({ previous_response_id: first.response.id })
  assert.equal((await read()).error.code, 'previous_response_not_found')
  const other = await connect()
  other.create({ previous_response_id: fast.response.id, model: 'bridge' })
  assert.equal((await other.read()).error.code, 'previous_response_not_found')
  create({ store: true })
  const stored = await read()
  assert.equal(stored.stream_id, undefined)
  assert.match(stored.response.id, /^resp_nice_/)
  other.create({ previous_response_id: stored.response.id })
  assert.equal((await other.read()).type, 'response.completed')
  assert.equal(mock.calls.at(-1).body.previous_response_id, 'resp_fixture')
})
test('Responses WS cancellation is scoped and a later turn can reuse the stream', async (t) => {
  const { connect, publish, root } = await scene(t)
  await publish('cancel', 'cancel')
  const { send, create, read } = await connect()
  create({ model: 'cancel', stream_id: 'test' })
  const head = await read((e) => e.type === 'response.created')
  send({ type: 'response.cancel', stream_id: 'test', response_id: head.response.id })
  assert.equal((await read()).type, 'response.cancelled')
  create({ stream_id: 'test' })
  assert.equal((await read()).type, 'response.completed')
  for (let i = 0; i < 50; i++) {
    const rows = (await root.ok('logs')).rows
    if (rows.length === 2 && !rows.some((v) => v.status === 'pending')) {
      assert.ok(rows.find((x) => x.model === 'cancel').status !== 'ok')
      assert.equal(rows.find((x) => x.model === 'native').status, 'ok')
      return
    }
    await delay(20)
  }
  assert.fail('hold still active after disconnect')
})
