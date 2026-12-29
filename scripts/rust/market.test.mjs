import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, launch, password, scratch } from './lab.mjs'

test('public, member and operator catalogues: private names stay private, comparisons have no side effects', async (t) => {
  const { client, root: a } = await fresh(t)
  const publicClient = client()
  const channel = await a.ok('channels', {
    name: 'Private source',
    provider: 'openai',
    url: 'https://example.org/v1',
    apiKey: 'not-a-real-secret',
  })
  const rate = { mode: 'tokens', input: '1', output: '3', read: '0.1', batch: { bps: 5000, cache: 'normal' } }
  const models = ['open', 'member', 'admin'].map((name) => ({
    name,
    lanes: [{ channel: channel.id, upstream: 'unpublished-' + name }],
    rate,
  }))
  await a.ok('models/publish', { models })
  const d = { models: ['open'], usage: { input: 400, read: 600, output: 100 }, requests: 1200, batch: true }
  await publicClient.expect(404, 'site/compare', d)
  await a.ok('homepage', { version: 0, published: true, models: ['open'], name: 'Market' })
  const card = {
    name: 'open',
    vendor: 'Studio',
    logo: 'mark',
    tags: ['文档', '图表'],
    description: '测试模型',
    featured: true,
    version: 0,
  }
  await a.ok('models/card', card)
  await a.expect(409, 'models/card', card)
  await a.expect(400, 'models/card', { ...card, version: 1, tags: ['123456789012345'] })
  const site = await publicClient.ok('site')
  assert.equal(site.models[0].card.description, card.description)
  assert.equal(site.models[0].card.featured, true)
  assert.doesNotMatch(JSON.stringify(site), /unpublished|Private source|channel|upstream/i)
  await publicClient.expect(401, 'market')
  await publicClient.expect(401, 'market/compare', d)
  await publicClient.expect(404, 'site/compare', { ...d, models: ['member'] })
  await publicClient.expect(400, 'site/compare', { ...d, models: ['a', 'b', 'c', 'd', 'e'] })
  await publicClient.expect(400, 'site/compare', { ...d, usage: { input: -1 } })
  const item = (await publicClient.ok('site/compare', d)).items[0]
  assert.equal(item.amount, 380000)
  assert.equal(item.totalNano, '456000000')
  assert.equal(item.amount, (await a.ok('quote', { ...d, model: 'open' })).amount)
  const team = await a.ok('projects', { name: 'Project', models: ['open', 'member'] })
  const invite = await a.ok('invitations', { project: team.id, role: 'viewer' })
  const member = client()
  await member.ok('join', { token: invite.token, name: 'observer', password: password() })
  await member.expect(403, 'models/card', { ...card, version: 1 })
  await member.expect(403, 'market?project=default')
  await member.expect(404, 'market/compare', { ...d, models: ['admin'] })
  await member.expect(403, 'market/compare', d, { 'x-csrf-token': 'bad' })
  const items = (await member.ok('market/compare', { ...d, models: ['member', 'open'] })).items
  assert.equal(items.length, 2)
  assert.equal(items[0].amount, item.amount)
  assert.equal((await member.ok('state')).hasRequests, false)
  assert.deepEqual((await member.ok('market')).items, [])
  assert.equal((await a.ok('state')).hasRequests, false)
})
test('performance summaries are scoped, carry sample counts and contain no raw traces', async (t) => {
  const svc = await launch(t, scratch(t), {}, ['--demo'])
  const a = svc.client()
  await a.ok('demo', { role: 'self' })
  const info = await a.ok('market?range=24h')
  assert.equal(info.days, 1)
  assert.ok(info.items.length > 0)
  for (const m of info.items) {
    assert.ok(m.success <= m.requests && m.streams <= m.success)
    assert.ok(m.first <= m.p95)
    assert.equal(m.trend.length, Math.min(24, m.streams))
  }
  assert.doesNotMatch(JSON.stringify(info), /upstream|key|channel|project/i)
  await a.expect(400, 'market?range=bad')
})
