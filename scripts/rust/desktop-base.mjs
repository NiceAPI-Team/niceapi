import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const { chromium } = createRequire(import.meta.url)('playwright')
export async function openBrowser(t, app, admin = '', role = 0) {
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
