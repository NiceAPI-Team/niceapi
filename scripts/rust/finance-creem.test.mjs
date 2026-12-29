import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { request } from 'node:http'
import { createHmac } from 'node:crypto'
import { fresh, launch, clone, password } from './lab.mjs'

// Neither test creates an external checkout. All keys are disposable fixtures,
// and the only HTTP transport used below is the loopback test gateway.
const project = 'default'
const tier = {
  name: 'Starter',
  product: 'prod_local',
  currency: 'EUR',
  price: 1200,
  credit: '14',
  bonus: '1.000000001',
}
test('fixed wallet offers stay private by default, validate independent currency and wallet amounts', async (t) => {
  const site = await fresh(t),
    a = site.root
  await a.ok('projects/default', { name: 'Studio', version: 1, prepaid: true })
  const name = 'guest',
    pw = password(),
    user = site.client()
  await a.ok('users', { name, password: pw, project, role: 'member' })
  await user.ok('login', { name, password: pw })
  const draft = { project, version: 0, tiers: [tier], enabled: false }
  await a.expect(404, 'creem/start', {})
  await user.expect(403, 'creem/catalog', draft)
  await a.expect(409, 'creem/catalog', { ...draft, enabled: true, mode: 'live' })
  await a.expect(400, 'creem/catalog', { ...draft, tiers: [tier, tier] })
  for (const change of [
    { price: 0 },
    { price: 4.5 },
    { currency: 'FOO' },
    { product: '../id' },
    { bonus: '-1' },
    { credit: '1000000' },
  ]) {
    await a.expect(400, 'creem/catalog', { ...draft, tiers: [{ ...tier, ...change }] })
  }
  const proposal = await a.ok('creem/catalog', draft)
  assert.equal(proposal.tiers[0].credit, 14_000_000_000)
  assert.equal(proposal.tiers[0].bonus, 1_000_000_001)
  assert.equal((await user.ok('wallet?compact=1')).creem, null)
  assert.equal((await a.ok('wallet?compact=1')).creem.enabled, false)
  await a.expect(409, 'creem/catalog', draft)
})
test('in-process signed Creem callback, quarantined mismatch, confirmed refund review and idempotent sync', async (t) => {
  const first = await fresh(t),
    a = first.root
  await a.ok('projects/default', { name: 'Studio', version: 1, prepaid: true })
  const user = first.client(),
    name = 'payer',
    pw = password()
  const { id } = await a.ok('users', { name, password: pw, project, role: 'member' })
  await user.ok('login', { name, password: pw })
  const admin = a.headers(),
    member = user.headers()
  await first.close()
  const db = new DatabaseSync(join(first.dir, 'niceapi.sqlite'))
  const orders = ['nco_creemLocalA', 'nco_creemLocalB']
  try {
    for (const order of orders) {
      db.prepare(
        "INSERT INTO deposits(id,project,applicant,intent,created,updated,amount,method,status,note) VALUES(?,'default',?,?,1,1,15000000001,'creem','checkout','Starter')",
      ).run(order, id, 'intent-' + order)
      db.prepare(
        "INSERT INTO finance_creem_orders(deposit,mode,product,currency,price,credit,bonus,version,requested,state) VALUES(?,'live','prod_local','EUR',1200,14000000000,1000000001,1,1,'requested')",
      ).run(order)
    }
  } finally {
    db.close()
  }
  const secret = password(),
    apiKey = 'creem_live_' + password(),
    host = 'wallet.example.test'
  const svc = await launch(t, first.dir, {
    NICEAPI_ORIGIN: 'https://' + host,
    NICEAPI_CREEM_MODE: 'live',
    NICEAPI_CREEM_WEBHOOK_SECRET: secret,
    NICEAPI_CREEM_KEY: apiKey,
  })
  const send = (path, body, headers = {}) =>
    new Promise((ok, no) => {
      const requestBody = typeof body === 'string' ? body : body && JSON.stringify(body)
      const req = request(
        svc.url + path,
        { method: body ? 'POST' : 'GET', headers: { host, 'content-type': 'application/json', ...headers } },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString()
            if (raw.includes(secret) || raw.includes(apiKey))
              return no(new Error('response exposed environment material'))
            try {
              ok({ status: res.statusCode, data: JSON.parse(raw) })
            } catch {
              no(new Error('unexpected response ' + res.statusCode))
            }
          })
        },
      )
      req.on('error', no)
      req.end(requestBody)
    })
  const callback = (value, extra = '') => {
    const raw = JSON.stringify(value, null, 2)
    return send('/webhooks/creem', raw + extra, {
      'creem-signature': createHmac('sha256', secret).update(raw).digest('hex'),
    })
  }
  const catalog = { project, enabled: true, mode: 'live', version: 0, tiers: [tier] }
  assert.equal((await send('/api/creem/catalog', catalog, admin)).status, 200)
  const quote = (await send('/api/wallet?compact=1', null, member)).data.creem
  assert.equal(quote.enabled, true)
  assert.equal(quote.callback, undefined)
  const settings = (await send('/api/wallet?compact=1', null, admin)).data.creem
  assert.equal(settings.callback, 'https://' + host + '/webhooks/creem')
  assert.equal(quote.tiers[0].price, 1200)
  assert.equal(
    (
      await send(
        '/api/creem/start',
        { project, ...quote.tiers[0], price: 1, mode: 'live', version: 1, intent: password() },
        member,
      )
    ).status,
    409,
  )
  const paid = (index = 0) => ({
    eventType: 'checkout.completed',
    id: 'evt_checkout_' + index,
    object: {
      id: 'ch_' + orders[index],
      object: 'checkout',
      mode: 'prod',
      request_id: orders[index],
      metadata: { niceapi_order: orders[index] },
      status: 'completed',
      units: 1,
      product: { id: 'prod_local' },
      order: {
        id: 'ord_' + index,
        mode: 'prod',
        product: 'prod_local',
        status: 'paid',
        type: 'onetime',
        currency: 'EUR',
        amount: 1200,
        tax_amount: 200,
        amount_due: 1400,
        amount_paid: 1400,
        transaction: 'tran_' + index,
        fx_currency: 'USD',
        fx_amount_due: 1530,
        fx_amount_paid: 1530,
      },
    },
  })
  const bad = paid(1)
  bad.object.order.amount_paid = 2
  assert.equal((await callback(bad)).status, 200)
  assert.equal((await callback(paid(1))).status, 200)
  assert.equal((await send('/api/wallet', null, admin)).data.wallet.balance, 0)
  assert.equal((await callback(paid(), ' ')).status, 400)
  const wrong = paid()
  wrong.object.mode = 'test'
  assert.equal((await callback(wrong)).status, 409)
  const notifications = await Promise.all([callback(paid()), callback(paid()), callback(paid())])
  assert.ok(notifications.every((r) => r.status === 200 && r.data.received))
  const sync = await send('/api/creem/sync', { id: orders[0] }, member)
  assert.equal(sync.data.status, 'settled')
  assert.equal((await send('/api/wallet', null, admin)).data.wallet.balance, 15_000_000_001)
  const refund = {
    id: 'evt_refund',
    eventType: 'refund.created',
    object: {
      id: 'ref_approved',
      mode: 'prod',
      status: 'succeeded',
      refund_amount: 1530,
      refund_currency: 'USD',
      transaction: { id: 'tran_0', order: 'ord_0' },
      checkout: { id: 'ch_' + orders[0] },
    },
  }
  assert.equal((await callback(refund)).status, 200)
  assert.equal((await callback({ ...refund, id: 'evt_resend' })).status, 200)
  const review = (await send('/api/finance/orders?status=open&method=creem', null, admin)).data
  assert.equal(review.rows.length, 2)
  const detail = '/api/finance/orders?id=' + orders[0]
  const before = (await send(detail, null, member)).data.rows[0]
  assert.equal(before.cases, undefined)
  assert.equal(before.openCases, 1)
  assert.equal(before.paidCurrency, 'USD')
  assert.equal(before.paid, 1530)
  const task = (await send(detail, null, admin)).data.rows[0].cases[0]
  const decision = { id: task.id, order: orders[0], confirmed: true, decision: 'merchant notice verified' }
  assert.equal((await send('/api/creem/review', decision, member)).status, 403)
  assert.equal((await send('/api/creem/review', decision, admin)).status, 200)
  assert.equal((await send('/api/creem/review', decision, admin)).data.repeated, true)
  const final = (await send('/api/finance/summary?audit=1', null, admin)).data
  assert.equal(final.wallet.balance, 15_000_000_001)
  assert.equal(final.statement.count, 1)
  assert.deepEqual(
    final.checks.filter((c) => !c.ok),
    [],
  )
  await svc.close()
  const after = new DatabaseSync(join(first.dir, 'niceapi.sqlite'), { readOnly: true })
  try {
    for (const table of ['finance_creem_orders', 'finance_creem_cases', 'config', 'audit']) {
      const raw = JSON.stringify(after.prepare('SELECT * FROM ' + table).all())
      assert.ok(!raw.includes(apiKey) && !raw.includes(secret))
    }
  } finally {
    after.close()
  }
  clone(first.dir, join(first.dir, 'backup-copy'))
})
