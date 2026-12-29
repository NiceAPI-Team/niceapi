// Optional real-browser acceptance suite. Only temporary local instances.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { launch, scratch, fresh } from './lab.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
async function openBrowser(t, app, admin = '', role = 0) {
  const browser = await chromium.launch({
    executablePath: process.env.NICEAPI_CHROMIUM || undefined,
    headless: true,
  })
  t.after(() => browser.close())
  const p = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 1536, height: 960 },
    reducedMotion: 'reduce',
    permissions: ['clipboard-write', 'clipboard-read'],
  })
  p.setDefaultTimeout(20000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.name + ': ' + e.message.slice(0, 100)))
  p.on('response', (r) => {
    if (r.status() >= 400) errors.push([r.status(), new URL(r.url()).pathname])
  })
  const b = (name, n = -1) => p.getByRole('button', { name, exact: true }).nth(n)
  const l = (selector) => p.locator(selector)
  const go = async (path, sel) => {
    await p.goto(app.url + '#/' + path)
    if (sel) await l(sel).first().waitFor()
  }
  if (admin) {
    const [name, value] = app.root.headers().cookie.split('=')
    await p.context().addCookies([{ name, value, url: app.url }])
    await go('admin/' + admin)
  } else {
    await p.goto(app.url)
    await b('登录').click()
    await l('.identity-option').nth(role).click()
  }
  await l('.deskbar').waitFor()
  async function check() {
    assert.deepEqual(errors, [])
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), p.viewportSize().width)
  }
  const shot = async (name) => {
    await check()
    const dir = process.env.NICEAPI_SCREENSHOTS
    if (dir) await p.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
  }
  const wh = (width, height) => p.setViewportSize({ width, height })
  return { p, b, l, go, check, shot, wh }
}

test('migration assistant validates local spreadsheets before submitting disabled drafts', async (t) => {
  const app = await fresh(t)
  const { p, l, b, shot, check } = await openBrowser(t, app, 'settings/runtime')
  await l('.dg-metrics').waitFor()
  await b('迁入模型').click()
  await l('.dm-wizard').waitFor()
  await b('试用示例').waitFor()
  const put = (raw) =>
    p
      .getByLabel('选择迁移清单', { exact: true })
      .setInputFiles({ name: 'models.csv', mimeType: 'text/csv', buffer: Buffer.from(raw) })
  const watched = []
  p.on('request', (r) => {
    if (r.method() === 'POST')
      watched.push([new URL(r.url()).pathname, r.postData()?.includes('synthetic-unsafe')])
  })
  await put('name,type,models,key\nwest,1,hello,synthetic-unsafe')
  await l('.dm-wizard')
    .getByText(/列名缺失|凭据|敏感/)
    .first()
    .waitFor()
  assert.equal(watched.length, 0)
  await put(
    '渠道名称,协议,基础地址,对外模型,上游模型,模型类型,权重,优先级,输入单价,输出单价\n华东主站,openai,https://gateway.example.com/v1,assistant,chat-1,chat,80,2,1.2,4.8\n华东主站,openai,https://gateway.example.com/v1,helper,chat-2,chat,80,2,1.2,4.8\n华南备站,openai,https://backup.example.com/v1,assistant,chat-b,chat,20,1,1.2,4.8',
  )
  await l('.dm-preview').waitFor()
  await p.getByLabel('名称前缀', { exact: true }).fill('office-')
  await p.getByLabel('迁入 华南备站', { exact: true }).uncheck()
  await b('模型 · 2').click()
  await p
    .getByText(/列名缺失|重复或含敏感字段/)
    .first()
    .waitFor({ state: 'hidden' })
  await shot('import-models')
  await b('检查冲突与价格').click()
  await p.getByRole('checkbox', { name: /已核对地址/ }).check()
  await shot('import-preview')
  await b('保存到待核对列表').click()
  await p.getByLabel('选择草稿 office-assistant', { exact: true }).waitFor()
  const snapshot = await app.root.ok('state')
  assert.equal(snapshot.models.length, 0)
  assert.equal(snapshot.draftCount, 2)
  assert.equal(snapshot.channels.length, 1)
  assert.equal(snapshot.channels[0].enabled, false)
  assert.equal(snapshot.channels[0].configured, false)
  assert.ok(watched.every(([, sensitive]) => !sensitive))
  await b('全选当前结果').click()
  await b('移除所选 2').click()
  await b('确认移除').click()
  await p.getByText('暂无待核对草稿', { exact: true }).waitFor()
  assert.equal((await app.root.ok('state')).draftCount, 0)
  await check()
})

