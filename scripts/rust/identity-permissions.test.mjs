import assert from 'node:assert/strict'
import test from 'node:test'
import { createHmac } from 'node:crypto'
import { fresh, password } from './lab.mjs'

const api = 'identity/permissions/'
const page = (domain) => api + 'data/' + domain + '/1'
const act = (domain) => api + 'act/' + domain
const expires = () => Date.now() + 3600000
const reason = '当班处理'
const credential = () => ({ name: 'staff', password: password() })
const overview = (admin) => admin.ok(api + 'overview')
async function fixture(t, accountRole = 'viewer') {
  const app = await fresh(t)
  const { root, pass } = app
  const person = credential()
  const { id } = await root.ok('users', { ...person, role: accountRole, project: 'default' })
  const staff = app.client()
  const proof = { current: pass, reason }
  async function login() {
    return staff.ok('login', person)
  }
  async function save(permissions, extra = {}) {
    const current = await overview(root)
    const name = '值班组'
    await root.ok(api + 'roles/save', {
      ...proof,
      version: current.version,
      permissions,
      name,
      affected: 0,
      ...extra,
    })
    return (await overview(root)).roles.find((v) => v.name === (extra.name ?? name))
  }
  function assignment(role, version, extra = {}) {
    return {
      ...proof,
      user: id,
      accountName: person.name,
      accountRole,
      accountProject: 'default',
      version,
      role: role.id,
      expires: expires(),
      ...extra,
    }
  }
  async function assign(role, extra = {}) {
    const current = await overview(root)
    await root.ok(api + 'assign', assignment(role, current.version, extra))
    return (await overview(root)).grants.find((v) => v.user === id)
  }
  async function unlock(extra = {}) {
    return staff.ok(api + 'unlock', { current: person.password, ...extra })
  }
  return { ...app, person, id, staff, login, save, assign, assignment, unlock, proof }
}

test('delegation is an independent role, re-authenticated per browser, immediately revoked, with no legacy admin scope', async (t) => {
  const { staff, root, client, person, id, proof, save, assign, login, unlock } = await fixture(t)
  assert.equal((await login()).user.delegation, undefined)
  await staff.expect(403, api + 'overview')
  await staff.expect(403, api + 'assign', { ...proof, user: id })
  await staff.expect(403, api + 'status')
  await client().expect(401, api + 'overview')
  const role = await save(['channels.read', 'audit.read'])
  const grant = await assign(role, { expires: null })
  await staff.expect(401, 'state')
  const s = await login()
  assert.equal(s.user.role, 'viewer')
  assert.equal(s.user.delegation.id, role.id)
  const state = await staff.ok('state')
  assert.equal(state.user.delegation.name, role.name)
  for (const key of ['users', 'channels', 'health', 'site', 'openAlerts', 'depositQueue'])
    assert.equal(state[key], undefined)
  for (const path of [
    'channels',
    'audit',
    'pricing',
    'users',
    'identity/overview',
    'finance/adjustments',
    api + 'overview',
  ])
    await staff.expect(403, path)
  await staff.expect(403, 'users', { role: 'admin', password: password(), name: 'forbidden' })
  await staff.expect(403, 'channels', { name: 'forbidden' })
  assert.equal((await staff.expect(403, page('channels'))).code, 'duty_locked')
  await staff.expect(403, api + 'unlock', { current: person.password }, { 'x-csrf-token': 'bad' })
  const unlocked = await unlock()
  assert.ok(unlocked.until > unlocked.time && unlocked.until <= unlocked.time + 900000)
  await staff.ok(page('channels'))
  await staff.expect(403, page('finance'))
  await staff.expect(403, act('channels'), { action: 'pause', id: 'x', version: 1, reason })
  const audit = await staff.ok(page('audit'))
  assert.ok(audit.rows.length)
  assert.deepEqual(Object.keys(audit.rows[0]).sort(), ['count', 'id', 'latest'])
  const separate = client()
  await separate.ok('login', person)
  await separate.expect(403, page('channels'))
  await separate.ok(api + 'unlock', { current: person.password })
  await staff.expect(403, page('channels'))
  await separate.ok(api + 'lock', {})
  await separate.expect(403, page('channels'))
  const status = await overview(root)
  assert.doesNotMatch(JSON.stringify(status), /"unlock"|"password"|"current"|"key"|"csrf"/)
  await root.ok(api + 'revoke', { ...proof, version: status.version, user: id, previous: grant.id })
  await staff.expect(401, api + 'status')
  assert.equal((await login()).user.delegation, undefined)
  await staff.expect(403, api + 'status')
  assert.equal((await root.ok('session')).user.role, 'admin')
})

