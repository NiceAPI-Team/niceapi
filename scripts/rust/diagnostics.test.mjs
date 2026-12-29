import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'
import { fixture } from '../provider.js'

test('configuration audit checks effective project and key routes without triggering providers or sharing identifiers', async (t) => {
  const upstream = await fixture({
    capture: true,
    override: (req, res) => {
      if (req.path !== '/v1/models') return false
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'other-model' }] }))
      return true
    },
  })
  t.after(upstream.close)
  const app = await fresh(t, {
    NICEAPI_ALLOW_ORIGINS: upstream.url,
    NICEAPI_METRICS_TOKEN: 'do-not-export-metrics-token',
  })
  const a = app.root
  const report = () => a.ok('diagnostics')
  const first = await report()
  assert.equal(first.snapshot.format, 'niceapi-support-1')
  assert.equal(first.snapshot.issues.noModels, 1)
  assert.equal(first.snapshot.issues.noChannels, 1)
  assert.equal(first.snapshot.instance.metrics, true)
  assert.equal(first.snapshot.database.foreignKeys, true)
  assert.equal(first.snapshot.database.journal, 'wal')
  const [east, west] = await Promise.all(
    ['east', 'west'].map((name) =>
      a.ok('channels', {
        name: 'internal-' + name,
        url: upstream.url + '/v1',
        provider: 'openai',
        apiKey: 'mock-secret-token',
      }),
    ),
  )
  const model = (name, ch) => ({
    name,
    kind: 'chat',
    rate: { mode: 'tokens', input: '0.23', output: '0.71' },
    lanes: [{ channel: ch.id, upstream: 'internal-backend', weight: 100 }],
  })
  await a.ok('models/publish', { models: [model('internal-basic', west), model('internal-priority', east)] })
  const p = await a.ok('projects', {
    name: 'internal-studio',
    models: ['internal-basic'],
    protection: { channels: [east.id] },
  })
  const k = await a.ok('keys', {
    name: 'internal-automation',
    project: 'default',
    models: ['internal-priority'],
  })
  const member = app.client()
  await member.ok('join', {
    token: (await a.ok('invitations', { role: 'member', project: p.id })).token,
    name: 'offline-member',
    password: password(),
  })
  await member.expect(403, 'diagnostics')
  const initial = await report()
  assert.equal(initial.snapshot.totals.readyModels, 2)
  assert.equal(initial.snapshot.issues.noCost, 2)
  assert.equal(initial.snapshot.issues.projectScope, 1)
  assert.equal(initial.targets.projectScope[0].id, p.id)
  assert.equal(initial.targets.projectScope[0].reason, 'channels')
  assert.equal(initial.snapshot.issues.keyScope, undefined)
  assert.equal(upstream.count, 0)
  await a.ok('channels/' + west.id + '/discover', { version: 1 })
  const before = upstream.count
  const item = (await a.ok('channels')).find((c) => c.id === east.id)
  await a.ok('channels/' + east.id, { ...item, enabled: false })
  const { snapshot, targets } = await report()
  assert.equal(upstream.count, before)
  assert.equal(snapshot.issues.noRoute, 1)
  assert.equal(snapshot.issues.catalogGap, 1)
  assert.equal(targets.catalogGap[0].id, west.id)
  assert.equal(targets.noRoute[0].id, 'internal-priority')
  assert.equal(snapshot.issues.keyScope, 1)
  assert.equal(targets.keyScope[0].id, k.id)
  assert.equal(snapshot.totals.readyModels, 1)
  assert.equal(snapshot.lastFiveMinutes.total, 0)
  for (const needle of [
    'internal-',
    'mock-secret-token',
    'do-not-export',
    '127.0.0.1',
    upstream.url,
    p.id,
    k.id,
    k.token,
    west.id,
    east.id,
    '0.23',
    '0.71',
    'offline-member',
  ])
    assert.equal(
      JSON.stringify(snapshot).includes(needle),
      false,
      'shared support file must omit identifiers',
    )
})
const draftInput = () => ({
  prefix: 'team-',
  draft: {
    format: 'niceapi-draft-1',
    group: 'research',
    channels: [
      {
        ref: '1',
        name: 'regional',
        provider: 'openai',
        profile: 'azure',
        url: 'https://sample.openai.azure.com/openai/v1',
        wasEnabled: true,
      },
    ],
    models: ['assistant', 'tools'].map((name) => ({
      name,
      kind: 'chat',
      rate: { mode: 'request', each: '0.05' },
      lanes: [{ ref: '1', upstream: 'east-chat', weight: 80, priority: 2 }],
    })),
  },
})
test('reviewed imports stay inactive, reject secret fields at every boundary, support atomic timestamp-checked removal', async (t) => {
  const app = await fresh(t)
  const a = app.root
  const preview = 'imports/preview',
    stage = 'imports/stage'
  for (const change of [
    (v) => (v.source = 'https://invalid.example'),
    (v) => (v.prefix = 'sk-test-secret-1337654321'),
    (v) => (v.draft.group = 'Bearer fake-token'),
    (v) => (v.draft.warnings = [{ password: 'untrusted' }]),
    (v) => (v.draft.warnings = ['cookie=untrusted']),
    (v) => (v.draft.filtered = { secret: true }),
    (v) => (v.draft.channels[0].key = 'never-accepted'),
    (v) => (v.draft.channels[0].url = 'https://bob:untrusted@example.org/v1'),
    (v) => (v.draft.channels[0].url = 'https://example.org/v1?password=untrusted'),
    (v) => (v.draft.channels[0].url = 'https://example.org/%61pi/v1'),
    (v) => (v.draft.models[0].warning = 'api_key=untrusted'),
    (v) => (v.draft.models[0].lanes[0].upstream = 'sk-test-mock-secret-123456789'),
    (v) => (v.draft.models[0].rate.input = { private: 'untrusted' }),
  ]) {
    const v = draftInput()
    change(v)
    await a.expect(400, preview, v)
    await a.expect(400, stage, v)
  }
  const input = draftInput()
  const plan = await a.ok(preview, input)
  assert.ok(plan.review.length >= 32)
  assert.equal(plan.blocked.length, 0)
  assert.equal((await a.ok('channels')).length, 0)
  await a.expect(409, stage, { ...input, prefix: 'altered-', review: plan.review })
  assert.equal((await a.ok(stage, { ...input, review: plan.review })).drafts, 2)
  const [ch] = await a.ok('channels')
  assert.equal(ch.limits.profile, 'azure')
  assert.equal(ch.enabled, false)
  assert.equal(ch.configured, false)
  assert.equal((await a.ok('models')).length, 0)
  const diag = await a.ok('diagnostics')
  assert.equal(diag.snapshot.totals.drafts, 2)
  assert.equal(diag.snapshot.issues.credentials, 1)
  const items = (await a.ok('imports')).map(({ name, at }) => ({ name, at }))
  await a.expect(409, 'imports/discard', { items: [items[0], { ...items[1], at: items[1].at - 1 }] })
  assert.equal((await a.ok('imports')).length, 2)
  assert.equal((await a.ok('imports/discard', { items })).count, 2)
  assert.equal((await a.ok('channels')).length, 1)
  assert.equal((await a.ok('imports')).length, 0)
})
