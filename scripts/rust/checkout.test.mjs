import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { request } from 'node:http'
import { createHmac } from 'node:crypto'
import { fresh, launch, password } from './lab.mjs'

test('raw checkout webhook operations remain isolated by environment, amount and session', async (t) => {
  const first = await fresh(t),
    a = first.root
  await a.ok('projects/default', { name: 'workspace', version: 1, prepaid: true })
  await a.expect(409, 'commerce', {
    project: 'default',
    version: 0,
    billing: 'auto',
    checkout: true,
    provider: 'live',
  })
  await a.expect(404, 'checkout/start', { project: 'default' })
  const { user } = await a.ok('state')
  const auth = a.headers()
  await first.close()
  const db = new DatabaseSync(join(first.dir, 'niceapi.sqlite'))
  db.prepare(
    "INSERT INTO deposits(id,project,applicant,intent,created,updated,amount,method,status,note) VALUES(?,'default',?,'demo',1,1,2000000000,'test','checkout','')",
  ).run('nco_example_001', user.id)
  db.close()
  const secret = 'whsec_' + password()
  const host = 'payments.example.com'
  const svc = await launch(t, first.dir, {
    NICEAPI_STRIPE_MODE: 'test',
    NICEAPI_STRIPE_KEY: 'sk_test_' + password(),
    NICEAPI_STRIPE_WEBHOOK_SECRET: secret,
    NICEAPI_ORIGIN: 'https://' + host,
  })
  const send = (path, body, headers = {}) =>
    new Promise((ok, no) => {
      const req = request(
        svc.url + path,
        { method: body ? 'POST' : 'GET', headers: { host, 'content-type': 'application/json', ...headers } },
        (r) => {
          const chunks = []
          r.on('data', (x) => chunks.push(x))
          r.on('end', () => ok({ status: r.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }))
        },
      )
      req.on('error', no)
      req.end(body)
    })
  const settings = await send('/api/wallet?project=default', null, auth)
  assert.equal(settings.data.provider, 'test')
  assert.equal(settings.data.policy.checkout, false)
  const save = await send(
    '/api/commerce',
    JSON.stringify({ project: 'default', version: 0, billing: 'auto', checkout: true, provider: 'test' }),
    auth,
  )
  assert.equal(save.status, 200)
  const wrong = await send('/api/checkout/start', JSON.stringify({ provider: 'live' }), auth)
  assert.equal(wrong.status, 409)
  const order = 'nco_example_001'
  const session = {
    id: 'cs_test_example0001',
    mode: 'payment',
    livemode: false,
    status: 'complete',
    payment_status: 'paid',
    currency: 'usd',
    metadata: { niceapi_order: order },
    client_reference_id: order,
    amount_total: 200,
  }
  const webhook = (values = {}, delta = 0, extra = '') => {
    const event = JSON.stringify(
      { type: 'checkout.session.completed', data: { object: { ...session, ...values } } },
      null,
      2,
    )
    const time = Math.floor(Date.now() / 1000) + delta
    const sign = createHmac('sha256', secret)
      .update(time + '.' + event)
      .digest('hex')
    return send('/webhooks/stripe', event + extra, { 'stripe-signature': `t=${time},v1=${sign}` })
  }
  assert.equal((await webhook({}, 0, ' ')).status, 400)
  assert.equal((await webhook({}, -400)).status, 400)
  assert.equal((await webhook({ amount_total: 201 })).status, 409)
  assert.equal((await webhook({ livemode: true })).status, 409)
  const res = await Promise.all([webhook(), webhook(), webhook()])
  assert.ok(res.every((v) => v.status === 200 && v.data.received))
  const lookup = await send('/api/checkout/sync', JSON.stringify({ id: order }), auth)
  assert.equal(lookup.data.status, 'test')
  const state = await send('/api/wallet?project=default', null, auth)
  assert.equal(state.data.policy.checkout, true)
  assert.equal(state.data.wallet.balance, 0)
  assert.equal(state.data.movements.length, 0)
})
