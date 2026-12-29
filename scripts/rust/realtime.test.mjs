import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh } from './lab.mjs'
import { alias, remote, providerKey, upstream, connect, handshake, waitFor } from './realtime-fixture.mjs'

const amount = 20_000_000
const price = { mode: 'request', each: '0.02' }
const gratis = { mode: 'free' }

async function setup(t) {
  const mock = await upstream(t)
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const api = svc.root
  const { id } = await api.ok('channels', {
    name: 'Realtime upstream',
    provider: 'openai',
    apiKey: providerKey,
    url: mock.url + '/v1',
  })
  const model = (name, kind = 'realtime', rate = price) => ({
    name,
    kind,
    rate,
    lanes: [{ channel: id, upstream: remote, dialect: 'native' }],
  })
  await api.ok('models/publish', {
    models: [
      model(alias),
      model('ordinary', 'chat', gratis),
      model('public-room', 'realtime', gratis),
      model('other-room'),
    ],
  })
  const createKey = (extra) =>
    api.ok('keys', {
      name: 'Realtime tests',
      project: 'default',
      models: [alias, 'ordinary', 'public-room'],
      ...extra,
    })
  const key = await createKey({})
  const session = async (name = alias) => {
    const client = await connect(t, svc, key, name)
    const created = await client.read('session.created')
    assert.equal(created.session.model, name)
    return client
  }
  const settled = (count) =>
    waitFor(async () => {
      const { rows } = await api.ok('logs')
      const sessions = rows.filter((row) => row.key === key.id)
      if (sessions.length >= count && sessions.every((row) => row.ended && row.status !== 'pending'))
        return sessions
    }, 'realtime hold was not settled after closing the session')
  return { svc, mock, api, session, settled, key, createKey, model }
}

test('Realtime WS relays native events, maps the model and bills one session across multiple turns', async (t) => {
  const { svc, mock, api, session, settled, key } = await setup(t)
  const client = await session()
  assert.equal(mock.calls.length, 1)
  const call = mock.calls[0]
  assert.equal(call.path, '/v1/realtime?model=' + remote)
  assert.ok(
    call.headers.authorization === 'Bearer ' + providerKey,
    'upstream did not receive its own credential',
  )
  assert.ok(!JSON.stringify(call.headers).includes(key.token))
  for (const header of ['x-client-note', 'cookie', 'openai-organization'])
    assert.equal(call.headers[header], undefined)
  const update = {
    type: 'session.update',
    session: {
      type: 'realtime',
      model: alias,
      instructions: 'Please be concise.',
      output_modalities: ['text'],
    },
  }
  client.send(update)
  const updated = await client.read('session.updated')
  assert.equal(updated.session.model, alias)
  for (let i = 1; i <= 2; i++) {
    const text = '第 ' + i + ' 轮'
    client.send({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
    })
    client.send({ type: 'response.create', response: { output_modalities: ['text'] } })
    assert.equal((await client.read('response.output_text.delta')).delta, '答复 ' + i)
    const done = await client.read('response.done')
    assert.equal(done.response.status, 'completed')
    assert.equal(done.response.usage.input_tokens, 4 + i)
    assert.equal(done.response.usage.output_tokens, 2 + i)
  }
  assert.equal(call.turns, 2)
  assert.deepEqual(
    call.events.map((e) => e.type),
    [
      'session.update',
      'conversation.item.create',
      'response.create',
      'conversation.item.create',
      'response.create',
    ],
  )
  assert.equal(call.events[0].session.instructions, update.session.instructions)
  assert.equal(call.events[0].session.model, undefined, 'the public alias must not be forwarded')
  assert.equal(call.events[3].item.content[0].text, '第 2 轮')
  assert.deepEqual(call.events[4].response.output_modalities, ['text'])
  assert.ok(!JSON.stringify(client.seen).includes(remote))
  assert.ok(!JSON.stringify(client.seen).includes(providerKey))
  assert.equal((await api.ok('logs')).rows.length, 1)
  client.ws.close(1000)
  await client.closed()
  const rows = await settled(1)
  assert.equal(rows.length, 1)
  const [row] = rows
  assert.equal(row.model, alias)
  assert.equal(row.stream, true)
  assert.equal(row.input, 11)
  assert.equal(row.output, 7)
  assert.equal(row.hold, 0)
  assert.equal(row.reserved, amount)
  assert.equal(row.charged, amount)
  const detail = await api.ok('logs/' + row.id)
  assert.equal(detail.receipt.amount, amount)
  // A successful WS handshake alone does not buy a session. A failed
  // creation releases the hold and never exposes the provider's error body.
  mock.rejectNext()
  const rejected = await connect(t, svc, key)
  const bad = await rejected.read('error')
  assert.equal(bad.error.code, 'realtime_rejected')
  await rejected.closed()
  assert.equal(rejected.seen.length, 1)
  assert.ok(!JSON.stringify(rejected.seen).includes(providerKey))
  const closed = await settled(2)
  assert.equal(closed.length, 2)
  const failed = closed.find((entry) => entry.id !== row.id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.hold, 0)
  assert.equal(failed.charged, 0)
  assert.equal(mock.calls.length, 2)
  const charge = (await api.ok('keys')).find((k) => k.id === key.id)
  assert.equal(charge.spent, amount)
  assert.equal(charge.held, 0)
  assert.deepEqual(mock.errors, [])
})

