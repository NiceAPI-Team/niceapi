import test from 'node:test'
import { createHmac } from 'node:crypto'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'

async function setup(t) {
  const app = await fresh(t)
  const { root: a } = app
  const channel = await a.ok('channels', {
    name: 'private',
    provider: 'openai',
    url: 'https://example.org/v1',
    apiKey: 'unused-test',
  })
  const names = ['tiny/chat', 'other']
  const models = names.map((name) => ({
    name,
    lanes: [{ channel: channel.id, upstream: 'source' }],
    rate: { mode: 'free' },
  }))
  await a.ok('models/publish', { models })
  const policy = await a.ok('identity/policies/save', {
    name: '入门',
    models: [names[0]],
    budget: '0.25',
    rpm: 10,
    parallel: 2,
  })
  const args = {
    template: policy.id,
    templateVersion: policy.version,
    perNetwork: 3,
    daily: 8,
    note: '仅供小范围测试',
  }
  return { ...app, a, policy, args, names }
}
test('self registration is opt-in, limited, project scoped, guarded and not a wallet credit', async (t) => {
  const { a, policy, args, client } = await setup(t)
  const guest = client()
  assert.equal((await guest.ok('identity/options')).mode, 'closed')
  await guest.expect(401, 'identity/overview')
  await guest.expect(403, 'identity/register', { name: 'test', password: password() })
  await a.expect(403, 'identity/settings', { mode: 'open', ...args }, { 'x-csrf-token': 'bad' })
  const { gate, accessCode } = await a.ok('identity/settings', {
    mode: 'open',
    ...args,
    perNetwork: 1,
    access: 'rotate',
  })
  assert.equal(gate.gated, true)
  const g = await guest.ok('identity/options')
  assert.equal(g.version, 1)
  assert.equal(g.modelCount, 1)
  assert.equal(g.budget, policy.budget)
  assert.doesNotMatch(JSON.stringify(g), /digest|tiny\/chat|template|join_/i)
  const d = {
    version: g.version,
    name: 'Luna',
    role: 'admin',
    project: 'default',
    budget: '999',
    password: password(),
  }
  await guest.expect(403, 'identity/register', d)
  await guest.expect(409, 'identity/register', { ...d, version: 0, accessCode })
  const me = await guest.ok('identity/register', { ...d, accessCode })
  assert.equal(me.user.role, 'member')
  assert.notEqual(me.user.project, 'default')
  const state = await guest.ok('state')
  assert.equal(state.projects.length, 1)
  assert.equal(state.projects[0].budget, 250000000)
  assert.equal(state.projects[0].rules.prepaid, true)
  assert.equal(state.projects[0].wallet.available, 0)
  assert.equal(state.projects[0].rules.parallel, 2)
  assert.deepEqual(
    state.models.map((x) => x.name),
    policy.models,
  )
  await guest.expect(403, 'identity/overview')
  await guest.expect(403, 'identity/settings', { mode: 'closed', version: 1 })
  await guest.expect(409, 'identity/register', { ...d, accessCode })
  await client().expect(429, 'identity/register', { ...d, accessCode, name: 'Dawn' })
  const overview = await a.ok('identity/overview')
  assert.equal(overview.gate.used, 1)
  assert.doesNotMatch(JSON.stringify(overview), /gateDigest|join_|password/i)
  assert.doesNotMatch(JSON.stringify(await a.ok('audit')), /join_|recover_|password/i)
  await a.expect(409, 'identity/policies/archive', { id: policy.id, version: 1 })
  await a.ok('identity/settings', { mode: 'closed', version: 1 })
  assert.equal((await client().ok('identity/options')).mode, 'closed')
  assert.equal((await guest.ok('session')).user.name, 'Luna')
})
test('a disabled template model pauses signups without consuming quota or losing approved receipts', async (t) => {
  const { a, args, names, client } = await setup(t)
  const guest = client()
  await a.ok('identity/settings', { ...args, mode: 'review' })
  const { receipt } = await guest.ok('identity/apply', { name: 'Nova', note: '工作流测试', version: 1 })
  const [entry] = (await a.ok('identity/overview')).queue
  await a.ok('identity/decide', { id: entry.id, version: entry.version, action: 'approve' })
  async function update(enabled) {
    const model = (await a.ok('models')).find((m) => m.name === names[0])
    await a.ok('models/publish', { models: [{ ...model, enabled }] })
    assert.equal((await guest.ok('identity/options')).paused, !enabled)
  }
  await update(false)
  await guest.expect(400, 'identity/apply', { name: 'Nova2', note: '工作流测试', version: 1 })
  await guest.expect(400, 'identity/activate', { receipt, password: password() })
  assert.equal((await guest.ok('identity/status', { receipt })).status, 'approved')
  assert.equal((await a.ok('identity/overview')).gate.used, 1)
  await update(true)
  await guest.ok('identity/activate', { receipt, password: password() })
  assert.equal((await guest.ok('session')).user.name, 'Nova')
})
test('review receipts are cancellable, single-use and checked on activation', async (t) => {
  const { a, client, args } = await setup(t)
  const guest = client()
  await a.ok('identity/settings', { ...args, mode: 'review' })
  const form = { name: 'Kai', note: '需要测试多语言翻译', version: 1 }
  const r = await guest.ok('identity/apply', form)
  assert.ok(r.receipt.startsWith('reg_'))
  const input = { receipt: r.receipt, password: password() }
  await guest.expect(403, 'identity/activate', input)
  assert.equal((await guest.ok('identity/status', input)).status, 'pending')
  await guest.expect(409, 'identity/apply', { ...form, name: 'kai' })
  const ov = await a.ok('identity/overview')
  assert.doesNotMatch(JSON.stringify(ov), /reg_[A-Za-z0-9_-]{43}|digest|127\.0\.0/i)
  assert.equal(ov.queue.length, 1)
  const [app] = ov.queue
  await a.expect(409, 'identity/settings', { mode: 'closed', version: 1 })
  await a.ok('identity/decide', { id: app.id, version: 1, action: 'approve' })
  await a.expect(409, 'identity/decide', { id: app.id, version: 1, action: 'reject' })
  assert.equal((await guest.ok('identity/status', input)).status, 'approved')
  const attempts = await Promise.all([
    client().req('identity/activate', input),
    client().req('identity/activate', input),
  ])
  assert.deepEqual(attempts.map((v) => v.status).sort(), [200, 404])
  assert.equal(attempts.find((v) => v.status === 200).data.user.name, form.name)
  assert.equal((await a.ok('identity/overview')).queue.length, 0)
  await guest.expect(404, 'identity/status', input)
  const next = await guest.ok('identity/apply', { ...form, name: 'Sky' })
  await guest.ok('identity/withdraw', next)
  await guest.expect(404, 'identity/status', next)
  assert.equal((await a.ok('identity/overview')).gate.used, 2)
})
test('policy rollout previews, version conflicts and all-or-none rollback leave unrelated rules unchanged', async (t) => {
  const { a, policy } = await setup(t)
  await a.expect(400, 'identity/policies/save', { name: 'unsafe', budget: '10', models: [] })
  await a.expect(400, 'identity/policies/save', { name: 'unknown', budget: '5', models: ['missing'] })
  await a.expect(409, 'identity/policies/save', { ...policy, version: 2 })
  const group = await a.ok('projects', {
    name: 'Team',
    budget: '3',
    prepaid: true,
    rpm: 120,
    models: ['other'],
    protection: { batches: true },
    windows: { week: '1' },
  })
  const body = { id: policy.id, version: 1, projects: ['default', group.id] }
  const preview = await a.ok('identity/policies/preview', body)
  assert.equal(preview.projects.length, 2)
  assert.equal(preview.projects[1].budget, '3')
  await a.expect(409, 'identity/policies/apply', { ...body, revision: 'wrong' })
  const started = await a.ok('identity/policies/apply', { ...body, revision: preview.revision })
  await a.expect(409, 'identity/policies/apply', { ...body, revision: preview.revision })
  const project = async () => (await a.ok('projects')).find((p) => p.id === group.id)
  const next = await project()
  assert.equal(next.budget, 250000000)
  assert.equal(next.rules.prepaid, true)
  assert.equal(next.rules.windows.week, 1000000000)
  assert.equal(next.rules.protection.batches, true)
  assert.deepEqual(next.rules.models, ['tiny/chat'])
  await a.ok('identity/policies/revert', { id: started.id })
  const old = await project()
  assert.equal(old.budget, 3000000000)
  assert.equal(old.rules.rpm, 120)
  assert.deepEqual(old.rules.models, ['other'])
  await a.expect(409, 'identity/policies/revert', { id: started.id })
  const again = await a.ok('identity/policies/preview', body)
  const done = await a.ok('identity/policies/apply', { ...body, revision: again.revision })
  await a.ok('projects/' + group.id, { name: 'Manual', version: (await project()).version, rpm: 90 })
  await a.expect(409, 'identity/policies/revert', { id: done.id })
  assert.equal((await a.ok('projects')).find((p) => p.id === 'default').rules.rpm, 10)
  assert.equal((await project()).rules.rpm, 90)
  await a.ok('identity/policies/archive', { id: policy.id, version: 1 })
  assert.equal((await project()).budget, 250000000)
})

