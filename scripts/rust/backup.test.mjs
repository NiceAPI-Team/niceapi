import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createHmac } from 'node:crypto'
import { request } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { binary, env, fresh, scratch, launch, password } from './lab.mjs'
import { snapshot, inspect } from '../backup.js'

function run(dir, args, pass = true, extra = {}) {
  const result = spawnSync(binary, args, {
    env: env(dir, extra),
    windowsHide: true,
    timeout: 20000,
    encoding: 'utf8',
  })
  assert.ifError(result.error)
  assert.equal(result.status === 0, pass, args[0] + ' ' + result.stderr.slice(-320))
  return result
}
test('online snapshot round-trips with the old tool, revokes sessions and never copies the key into backups', async (t) => {
  const { dir, root, pass } = await fresh(t)
  const parent = scratch(t),
    backup = join(parent, 'backup'),
    dest = join(parent, 'restored')
  await root.ok('projects/default', { name: 'fund', version: 1, prepaid: true })
  const wallet = (await root.ok('commerce?project=default')).wallet
  await root.ok('adjust', {
    project: 'default',
    version: wallet.version,
    direction: 'credit',
    amount: '8',
    note: 'test credit',
  })
  const invite = await root.ok('invitations', { project: 'default', role: 'member' })
  const keyPath = join(dir, 'master.key')
  run(dir, ['--check'])
  run(dir, ['--clone', dir, dest], false)
  run(dir, ['--backup', backup])
  assert.equal(existsSync(join(backup, 'master.key')), false)
  run(dir, ['--backup', backup], false)
  run(dir, ['--verify', backup])
  assert.equal((await inspect(backup)).version, 16)
  run(dir, ['--restore', backup, dest], false)
  run(dir, ['--restore', backup, dest], false, {
    NICEAPI_MASTER_KEY: Buffer.alloc(32, 1).toString('base64url'),
  })
  assert.equal(existsSync(dest), false)
  run(dir, ['--restore', backup, dest, keyPath])
  run(dir, ['--restore', backup, dest, keyPath], false)
  run(dest, ['--check'])
  const restored = await launch(t, dest)
  const state = await restored.client().req('state', null, root.headers())
  assert.equal(state.status, 401)
  await restored.client().expect(403, 'join', { name: 'member01', password: password(), token: invite.token })
  const client = restored.client()
  await client.ok('login', { name: 'operator', password: pass })
  assert.equal((await client.ok('commerce?project=default')).wallet.balance, 8e9)
  const old = await snapshot(dir, join(parent, 'old'))
  run(dir, ['--verify', old.dest])
  run(dir, ['--restore', old.dest, join(parent, 'from-v16'), keyPath])
  const manifest = join(backup, 'manifest.json')
  const data = JSON.parse(readFileSync(manifest))
  data.sha256 = 'wrong'
  writeFileSync(manifest, JSON.stringify(data))
  run(dir, ['--verify', backup], false)
  run(dir, ['--restore', backup, join(parent, 'corrupt'), keyPath], false)
  assert.equal(existsSync(join(parent, 'corrupt')), false)
  assert.equal((await root.ok('commerce?project=default')).wallet.balance, 8e9)
})
test('an unexplained balance and a missing key block checks and cloning', async (t) => {
  const { dir, close } = await fresh(t)
  const target = join(scratch(t), 'bad')
  await close()
  const db = new DatabaseSync(join(dir, 'niceapi.sqlite'))
  db.exec("INSERT OR REPLACE INTO wallets(project,balance,held) VALUES('default',100,0)")
  db.close()
  assert.match(run(dir, ['--check'], false).stderr, /钱包与资金流水/)
  run(dir, ['--clone', dir, target], false)
  assert.equal(existsSync(join(target, 'master.key')), false)
  const empty = scratch(t)
  writeFileSync(join(empty, 'niceapi.sqlite'), readFileSync(join(dir, 'niceapi.sqlite')))
  run(empty, ['--check'], false)
  assert.equal(existsSync(join(empty, 'master.key')), false)
})

