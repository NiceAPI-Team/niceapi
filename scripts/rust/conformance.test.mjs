import { test } from 'node:test'
import { fixture } from '../provider.js'
import { publicContract } from '../public-contract.mjs'
import { mjResponse } from './mj-fixture.mjs'
import { fresh } from './lab.mjs'
import { chat } from '../../test/helper.js'
import { modelKinds } from '../../src/protocol.js'
import { upstream, alias, remote, providerKey, connect } from './realtime-fixture.mjs'

test('every published OpenAPI operation runs against the actual Rust binary', async (t) => {
  const fake = await fixture({
    delay: 30,
    override: (call, res) => {
      if (mjResponse(call, res)) return true
      if (!call.path.endsWith('/responses/compact')) return false
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'cmp_1',
          object: 'response.compaction',
          created_at: 1700000000,
          output: [{ type: 'compaction', encrypted_content: 'synthetic-only' }],
          usage: { input_tokens: 50, output_tokens: 8, total_tokens: 58 },
        }),
      )
      return true
    },
  })
  t.after(fake.close)
  const voice = await upstream(t)
  const { root, url } = await fresh(t, { NICEAPI_ALLOW_ORIGINS: [fake.url, voice.url].join(',') })
  const k1 = await root.ok('keys', { name: 'SDK', project: 'default' })
  await root.ok('projects/default', {
    version: 1,
    name: 'test',
    protection: { batches: true, documents: true },
  })
  const lanes = []
  for (const [name, provider] of [
    ['open', 'openai'],
    ['native', 'anthropic'],
    ['native2', 'gemini'],
  ]) {
    const channel = await root.ok('channels', {
      name,
      provider,
      url: fake.url + '/' + name + (provider === 'gemini' ? '/v1beta' : '/v1'),
      apiKey: 'fixture-test-only',
    })
    lanes.push({ channel: channel.id, priority: 3 - lanes.length, upstream: 'up-' + lanes.length })
  }
  const hidden = 'never-document-test'
  const price = { mode: 'request', each: '0.012345' }
  const models = modelKinds.map((kind) => ({
    name: kind === 'chat' ? 'nice' : kind,
    kind,
    rate: price,
    maxOutput: 1000,
    lanes: kind === 'chat' ? lanes : [lanes[0]],
    tuning: {
      allowCompact: ['chat', 'responses'].includes(kind),
      allowCount: true,
      continuationHours: 2,
      allowPreference: true,
    },
  }))
  const mic = await root.ok('channels', {
    name: 'voice',
    provider: 'openai',
    url: voice.url + '/v1',
    apiKey: providerKey,
  })
  const mj = await root.ok('channels', {
    name: 'MJ',
    provider: 'openai',
    url: fake.url + '/mj',
    apiKey: 'fixture-test-only',
    limits: { profile: 'mj' },
  })
  models.push(
    { kind: 'mj', name: 'midjourney', rate: price, lanes: [{ channel: mj.id, upstream: 'midjourney' }] },
    { kind: 'realtime', name: alias, rate: price, lanes: [{ channel: mic.id, upstream: remote }] },
    { name: hidden, rate: price, lanes: [lanes[0]] },
    { kind: 'embedding', name: 'native-vector', lanes: [lanes[2]], rate: price },
  )
  await root.ok('models/publish', { models })
  await publicContract(
    t,
    { url, k1, fake, realtime: () => connect(t, { url }, k1, alias), alias },
    chat,
    hidden,
    async (id) => {
      await root.ok('logs/' + id + '/refund', { amount: '0.000000001', expected: 12345000, note: 'contract' })
    },
  )
})
