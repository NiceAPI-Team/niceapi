import { manifest, memberSetup } from './member-lab.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'
import { openBrowser } from './desktop-base.mjs'

test('desktop · scope a duty, assign it and verify a separate member workspace', async (t) => {
  const app = await fresh(t)
  const pass = password()
  await app.root.ok('users', { name: 'teammate', role: 'member', project: 'default', password: pass })
  const { p, b, l, go, wh, shot } = await openBrowser(t, app, 'permissions')
  p.setDefaultTimeout(7000)
  await l('.perm-console').waitFor()
  await b('创建角色').waitFor()
  await shot('permissions')
  await b('创建角色').click()
  const factor = async (reason) => {
    await l('input[name=reason]').last().fill(reason)
    await l('input[type=password]').last().fill(app.pass)
  }
  await factor('工作日运营值班')
  await b('确认创建').click()
  await b('分配角色', 0).click()
  await factor('新渠道发布后巡检')
  await b('确认分配').click()
  await l('input[name=reason]').waitFor({ state: 'hidden' })
  await wh(390, 844)
  await shot('permissions-mobile')
  await wh(1536, 960)
  const member = app.client()
  await member.ok('login', { name: 'teammate', password: pass })
  const [name, value] = member.headers().cookie.split('=')
  await p.context().clearCookies()
  await p.context().addCookies([{ name, value, url: app.url }])
  await p.goto('about:blank')
  await go('work/duties', 'input[type=password]')
  await l('input[type=password]').last().fill(pass)
  await b('验证并进入').click()
  await l('.perm-area-tabs').waitFor()
  assert.equal(await p.getByRole('button', { name: '新建角色' }).count(), 0)
  await p.getByText('授权工作台', { exact: true }).last().waitFor()
  await shot('member-duties')
})
test('desktop · configure local currency with an explicit USD preview and save a draft', async (t) => {
  const app = await fresh(t)
  await app.root.ok('projects/default', { name: 'Studio', version: 1, prepaid: true })
  const { p, b, l, shot } = await openBrowser(t, app, 'finance')
  p.setDefaultTimeout(7000)
  await b('扣费设置').click()
  await p.getByText('易支付', { exact: true }).last().click()
  await b('添加档位').click()
  await p.getByLabel('微信支付', { exact: true }).check()
  await p.getByLabel('支付宝', { exact: true }).check()
  const fields = l('.epay-tier input')
  await fields.nth(0).fill('70')
  await fields.nth(1).fill('10')
  await fields.nth(2).fill('0.5')
  await p.getByText('钱包合计增加 $10.50', { exact: true }).waitFor()
  await shot('epay')
  await b('保存草稿').click()
  await l('.epay-tier').waitFor({ state: 'hidden' })
  assert.equal((await app.root.ok('wallet?compact=1')).epay.tiers[0].price, 7000)
})

test('desktop · pick a rule pack and stage it without publishing', async (t) => {
  const app = await fresh(t)
  const { p, b, l, shot } = await openBrowser(t, app, 'plugins')
  p.setDefaultTimeout(7500)
  await b('规则包库').click()
  await b('加入草稿').waitFor()
  await shot('packages')
  await b('加入草稿').click()
  await l('.pack-scope').first().waitFor()
  assert.equal((await app.root.ok('extensions')).live.version, 0)
})

test('desktop · check source conversion, authorize opening balances, and return to the member list', async (t) => {
  const app = await fresh(t)
  await memberSetup(app)
  const { p, l, b, shot } = await openBrowser(t, app, 'accounts')
  p.setDefaultTimeout(9000)
  await b('迁入成员').click()
  await l('.mem-import input[type=file]').setInputFiles({
    name: 'team.niceapi.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(manifest)),
  })
  await b('预览迁入').click()
  await b('确认迁入').waitFor()
  await shot('member-import')
  await l('.mem-verify input[name=current]').fill(app.pass)
  await b('确认迁入').click()
  await b('返回成员列表').click()
  await p.getByText('studio.lin', { exact: true }).first().waitFor()
})

test('desktop · upload, retrieve, copy integration details and remove a local document', async (t) => {
  const app = await fresh(t)
  await app.root.ok('projects/default', {
    name: 'Support',
    version: 1,
    protection: { documents: true, contact: 'mask' },
  })
  const k = await app.root.ok('keys', { project: 'default', name: '文档检索' })
  const { p, b, l, shot, wh } = await openBrowser(t, app, 'batch/library')
  p.setDefaultTimeout(8500)
  await l('input[name=access]').fill(k.token)
  await b('进入文档检索').click()
  await b('新建资料库', 0).click()
  await l('input[name=name]').last().fill('产品支持手册')
  await b('创建').click()
  const files = l('input[aria-label=检索文件]')
  const add = async (name, content) => {
    await files.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
    await b('移出 ' + name).waitFor()
  }
  await add('接入指南.md', '接口地址与访问密钥分开填写。遇到模型不可用，可以先核对密钥所属项目。')
  await add(
    '费用说明.txt',
    '每次调用结束后可以在用量明细中核对结算结果。输入、缓存读取与输出按各自的单价折算，收据保留本次命中的计费规则。',
  )
  await add('团队手册.md', '项目管理员可以配置模型范围和预算。每位成员可在控制台查询自己的用量与收据。')
  await l('input[aria-label=输入检索词]').fill('用量明细与计费规则')
  await b('检索').click()
  await l('.doc-hits article').first().waitFor()
  assert.ok((await l('.doc-hits article').first().innerText()).includes('费用说明'))
  await shot('library')
  await b('调用示例').click()
  const example = await l('.doc-snippet').innerText()
  assert.ok(example.includes('/vector_stores/') && !example.includes(k.token))
  await p.keyboard.press('Escape')
  await wh(390, 844)
  await l('.doc-snippet').waitFor({ state: 'hidden' })
  await shot('library-mobile')
  await wh(1536, 960)
  await b('删除 费用说明.txt').click()
  await b('确认删除').click()
  await b('移出 费用说明.txt').waitFor({ state: 'hidden' })
})