test('single-use assisted recovery terminates old sessions, never returns a session and is absent from reports', async (t) => {
  const { root: a, pass, client } = await fresh(t)
  const creds = { name: 'member', password: password() }
  const user = await a.ok('users', { ...creds, role: 'member', project: 'default' })
  const x = client(),
    y = client(),
    z = client()
  await x.ok('login', creds)
  await y.ok('login', creds)
  const two = (await x.ok('security')).devices
  assert.equal(two.length, 2)
  assert.equal((await x.ok('security/logout-others', {})).revoked, 1)
  assert.equal((await x.ok('security')).devices.length, 1)
  await y.expect(401, 'state')
  const d = { id: user.id, name: creds.name, current: pass }
  await x.expect(403, 'identity/reset/issue', d)
  await a.expect(401, 'identity/reset/issue', { ...d, current: password() })
  const grant = await a.ok('identity/reset/issue', d)
  await x.expect(401, 'state')
  const report = await a.ok('identity/overview')
  assert.ok(report.accounts.find((r) => r.id === user.id).resetUntil > Date.now())
  assert.ok(!JSON.stringify(report).includes(grant.token))
  assert.ok(!JSON.stringify(await a.ok('audit')).includes(grant.token))
  const next = password()
  const reset = { name: creds.name, password: next, token: grant.token }
  await z.ok('identity/recover', reset)
  assert.equal((await z.ok('session')).user, null)
  await y.expect(403, 'identity/recover', reset)
  await y.expect(401, 'login', creds)
  await y.ok('login', { name: creds.name, password: next })
  assert.equal(
    (await y.ok('security')).recent.some((v) => v.action === 'identity.recovered'),
    true,
  )
})
test('recovery can be revoked, and account role changes invalidate grants', async (t) => {
  const { root: a, pass, client } = await fresh(t)
  const name = 'Reader'
  const { id } = await a.ok('users', { name, role: 'viewer', password: password(), project: 'default' })
  const d = { id, name, current: pass }
  const grant = await a.ok('identity/reset/issue', d)
  await a.ok('identity/reset/revoke', { id })
  await client().expect(403, 'identity/recover', { name, token: grant.token, password: password() })
  const next = await a.ok('identity/reset/issue', d)
  await a.ok('users/' + id, { role: 'member', project: 'default' })
  await client().expect(403, 'identity/recover', { name, token: next.token, password: password() })
  const other = await a.ok('users', { name: 'Other', role: 'admin', password: password() })
  await a.expect(403, 'identity/reset/issue', { ...d, id: other.id, name: 'Other' })
  await a.expect(403, 'identity/sessions/revoke', { id: other.id })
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
test('changing MFA revokes old script access and each issuance requires a fresh factor', async (t) => {
  const svc = await fresh(t),
    a = svc.root
  const path = 'identity/automation/issue'
  const data = { name: 'report', project: 'default', current: svc.pass }
  const status = async (token) =>
    (await svc.call('/api/management/v1/whoami', { headers: { authorization: 'Bearer ' + token } })).status
  const before = await a.ok(path, data)
  assert.equal(await status(before.token), 200)
  const { secret } = await a.ok('security/enroll', { current: svc.pass })
  const { codes } = await a.ok('security/confirm', { code: otp(secret) })
  assert.equal(await status(before.token), 401)
  assert.equal((await a.expect(401, path, data)).code, 'factor_required')
  const after = await a.ok(path, { ...data, code: codes[0] })
  assert.equal((await a.expect(401, path, { ...data, code: codes[0] })).code, 'invalid_factor')
  assert.equal(await status(after.token), 200)
  await a.ok('security/disable', { current: svc.pass, code: codes[1] })
  assert.equal(await status(after.token), 401)
  const { tokens } = await a.ok('identity/automation/list')
  assert.equal(tokens.length, 2)
  assert.ok(tokens.every((entry) => entry.reason === 'mfa'))
})
test('recovery uses both the administrator and the member MFA, never disables either', async (t) => {
  const { root: a, pass, client } = await fresh(t)
  const creds = { name: 'secure', password: password() }
  const { id } = await a.ok('users', { ...creds, role: 'member', project: 'default' })
  const user = client()
  await user.ok('login', creds)
  async function enroll(actor, current) {
    const { secret } = await actor.ok('security/enroll', { current })
    return (await actor.ok('security/confirm', { code: otp(secret) })).codes
  }
  const adminMfa = await enroll(a, pass)
  const memberMfa = await enroll(user, creds.password)
  const issue = { id, name: creds.name, current: pass }
  assert.equal((await a.expect(401, 'identity/reset/issue', issue)).code, 'factor_required')
  const grant = await a.ok('identity/reset/issue', { ...issue, code: adminMfa[0] })
  const input = { name: creds.name, token: grant.token, password: password() }
  assert.equal((await user.expect(401, 'identity/recover', input)).code, 'factor_required')
  await user.ok('identity/recover', { ...input, code: memberMfa[0] })
  const who = await user.ok('login', { name: creds.name, password: input.password, code: memberMfa[1] })
  assert.equal(who.twoFactor, true)
  assert.equal((await user.ok('security')).remaining, memberMfa.length - 2)
  assert.equal((await a.ok('security')).remaining, adminMfa.length - 1)
})
test('a change to quota keeps pending applications, access changes protect exact receipt revisions', async (t) => {
  const { a, args, client } = await setup(t)
  const guest = client()
  await a.ok('identity/settings', { mode: 'review', ...args })
  const r = await guest.ok('identity/apply', { name: 'Rain', note: '笔记助手', version: 1 })
  const first = await a.ok('identity/overview')
  await a.ok('identity/settings', { mode: 'review', ...args, daily: 15, version: 1 })
  assert.equal((await guest.ok('identity/status', r)).status, 'pending')
  await a.ok('identity/decide', { id: first.queue[0].id, version: 1, action: 'approve' })
  const close = { mode: 'closed', version: 2, invalidate: true, queueRevision: first.queueRevision }
  await a.expect(409, 'identity/settings', close)
  const second = await a.ok('identity/overview')
  assert.notEqual(second.queueRevision, first.queueRevision)
  assert.equal(second.queue.length, 1)
  assert.equal(second.queue[0].status, 'approved')
  await a.ok('identity/settings', { ...close, queueRevision: second.queueRevision })
  await guest.expect(404, 'identity/status', r)
  assert.equal((await a.ok('identity/overview')).queue.length, 0)
})
test('rejection releases a name, revocation cancels an approved receipt without refunding quota', async (t) => {
  const { a, args, client } = await setup(t)
  const guest = client()
  await a.ok('identity/settings', { mode: 'review', ...args })
  const d = { name: 'Sable', note: '项目协作', version: 1 }
  const r = await guest.ok('identity/apply', d)
  const [app] = (await a.ok('identity/overview')).queue
  await a.ok('identity/decide', { id: app.id, version: 1, action: 'reject' })
  const hidden = await guest.ok('identity/status', r)
  assert.equal(hidden.status, 'declined')
  assert.equal(hidden.name, null)
  const r2 = await guest.ok('identity/apply', d)
  const active = (await a.ok('identity/overview')).queue.find((p) => p.name === d.name)
  await a.ok('identity/decide', { id: active.id, version: 1, action: 'approve' })
  await a.ok('identity/decide', { id: active.id, version: 2, action: 'revoke' })
  await guest.expect(404, 'identity/activate', { ...r2, password: password() })
  assert.equal((await a.ok('identity/overview')).gate.used, 2)
})
test('direct administrative password changes require reauthentication, never affect another administrator', async (t) => {
  const { root: a, client, pass } = await fresh(t)
  const creds = { name: 'member', password: password(), role: 'member', project: 'default' }
  const user = await a.ok('users', creds)
  const member = client()
  await member.ok('login', creds)
  const path = 'users/' + user.id
  const reset = { ...creds, password: password() }
  await a.expect(400, path, reset)
  await a.expect(401, path, { ...reset, current: password() })
  await member.expect(403, 'identity/sessions/revoke', { id: user.id })
  await a.ok(path, { ...reset, current: pass })
  await member.expect(401, 'state')
  await member.ok('login', reset)
  const admin = await a.ok('users', { name: 'admin2', password: password(), role: 'admin' })
  await a.expect(403, 'users/' + admin.id, { ...reset, current: pass })
  await a.expect(403, 'identity/sessions/revoke', { id: admin.id })
  await a.ok('identity/sessions/revoke', { id: user.id })
  await member.expect(401, 'state')
})

test('activation credits are opt-in, budget capped and posted once even with concurrent requests', async (t) => {
  const { a, args, client } = await setup(t)
  const guest = client()
  await a.ok('identity/settings', { mode: 'review', ...args })
  const request = await guest.ok('identity/apply', {
    name: 'Iris',
    note: '个人模型工作流',
    version: 1,
    credit: '800',
  })
  const { queue } = await a.ok('identity/overview')
  assert.equal(queue[0].credit, null)
  const d = { action: 'approve', id: queue[0].id, version: 1, credit: '0.125', templateVersion: 1 }
  await a.expect(400, 'identity/decide', d)
  await a.expect(400, 'identity/decide', { ...d, credit: '0.5', confirmCredit: true })
  await a.expect(409, 'identity/decide', { ...d, templateVersion: 2, confirmCredit: true })
  await a.ok('identity/decide', { ...d, confirmCredit: true })
  const approved = await guest.ok('identity/status', request)
  assert.equal(approved.credit, '0.125')
  const input = { receipt: request.receipt, password: password(), credit: '9999' }
  const left = client(),
    right = client()
  const results = await Promise.all([
    left.req('identity/activate', input),
    right.req('identity/activate', input),
  ])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 404])
  const account = results[0].status === 200 ? left : right
  const state = await account.ok('state')
  assert.equal(state.projects[0].wallet.balance, 125000000)
  assert.equal(state.projects[0].wallet.available, 125000000)
  const log = JSON.stringify(await a.ok('audit'))
  assert.ok(log.includes('wallet.credit'))
  assert.ok(!log.includes(request.receipt))
})

