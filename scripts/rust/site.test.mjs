import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'

const blank = { name: '', intro: '', notice: '', models: [] }
const links = {
  help: 'https://docs.example.org/guide#setup',
  support: 'https://help.example.org/',
  terms: 'https://www.example.org/terms',
  privacy: 'https://www.example.org/privacy',
}
const news = (scope, title, extra = {}) => ({ scope, title, text: '正文 · ' + title, ...extra })
async function user(svc, name, project = 'default', role = 'member') {
  const passwordValue = password(),
    member = svc.client()
  await svc.root.ok('users', { name, project, role, password: passwordValue })
  await member.ok('login', { name, password: passwordValue })
  return member
}
test('site: legacy homepage fields, published gates, version guards and last-publication undo', async (t) => {
  const svc = await fresh(t),
    a = svc.root,
    guest = svc.client()
  assert.deepEqual(await guest.ok('site'), blank)
  const legacy = {
    version: 0,
    published: true,
    name: '临海',
    intro: '让每一次调用，都更好',
    notice: '旧站通知',
    models: [],
  }
  await a.ok('homepage', legacy)
  const old = await guest.ok('site')
  assert.equal(old.name, legacy.name)
  assert.equal(old.notice, legacy.notice)
  assert.equal(old.bulletins.items.at(-1).text, legacy.notice)
  assert.equal(old.bulletins.items.at(-1).pinned, false)
  const member = await user(svc, 'LegacyMember')
  const received = (await member.ok('site/news')).items
  assert.deepEqual(
    received.map((row) => [row.text, row.pinned]),
    [[legacy.notice, true]],
  )
  const [message] = (await a.ok('site/news')).items
  assert.equal(message.pinned, true)
  await a.ok('site/news', { action: 'dismiss', ids: [message.id] })
  assert.equal((await a.ok('site/news')).items[0].closed, true)
  const current = await a.ok('homepage', {
    version: 1,
    links,
    description: '面向开发者',
    notices: [news('signed', '仅登录后显示')],
  })
  assert.equal(current.previous.version, 1)
  assert.equal(current.previous.noticeCount, 1)
  await a.expect(409, 'homepage', legacy)
  await a.ok('homepage', { ...legacy, version: 2, name: '保留已发布的消息' })
  const live = await guest.ok('site')
  assert.equal(live.bulletins.description, '面向开发者')
  assert.deepEqual(live.bulletins.links, links)
  assert.doesNotMatch(JSON.stringify(live), /仅登录后显示|previous|changed|revision|scope/)
  const accountNews = await a.ok('site/news')
  assert.equal(accountNews.items.length, 2)
  assert.equal(accountNews.items.find((v) => v.id === message.id).closed, true)
  const paused = await a.ok('homepage', { version: 3, published: false })
  assert.equal(paused.previous.version, 3)
  assert.equal(paused.previous.noticeCount, 2)
  assert.deepEqual(await guest.ok('site'), blank)
  assert.deepEqual((await a.ok('site/news')).items, [])
  assert.deepEqual((await a.ok('site/news')).links, {})
  const restore = { version: 4, operation: 'restore', restoreVersion: 3 }
  await a.expect(409, 'homepage', { ...restore, restoreVersion: 1 })
  const restored = await a.ok('homepage', restore)
  assert.equal(restored.version, 5)
  assert.equal(restored.published, true)
  assert.equal(restored.notices.length, 1)
  assert.equal(restored.notice, legacy.notice)
  await a.expect(409, 'homepage', restore)
  await a.expect(403, 'homepage', { version: 5, name: '错误来源' }, { 'x-csrf-token': 'mismatch' })
  const removed = await a.ok('homepage', { version: 5, notice: '' })
  assert.equal(removed.previous.noticeCount, 2)
  assert.deepEqual((await guest.ok('site')).bulletins.items, [])
  assert.deepEqual(
    (await member.ok('site/news')).items.map((row) => row.title),
    ['仅登录后显示'],
  )
  const withoutLegacy = await a.ok('homepage', { version: 6, name: '临海' })
  assert.equal(withoutLegacy.previous.noticeCount, 1)
  const log = await a.ok('audit')
  assert.match(JSON.stringify(log), /site.restore/)
  assert.doesNotMatch(JSON.stringify(log), /旧站通知|仅登录后显示|docs\.example/)
})