const project = 'default'
const dbAt = (dir) => new DatabaseSync(join(dir, 'niceapi.sqlite'))
const headers = (token) => ({ headers: { authorization: 'Bearer ' + token } })
function copies(t, dir) {
  const root = scratch(t),
    snapshot = join(root, 'snapshot'),
    copy = join(root, 'clone'),
    restored = join(root, 'restore')
  run(dir, ['--backup', snapshot])
  run(dir, ['--verify', snapshot])
  run(dir, ['--clone', dir, copy])
  run(dir, ['--restore', snapshot, restored, join(dir, 'master.key')])
  for (const target of [copy, restored]) run(target, ['--check'])
  return { copy, restored, snapshot }
}

test('offline upgrade keeps durable access, restore closes temporary grants, preserves holds and requires fresh approvals', async (t) => {
  const src = await fresh(t),
    { root: a, dir, pass } = src
  await a.ok('projects/default', { name: 'local', version: 1, prepaid: true })
  await a.ok('adjust', { project, version: 1, direction: 'credit', amount: '7', note: 'opening' })
  const second = { name: 'reviewer', password: password() },
    creds = { name: 'client', password: password() }
  await a.ok('users', { ...second, role: 'admin' })
  const { id } = await a.ok('users', { ...creds, role: 'member', project })
  const reset = await a.ok('identity/reset/issue', { id, name: creds.name, current: pass })
  const management = await a.ok('identity/automation/issue', { name: 'test', project, current: pass })
  const key = await a.ok('keys', { name: 'api', project, capacity: { tpm: 100 } })
  const channel = await a.ok('channels', {
    name: 'stub',
    provider: 'openai',
    url: 'https://example.org/v1',
    apiKey: 'unused-fixture',
  })
  await a.ok('models/publish', {
    models: [{ name: 'trial', lanes: [{ channel: channel.id, upstream: 'unused' }], rate: { mode: 'free' } }],
  })
  const policy = await a.ok('identity/policies/save', {
    name: 'trial',
    models: ['trial'],
    budget: '1',
    rpm: 10,
    parallel: 2,
  })
  const gate = await a.ok('identity/settings', {
    mode: 'review',
    access: 'rotate',
    template: policy.id,
    templateVersion: 1,
    version: 0,
  })
  const app = await src
    .client()
    .ok('identity/apply', { name: 'newclient', accessCode: gate.accessCode, version: 1, note: 'application' })
  const [entry] = (await a.ok('identity/overview')).queue
  await a.ok('identity/decide', {
    id: entry.id,
    action: 'approve',
    version: 1,
    credit: '0.5',
    templateVersion: 1,
    confirmCredit: true,
  })
  await a.ok('finance/policy', { action: 'propose', threshold: '1', version: 0 })
  const adjust = await a.ok('adjust', {
    project,
    version: 2,
    direction: 'credit',
    amount: '2',
    reference: 'local-001',
    note: 'review',
    intent: password(),
  })
  await a.ok('finance/policy', { action: 'propose', threshold: null, version: 1 })
  const voucher = await a.ok('vouchers', { count: 1, project, amount: '1', days: 2 })
  await src.close()
  const db = dbAt(dir),
    ts = Date.now()
  const conf = db.prepare('INSERT INTO config VALUES (?,?)')
  conf.run('identity:passkey:' + id, JSON.stringify({ user: id, challenge: 'synthetic' }))
  conf.run('identity:github:' + id, JSON.stringify({ id: '1001', link: 'test' }))
  conf.run('site:previous', JSON.stringify({ published: true, version: 1 }))
  conf.run('identity:last-rollout', JSON.stringify({ id: 'local', until: ts + 300000 }))
  db.prepare(
    "INSERT INTO requests(id,started,key,project,model,endpoint,stream,status,hold,reserved,price,rate,accountDay) SELECT 'rq',?,id,project,'trial','chat',0,'pending',500,500,(SELECT max(id) FROM prices),'{}',1 FROM keys",
  ).run(ts)
  db.exec("UPDATE wallets SET held=500; INSERT INTO reservations VALUES ('rq','default');")
  db.prepare("INSERT INTO token_holds VALUES('rq',?,42)").run(ts)
  db.close()
  const { copy, restored, snapshot } = copies(t, dir)
  const manifest = JSON.parse(readFileSync(join(snapshot, 'manifest.json')))
  assert.equal(manifest.recovery.adjustments, 1)
  assert.equal(manifest.recovery.tokenHolds, 1)
  for (const d of [copy, restored]) {
    const restored = d !== copy
    const db = dbAt(d)
    const value = (k) =>
      JSON.parse(db.prepare('SELECT value FROM config WHERE key=?').get(k)?.value || 'null')
    assert.equal(!!value('identity:github:' + id), !restored)
    assert.equal(!!value('identity:passkey:' + id), !restored)
    assert.equal(!!value('site:previous'), !restored)
    assert.equal(!!value('identity:last-rollout'), !restored)
    assert.equal(value('identity:registration').gated, !restored)
    if (restored) assert.equal(value('identity:registration').gateDigest, null)
    assert.equal(value('finance:adjustment-policy').threshold, 1e9)
    assert.equal(!!value('finance:adjustment-policy').pending, !restored)
    assert.equal(db.prepare("SELECT units FROM token_holds WHERE request='rq'").get().units, 42)
    assert.equal(db.prepare("SELECT status FROM requests WHERE id='rq'").get().status, 'review')
    db.close()
    const svc = await launch(t, d),
      admin = svc.client(),
      guest = svc.client()
    await admin.ok('login', { name: 'operator', password: pass })
    await guest.expect(403, 'identity/recover', {
      name: creds.name,
      token: reset.token,
      password: password(),
    })
    await guest.ok('login', creds)
    assert.equal((await svc.call('/api/management/v1/whoami', headers(management.token))).status, 401)
    assert.equal((await svc.call('/v1/models', headers(key.token))).status, 200)
    const gate = (await admin.ok('identity/overview')).gate
    assert.equal(gate.mode, restored ? 'closed' : 'review')
    const { wallet } = await admin.ok('wallet')
    assert.equal(wallet.held, 500)
    assert.equal(wallet.balance, 7e9)
    if (restored) {
      await svc.client().expect(404, 'identity/status', app)
      await admin.expect(400, 'redeem', { project, token: voucher.codes[0].token })
      const reviewer = svc.client()
      await reviewer.ok('login', second)
      const decision = {
        id: adjust.id,
        project,
        version: 2,
        status: 'settled',
        expected: 2e9,
        direction: 'credit',
        decision: 'matched',
      }
      await reviewer.expect(409, 'finance/decide', decision)
      await reviewer.ok('finance/decide', { ...decision, version: wallet.version })
      assert.equal((await admin.ok('wallet')).wallet.balance, 9e9)
    } else {
      assert.equal((await svc.client().ok('identity/status', app)).status, 'approved')
      await admin.ok('redeem', { project, token: voucher.codes[0].token })
    }
    await svc.close()
  }
  const original = dbAt(dir)
  assert.equal(
    original.prepare("SELECT count(*) n FROM config WHERE key GLOB 'automation:token:*'").get().n,
    1,
  )
  original.exec('UPDATE token_holds SET units=-1')
  original.close()
  assert.match(run(dir, ['--check'], false).stderr, /容量预留/)
})

