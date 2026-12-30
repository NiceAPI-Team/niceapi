import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { generateKeyPairSync } from 'node:crypto'
import { fresh } from './lab.mjs'

const flat = { mode: 'request', each: '0.001' },
  cost = { mode: 'request', each: '0.0005' }
const tokens = { mode: 'tokens', input: '0.5', output: '2' }
const appKey = 'private-local-fixture'
const vertexUrl =
  'https://aiplatform.googleapis.com/v1/projects/local-project/locations/global/publishers/google'
const bedrockUrl = 'https://bedrock-runtime.us-east-1.amazonaws.com'
const channel = (name, profile, url, options = {}) => ({
  name,
  url,
  provider: profile.startsWith('vertex') ? 'gemini' : 'openai',
  limits: { profile },
  apiKey: appKey,
  ...options,
})
const model = (name, channel, upstream, rate = flat) => ({
  name,
  rate,
  kind: 'chat',
  lanes: [{ channel: channel.id, upstream, cost }],
})
const question = (content) => [{ role: 'user', content }]
const chat = (model, query, extra = {}) => ({ model, messages: question(query), ...extra })

async function fixture(t) {
  const calls = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    calls.push({ headers: req.headers, path: req.url, body })
    if (body.query === 'forbidden') {
      res.writeHead(403)
      res.end('leak: ' + appKey)
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    const send = (event) => res.write('data: ' + JSON.stringify(event) + '\r\n\r\n')
    send({ event: 'workflow_started', private: appKey })
    if (body.query === 'bad') {
      send({ event: 'error', message: appKey })
      res.end()
      return
    }
    send({ event: 'agent_thought', answer: 'hidden' })
    send({ event: 'message', answer: '你', conversation_id: 'private-chat' })
    send({ event: 'agent_message', answer: '好！' })
    send({
      event: 'message_end',
      metadata: {
        usage: { prompt_tokens: 17, completion_tokens: 3, total_tokens: 20 },
        retriever_resources: [{ secret: appKey }],
      },
    })
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(
    () =>
      new Promise((done) => {
        server.close(done)
        server.closeAllConnections()
      }),
  )
  const origin = 'http://127.0.0.1:' + server.address().port
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: origin })
  const a = svc.root
  const key = await a.ok('keys', { project: 'default', name: 'fixture' })
  const post = async (path, body, status = 200) => {
    const res = await svc.call('/v1/' + path, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key.token,
        'x-private': 'not-forwarded',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    const raw = await res.text()
    assert.ok(![appKey, key.token, 'private-chat', 'hidden'].some((s) => raw.includes(s)))
    const value = res.headers.get('content-type')?.startsWith('text/event-stream') ? raw : JSON.parse(raw)
    assert.equal(res.status, status, [path, res.status, value?.error?.code, value?.error?.message].join(' '))
    return { id: res.headers.get('x-request-id'), value }
  }
  const estimate = async (request, status = 200, endpoint = 'chat') =>
    (await post('estimate', { request, endpoint }, status)).value
  const usage = async () =>
    (await svc.call('/v1/usage', { headers: { authorization: 'Bearer ' + key.token } })).json()
  return { svc, a, calls, origin, post, key, estimate, usage }
}