test('Realtime WS checks access and budgets before upgrade, blocks unsupported events and disconnects revoked keys', async (t) => {
  const { svc, mock, api, session, settled, key, createKey, model } = await setup(t)
  await api.expect(400, 'models/publish', {
    models: [model('invalid-meter', 'realtime', { mode: 'tokens', input: '1', output: '2' })],
  })
  const incompatible = model('invalid-dialect')
  incompatible.lanes[0].dialect = 'chat'
  await api.expect(400, 'models/publish', { models: [incompatible] })
  const query = '?model=' + alias
  const denied = async (queryString, credential = key, extra = {}) => {
    const code = await handshake(svc, credential, queryString, extra)
    assert.ok(code >= 400 && code < 500, 'expected a rejected handshake, received ' + code)
    return code
  }
  await denied(query, null)
  await denied(query, { token: 'nk_invalid' })
  await denied(query + '&key=placeholder')
  await denied(query, key, { 'sec-websocket-protocol': 'realtime' })
  await denied(query + '&model=ordinary')
  assert.equal(await denied('?model=ordinary'), 400)
  assert.equal(await denied('?model=other-room'), 404)
  const tiny = await createKey({ name: 'Too small', budget: '0.001' })
  assert.equal(await denied(query, tiny), 402)
  assert.equal(mock.calls.length, 0)
  assert.equal(
    (await api.ok('logs')).rows.reduce((n, r) => n + r.charged + r.hold, 0),
    0,
  )

  for (const invalid of [
    { type: 'session.update', session: { type: 'realtime', model: 'ordinary' } },
    {
      type: 'session.update',
      session: {
        type: 'realtime',
        tools: [{ type: 'function', name: 'fixture', parameters: { type: 'object' } }],
      },
    },
  ]) {
    const active = await session()
    active.send(invalid)
    const failure = await active.read('error')
    assert.ok(failure.error?.code)
    await active.closed()
    assert.equal(mock.calls.at(-1).events.length, 0, 'invalid event reached the upstream')
  }
  const free = await session('public-room')
  await api.ok('keys/' + key.id + '/revoke', { version: 1 })
  await free.closed()
  await denied(query)
  const rows = await settled(3)
  assert.equal(rows.length, 3)
  assert.equal(rows.filter((r) => r.model === alias && r.charged === amount).length, 2)
  assert.equal(rows.find((r) => r.model === 'public-room').charged, 0)
  assert.ok(rows.every((r) => r.hold === 0))
  assert.equal(mock.calls.length, 3)
  assert.deepEqual(mock.errors, [])
})
