import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { fresh, launch, password, env, scratch, binary } from './lab.mjs'

const canonical = (obj) =>
  Buffer.from(
    Object.keys(obj)
      .sort()
      .filter((k) => k !== 'sign' && k !== 'sign_type' && obj[k] !== '')
      .map((k) => k + '=' + obj[k])
      .join('&'),
  )
const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
const pid = '90021'
const gateway = 'https://payment.example.test'
const host = 'wallet.example.test'
const project = 'default'
const tier = { price: 780, credit: '1', bonus: '0.000000001' }
const template = { project, enabled: true, version: 0, gateway, methods: ['wxpay', 'alipay'], tiers: [tier] }

test('EPay draft and stale catalog can never enable payments without merchant configuration', async (t) => {
  const { root: a } = await fresh(t)
  await a.ok('projects/default', { name: 'Local', version: 1, prepaid: true })
  await a.expect(409, 'epay/catalog', template)
  const draft = await a.ok('epay/catalog', { ...template, enabled: false })
  assert.equal(draft.enabled, false)
  await a.expect(409, 'epay/catalog', { ...template, enabled: false })
  await a.expect(404, 'epay/start', {})
})

for (const mode of ['test', 'live'])
  test('EPay v2 ' + mode + ' quotes, authenticated notification and one credit', async (t) => {
    const first = await fresh(t)
    const root = first.root
    await root.ok('projects/default', { name: 'Local', version: 1, prepaid: true })
    const pass = password()
    await root.ok('users', { name: 'payer', password: pass, project, role: 'member' })
    const member = first.client()
    await member.ok('login', { name: 'payer', password: pass })
    const admin = root.headers()
    const user = member.headers()
    await first.close()
    const merchant = pair(),
      platform = pair()
    const opts = {
      NICEAPI_ORIGIN: 'https://' + host,
      NICEAPI_EPAY_MODE: mode,
      NICEAPI_EPAY_ORIGIN: gateway,
      NICEAPI_EPAY_PID: pid,
      NICEAPI_EPAY_PRIVATE_KEY: merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      NICEAPI_EPAY_PLATFORM_KEY: platform.publicKey
        .export({ type: mode === 'test' ? 'spki' : 'pkcs1', format: 'pem' })
        .toString(),
    }
    const site = await launch(t, first.dir, opts)
    const send = (path, data, headers = user) =>
      new Promise((ok, fail) => {
        const req = request(
          site.url + path,
          {
            method: data ? 'POST' : 'GET',
            headers: { host, 'content-type': 'application/json', ...headers },
          },
          (resp) => {
            let s = ''
            resp.on('data', (b) => (s += b))
            resp.on('end', () => {
              if (s.includes('PRIVATE KEY') || s.includes('PUBLIC KEY'))
                return fail(Error('Unexpected key material'))
              ok({
                status: resp.statusCode,
                body: resp.headers['content-type']?.includes('application/json') ? JSON.parse(s) : s,
                location: resp.headers.location,
              })
            })
          },
        )
        req.on('error', fail)
        req.end(data && JSON.stringify(data))
      })
    const req = async (api, body, who = user, status = 200) => {
      const r = await send('/api/' + api, body, who)
      assert.equal(r.status, status, api + ' ' + r.status + ' ' + (r.body?.error?.code || ''))
      return r.body
    }
    await req('epay/catalog', { ...template, mode }, user, 403)
    await req('epay/catalog', { ...template, mode }, admin)
    const offer = (await req('wallet?compact=1')).epay
    assert.equal(offer.enabled, true)
    assert.equal(offer.callback, undefined)
    assert.equal(offer.account, undefined)
    const quote = {
      ...offer.tiers[0],
      project,
      mode,
      gateway,
      payType: 'wxpay',
      version: offer.version,
      intent: password(),
    }
    await req('epay/start', { ...quote, price: 1 }, user, 409)
    const order = await req('epay/start', quote)
    assert.equal(order.id, (await req('epay/start', quote)).id)
    const url = new URL(order.url),
      submitted = Object.fromEntries(url.searchParams)
    assert.equal(url.origin, gateway)
    assert.equal(url.pathname, '/api/pay/submit')
    assert.equal(submitted.money, '7.80')
    assert.equal(submitted.out_trade_no, order.id)
    assert.ok(
      verify('sha256', canonical(submitted), merchant.publicKey, Buffer.from(submitted.sign, 'base64')),
    )
    const back = await send(new URL(submitted.return_url).pathname + '?trade_status=TRADE_SUCCESS')
    assert.equal(back.location, '/#/work/wallet/' + order.id)
    const notification = (changes = {}, repeat = false) => {
      const f = {
        pid,
        type: 'wxpay',
        trade_no: 'T980099991',
        out_trade_no: order.id,
        trade_status: 'TRADE_SUCCESS',
        money: '7.80',
        timestamp: Math.floor(Date.now() / 1000),
        sign_type: 'RSA',
        optional: '',
        extension: '新字段',
        ...changes,
      }
      f.sign = sign('sha256', canonical(f), platform.privateKey).toString('base64')
      return send('/webhooks/epay?' + new URLSearchParams(f) + (repeat ? '&pid=' + pid : ''), null, {})
    }
    assert.equal((await notification({ money: '1.00' })).status, 409)
    assert.equal((await notification({ timestamp: '1' })).status, 400)
    assert.equal((await notification({ trade_status: 'WAIT' })).status, 400)
    assert.equal((await notification({}, true)).status, 400)
    assert.equal((await req('wallet')).wallet.balance, 0)
    const seen = await Promise.all([notification(), notification(), notification()])
    assert.ok(seen.every((r) => r.status === 200 && r.body === 'success'))
    const id = order.id
    const row = (await req('finance/orders?id=' + id + '&mine=1')).rows[0]
    assert.equal(row.currency, 'CNY')
    assert.equal(row.price, 780)
    assert.equal(row.status, mode === 'test' ? 'test' : 'settled')
    assert.equal((await req('wallet')).wallet.balance, mode === 'test' ? 0 : 1000000001)
    const other = await req('epay/start', { ...quote, intent: password() })
    assert.equal((await notification({ out_trade_no: other.id })).status, 409)
    assert.equal((await req('wallet')).wallet.balance, mode === 'test' ? 0 : 1000000001)
    await site.close()
    const dirs = scratch(t)
    const backup = join(dirs, 'check'),
      restored = join(dirs, 'restore')
    const run = (dir, ...args) =>
      execFileSync(binary, args, { env: env(dir), stdio: 'pipe', windowsHide: true })
    run(first.dir, '--check')
    run(first.dir, '--backup', backup)
    run(first.dir, '--verify', backup)
    run(first.dir, '--restore', backup, restored, join(first.dir, 'master.key'))
    run(restored, '--check')
    const db = new DatabaseSync(join(restored, 'niceapi.sqlite'))
    try {
      assert.equal(db.prepare('SELECT status FROM deposits WHERE id=?').get(other.id).status, 'review')
      assert.equal(db.prepare("SELECT count(*) n FROM config WHERE key GLOB 'backup:payment:*'").get().n, 1)
      assert.equal(
        db.prepare("SELECT value->>'enabled' enabled FROM config WHERE key='commerce:epay:default'").get()
          .enabled,
        0,
      )
      db.prepare("UPDATE config SET value=json_set(value,'$.credit',0) WHERE key=?").run(
        'epay:order:' + other.id,
      )
    } finally {
      db.close()
    }
    assert.throws(() => run(restored, '--check'))
  })