test('matrix rejects unknown capabilities, inconsistent grants, stale revisions and writes without an expiry', async (t) => {
  const { root, proof, save, assignment } = await fixture(t)
  const input = { ...proof, name: 'credential-role', affected: 0, version: 0 }
  for (const permissions of [
    [],
    ['*'],
    ['admin'],
    ['models.switch'],
    ['keys.write'],
    ['finance.read', 'finance.review'],
  ]) {
    await root.expect(400, api + 'roles/save', { ...input, permissions })
  }
  const role = await save(['finance.read', 'finance.review'], { cap: '25' })
  const grant = assignment(role, 1, { projects: ['default'] })
  await root.expect(409, api + 'assign', { ...grant, version: 0 })
  await root.expect(400, api + 'assign', { ...grant, expires: null })
  await root.expect(400, api + 'assign', { ...grant, projects: [], all: false })
  await root.expect(403, api + 'assign', { ...grant, user: (await root.ok('session')).user.id })
  assert.equal((await overview(root)).grants.length, 0)
})

test('administrator role edits and a one-step undo close every delegated session and never restore a revoked grant', async (t) => {
  const { root, staff, save, assign, proof, login, unlock, id } = await fixture(t)
  const role = await save(['models.read'])
  const grant = await assign(role)
  await login()
  await unlock()
  await staff.expect(403, page('channels'))
  const input = {
    ...proof,
    name: role.name,
    id: role.id,
    version: 2,
    permissions: ['models.read', 'channels.read'],
  }
  await root.expect(409, api + 'roles/save', { ...input, affected: 0 })
  await root.ok(api + 'roles/save', { ...input, affected: 1 })
  await staff.expect(401, page('models'))
  assert.ok((await login()).user.delegation.permissions.includes('channels.read'))
  await root.ok(api + 'roles/undo', { ...proof, version: 3, affected: 1 })
  await staff.expect(401, api + 'status')
  assert.deepEqual((await login()).user.delegation.permissions, ['models.read'])
  await root.ok(api + 'revoke', { ...proof, version: 4, user: id, previous: grant.id })
  assert.equal((await overview(root)).previous, null)
  await root.expect(409, api + 'roles/undo', { ...proof, version: 5, affected: 1 })
})

async function upstream(root) {
  const channel = await root.ok('channels', {
    name: 'North',
    provider: 'openai',
    url: 'https://redacted.invalid/v1',
    apiKey: password(),
  })
  const model = {
    name: 'tiny/chat',
    lanes: [{ channel: channel.id, upstream: 'redacted-remote' }],
    rate: { mode: 'request', each: '0.1' },
  }
  await root.ok('models/publish', { models: [model] })
  return { channel, model }
}

test('explicit operational actions cannot change a URL, credential, price, source or model definition', async (t) => {
  const { root, staff, save, assign, login, unlock } = await fixture(t)
  const { model, channel } = await upstream(root)
  const role = await save([
    'models.read',
    'models.switch',
    'channels.read',
    'channels.switch',
    'alerts.read',
    'pricing.read',
    'pricing.cancel',
  ])
  await assign(role)
  await login()
  await unlock()
  const before = await root.ok('models')
  for (const domain of ['models', 'channels']) {
    const list = await staff.ok(page(domain))
    assert.doesNotMatch(JSON.stringify(list), /redacted|apiKey|wholesale|upstream|lanes|secret|url|tuning/)
    const row = list.rows[0]
    const edit = {
      id: row.id,
      action: 'pause',
      reason,
      version: row.version,
      url: 'https://replacement.invalid/v1',
      apiKey: password(),
      rate: { mode: 'free' },
    }
    await staff.ok(act(domain), edit)
    await staff.expect(409, act(domain), edit)
    const updated = (await staff.ok(page(domain))).rows[0]
    assert.equal(updated.enabled, false)
    await staff.ok(act(domain), { ...edit, action: 'enable', version: updated.version })
  }
  const after = await root.ok('models')
  assert.deepEqual(after[0].lanes, before[0].lanes)
  assert.deepEqual(after[0].rate, before[0].rate)
  assert.equal(
    (await root.ok('channels')).find((c) => c.id === channel.id).url,
    'https://redacted.invalid/v1',
  )
  assert.ok(Array.isArray((await staff.ok(page('alerts'))).rows))
  const body = {
    entries: [{ name: model.name, version: after[0].version, rate: { mode: 'request', each: '0.2' } }],
    reason,
    scheduled: Date.now() + 600000,
  }
  const preview = await root.ok('pricing/preview', body)
  const result = await root.ok('pricing/submit', { ...body, revision: preview.revision, confirmed: true })
  const [scheduled] = (await staff.ok(page('pricing'))).rows
  assert.equal(scheduled.id, result.id)
  assert.equal(scheduled.changes[0].name, model.name)
  assert.doesNotMatch(JSON.stringify(scheduled), /actor|losses|unknown|redacted/)
  await staff.expect(403, 'pricing/cancel', { id: scheduled.id })
  await staff.ok(act('pricing'), { id: scheduled.id, version: scheduled.version, action: 'cancel', reason })
  assert.deepEqual((await staff.ok(page('pricing'))).rows, [])
})