test('site: visitors, signed users, project members and administrators get separate projections', async (t) => {
  const svc = await fresh(t),
    a = svc.root,
    guest = svc.client()
  const { id } = await a.ok('projects', { name: 'Design', enabled: true })
  const alice = await user(svc, 'Alice')
  const bob = await user(svc, 'Bob', id, 'viewer')
  const t0 = Date.now(),
    tomorrow = t0 + 86400000
  const notices = [
    news('all', '欢迎', { text: '欢迎光临\n这里是开发者站点', action: 'help' }),
    news('public', '首页预告', { pinned: true }),
    news('signed', '已登录账号'),
    news('admin', '仅限管理员'),
    news('project', '设计组', { project: id, pinned: true }),
    news('project', '默认组', { project: 'default' }),
    news('all', '隐藏草稿', { enabled: false }),
    news('all', '未来内容', { start: tomorrow, end: tomorrow + 60000 }),
    news('all', '过往内容', { end: t0 - 86400000 }),
    news('admin', '提前排期', { start: tomorrow - 60000 }),
  ]
  await a.ok('homepage', { version: 0, published: true, notices, links })
  const titles = (feed) => feed.items.map((i) => i.title).sort()
  const page = await guest.ok('site')
  assert.deepEqual(titles(page.bulletins), ['欢迎', '首页预告'].sort())
  assert.equal(page.bulletins.items[0].title, '首页预告')
  assert.equal(page.bulletins.next, tomorrow)
  assert.doesNotMatch(
    JSON.stringify(page),
    /提前排期|过往内容|未来内容|隐藏草稿|仅限管理员|设计组|默认组|已登录账号|project|scope/,
  )
  await guest.expect(401, 'site/news')
  await alice.expect(403, 'homepage')
  await alice.expect(403, 'homepage', { version: 1, published: false })
  const adm = await a.ok('site/news')
  assert.deepEqual(titles(adm), ['欢迎', '已登录账号', '仅限管理员'].sort())
  assert.equal(adm.next, tomorrow - 60000)
  const data = await alice.ok('state')
  assert.equal(data.site, undefined)
  assert.deepEqual(titles(data.bulletins), ['欢迎', '已登录账号', '默认组'].sort())
  const feed = await bob.ok('site/news')
  assert.equal(feed.items[0].title, '设计组')
  assert.deepEqual(titles(feed), ['欢迎', '已登录账号', '设计组'].sort())
  assert.doesNotMatch(JSON.stringify(feed), /仅限管理员|默认组|scope|project|revision/)
  assert.equal(feed.items.find((row) => row.title === '欢迎').text, '欢迎光临\n这里是开发者站点')
  const idPrivate = feed.items[0].id
  await alice.expect(409, 'site/news', { ids: [idPrivate], action: 'read' })
  await bob.expect(403, 'site/news', { ids: [idPrivate], action: 'read' }, { 'x-csrf-token': 'mismatch' })
  assert.equal((await bob.ok('site/news', { ids: [idPrivate], action: 'read' })).items[0].seen, true)
})

test('site: reads are per account, atomic and bound to visible revisions', async (t) => {
  const svc = await fresh(t),
    a = svc.root
  const one = await user(svc, 'One'),
    two = await user(svc, 'Two')
  const saved = await a.ok('homepage', {
    version: 0,
    published: true,
    notices: [news('all', '原文'), news('signed', '另一条')],
  })
  const initial = await one.ok('site/news')
  const ids = initial.items.map((r) => r.id)
  const first = initial.items.find((item) => item.title === '原文').id
  await one.expect(409, 'site/news', { action: 'dismiss', ids: [first, 'unavailable'] })
  assert.equal(
    (await one.ok('site/news')).items.some((i) => i.seen),
    false,
  )
  await one.ok('site/news', { action: 'dismiss', ids: [first] })
  await one.ok('site/news', { action: 'read', ids })
  assert.ok((await one.ok('site/news')).items.every((i) => i.seen))
  assert.ok((await one.ok('site/news')).items.find((row) => row.id === first).closed)
  assert.ok((await two.ok('site/news')).items.every((i) => !i.closed && !i.seen))
  const recovered = await one.ok('site/news', { ids: [first], action: 'restore' })
  assert.ok(recovered.items.every((i) => i.seen && !i.closed))
  await a.ok('homepage', { version: 1, links, notices: saved.notices })
  assert.ok((await one.ok('site/news')).items.every((i) => i.seen))
  const [before, other] = saved.notices
  await a.ok('homepage', { version: 2, notices: [{ ...before, text: '修订后正文', revision: first }, other] })
  await one.expect(409, 'site/news', { ids: [first], action: 'read' })
  const edited = (await one.ok('site/news')).items
  assert.equal(edited.find((i) => i.title === '原文').seen, false)
  assert.equal(edited.find((i) => i.title === '另一条').seen, true)
})

