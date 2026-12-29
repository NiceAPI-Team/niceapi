import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'
import { fixture } from '../provider.js'

// No provider calls. Quotes never dial the target, and every real path is
// exercised behind denial conditions. Rust fixtures cover positive delivery.
test('DeepSeek tools • official origin, fixed model scope, browser ACL, validation and spend ceiling', async (t) => {
  const mock = await fixture({ capture: true })
  t.after(mock.close)
  const svc = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const a = svc.root
  const upstream = {
    name: 'DS',
    provider: 'openai',
    url: 'https://api.deepseek.com/v1',
    apiKey: 'fixture-not-a-secret',
  }
  const channel = await a.ok('channels', upstream)
  const model = (name, kind) => ({
    name,
    kind,
    lanes: [{ channel: channel.id, upstream: name, cost: { mode: 'request', each: '0.00075' } }],
    rate: { mode: 'request', each: '0.001' },
  })
  const search = model('deepseek-search', 'toolsSearch')
  const fetch = model('deepseek-fetch', 'toolsFetch')
  const lane = (change) => ({ ...search, lanes: [{ ...search.lanes[0], ...change }] })
  const reject = async (item) => a.expect(400, 'models/publish', { models: [item] })
  await reject({ ...search, name: 'other' })
  await reject(lane({ upstream: fetch.name }))
  await reject({ ...search, rate: { mode: 'tokens', input: '1', output: '3' } })
  await reject({ ...search, rate: { ...search.rate, batch: { bps: 5000 } } })
  await reject(lane({ cost: { mode: 'tokens', input: '1', output: '3' } }))
  for (const [i, target] of [
    { url: mock.url + '/v1' },
    { url: 'https://api.deepseek.com.example.org/v1' },
    { url: 'https://api.deepseek.com/v1/extra' },
    { url: 'https://api.deepseek.com:8080' },
    { noKey: true, apiKey: undefined },
  ].entries()) {
    const unsuitable = await a.ok('channels', { ...upstream, name: 'Other ' + i, ...target })
    await reject(lane({ channel: unsuitable.id }))
  }
  await a.ok('models/publish', { models: [search, fetch] })
  // Once attached, the origin and credential requirement cannot be
  // mutated underneath a working model.
  await a.expect(400, 'channels/' + channel.id, { ...upstream, version: 1, url: mock.url + '/v1' })
  await a.expect(400, 'channels/' + channel.id, { ...upstream, version: 1, noKey: true, apiKey: undefined })
  const key = await a.ok('keys', { name: 'Tools', project: 'default' })
  const only = await a.ok('keys', { name: 'Search only', project: 'default', models: [search.name] })
  const tiny = await a.ok('keys', { name: 'Small allowance', project: 'default', budget: '0.0005' })
  async function post(path, request, status = 200, credential = key, extra = {}) {
    const res = await svc.call('/v1/' + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(credential ? { authorization: 'Bearer ' + credential.token } : {}),
        ...extra,
      },
      body: JSON.stringify(request),
    })
    const data = await res.json()
    assert.equal(res.status, status, [path, res.status, data.error?.code, data.error?.message].join(' '))
    return data
  }

  async function get(path, credential) {
    const response = await svc.call('/v1/' + path, {
      headers: { authorization: 'Bearer ' + credential.token },
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const models = await get('models', only)
  assert.deepEqual(
    models.data.map((m) => m.id),
    [search.name],
  )
  assert.equal(models.data[0].kind, search.kind)
  assert.ok(!JSON.stringify(models).includes(upstream.apiKey))
  const text = { query: 'Rust offline fixture query', count: 50, need_content: true }
  const picture = {
    type: 'image_to_image',
    image: { url: 'https://images.example.org/test.png', region: { x_min: 0.1 } },
  }
  const page = { url: 'https://docs.example.org/guide?lang=zh' }
  const quote = (endpoint, request) => ({ endpoint, request })
  const sq = quote(search.kind, text),
    fq = quote(fetch.kind, page)
  for (const [m, request] of [
    [search, text],
    [search, { ...text, type: 'text_to_image' }],
    [search, picture],
    [fetch, page],
  ]) {
    const result = await post('estimate', quote(m.kind, request))
    assert.equal(result.model, m.name)
    assert.equal(result.reserve, '0.001')
    assert.equal(result.route_available, true)
    assert.equal(result.budget_ok, true)
    assert.equal(result.input_estimate, 0)
    assert.equal(result.max_output, 0)
    if (request === picture) assert.ok(result.required.includes('vision'))
  }
  assert.equal((await post('estimate', sq, 200, only)).model, search.name)
  assert.equal((await post('estimate', fq, 404, only)).error.code, 'model_not_found')
  for (const model of [fetch.name, 'generic-chat', 0, false, null]) {
    await post('estimate', { ...sq, model }, 400)
  }
  await post('estimate', { ...sq, model: search.name, request: { ...text, model: fetch.name } }, 400)
  await post(
    'estimate',
    quote('chat', { model: search.name, messages: [{ role: 'user', content: 'hi' }] }),
    400,
  )
  for (const change of [
    { stream: true },
    { query: ' ' },
    { model: null },
    { count: 0 },
    { count: 51 },
    { localization: '192.0.2.1' },
    { authorization: 'none' },
    { headers: {} },
    { url: 'https://example.org' },
    { image: picture.image },
    { ...picture, image: { base64: 'data:image/png;base64,AQID' } },
    { ...picture, image: { url: picture.image.url, region: { y_max: 0.2, y_min: 0.5 } } },
  ]) {
    await post('estimate', quote(search.kind, { ...text, ...change }), 400)
  }
  for (const url of [
    'http://example.org/',
    'https://app.internal/',
    'https://127.0.0.1',
    'https://[::1]/',
    'https://user:private@site.example.org/',
    'https://site.example.org:8080/',
    'https://example.org/?access_token=private',
    'https://example.org/#private',
  ]) {
    for (const q of [quote(fetch.kind, { url }), quote(search.kind, { ...picture, image: { url } })]) {
      const { error } = await post('estimate', q, 400)
      assert.equal(error.code, 'public_page_required')
      assert.ok(!error.message.includes('private'))
    }
  }
  await post('estimate', quote(fetch.kind, { ...page, method: 'GET' }), 400)
  await post('estimate', quote(fetch.kind, { urls: [page.url] }), 400)

  const play = { ...sq, project: 'default', key: key.id, model: search.name }
  assert.equal((await a.ok('play/estimate', play)).reserve, '0.001')
  await a.expect(403, 'play/estimate', play, { 'x-csrf-token': 'bad' })
  await a.expect(400, 'play/estimate', { ...play, model: fetch.name })
  const project = await a.ok('projects', {
    name: 'Protected',
    models: [search.name],
    protection: { contact: 'mask' },
  })
  const member = svc.client()
  await member.ok('join', {
    token: (await a.ok('invitations', { role: 'member', project: project.id })).token,
    name: 'searcher',
    password: password(),
  })
  await member.expect(403, 'play/estimate', play)
  await member.expect(403, 'play/estimate', { ...play, project: project.id })
  const privateKey = await a.ok('keys', { name: 'Protected search', project: project.id })
  const contact = await post('estimate', quote(search.kind, { query: 'hello@example.org' }), 200, privateKey)
  assert.equal(contact.redactions.email, 1)
  await post('estimate', quote(search.kind, picture), 403, privateKey)

  // Never attempt provider delivery in this harness.
  assert.equal((await post('tools/search', picture, 403, privateKey)).error.code, 'uninspectable_input')
  assert.equal((await post('tools/fetch', page, 404, only)).error.code, 'model_not_found')
  await post('tools/search', { ...text, model: fetch.name }, 400, tiny)
  await post('tools/fetch', { ...page, model: 'other' }, 400, tiny)
  await post('tools/search', { ...text, model: 'other' }, 400, tiny)
  await a.expect(400, 'play', { ...play, model: 'other' })
  await a.expect(400, 'play', { ...play, request: { ...text, model: 'other' } })
  for (const [path, q] of [
    ['tools/search', sq],
    ['tools/fetch', fq],
  ]) {
    await post(path, q.request, 401, null)
    assert.equal((await post('estimate', q, 200, tiny)).budget_ok, false)
    assert.equal((await post(path, q.request, 402, tiny)).error.code, 'budget_exceeded')
    assert.equal(
      (await post(path, q.request, 402, key, { 'x-niceapi-max-usd': '0.0001' })).error.code,
      'request_limit_exceeded',
    )
  }
  const unsupported = await post('alpha/search', { query: 'query' }, 501)
  assert.equal(unsupported.error.code, 'codex_search_unsupported')
  assert.match(unsupported.error.message, /\/v1\/tools\/search/)
  for (const credential of [key, privateKey, tiny, only]) {
    const limits = await get('usage', credential)
    assert.equal(limits.held, '0')
    assert.equal(limits.spent, '0')
  }
  const audit = JSON.stringify(await a.ok('audit'))
  for (const secret of [key.token, upstream.apiKey, text.query, page.url]) assert.ok(!audit.includes(secret))
  assert.equal(mock.count, 0)
})