test('a registrar can approve a pending receipt but cannot inject credits, expose the receipt, or change the site policy', async (t) => {
  const { root, staff, client, save, assign, login, unlock } = await fixture(t)
  const { model } = await upstream(root)
  const template = await root.ok('identity/policies/save', {
    name: 'Trial',
    models: [model.name],
    budget: '5',
    rpm: 10,
    parallel: 1,
  })
  await root.ok('identity/settings', {
    mode: 'review',
    template: template.id,
    templateVersion: template.version,
    perNetwork: 3,
    daily: 5,
  })
  const guest = client()
  const { receipt } = await guest.ok('identity/apply', { version: 1, name: 'Fresh', note: 'First project' })
  await assign(await save(['applications.read', 'applications.review']))
  await login()
  await unlock()
  const [row] = (await staff.ok(page('applications'))).rows
  assert.equal(row.name, 'Fresh')
  assert.doesNotMatch(JSON.stringify(row), /digest|receipt|password|policy|credit|template/)
  await staff.expect(403, 'identity/settings', { mode: 'closed' })
  const args = {
    id: row.id,
    version: row.version,
    action: 'approve',
    reason,
    credit: '5',
    confirmCredit: true,
    templateVersion: template.version,
  }
  await staff.ok(act('applications'), args)
  await staff.expect(409, act('applications'), args)
  await guest.ok('identity/activate', { receipt, password: password() })
  assert.equal((await guest.ok('state')).projects[0].wallet.available, 0)
})

async function finance(t) {
  const ctx = await fixture(t, 'member')
  const { root, staff, save, assign, login, unlock } = ctx
  const { id: project } = await root.ok('projects', { name: 'Supplier', prepaid: true })
  const { id: extra } = await root.ok('projects', { name: 'Hidden', prepaid: true })
  await root.ok('projects/default', { name: 'Reviewer', prepaid: true, version: 1 })
  for (const p of [project, extra, 'default'])
    await root.ok('commerce', { project: p, requests: true, billing: 'auto', version: 0 })
  const role = await save(['finance.read', 'finance.review', 'projects.read'], { cap: '20.00' })
  await assign(role, { projects: [project, 'default'] })
  await login()
  await unlock()
  const deposit = (actor, p, amount, note) =>
    actor.ok('deposits', { intent: password(), project: p, amount, note })
  const own = await deposit(staff, 'default', '2', 'Personal')
  await deposit(root, 'default', '3', 'Reviewer project')
  await deposit(root, extra, '4', 'Hidden project')
  const accepted = await deposit(root, project, '9.99', 'Allowed note')
  const high = await deposit(root, project, '21.00', 'Over threshold')
  const input = (row) => ({
    project: row.project,
    id: row.id,
    expected: row.amount,
    version: row.version,
    action: 'settled',
    intent: password(),
    reference: 'BANK-12345',
    reason,
    current: ctx.person.password,
  })
  return { ...ctx, own, accepted, high, project, extra, input }
}
test('scoped recharge review excludes own project, self-dealing, excessive amount, omitted proof and duplicate settlement', async (t) => {
  const { root, staff, own, accepted, high, project, input, person } = await finance(t)
  const projects = await staff.ok(page('projects'))
  assert.deepEqual(projects.rows.map((p) => p.id).sort(), ['default', project].sort())
  assert.doesNotMatch(JSON.stringify(projects), /balance|budget|Hidden|secret|role|wallet/)
  const list = await staff.ok(page('finance'))
  assert.equal(list.rows.length, 2)
  const small = list.rows.find((v) => v.id === accepted.id)
  const large = list.rows.find((v) => v.id === high.id)
  assert.equal(small.note, 'Allowed note')
  assert.equal(large.actionable, false)
  assert.doesNotMatch(JSON.stringify(list), /Over threshold|Hidden|Personal|Reviewer|intent|applicant|remote/)
  const request = input(small)
  await staff.expect(403, 'deposits/decide', { ...request, status: 'settled' })
  await staff.expect(403, act('finance'), { ...request, id: own.id, project: 'default' })
  await staff.expect(403, act('finance'), input(large))
  await staff.expect(409, act('finance'), { ...request, expected: request.expected - 1 })
  await staff.expect(400, act('finance'), { ...request, reference: '' })
  const result = await staff.ok(act('finance'), request)
  assert.equal(result.status, 'settled')
  assert.equal((await staff.ok(act('finance'), request)).repeated, true)
  const wallet = await root.ok('wallet?project=' + project)
  assert.equal(wallet.movements.length, 1)
  assert.equal(wallet.movements[0].amount, small.amount)
  const events = (await root.ok('audit?subject=' + small.id)).rows
  assert.equal(events.filter((r) => r.action === 'permissions.act.finance').length, 1)
  assert.ok(!JSON.stringify(events).includes(person.password))
  assert.doesNotMatch(JSON.stringify(events), /BANK-12345/)
})