test('member desktop · connection, clipboard, masked balance, shortcut keys, accessibility and dark theme', async (t) => {
  const app = await launch(t, scratch(t), {}, ['--demo'])
  const { p, b, l, go, shot, wh, check } = await openBrowser(t, app)
  await go('work/home', '.connect-home')
  const paths = []
  p.on('request', (r) => {
    if (r.method() === 'POST') paths.push(new URL(r.url()).pathname)
  })
  const clipboard = () => p.evaluate(() => navigator.clipboard.readText())
  await b('切换到完整调用地址').click()
  await l('.connect-home .home-mini').first().click()
  assert.equal(await clipboard(), app.url + '/v1/chat/completions')
  await b('切换到根地址').click()
  await l('.connect-home .home-mini').first().click()
  assert.equal(await clipboard(), app.url + '/v1')
  await b('隐藏余额').click()
  await p.reload()
  await b('显示余额').click()
  await b('接入检查').click()
  await b('检查接入').click()
  await l('.home-check-feedback[data-state="pass"]').waitFor()
  assert.ok(paths.includes('/api/play/estimate'))
  assert.ok(!paths.some((x) => x.startsWith('/v1/') || x === '/api/play'))
  await shot('member-start')
  const search = async (word) => {
    await p.keyboard.press('Control+k')
    const input = l('.command-search input')
    await input.waitFor()
    await input.fill(word)
    await p.waitForFunction(() => {
      const el = document.querySelector('.command-dialog')
      if (!el) return false
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + 90)
      return (
        el.contains(hit) && +getComputedStyle(el).opacity > 0.95 && r.y >= 0 && r.bottom <= innerHeight + 1
      )
    })
    return input
  }
  const field = await search('deepseek')
  assert.ok((await l('.command-option').count()) >= 3)
  await p.keyboard.press('ArrowDown')
  assert.equal(await field.getAttribute('aria-activedescendant'), 'command-1')
  await p.waitForTimeout(400)
  await shot('workspace-search')
  await field.fill('项目协议价')
  assert.equal(await l('.command-option').count(), 0)
  await field.fill('复制模型名 deepseek-chat')
  await p.keyboard.press('Enter')
  await l('.command-dialog').waitFor({ state: 'hidden' })
  assert.equal(await clipboard(), 'deepseek-chat')
  await search('切换到深色')
  await p.keyboard.press('Enter')
  await l('.command-dialog').waitFor({ state: 'hidden' })
  await wh(1366, 820)
  await shot('member-dark')
  await wh(390, 845)
  await check()
})

