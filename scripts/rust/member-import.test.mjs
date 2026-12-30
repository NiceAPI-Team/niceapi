import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password, env, scratch, binary } from './lab.mjs'
import { manifest, memberSetup } from './member-lab.mjs'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
const preview = 'identity/members/preview',
  apply = 'identity/members/import'
test('offline conversion reads only enabled regular users, paginates and never exports credentials', (t) => {
  const dir = scratch(t),
    file = join(dir, 'old.db'),
    other = join(dir, 'old.json'),
    out = join(dir, 'first.niceapi.json'),
    tail = join(dir, 'next.niceapi.json')
  const db = new DatabaseSync(file)
  try {
    db.exec(
      'CREATE TABLE users(id integer PRIMARY KEY,username text,password text,email text,role int,status int,deleted_at text,quota int,used_quota int,request_count int)',
    )
    const put = db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?,?,?,?)')
    for (let i = 1; i <= 68; i++)
      put.run(
        i,
        'user' + i,
        'private-credential',
        'fake@example.test',
        i === 1 ? 10 : 1,
        i === 2 ? 0 : 1,
        i === 3 ? '2025' : null,
        i * 10,
        7,
        8,
      )
  } finally {
    db.close()
  }
  const run = (...args) =>
    execFileSync(binary, ['--migrate-members', ...args], { env: env(dir), encoding: 'utf8', stdio: 'pipe' })
  const args = [file, '--source=studio', '--quota-per-usd=500000']
  assert.throws(() => run(file, '--source=studio'))
  assert.match(run(...args), /--after=67/)
  assert.doesNotMatch(run(...args, '--out=' + out), /credential|fake|user4/)
  assert.throws(() => run(...args, '--out=' + out))
  run(...args, '--after=67', '--out=' + tail)
  const raw = readFileSync(out, 'utf8')
  assert.doesNotMatch(raw, /email|private-credential|fake@|password/)
  assert.equal(JSON.parse(raw).members.length, 64)
  assert.equal(JSON.parse(raw).members[0].id, '4')
  assert.deepEqual(JSON.parse(readFileSync(tail)).members, [
    { id: '68', name: 'user68', quota: '680', usedQuota: '7', requests: '8' },
  ])
  const item = {
    id: 1,
    role: 1,
    status: 1,
    username: 'student',
    quota: 1,
    deleted_at: null,
    password: 'do-not-copy',
  }
  writeFileSync(other, JSON.stringify([item, { ...item, id: 2, DeletedAt: '2026' }]))
  assert.match(run(other, '--source=studio', '--quota-per-usd=3'), /0.333333333 USD/)
  writeFileSync(other, JSON.stringify([{ ...item, quota: -1 }]))
  assert.throws(() => run(other, ...args.slice(1)))
})
test('review locks the manifest and policy, opening credit posts exactly once, activation needs recovery', async (t) => {
  const app = await fresh(t),
    a = app.root
  const input = await memberSetup(app)
  await a.expect(400, preview, { ...input, manifest: { ...manifest, password: 'never' } })
  const p = await a.ok(preview, input)
  assert.equal(p.credit, '2.775')
  assert.equal(p.new, 3)
  const args = { ...input, current: app.pass, review: p.review, confirmed: true }
  await a.expect(401, apply, { ...args, current: password() })
  await a.expect(409, apply, { ...args, manifest: { ...manifest, quotaPerUsd: 1 } })
  const bad = await a.ok(preview, {
    ...input,
    manifest: { ...manifest, members: [...manifest.members, { id: '9', name: 'Operator', quota: '1' }] },
  })
  assert.equal(bad.blocked, 1)
  const res = await Promise.all([a.req(apply, args), a.req(apply, args)])
  assert.deepEqual(res.map((r) => r.status).sort(), [200, 409], JSON.stringify(res.map((r) => r.data?.error)))
  const again = await a.ok(preview, input)
  assert.equal(again.existing, 3)
  assert.equal(again.credit, '0')
  assert.equal((await a.ok(preview, { ...input, manifest: { ...manifest, quotaPerUsd: 500001 } })).blocked, 3)
  const state = await a.ok('state')
  const user = state.users.find((x) => x.name === 'studio.lin')
  assert.equal(user.role, 'member')
  const p1 = state.projects.find((x) => x.id === user.project)
  assert.notEqual(p1.id, 'default')
  assert.equal(p1.wallet.balance, 1225000000)
  assert.deepEqual(p1.rules.models, ['studio/chat'])
  assert.equal((await a.ok('finance/adjustments')).rows.length, 2)
  const member = app.client(),
    name = user.name
  await member.expect(401, 'login', { name, password: app.pass })
  const { token } = await a.ok('identity/reset/issue', { id: user.id, name, current: app.pass })
  const secret = password()
  await member.ok('identity/recover', { name, password: secret, token })
  await member.ok('login', { name, password: secret })
  await member.expect(403, preview, input)
  assert.equal((await member.ok('state')).projects.length, 1)
  await app.close()
  execFileSync(binary, ['--check'], { env: env(app.dir), stdio: 'pipe' })
})
test('aggregate threshold puts all nonzero opening credits into dual control', async (t) => {
  const app = await fresh(t),
    a = app.root,
    input = await memberSetup(app)
  const login = { name: 'reviewer', password: password() }
  await a.ok('users', { ...login, role: 'admin', project: 'default' })
  const empty = await a.ok(preview, input)
  await a.ok('finance/policy', { version: 0, threshold: '2', action: 'propose' })
  await a.expect(409, apply, { ...input, review: empty.review, current: app.pass, confirmed: true })
  const p = await a.ok(preview, input)
  assert.equal(p.pending, true)
  await a.ok(apply, { ...input, review: p.review, current: app.pass, confirmed: true })
  const { rows, pending } = await a.ok('finance/adjustments?status=pending')
  assert.equal(pending, 2)
  assert.ok((await a.ok('state')).projects.every((x) => !x.wallet.balance))
  const { id, project, amount: expected } = rows[0]
  const what = {
    id,
    project,
    expected,
    version: 1,
    status: 'settled',
    direction: 'credit',
    decision: 'verified',
  }
  await a.expect(403, 'finance/decide', what)
  const reviewer = app.client()
  await reviewer.ok('login', login)
  assert.equal((await reviewer.ok('finance/decide', what)).balance, expected)
})