test('site: reject unsafe links, sensitive text, invalid windows, missing audiences and stale updates', async (t) => {
  const svc = await fresh(t),
    a = svc.root
  const base = { version: 0, published: true }
  for (const url of [
    'http://docs.example.org',
    'javascript:alert(1)',
    'https://name:pwd@host.example.org',
    'https://example.org?key=foo',
    'https://localhost',
    'https://127.1',
    'https://[::1]',
    'https://example.internal/support',
    'https://support.invalid:8080',
    'https://example.org/\\unsafe',
  ]) {
    await a.expect(400, 'homepage', { ...base, links: { support: url } })
  }
  const row = news('all', '开发者指南')
  for (const extra of [
    { links: { script: 'https://example.org/' } },
    { intro: '<script>alert(1)</script>' },
    { notices: [{ ...row, text: '<iframe>' }] },
    { notices: [{ ...row, text: 'test\u202eexample' }] },
    { notices: [{ ...row, text: 'a'.repeat(721) }] },
    { notices: [{ ...row, scope: 'project', project: 'missing' }] },
    { notices: [{ ...row, action: 'support' }] },
    { notices: [{ ...row, start: 5, end: 5 }] },
    { notices: [{ ...row, start: 9, end: 5 }] },
    { notices: [{ ...row, start: false }] },
    { notices: Array(17).fill(row) },
    { models: ['missing'] },
  ])
    await a.expect(400, 'homepage', { ...base, ...extra })
  assert.equal((await a.ok('homepage')).version, 0)
  assert.deepEqual(await svc.client().ok('site'), blank)
  const v = await a.ok('homepage', { ...base, notices: [row] })
  await a.expect(400, 'homepage', { version: v.version, notices: [v.notices[0], v.notices[0]] })
  await a.expect(409, 'homepage', { version: v.version, notices: [{ ...row, id: 'not-on-file' }] })
  const concurrent = await Promise.all(['A', 'B'].map((name) => a.req('homepage', { version: 1, name })))
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409])
})

test('site: publication and undo recheck external links and model availability before an atomic write', async (t) => {
  const svc = await fresh(t)
  const a = svc.root
  const guest = svc.client()
  const { id } = await a.ok('channels', {
    name: 'internal-supplier',
    provider: 'openai',
    url: 'https://example.org/v1',
    apiKey: 'unused-test',
  })
  const model = {
    name: 'public-model',
    lanes: [{ channel: id, upstream: 'supplier-internal' }],
    rate: { mode: 'free' },
  }
  await a.ok('models/publish', { models: [model] })
  const page = {
    version: 0,
    published: true,
    models: [model.name],
    links,
    notices: [news('all', '接入说明', { action: 'help' })],
  }
  await a.expect(403, 'homepage', { ...page, description: 'sk-' + password() })
  await a.expect(403, 'homepage', { ...page, notices: [news('all', '密钥', { text: 'nk_' + password() })] })
  await a.ok('homepage', page)
  const visible = await guest.ok('site')
  assert.deepEqual(
    visible.models.map((m) => m.name),
    [model.name],
  )
  assert.doesNotMatch(JSON.stringify(visible), /internal-supplier|supplier-internal|unused-test/)
  await a.expect(400, 'homepage', { version: 1, links: {} })
  assert.equal((await guest.ok('site')).bulletins.links.help, links.help)
  await a.ok('models/publish', { models: [{ ...model, version: 1, enabled: false }] })
  assert.equal((await guest.ok('site')).models.length, 0)
  await a.ok('homepage', { version: 1, published: false })
  const restore = { operation: 'restore', version: 2, restoreVersion: 1 }
  await a.expect(400, 'homepage', restore)
  assert.deepEqual(await guest.ok('site'), blank)
  assert.equal((await a.ok('homepage')).version, 2)
  await a.ok('models/publish', { models: [{ ...model, version: 2, enabled: true }] })
  await a.ok('homepage', restore)
  assert.equal((await guest.ok('site')).models[0].name, model.name)
})