test('project model ranking · change output length, sort by speed and compare selected models', async (t) => {
  const app = await launch(t, scratch(t), {}, ['--demo'])
  const { p, b, l, go, shot, wh, check } = await openBrowser(t, app)
  await go('work/models', '.market-rank-toggle')
  await b('项目模型榜').click()
  await l('.rank-pair').waitFor()
  await shot('model-rank')
  const length = p.getByRole('spinbutton', { name: '输出长度' })
  await length.fill('1')
  const before = await l('.rank-track-head strong').allInnerTexts()
  await length.fill('2048')
  await p.waitForFunction(
    (prev) =>
      [...document.querySelectorAll('.rank-track-head strong')].some((el, i) => el.innerText !== prev[i]),
    before,
  )
  assert.equal(await l('.rank-length input[type=range]').inputValue(), '2048')
  const speed = l('th[data-sort=speed]')
  await speed.locator('button').click()
  assert.equal(await speed.getAttribute('aria-sort'), 'descending')
  await l('.rank-pair').click()
  await l('.market-tray').getByRole('button', { name: '开始对比' }).click()
  await l('.compare-model').nth(1).waitFor()
  assert.equal(await l('.compare-model').count(), 2)
  assert.equal(await l('.compare-fields input').nth(2).inputValue(), '2048')
  assert.equal(await l('.compare-model dt').filter({ hasText: '预计完成耗时' }).count(), 2)
  await p.keyboard.press('Escape')
  await l('.model-compare').waitFor({ state: 'hidden' })
  await wh(1366, 820)
  await check()
  await wh(390, 850)
  await check()
})

test('operator desktop · inspect route paths and review a private price before changing it', async (t) => {
  const app = await launch(t, scratch(t), {}, ['--demo'])
  const { p, b, l, go, shot, wh, check } = await openBrowser(t, app, '', 2)
  await go('admin/home', '.pulse-col')
  await l('.pulse-col-1 button').first().click()
  await b('对比明细').click()
  await l('.pulse-detail tbody tr').first().waitFor()
  await l('.pulse-detail tbody button').first().click()
  await l('.pulse-focus').waitFor()
  await l('.pulse-col button').first().waitFor()
  await shot('path-drill')
  await l('.pulse-focus').click()
  await p.keyboard.press('Control+k')
  await l('.command-search input').fill('项目协议价')
  await p.keyboard.press('Enter')
  await l('.agreement').waitFor()
  await l('.agreement input[type=number]').fill('80')
  await b('预览影响').click()
  await l('.agreement-impact').waitFor()
  assert.equal(await b('确认发布协议价').isDisabled(), true)
  await shot('deal-review')
  for (const input of await l('.agreement-ack input').all()) await input.check()
  assert.equal(await b('确认发布协议价').isEnabled(), true)
  await b('返回修改').click()
  await l('.agreement input[type=number]').waitFor()
  await b('关闭').click()
  await go('admin/routing/claude-sonnet-4', '.routing-layout')
  await p
    .getByRole('button', { name: /智能优选.*综合/ })
    .first()
    .click()
  await l('.route-forecast').waitFor()
  await p.getByLabel('学习常用输出长度', { exact: true }).last().press('Space')
  await l('.route-picks button').last().click()
  await p.waitForFunction(() => document.querySelector('.route-forecast')?.innerText.includes('P75'))
  await shot('adaptive-routing')
  await p.getByLabel('同一会话优先沿用线路', { exact: true }).last().press('Space')
  await l('.route-last .pick-trigger').click()
  await p.getByRole('option', { name: /星河/ }).first().click()
  await l('.route-last')
    .getByText(/超出容差/)
    .first()
    .waitFor()
  await l('.route-last span').first().click()
  await shot('session-routing')
  await l('.network-node').first().locator('button').last().click()
  await p.getByText('故障演练', { exact: true }).first().waitFor()
  await b('全部恢复').click()
  await go('admin/prices', '[data-layout=price]')
  await wh(1280, 800)
  await check()
})