test('Dify • trusted local app, isolated invocations, streaming, blocking, probes and settlement', async (t) => {
  const { a, calls, origin, post, key, estimate, usage } = await fixture(t)
  const app = await a.ok('channels', channel('My app', 'dify', origin + '/v1'))
  const published = model('support', app, 'app')
  for (const invalid of [
    model('bad-id', app, 'other'),
    model('bad-price', app, 'app', tokens),
    { ...published, lanes: [{ ...published.lanes[0], cost: tokens }] },
    { ...published, lanes: [{ ...published.lanes[0], dialect: 'responses' }] },
    { ...published, kind: 'speech' },
  ]) {
    await a.expect(400, 'models/publish', { models: [invalid] })
  }
  await a.ok('models/publish', { models: [published] })
  const body = chat('support', 'help', { user: 'ignore-user' })
  const quote = await estimate(body)
  assert.ok(quote.route_available)
  assert.equal(quote.reserve, '0.001')
  for (const invalid of [
    { ...body, messages: [...body.messages, ...body.messages] },
    { ...body, temperature: 0.3 },
    { ...body, conversation_id: 'other' },
    { ...body, inputs: { token: 'dummy' } },
    { ...body, messages: question([{ type: 'image_url', image_url: { url: 'https://example.org' } }]) },
  ]) {
    const q = await estimate(invalid)
    assert.equal(q.route_available, false)
    await post('chat/completions', invalid, 400)
  }
  const result = await a.ok('inventory/check', { channels: [app.id], versions: { [app.id]: app.version } })
  assert.ok(result.results[0].error)
  assert.equal(calls.length, 0)
  const one = await post('chat/completions', body)
  assert.equal(one.value.model, 'support')
  assert.equal(one.value.choices[0].message.content, '你好！')
  assert.equal(one.value.usage.prompt_tokens, 17)
  assert.equal(one.value.usage.completion_tokens, 3)
  const log = await a.ok('logs/' + one.id)
  assert.equal(log.charged, 1000000)
  assert.equal(log.cost, 500000)
  assert.equal(log.input, 17)
  assert.equal(log.output, 3)
  assert.ok(!JSON.stringify(log).includes(appKey))
  const streamed = await post('chat/completions', {
    ...body,
    stream: true,
    stream_options: { include_usage: true },
  })
  const frames = streamed.value
    .split('\n\n')
    .filter((x) => x.startsWith('data: {'))
    .map((x) => JSON.parse(x.slice(6)))
  assert.equal(frames.map((r) => r.choices[0]?.delta?.content || '').join(''), '你好！')
  assert.equal(frames.at(-1).usage.total_tokens, 20)
  assert.match(streamed.value, /data: \[DONE\]/)
  assert.ok(!streamed.value.includes('agent_message'))
  const response = await post('responses', { model: 'support', input: 'help' })
  assert.equal(response.value.output[0].content[0].text, '你好！')
  assert.equal(new Set(calls.map((c) => c.body.user)).size, 3)
  for (const c of calls) {
    assert.equal(c.path, '/v1/chat-messages')
    assert.equal(c.headers.authorization, 'Bearer ' + appKey)
    assert.ok(!c.headers['x-private'])
    assert.equal(c.body.query, 'help')
    assert.equal(c.body.response_mode, 'streaming')
    assert.deepEqual(c.body.inputs, {})
    assert.ok(!c.body.conversation_id && !c.body.model)
    assert.ok(!JSON.stringify(c.body).includes(key.token))
    assert.notEqual(c.body.user, 'ignore-user')
  }
  assert.equal((await usage()).spent, '0.003')
  const probe = {
    model: 'support',
    channel: app.id,
    stream: true,
    minutes: 0,
    when: 'always',
    dailyRuns: 2,
    dailyBudget: '1',
  }
  const preview = await a.ok('monitor/preview', probe)
  const live = await a.ok('monitor/configure', { ...probe, revision: preview.revision, confirmed: true })
  const measurement = await a.ok('monitor/run', { ...live, confirmed: true })
  assert.equal(measurement.status, 'ok')
  assert.equal(measurement.cost, 500000)
  await post('chat/completions', chat('support', 'bad'), 502)
  await post('chat/completions', chat('support', 'forbidden'), 502)
  assert.equal((await usage()).held, '0')
  assert.equal((await usage()).spent, '0.003')
  assert.equal(calls.length, 6)
})

