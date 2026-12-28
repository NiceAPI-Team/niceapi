// Optional browser smoke tests. Never connect to a running installation.
import test from 'node:test'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { launch, scratch } from './lab.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')

test('private demo · role navigation, picker, mobile lab, preview boundary and batch receipts', async (t) => {
  const app = await launch(t, scratch(t), {}, ['--demo'])
  const browser = await chromium.launch({
    executablePath: process.env.NICEAPI_CHROMIUM || undefined,
    headless: true,
  })
  try {
    const open = async (idx) => {
      const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1360, height: 890 } })
      page.setDefaultTimeout(12000)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.name))
      const button = (name) => page.getByRole('button', { name, exact: true }).last()
      const go = async (path) => {
        await page.goto(app.url + '#/' + path)
      }
      await page.goto(app.url)
      await button('登录').click()
      await page.locator('.identity-option').nth(idx).click()
      await page.locator('.deskbar').waitFor()
      return { page, go, button, errors }
    }
    const { page: p, go, button, errors } = await open(0)
    await go('work/play')
    await button('接口调试').click()
    await button('使用临时演示密钥').click()
    await button('预估并检查').waitFor()
    const seen = []
    p.on('request', (r) => {
      const url = new URL(r.url())
      if (url.pathname.startsWith('/v1/'))
        seen.push({ path: url.pathname, origin: url.origin, method: r.method() })
    })
    await button('预估并检查').click()
    await button('确认发送').click()
    await button('下载响应').waitFor()
    assert.match(await p.locator('.lab-result').first().innerText(), /embedding/)
    await button('核对本次收据').click()
    await p.locator('.lab-result').nth(1).waitFor()
    assert.ok(seen.some((r) => r.path === '/v1/requests/by-idempotency-key'))
    await p.locator('.pick-trigger').first().click()
    await p.locator('.pick-pop').getByText('sample/transcription', { exact: true }).first().click()
    await p
      .getByLabel('选择音频文件', { exact: true })
      .setInputFiles({ name: 'test.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(20480) })
    const preview = p.waitForRequest((r) => r.url().endsWith('/v1/estimate'))
    await button('预估并检查').click()
    const req = await preview
    assert.ok(req.postDataBuffer().length < 500)
    assert.equal(req.postDataJSON().endpoint, 'transcription')
    assert.equal((await req.allHeaders()).cookie, undefined)
    await button('确认发送').waitFor()
    assert.ok(!seen.some((r) => r.path.includes('/transcriptions')))
    await p.setViewportSize({ width: 390, height: 844 })
    assert.equal(await p.locator('body').evaluate((b) => b.scrollWidth), 390)
    const upload = p.waitForRequest((r) => r.url().endsWith('/audio/transcriptions'))
    await button('确认发送').click()
    assert.ok(Number((await (await upload).allHeaders())['content-length']) > 20480)
    await button('下载响应').waitFor()
    assert.match(await p.locator('.lab-result').first().innerText(), /演示转写结果/)
    await button('断开密钥').click()
    await button('进入接口调试').waitFor()
    await button('返回模型体验').click()
    await button('批处理').click()
    await button('使用临时演示密钥').click()
    await button('填入示例').click()
    await button('上传并预估').click()
    await button('确认提交').click()
    await button('下载结果').waitFor({ timeout: 25000 })
    const downloaded = p.waitForEvent('download')
    await button('下载结果').click()
    const lines = (await readFile(await (await downloaded).path(), 'utf8')).trim().split('\n').map(JSON.parse)
    assert.equal(lines.length, 3)
    assert.ok(lines.every((x) => x.response?.body?.choices?.[0]?.message?.content))
    assert.ok(seen.every((r) => r.origin === app.url))
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.url })
    await go('work/models')
    await p.locator('.connect-copy.base').first().click()
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), app.url + '/v1')
    const model = p.locator('.catalog-card').first()
    const name = await model.locator('.catalog-id strong').innerText()
    await model.locator('.model-actions .connect-copy').first().click()
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), name)
    await model.locator('.model-actions .connect-copy').nth(1).click()
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), app.url + '/v1/chat/completions')
    for (const path of ['work/keys', 'work/wallet']) {
      await go(path)
      await p.locator('tbody tr').first().waitFor()
      assert.equal(await p.locator('body').evaluate((b) => b.scrollWidth), 390)
    }
    assert.deepEqual(errors, [])
    await p.close()
    const viewer = await open(3)
    await viewer.go('work/lab')
    await viewer.page.getByText('只读成员无法发起调用', { exact: true }).waitFor()
    assert.equal(await viewer.button('使用临时演示密钥').count(), 0)
    assert.deepEqual(viewer.errors, [])
    await viewer.page.close()
    const admin = await open(2)
    await admin.go('admin/accounts')
    await admin.page.getByRole('heading', { name: '用户管理', exact: true }).first().waitFor()
    await admin.page.setViewportSize({ width: 390, height: 850 })
    await admin.go('admin/prices')
    await admin.page
      .locator('tbody tr')
      .filter({ hasText: 'deepseek-chat' })
      .getByRole('button', { name: '调整价格' })
      .click()
    await admin.page.locator('.price-presets .pick-trigger').click()
    await admin.page.getByRole('option', { name: /DeepSeek Flash/ }).click()
    await admin.button('预览影响').click()
    const totals = admin.page.locator('.rate-totals')
    await totals.waitFor()
    assert.match(await totals.innerText(), /0\.000924/)
    assert.match(await totals.innerText(), /0\.001848/)
    assert.equal(await admin.page.locator('body').evaluate((b) => b.scrollWidth), 390)
    assert.deepEqual(admin.errors, [])
  } finally {
    await browser.close()
  }
})