// Optional local interaction smoke test. No browser is installed by the suite.
if (process.env.NICEAPI_CHECK_SITE_UI === '1') {
  test('site desktop publishing, visitor and member reading, and undo', async (t) => {
    const { createRequire } = await import('node:module')
    const { chromium } = createRequire(import.meta.url)('playwright')
    const svc = await fresh(t),
      a = svc.root
    const member = { name: 'Shinji', password: password() }
    await a.ok('users', { ...member, role: 'member', project: 'default' })
    const browser = await chromium.launch({
      executablePath: process.env.NICEAPI_CHROMIUM || undefined,
      headless: true,
    })
    t.after(() => browser.close())
    const errors = []
    async function open(page = 'login') {
      const p = await browser.newPage({
        locale: 'zh-CN',
        viewport: { width: 1470, height: 990 },
        reducedMotion: 'reduce',
      })
      p.setDefaultTimeout(25000)
      p.on('pageerror', (e) => errors.push(e.name))
      const go = async (path) => p.goto(svc.url + '/#/' + path)
      const click = async (n) => p.getByRole('button', { name: n, exact: true }).last().click()
      const fill = async (n, v) => p.getByLabel(n, { exact: true }).fill(v)
      const wait = async (sel) => p.locator(sel).first().waitFor()
      const pick = async (name, value) => {
        await p
          .locator('.pick-trigger[aria-label="' + name + '"]')
          .first()
          .click()
        await p.getByRole('option', { name: value, exact: true }).first().click()
      }
      const login = async (u, pw) => {
        await fill('用户名', u)
        await fill('密码', pw)
        await click('登录')
        await wait('.deskbar')
      }
      await go(page)
      return { p, go, login, fill, click, wait, pick }
    }
    const ad = await open()
    await ad.login('operator', svc.pass)
    await ad.go('admin/settings/site')
    await ad.wait('.se-box')
    await ad.p.locator('.se-box .nice-switch').first().click()
    await ad.fill('站点名称', 'NiceAPI')
    await ad.fill(
      '一句话介绍',
      '从第一次试用，到团队协作。用一个接口连接常用模型，让每次调用都有清晰的记录。',
    )
    await ad.click('帮助链接')
    await ad.fill('帮助中心', 'https://docs.example.org/guide')
    await ad.fill('联系支持', 'https://help.example.org/')
    await ad.fill('服务协议', 'https://example.org/terms')
    await ad.fill('隐私政策', 'https://example.org/privacy')
    await ad.click('公告')
    await ad.click('新建公告')
    await ad.fill('公告标题', '欢迎使用新版工作台')
    await ad.fill('公告正文', '工作台现在支持一键复制接入地址和模型名。\n打开个人设置，即可查看已登录设备。')
    await ad.pick('谁可以看到', '首页及全部账号')
    await ad.pick('附带入口', '帮助中心')
    await ad.p.locator('.nice-switch').last().click()
    await ad.click('加入待发布列表')
    await ad.wait('.se-stories article')
    await ad.click('新建公告')
    await ad.fill('公告标题', '仅限登录后查看')
    await ad.fill('公告正文', '已登录的用户可以通过消息面板查看项目提醒。')
    await ad.click('加入待发布列表')
    await ad.p.locator('.se-stories article').nth(1).waitFor()
    await ad.click('预览')
    await ad.wait('.se-preview-list')
    assert.ok(!(await ad.p.locator('.se-preview-list').textContent()).includes('仅限登录后查看'))
    await ad.pick('模拟查看身份', '普通账号')
    await ad.p.locator('.se-preview-list').getByText('仅限登录后查看', { exact: true }).waitFor()
    await ad.click('关闭')
    await ad.click('保存并发布')
    await ad.p
      .locator('.se-box header')
      .getByText(/已发布.*v1/)
      .waitFor()
    const live = await svc.client().ok('site')
    assert.equal(live.bulletins.items.length, 1)
    assert.equal(live.bulletins.items[0].pinned, true)
    assert.equal(live.bulletins.items[0].action, 'help')

    const guest = await open('')
    await guest.wait('.sn-teaser')
    assert.ok((await guest.p.locator('.sn-teaser').textContent()).includes('欢迎使用新版工作台'))
    await guest.p.locator('.sn-teaser').click()
    await guest.wait('.sn-story-body')
    assert.equal(
      await guest.p.locator('.sn-story-body a').getAttribute('href'),
      'https://docs.example.org/guide',
    )
    assert.equal(await guest.p.locator('.sn-story-body a').getAttribute('target'), '_blank')
    await guest.click('收起公告 · 欢迎使用新版工作台')
    await guest.click('关闭')
    await guest.p.reload()
    await guest.wait('.sn-teaser')
    assert.ok(!(await guest.p.locator('.sn-teaser').textContent()).includes('欢迎使用新版工作台'))
    await guest.click('站点公告')
    await guest.click('查看已收起的公告 · 1')
    await guest.click('重新显示 · 欢迎使用新版工作台')
    await guest.click('关闭')
    await guest.p.setViewportSize({ width: 390, height: 844 })
    assert.equal(
      await guest.p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2),
      false,
    )

    const memberUI = await open()
    await memberUI.login(member.name, member.password)
    await memberUI.wait('.sn-pinned')
    await memberUI.p.locator('.sn-pinned button').first().click()
    await memberUI.wait('.sn-story-body')
    await memberUI.click('全部已读')
    await memberUI.p.getByRole('button', { name: '全部已读' }).waitFor({ state: 'hidden' })
    await memberUI.click('关闭')
    await memberUI.p.reload()
    await memberUI.wait('.deskbar')
    assert.equal(await memberUI.p.locator('.sn-pinned').count(), 0)
    await memberUI.click('消息通知')
    await memberUI.click('收起公告 · 欢迎使用新版工作台')
    await memberUI.click('查看已收起的公告 · 1')
    await memberUI.click('重新显示 · 欢迎使用新版工作台')
    await memberUI.click('关闭')

    await ad.click('撤销上次变更')
    await ad.click('确认恢复 v0')
    await ad.p
      .locator('.se-box header')
      .getByText(/默认首页.*v2/)
      .waitFor()
    assert.deepEqual(await svc.client().ok('site'), { name: '', intro: '', notice: '', models: [] })
    // A legacy announcement is visible to visitors and pinned in signed-in inboxes.
    await a.ok('homepage', { version: 2, published: true, notice: '旧版公告', models: [] })
    await ad.p.reload()
    await ad.p
      .locator('.se-box header')
      .getByText(/已发布.*v3/)
      .waitFor()
    await ad.click('公告')
    await ad.fill('原首页公告', '')
    await ad.fill('原首页公告', '更新旧版公告')
    await ad.click('预览')
    const preview = ad.p.locator('.se-preview-list')
    await preview.getByText('更新旧版公告', { exact: true }).waitFor()
    assert.equal(await preview.locator('[aria-label="置顶"]').count(), 0)
    for (const role of ['普通账号', '指定项目成员', '管理员']) {
      await ad.pick('模拟查看身份', role)
      await preview.getByText('更新旧版公告', { exact: true }).waitFor()
      await preview.locator('[aria-label="置顶"]').waitFor()
    }
    await ad.click('关闭')
    await ad.fill('原首页公告', '')
    await ad.click('保存并发布')
    await ad.p
      .locator('.se-box header')
      .getByText(/已发布.*v4/)
      .waitFor()
    assert.deepEqual((await a.ok('site/news')).items, [])
    assert.equal((await a.ok('homepage')).previous.noticeCount, 1)
    assert.deepEqual(errors, [])
  })
}