test('dual-admin thresholds and explicit project boundaries override role limits', async (t) => {
  const { root, staff, extra, input } = await finance(t)
  await root.ok('users', { name: 'Second', role: 'admin', password: password() })
  await root.ok('finance/policy', { action: 'propose', threshold: '5', version: 0 })
  const { rows } = await staff.ok(page('finance'))
  assert.equal(
    rows.every((r) => !r.actionable && r.note === undefined),
    true,
  )
  const args = input(rows.find((r) => r.amount < 20e9))
  await staff.expect(403, act('finance'), args)
  await staff.expect(403, act('finance'), { ...args, project: extra, expected: 1e9 })
  await staff.expect(403, 'finance/policy', { action: 'propose', threshold: null })
  await staff.expect(403, 'wallet?project=' + extra)
})

function otp(secret) {
  const bits = [...secret]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('')
  const key = Buffer.from(bits.match(/.{8}/g).map((v) => parseInt(v, 2)))
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const digest = createHmac('sha1', key).update(b).digest()
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0')
}
test('MFA protects assignment and duty unlock; disabling MFA withdraws the authority without dropping project access', async (t) => {
  const { root, staff, person, pass, proof, save, assignment, login, unlock } = await fixture(t)
  async function enroll(c, current) {
    const { secret } = await c.ok('security/enroll', { current })
    return (await c.ok('security/confirm', { code: otp(secret) })).codes
  }
  const role = await save(['projects.read'])
  const codes = await enroll(root, pass)
  const args = assignment(role, 1, { all: true })
  assert.equal((await root.expect(401, api + 'assign', args)).code, 'factor_required')
  await root.ok(api + 'assign', { ...args, code: codes[0] })
  await login()
  const staffCodes = await enroll(staff, person.password)
  assert.equal(
    (await staff.expect(401, api + 'unlock', { current: person.password })).code,
    'factor_required',
  )
  await unlock({ code: staffCodes[0] })
  await staff.ok(page('projects'))
  await staff.ok('security/disable', { current: person.password, code: staffCodes[1] })
  await staff.expect(403, page('projects'))
  assert.equal((await staff.ok('state')).user.delegation, undefined)
  assert.deepEqual((await overview(root)).grants, [])
  assert.ok(!JSON.stringify(await overview(root)).includes(proof.current))
})

test('changing credentials and changing the primary account role both invalidate existing delegation', async (t) => {
  const { root, staff, assign, save, login, person, id } = await fixture(t)
  const role = await save(['audit.read'])
  await assign(role)
  await login()
  const next = password()
  const ss = await staff.ok('password', { current: person.password, password: next })
  assert.equal(ss.user.delegation, undefined)
  await staff.expect(403, api + 'status')
  await assign(role)
  await root.ok('users/' + id, { role: 'member', project: 'default', enabled: true })
  assert.deepEqual((await overview(root)).grants, [])
  const updated = await staff.ok('login', { name: person.name, password: next })
  assert.equal(updated.user.role, 'member')
  assert.equal(updated.user.delegation, undefined)
})