test('operator desktop · compare prices offline, view vendor balances and copy a Realtime client without upstream traffic', async (t) => {
  const app = await fresh(t)
  const { root } = app
  const channels = await Promise.all(
    [
      ['兼容服务', 'https://api.example.com/v1'],
      ['DeepSeek 线上', 'https://api.deepseek.com/v1'],
      ['Kimi 试用', 'https://api.moonshot.cn/v1'],
      ['OpenRouter 团队', 'https://openrouter.ai/api/v1'],
    ].map(([name, url]) =>
      root.ok('channels', { name, provider: 'openai', apiKey: 'unused-local-provider-credential', url }),
    ),
  )
  await root.ok('models/publish', {
    models: [
      {
        name: 'voice-demo',
        kind: 'realtime',
        rate: { mode: 'request', each: '0.01' },
        lanes: [{ channel: channels[0].id, upstream: 'voice' }],
      },
      {
        name: 'writer-demo',
        kind: 'chat',
        rate: { mode: 'tokens', input: '2', output: '8' },
        lanes: [{ channel: channels[0].id, upstream: 'writer' }],
      },
    ],
  })
  const { p, l, b, go, check, shot, wh } = await openBrowser(t, app, 'channels')
  const external = []
  p.on('websocket', (ws) => external.push(ws.url()))
  p.on('request', (r) => {
    if (
      /(balances\/check|pricing\/(submit|catalog)|\/api\/play|\/v1\/realtime|\/pricing\/preview)/.test(
        r.url(),
      ) ||
      (new URL(r.url()).origin !== app.url && r.url().startsWith('https:'))
    )
      external.push(new URL(r.url()).pathname)
  })
  await b('上游余额').click()
  await l('.vb-filters').waitFor()
  assert.equal(await l('.vb-filters button').count(), 4)
  await shot('vendor-balances')
  await b('关闭').click()
  await go('admin/prices', '[data-layout=price]')
  await b('单价换算').click()
  let box = l('.convert-workspace')
  await box.getByText('CNY 人民币', { exact: true }).click()
  const choose = async (label, name) => {
    const picker = p
      .locator('.picker-root')
      .filter({ has: p.locator('[aria-label="' + label + '"]') })
      .last()
    if (await picker.count()) await picker.locator('button').first().click()
    else await box.locator('.picker-root button').first().click()
    const x = p.getByRole('option', { name, exact: true })
    if (await x.count()) await x.last().click()
    else await p.getByText(name, { exact: true }).last().click()
  }
  await choose('报价单位', '每千 tokens')
  await box.getByText('目标毛利率', { exact: true }).click()
  const inp = async (label, value) => box.locator('input[aria-label="' + label + '"]').fill(value)
  await inp('1 USD 兑换 CNY', '7')
  await inp('原报价 输入 · 未命中', '0.007')
  await inp('原报价 输出', '0.014')
  await inp('原报价 缓存读取', '0.0014')
  await inp('目标毛利率', '20')
  await box.getByText('标准成本', { exact: true }).click()
  assert.equal((await box.locator('tbody .convert-sale').first().innerText()).trim(), '1.25')
  await shot('convert-cny')
  await b('带入价格试算').click()
  await p.getByText('本次换算 · 建议售价', { exact: true }).first().waitFor()
  await p.keyboard.press('Escape')
  await b('导入报价 / 比价').click()
  await l('.quote-source input[type=file]')
    .first()
    .setInputFiles({
      name: 'catalog.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          data: [{ id: 'writer-demo', pricing: { prompt: '0.000001', completion: '0.000004' } }],
        }),
      ),
    })
  const select = p.getByLabel('选择 writer-demo', { exact: true })
  await select.waitFor()
  await select.check()
  await l('.quote-submit input').check()
  assert.equal(await b('预览影响').isEnabled(), true)
  await p.getByRole('textbox', { name: '加价率', exact: true }).fill('15')
  assert.equal(await b('预览影响').isDisabled(), true)
  await shot('price-review-list')
  await p.keyboard.press('Escape')
  await go('admin/lab/voice-demo', '.rt-client')
  await p.getByText('语音回复', { exact: true }).first().click()
  await l('.rt-client .rt-command button').last().click()
  const code = await p.evaluate(() => navigator.clipboard.readText())
  assert.ok(code.includes('process.env.NICEAPI_KEY') && code.includes('response.output_audio.delta'))
  assert.ok(code.includes('/v1/realtime?model=voice-demo'))
  assert.ok(!code.includes('unused-local-provider-credential'))
  await shot('realtime-desktop')
  await wh(390, 840)
  await check()
  assert.deepEqual(external, [])
  assert.equal((await root.ok('logs')).rows.length, 0)
})