test('replayed signed Stripe and Creem payments stay on the restored review queue and cannot credit wallets', async (t) => {
  const source = await fresh(t),
    { root: a, dir, pass } = source
  await a.ok('projects/default', { name: 'local', version: 1, prepaid: true })
  const member = { name: 'client', password: password() }
  const { id } = await a.ok('users', { ...member, role: 'member', project })
  await source.close()
  const db = dbAt(dir)
  const ids = ['nco_stripe_test', 'nco_creem_test']
  const insert = db.prepare(
    "INSERT INTO deposits(id,project,applicant,intent,created,updated,amount,method,status,note) VALUES(?,'default',?,?,1,1,2000000000,?,'checkout','')",
  )
  for (const [index, method] of ['stripe', 'creem'].entries()) insert.run(ids[index], id, ids[index], method)
  db.prepare(
    "INSERT INTO finance_creem_orders(deposit,mode,product,currency,price,credit,bonus,version,requested,state) VALUES(?,'live','prod_demo','USD',200,2000000000,0,1,1,'requested')",
  ).run(ids[1])
  db.prepare('INSERT INTO config VALUES (?,?)').run(
    'commerce:creem:default',
    JSON.stringify({ version: 2, mode: 'live', enabled: true, tiers: [] }),
  )
  db.close()
  const { copy, restored } = copies(t, dir)
  for (const d of [copy, restored]) {
    const sql = dbAt(d)
    const cfg = JSON.parse(
      sql.prepare("SELECT value FROM config WHERE key='commerce:creem:default'").get().value,
    )
    assert.equal(cfg.enabled, false)
    assert.equal(cfg.version, 3)
    assert.equal(
      sql.prepare("SELECT count(*) n FROM deposits WHERE status='review'").get().n,
      d === copy ? 0 : 2,
    )
    sql.close()
  }
  const local = await launch(t, restored)
  const admin = local.client(),
    client = local.client()
  await admin.ok('login', { name: 'operator', password: pass })
  await client.ok('login', member)
  await local.close()
  const stripe = 'whsec_' + password(),
    creem = password(),
    host = 'archive.example.test'
  const svc = await launch(t, restored, {
    NICEAPI_ORIGIN: 'https://' + host,
    NICEAPI_STRIPE_MODE: 'live',
    NICEAPI_STRIPE_KEY: 'sk_live_' + password(),
    NICEAPI_STRIPE_WEBHOOK_SECRET: stripe,
    NICEAPI_CREEM_MODE: 'live',
    NICEAPI_CREEM_KEY: 'creem_live_' + password(),
    NICEAPI_CREEM_WEBHOOK_SECRET: creem,
  })
  const send = (url, body, headers) =>
    new Promise((ok, no) => {
      const req = request(
        svc.url + url,
        { method: body ? 'POST' : 'GET', headers: { host, 'content-type': 'application/json', ...headers } },
        (r) => {
          const chunks = []
          r.on('data', (part) => chunks.push(part))
          r.on('end', () => ok({ status: r.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }))
        },
      )
      req.on('error', no)
      req.end(body)
    })
  const stripeBody = JSON.stringify({
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_live_restore0001',
        mode: 'payment',
        livemode: true,
        status: 'complete',
        payment_status: 'paid',
        currency: 'usd',
        metadata: { niceapi_order: ids[0] },
        client_reference_id: ids[0],
        amount_total: 200,
      },
    },
  })
  const creemBody = JSON.stringify({
    id: 'evt_replay',
    eventType: 'checkout.completed',
    object: {
      id: 'ch_restore',
      mode: 'prod',
      request_id: ids[1],
      metadata: { niceapi_order: ids[1] },
      status: 'completed',
      product: 'prod_demo',
      order: {
        id: 'ord_demo',
        product: 'prod_demo',
        transaction: 'tran_001',
        type: 'onetime',
        currency: 'USD',
        status: 'paid',
        amount: 200,
        amount_due: 200,
        amount_paid: 200,
      },
    },
  })
  const time = Math.floor(Date.now() / 1000)
  const mac = (key, payload) => createHmac('sha256', key).update(payload).digest('hex')
  for (let i = 0; i < 2; i++) {
    assert.equal(
      (
        await send('/webhooks/stripe', stripeBody, {
          'stripe-signature': 't=' + time + ',v1=' + mac(stripe, time + '.' + stripeBody),
        })
      ).status,
      200,
    )
    assert.equal(
      (await send('/webhooks/creem', creemBody, { 'creem-signature': mac(creem, creemBody) })).status,
      200,
    )
  }
  const queue = await send('/api/finance/orders?status=recovery', null, admin.headers())
  assert.equal(queue.data.rows.length, 2)
  assert.ok(queue.data.rows.every((o) => o.recovery && o.hasCheckout && o.status === 'review'))
  for (const [index, handler] of ['checkout', 'creem'].entries()) {
    const endpoint = '/api/' + handler + '/sync'
    const input = { id: ids[index], expected: 2e9, confirmRecovery: true }
    await Promise.all(
      [
        [client, 403, input],
        [admin, 409, { ...input, confirmRecovery: false }],
        [admin, 409, { ...input, expected: 1 }],
      ].map(async ([account, status, payload]) => {
        assert.equal((await send(endpoint, JSON.stringify(payload), account.headers())).status, status)
      }),
    )
  }
  assert.equal((await send('/api/wallet', null, admin.headers())).data.wallet.balance, 0)
  await svc.close()
  run(restored, ['--check'])
})