test('Vertex, Bedrock and Coze • fixed hosts, local previews, service-account validation, browser isolation', async (t) => {
  const { a, svc, origin, estimate, key, calls } = await fixture(t)
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })
  const file = {
    type: 'service_account',
    client_email: 'fixture@local-project.iam.gserviceaccount.com',
    private_key: privateKey,
    token_uri: 'https://oauth2.googleapis.com/token',
    private_key_id: 'abcdef0123456789',
  }
  const sa = channel('Google SA', 'vertex-sa', vertexUrl, { apiKey: JSON.stringify(file, null, 2) })
  for (const patch of [
    { token_uri: origin },
    { private_key: 'not a key' },
    { universe_domain: 'example.org' },
    { client_email: 'user@example.org' },
    { type: 'authorized_user' },
  ]) {
    const err = await a.expect(400, 'channels', { ...sa, apiKey: JSON.stringify({ ...file, ...patch }) })
    assert.doesNotMatch(JSON.stringify(err), /BEGIN PRIVATE|client_email":|fixture@|abcdef0123456789/)
  }
  for (const [profile, url] of [
    ['vertex', vertexUrl.replace('global', 'us-central1')],
    ['vertex', vertexUrl.replace('googleapis.com', 'googleapis.com.evil.test')],
    ['vertex', vertexUrl + '/models'],
    ['vertex-sa', origin + '/v1'],
    ['bedrock', bedrockUrl + '/model/x'],
    ['bedrock', bedrockUrl + ':8443'],
    ['bedrock', origin],
    ['coze', origin + '/v3'],
    ['coze', 'https://api.coze.com.attacker.test/v3'],
    ['dify', 'https://untrusted.invalid/v1'],
  ])
    await a.expect(400, 'channels', channel('bad', profile, url))
  const v1 = await a.ok('channels', sa)
  const v2 = await a.ok(
    'channels',
    channel(
      'Google OAuth',
      'vertex',
      vertexUrl.replace('global', 'us-central1').replace('https://', 'https://us-central1-'),
    ),
  )
  const c = await a.ok('channels', channel('Bot', 'coze', 'https://api.coze.cn/v3'))
  const b = await a.ok('channels', channel('Cloud', 'bedrock', bedrockUrl))
  for (const [ch, bad] of [
    [c, 'not-a-number'],
    [b, 'model/other'],
    [v1, 'projects/other'],
  ]) {
    await a.expect(400, 'models/publish', { models: [model('bad', ch, bad)] })
  }
  const models = [
    { ...model('vertex-test', v1, 'gemini-2.5-flash', tokens), tuning: { allowCount: true } },
    model('oauth-test', v2, 'gemini-2.5-flash', tokens),
    model('bot-test', c, '1234567890123456'),
    model('cloud-test', b, 'amazon.nova-lite-v1:0', tokens),
  ]
  await a.ok('models/publish', { models })
  for (const m of models) {
    const valid = await estimate(chat(m.name, 'Hello', { stream: true, max_tokens: 100 }))
    assert.equal(valid.route_available, true, m.name)
    for (const stream of [true, false]) {
      const dry = await a.ok('monitor/preview', {
        model: m.name,
        channel: m.lanes[0].channel,
        stream,
        minutes: 0,
        dailyBudget: '1',
      })
      assert.ok(dry.revision && dry.planned > 0)
    }
  }
  const raw = { model: 'vertex-test', contents: [{ role: 'user', parts: [{ text: 'hello' }] }] }
  for (const endpoint of ['generate', 'countGenerate']) {
    assert.equal((await estimate(raw, 200, endpoint)).route_available, true)
    for (const patch of [
      { cachedContent: 'projects/private' },
      { tools: [{ googleSearch: {} }] },
      { contents: [{ role: 'user', parts: [{ fileData: { fileUri: 'gs://bucket/hidden' } }] }] },
    ])
      assert.equal((await estimate({ ...raw, ...patch }, 200, endpoint)).route_available, false)
  }
  assert.equal(
    (
      await estimate(
        chat('cloud-test', 'call', { tools: [{ type: 'function', function: { name: 'lookup' } }] }),
      )
    ).route_available,
    true,
  )
  assert.equal((await estimate(chat('bot-test', 'hi', { bot_id: '9999999' }))).route_available, false)
  assert.equal(
    (await estimate(chat('cloud-test', 'hi', { additionalModelRequestFields: {} }))).route_available,
    false,
  )
  const res = await svc.call('/v1/models', { headers: { authorization: 'Bearer ' + key.token } })
  assert.equal(res.status, 200)
  const catalog = await res.json()
  assert.doesNotMatch(
    JSON.stringify(catalog),
    /aiplatform|1234567890123456|amazon\.nova|local-project|vertex-sa|googleapis|iam\.gserviceaccount\.com/,
  )
  const view = JSON.stringify([catalog, await a.ok('state'), await a.ok('audit')])
  assert.doesNotMatch(view, /BEGIN PRIVATE KEY|fixture@local-project|abcdef0123456789|private-local-fixture/)
  assert.ok(!view.includes(privateKey.split('\n')[2]))
  assert.equal(calls.length, 0)
})