test('desktop · self-service key statistics and an isolated external status observation', async (t) => {
  const { fixture } = await import('../provider.js')
  const mock = await fixture()
  t.after(mock.close)
  const app = await fresh(t, { NICEAPI_ALLOW_ORIGINS: mock.url })
  const root = app.root
  const lane = await root.ok('channels', {
    name: 'private node',
    url: mock.url + '/ok/v1',
    provider: 'openai',
    apiKey: 'isolated-only',
  })
  const model = 'sample-writer'
  await root.ok('models/publish', {
    models: [
      {
        name: model,
        rate: { mode: 'free' },
        maxOutput: 256,
        lanes: [{ channel: lane.id, upstream: 'private-upstream' }],
      },
    ],
  })
  const key = await root.ok('keys', {
    name: 'private key',
    project: 'default',
    budget: '3',
    windows: { week: '1' },
  })
  for (let i = 0; i < 2; i++) {
    const response = await app.call('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key.token, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'fixture' }], max_tokens: 80 }),
    })
    await response.arrayBuffer()
    assert.equal(response.status, 200)
  }
  const change = {
    action: 'settings',
    enabled: true,
    title: '服务状态',
    services: [{ model, label: '文本对话' }],
  }
  const { revision } = await root.ok('status-page/preview', { version: 0, change })
  await root.ok('status-page/publish', { version: 0, change, confirmed: true, revision })
  const { p, l, b, go, check, shot, wh } = await openBrowser(t, app, 'settings/status')
  await b('接入观测').click()
  const info = {
    heartbeatList: {
      17: [
        { time: new Date(Date.now() - 48000).toISOString(), status: 0 },
        { time: new Date(Date.now() - 4000).toISOString(), status: 1, msg: 'never-forward-heartbeat' },
      ],
    },
    uptimeList: { '17_24': 0.992 },
  }
  const posts = []
  p.on('request', (r) => {
    if (r.method() === 'POST') posts.push(r.postData() || '')
  })
  await l('.kuma-source input[type=file]').setInputFiles({
    name: 'heartbeat.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(info)),
  })
  await l('.kuma-binding .pick-trigger').first().click()
  await p.getByRole('option', { name: '监控 #17' }).first().click()
  await l('.kuma-binding .kuma-result').first().waitFor()
  await p
    .getByRole('button', { name: /预览站外观测/ })
    .last()
    .click()
  await l('[role=dialog] .kuma-line').waitFor()
  await b('确认公开').click()
  await l('[role=dialog]').waitFor({ state: 'hidden' })
  assert.ok(!posts.some((x) => x.includes('never-forward-heartbeat')))
  await p.context().clearCookies()
  await p.goto('about:blank')
  await go('status', '.kuma-line')
  assert.match(await l('.kuma-line').innerText(), /99\.20%/)
  assert.doesNotMatch(await l('body').innerText(), /private-upstream|never-forward|#17|private node/)
  await shot('kuma-status')
  await go('quota', '.quota-form input')
  let sent = false
  p.on('request', (r) => {
    if (new URL(r.url()).pathname === '/v1/usage/key')
      sent ||= r.method() === 'GET' && !r.url().includes('?') && !r.headers().cookie
  })
  await l('.quota-form input').fill(key.token)
  await b('查询用量').click()
  await l('.quota-result .quota-column').first().waitFor()
  assert.ok(sent)
  assert.equal(await l('.quota-column').count(), 7)
  assert.equal(await p.getByRole('tab', { name: '请求', exact: true }).getAttribute('aria-selected'), 'true')
  assert.match(await l('.quota-detail').innerText(), /2/)
  await p.getByRole('tab', { name: 'Tokens', exact: true }).click()
  assert.doesNotMatch(await l('.quota-result').innerText(), /private key|private node|nk_/)
  assert.equal(
    await p.evaluate(
      (v) =>
        [
          JSON.stringify(localStorage),
          JSON.stringify(sessionStorage),
          document.documentElement.outerHTML,
        ].some((x) => x.includes(v)),
      key.token,
    ),
    false,
  )
  await shot('quota-trend')
  await l('.quota-model button').first().click()
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), model)
  await wh(390, 840)
  await check()
  await b('清除结果').click()
  await l('.quota-form').waitFor()
  assert.equal(await l('.quota-form input').inputValue(), '')
  assert.equal(await l('.quota-result').count(), 0)
})

