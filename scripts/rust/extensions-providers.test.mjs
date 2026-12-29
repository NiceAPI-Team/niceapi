import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh } from './lab.mjs'
import { fixture } from '../provider.js'

const rate = { mode: 'tokens', input: '1', output: '3' }
const release = (channel, upstream, alias = 'desk-chat') => ({
  models: [{ name: alias, maxOutput: 2048, rate, lanes: [{ channel, upstream, cost: rate }] }],
})
const catalog = 'inventory?channel='

test('Ollama uses approved local origins for native tags, chat, streams and active probes without credentials', async (t) => {
  const mock = await fixture({
    capture: true,
    override: (c, res) => {
      if (c.path !== '/api/tags') return false
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ models: [{ name: 'test:3b' }, { model: 'other:tiny' }] }))
      return true
    },
  })
  t.after(mock.close)
  const app = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const admin = app.root
  const profile = 'ollama'
  const input = {
    name: 'Local lab',
    provider: 'openai',
    noKey: true,
    url: mock.url + '/v1',
    limits: { profile },
  }
  for (const bad of [
    { ...input, url: 'https://ollama.com/v1' },
    { ...input, url: mock.url + '/api' },
    { ...input, provider: 'gemini' },
    { ...input, noKey: false, apiKey: 'no-secret-allowed-here' },
    { ...input, apiKey: 'no-secret-allowed-here' },
  ])
    await admin.expect(400, 'channels', bad)
  const channel = await admin.ok('channels', input)
  const row = (await admin.ok('channels'))[0]
  assert.equal(row.limits.profile, profile)
  assert.equal(row.configured, true)
  const plan = await admin.ok('extensions/channels/preview', {
    action: 'limits',
    items: [channel],
    limits: { rpm: 45 },
  })
  await admin.ok('extensions/channels/apply', {
    action: 'limits',
    items: [channel],
    limits: { rpm: 45 },
    review: plan.review,
  })
  const updated = (await admin.ok('channels'))[0]
  assert.equal(updated.limits.profile, profile)
  assert.equal(updated.limits.rpm, 45)
  const ref = { id: channel.id, version: updated.version }
  await admin.expect(400, 'pools/preview', { source: ref.id, version: ref.version, amount: 1, mode: 'split' })
  const models = await admin.ok('channels/' + ref.id + '/discover', { version: ref.version })
  assert.deepEqual(models.models, ['other:tiny', 'test:3b'])
  assert.equal(mock.calls[0].path, '/api/tags')
  await admin.ok('models/publish', release(ref.id, 'test:3b'))
  assert.deepEqual((await admin.ok(catalog + ref.id)).missing, [])
  const key = await admin.ok('keys', { project: 'default', name: 'test' })
  const ask = async (stream) => {
    const body = {
      model: 'desk-chat',
      messages: [{ role: 'user', content: 'Hello' }],
      stream,
      max_tokens: 120,
    }
    const res = await app.call('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key.token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const text = await res.text()
    assert.equal(res.status, 200, text.slice(0, 80))
    assert.doesNotMatch(text, /test:3b/)
    if (stream) assert.match(text, /\[DONE\]/)
    else assert.equal(JSON.parse(text).model, 'desk-chat')
  }
  await ask(false)
  await ask(true)
  const model = 'desk-chat'
  const probe = {
    model,
    channel: ref.id,
    stream: true,
    minutes: 0,
    when: 'always',
    dailyRuns: 2,
    dailyBudget: '1',
  }
  const dry = await admin.ok('monitor/preview', probe)
  const live = await admin.ok('monitor/configure', { ...probe, revision: dry.revision, confirmed: true })
  await admin.ok('monitor/run', { ...live, confirmed: true })
  assert.equal(mock.calls.length, 4)
  assert.ok(mock.calls.slice(1).every((c) => c.body.model === 'test:3b' && c.path === '/v1/chat/completions'))
  assert.ok(mock.calls.slice(2).every((c) => c.body.stream && c.body.stream_options.include_usage))
  for (const c of mock.calls)
    for (const k of ['api-key', 'x-api-key', 'authorization', 'x-goog-api-key', 'x-goog-user-project'])
      assert.equal(c.headers[k], undefined)
})

test('cloud presets validate official service, path and credential mode without contacting the cloud', async (t) => {
  const app = await fresh(t),
    admin = app.root
  const resource = 'https://qa-lab.openai.azure.com/openai/v1'
  const azure = {
    name: 'Azure',
    provider: 'openai',
    url: resource,
    limits: { profile: 'azure' },
    apiKey: 'fixture-only-token',
  }
  for (const bad of [
    { ...azure, url: 'https://qa-lab.openai.azure.com.example.org/openai/v1' },
    { ...azure, url: 'https://qa-lab.openai.azure.com:8042/openai/v1' },
    { ...azure, url: 'https://openai.azure.com/openai/v1' },
    { ...azure, url: resource + '?api-version=preview' },
    { ...azure, url: resource + '/chat/completions' },
    { ...azure, provider: 'anthropic' },
    { ...azure, limits: { profile: 'unknown' } },
    { ...azure, limits: { profile: 'openrouter' } },
    { ...azure, limits: { profile: 'azure-entra' }, noKey: true },
    { ...azure, limits: { profile: 'azure', quotaProject: 'private-project' } },
  ])
    await admin.expect(400, 'channels', bad)
  const c = await admin.ok('channels', azure)
  await admin.expect(400, 'models/publish', release(c.id, 'organization/model'))
  await admin.ok('models/publish', release(c.id, 'my-deployment'))
  const entra = { ...azure, version: c.version, limits: { profile: 'azure-entra' } }
  await admin.expect(400, 'channels/' + c.id, { ...entra, apiKey: '' })
  await admin.ok('channels/' + c.id, entra)
  const oauth = {
    ...azure,
    name: 'OAuth',
    provider: 'gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta',
    limits: { profile: 'gemini-oauth', quotaProject: 'niceapi-test' },
  }
  for (const project of ['', 'bad!', 'invalid value', 'ABCDEF', 'project\nexample'])
    await admin.expect(400, 'channels', { ...oauth, limits: { ...oauth.limits, quotaProject: project } })
  const g = await admin.ok('channels', oauth)
  await admin.ok('models/publish', release(g.id, 'gemini-test', 'text-test'))
  const or = await admin.ok('channels', {
    ...azure,
    name: 'Router',
    url: 'https://openrouter.ai/api/v1',
    limits: { profile: 'openrouter' },
  })
  await admin.ok('models/publish', release(or.id, 'provider/model', 'route-test'))
  for (const [model, channel] of [
    ['desk-chat', c],
    ['text-test', g],
    ['route-test', or],
  ]) {
    const preview = await admin.ok('monitor/preview', {
      model,
      channel: channel.id,
      stream: true,
      minutes: 0,
      dailyBudget: '1',
    })
    assert.ok(preview.revision && preview.planned > 0)
    assert.doesNotMatch(JSON.stringify(preview), /fixture-only-token|niceapi-test/)
  }
  const apiKey = await admin.ok('keys', { name: 'public', project: 'default' })
  const response = await app.call('/v1/models', { headers: { authorization: 'Bearer ' + apiKey.token } })
  const catalog = await response.json()
  assert.equal(response.status, 200)
  assert.equal(catalog.data.length, 3)
  assert.doesNotMatch(JSON.stringify([catalog, await admin.ok('audit')]), /fixture-only-token|niceapi-test/)
  assert.doesNotMatch(JSON.stringify(catalog), /openai.azure|my-deployment|azure-entra|provider\/model/)
})