// A separately enabled browser smoke test keeps the core suite dependency-free.
if (process.env.NICEAPI_CHECK_IDENTITY_UI === '1') {
  test('desktop account lifecycle, policy rollback, recovery and script access', async (t) => {
    const { createRequire } = await import('node:module')
    const { chromium } = createRequire(import.meta.url)('playwright')
    const svc = await fresh(t),
      a = svc.root
    const channel = await a.ok('channels', {
      name: 'cloud',
      provider: 'openai',
      url: 'https://example.org/v1',
      apiKey: 'unused-test',
    })
    await a.ok('models/publish', {
      models: [
        { name: 'test-chat', lanes: [{ channel: channel.id, upstream: 'example' }], rate: { mode: 'free' } },
      ],
    })
    const browser = await chromium.launch({
      executablePath: process.env.NICEAPI_CHROMIUM || undefined,
      headless: true,
    })
    t.after(() => browser.close())
    const errors = []
    async function open(page = 'login') {
      const p = await browser.newPage({
        locale: 'zh-CN',
        viewport: { width: 1430, height: 970 },
        reducedMotion: 'reduce',
      })
      p.setDefaultTimeout(25000)
      p.on('pageerror', (e) => errors.push(e.name))
      const go = async (path) => p.goto(svc.url + '/#/' + path)
      const click = async (n) => p.getByRole('button', { name: n, exact: true }).last().click()
      const fill = async (n, v) => p.getByLabel(n, { exact: true }).fill(v)
      const wait = async (sel) => p.locator(sel).first().waitFor()

      await go(page)
      return { p, go, fill, click, wait }
    }
    const ad = await open()
    await ad.fill('用户名', 'operator')
    await ad.fill('密码', svc.pass)
    await ad.click('登录')
    await ad.wait('.deskbar')
    await ad.go('admin/accounts/groups')
    await ad.fill('模板名称', '试用组')
    await ad.click('test-chat')
    await ad.click('创建模板')
    await ad.wait('.id-template-list .selected')
    await ad.click('批量应用已保存的版本')
    await ad.click('默认项目')
    await ad.click('预览变更')
    await ad.wait('.id-impact')

    await ad.click('应用到 1 个项目')
    await ad.wait('.id-undo')
    await ad.click('撤回变更')
    await ad.click('确认撤回')
    await ad.p.locator('.id-undo').waitFor({ state: 'hidden' })
    assert.equal((await a.ok('projects')).find((p) => p.id === 'default').budget, null)

    await ad.go('admin/accounts/gate')
    await ad.p.locator('.id-gate-modes button').nth(1).click()
    await ad.click('保存注册设置')
    await ad.p.getByText('注册设置已更新', { exact: true }).last().waitFor()
    const guest = await open()
    await guest.click('申请加入')
    await guest.fill('用户名', 'Shinji')
    await guest.fill('申请用途', '为项目接入客服对话')
    await guest.click('提交申请')
    await guest.wait('.id-receipt code')
    assert.ok((await guest.p.locator('.id-receipt code').textContent()).startsWith('reg_'))
    await ad.go('admin/accounts/queue')
    await ad.click('刷新账号信息')
    await ad.click('通过')
    await ad.fill('开通时赠送体验金 · USD', '1.25')
    await ad.p.locator('.id-confirm input').check()

    await ad.click('通过并赠送 $1.25')
    await ad.p.locator('.id-requests').waitFor({ state: 'hidden' })
    await guest.click('查询申请进度')
    await guest.click('查询进度')
    const passwd = password()
    await guest.fill('新密码', passwd)
    await guest.click('开通并登录')
    await guest.wait('.deskbar')
    await guest.go('work/profile/security')
    await guest.p.getByText('当前设备', { exact: true }).first().waitFor()

    await ad.go('admin/accounts')
    await ad.click('刷新账号信息')
    await ad.p.locator('tr', { hasText: 'Shinji' }).getByRole('button', { name: '管理', exact: true }).click()
    await ad.click('协助用户')
    await ad.click('签发一次性找回码')

    await ad.fill('你的管理员密码', svc.pass)
    await ad.click('签发并退出其所有设备')
    await ad.wait('.id-receipt code')
    const token = await ad.p.locator('.id-receipt code').textContent()
    assert.ok(token.startsWith('recover_'))
    await ad.click('已妥善保存')
    const visitor = await open()
    await visitor.click('忘记密码')
    await visitor.fill('用户名', 'Shinji')
    await visitor.fill('一次性找回码', token)
    const next = password()
    await visitor.fill('新密码', next)
    await visitor.click('更新密码')
    await visitor.click('使用新密码登录')
    await visitor.fill('密码', next)
    await visitor.click('登录')
    await visitor.wait('.deskbar')

    await ad.go('admin/profile/security')
    await ad.click('管理凭证')
    await ad.click('创建凭证')
    await ad.fill('凭证名称', '研发周报')
    await ad.p.locator('.id-at-scopes button').nth(1).click()
    await ad.p.locator('.id-at-scopes button').nth(3).click()

    await ad.fill('当前登录密码', svc.pass)
    await ad.click('创建并显示一次')
    await ad.wait('.id-at-secret')
    assert.ok((await ad.p.locator('.id-at-secret code').textContent()).includes('••'))
    await ad.click('显示凭证')
    const key = await ad.p.locator('.id-at-secret code').textContent()
    assert.ok(/^nmg_[\w-]{16}\.[\w-]{43}$/.test(key))
    await ad.click('我已保存')
    await ad.wait('.id-at-rows button')
    const usage = await svc.call('/api/management/v1/usage', { headers: { authorization: 'Bearer ' + key } })
    assert.equal(usage.status, 200)
    await ad.click('刷新凭证')
    await ad.p
      .getByText(/上次使用 /)
      .first()
      .waitFor()
    await ad.p.locator('.id-at-rows button').first().click()
    await ad.wait('.id-at-history')

    await ad.click('轮换凭证')
    await ad.fill('当前登录密码', svc.pass)
    await ad.click('立即轮换')
    await ad.wait('.id-at-secret')
    assert.equal(
      (await svc.call('/api/management/v1/usage', { headers: { authorization: 'Bearer ' + key } })).status,
      401,
    )
    await ad.click('我已保存')
    await ad.p.locator('.id-at-rows button').first().click()
    await ad.click('吊销')
    await ad.fill('当前登录密码', svc.pass)
    await ad.click('确认吊销')
    await ad.p.getByRole('button', { name: /查看失效凭证/ }).waitFor()

    assert.deepEqual(errors, [])
  })
}
