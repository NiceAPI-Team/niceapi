// Isolated WebAuthn test. The browser's .invalid origin is fulfilled only by a
// loopback gateway. The virtual authenticator never touches the OS keychain.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { launch, scratch, password } from './lab.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
test('desktop · register a passkey, sign in without account discovery, rename and revoke', async (t) => {
  const origin = 'https://login.example.invalid',
    host = new URL(origin).host
  const svc = await launch(t, scratch(t), { NICEAPI_ORIGIN: origin })
  const secret = password()
  const browser = await chromium.launch({
    executablePath: process.env.NICEAPI_CHROMIUM || undefined,
    headless: true,
  })
  t.after(() => browser.close())
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  const headers = { 'x-niceapi': '1', origin, host }
  const start = await ctx.request.post(svc.url + '/api/setup', {
    headers,
    data: { token: svc.setup, name: 'Operator', password: secret },
    maxRedirects: 0,
  })
  assert.equal(start.status(), 200)
  await ctx.clearCookies()
  const errors = []
  await ctx.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url())
    if (u.origin !== origin) {
      errors.push('unexpected destination')
      return route.abort()
    }
    const h = { ...(await req.allHeaders()), host, 'accept-encoding': 'identity' }
    delete h['content-length']
    const response = await ctx.request.fetch(svc.url + u.pathname + u.search, {
      method: req.method(),
      headers: h,
      data: req.postDataBuffer() ?? undefined,
      maxRedirects: 0,
    })
    if (response.status() >= 400) errors.push(response.status() + ' ' + u.pathname)
    await route.fulfill({ response })
  })
  const p = await ctx.newPage()
  const cdp = await ctx.newCDPSession(p)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  p.setDefaultTimeout(12500)
  p.on('pageerror', (e) => errors.push(e.name))
  const button = (name) => p.getByRole('button', { name, exact: true }).last()
  const fill = (name, value) => p.getByLabel(name, { exact: true }).last().fill(value)
  const go = (path) => p.goto(origin + '/#/' + path)
  const shot = async (name) => {
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
    assert.equal(
      await p.locator('input[type=password]').evaluateAll((nodes) => nodes.some((v) => v.value)),
      false,
    )
    if (process.env.NICEAPI_SCREENSHOTS)
      await p.screenshot({
        path: join(process.env.NICEAPI_SCREENSHOTS, 'auth-' + name + '.png'),
        animations: 'disabled',
      })
  }
  const current = () => p.locator('input[name="current"]').last().fill(secret)
  try {
    await go('login')
    await fill('用户名', 'Operator')
    await fill('密码', secret)
    await button('登录').click()
    await p.locator('.deskbar').waitFor()
    await go('admin/profile/security')
    await button('添加通行密钥').click()
    await fill('密钥名称', '办公电脑')
    await shot('add')
    await current()
    await button('验证并添加').click()
    await button('管理通行密钥').waitFor()
    await ctx.clearCookies()
    await go('login')
    await p.reload()
    await button('使用通行密钥登录').waitFor()
    await shot('login')
    await button('使用通行密钥登录').click()
    await p.locator('.deskbar').waitFor()
    await go('admin/profile/security')
    await button('管理通行密钥').click()
    await button('重命名').click()
    await fill('密钥名称', '工作用笔记本')
    await current()
    await button('保存名称').click()
    await button('管理通行密钥').click()
    await p.getByText('工作用笔记本', { exact: true }).first().waitFor()
    await shot('devices')
    await button('撤销').click()
    await current()
    await button('确认撤销').click()
    await button('添加通行密钥').waitFor()
    assert.deepEqual(errors, [])
  } catch (e) {
    t.diagnostic(
      JSON.stringify({
        errors,
        url: new URL(p.url()).hash.slice(0, 46),
        labels: await p.locator('input').evaluateAll((list) => list.map((x) => x.name)),
        alert: (await p.locator('[role=alert], .hint-red, .tone-red').allTextContents()).map((x) =>
          x.slice(0, 70),
        ),
      }),
    )
    throw e
  }
})