test('desktop · import a group price without changing sale prices or making a provider call', async (t) => {
  const app = await launch(t, scratch(t), {}, ['--demo'])
  const { p, l, b, go, shot, wh, check } = await openBrowser(t, app, '', 2)
  const external = []
  p.on('request', (r) => {
    const u = new URL(r.url())
    if (u.origin !== app.url || /pricing\/(submit|catalog)|\/api\/play|\/v1\/tools/.test(u.pathname))
      external.push(u.pathname)
  })
  await go('admin/prices', '[data-layout=price]')
  await b('导入报价 / 比价').click()
  await l('.quote-source textarea').fill(
    JSON.stringify({
      success: true,
      group_ratio: { normal: 1, club: 0.8 },
      data: [
        {
          model_name: 'claude-demo',
          quota_type: 0,
          model_ratio: 1,
          completion_ratio: 3,
          cache_ratio: 0.1,
          create_cache_ratio: 1.25,
          enable_groups: ['normal', 'club'],
        },
        { model_name: 'fixed-demo', quota_type: 1, model_price: 0.025, enable_groups: ['all'] },
        {
          model_name: 'custom',
          quota_type: 0,
          model_ratio: 1,
          completion_ratio: 2,
          billing_mode: 'tiered_expr',
          enable_groups: ['club'],
        },
      ],
    }),
  )
  await b('解析并比价').click()
  await p.getByText('迁入报价', { exact: true }).first().waitFor()
  assert.equal(await b('换算并比价').isDisabled(), true)
  const choose = async (label, name) => {
    const picker = p
      .locator('.picker-root')
      .filter({ has: p.locator('[aria-label="' + label + '"]') })
      .last()
    await picker.locator('button').first().click()
    await p.getByRole('option', { name }).last().click()
  }
  await choose('计价分组', /club/)
  await p.getByText('已核对源站每美元额度、适用分组及倍率，继续比价').last().click()
  await b('换算并比价').click()
  await l('.quote-directory tbody tr').first().waitFor()
  const table = await l('.quote-directory').last().innerText()
  assert.match(table, /1\.6 \/ 4\.8/)
  assert.match(table, /0\.16 \/ 2/)
  assert.match(table, /0\.02 \/ 次/)
  assert.match(table, /表达式/)
  assert.equal(await l('.quote-directory tbody').getByRole('button', { name: '试算' }).count(), 2)
  await shot('migration')
  await wh(390, 840)
  await check()
  await wh(1440, 900)
  await p.keyboard.press('Escape')
  await go('admin/models')
  await b('接入模型').click()
  const box = l('[role=dialog]').last()
  await choose('模型类型', '联网搜索 · DeepSeek')
  assert.equal(await box.locator('input').first().inputValue(), 'deepseek-search')
  assert.match(await box.innerText(), /api\.deepseek\.com/)
  await choose('模型类型', '网页提取 · DeepSeek')
  assert.equal(await box.locator('input').first().inputValue(), 'deepseek-fetch')
  await choose('模型类型', 'Responses')
  await box
    .locator('summary')
    .filter({ hasText: /上下文压缩/ })
    .click()
  const compact = box.getByLabel('允许上下文压缩', { exact: true }).first()
  await compact.focus()
  await p.keyboard.press('Space')
  assert.equal(await compact.isChecked(), true)
  assert.match(await box.innerText(), /原生 Responses/)
  await check()
  assert.deepEqual(external, [])
})
