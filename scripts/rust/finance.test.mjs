import assert from 'node:assert/strict'
import test from 'node:test'
import { fresh, password, launch, clone } from './lab.mjs'
import { join } from 'node:path'
import { Store } from '../../src/store.js'

const usd = 1_000_000_000
const project = 'default'
async function setup(t) {
  const app = await fresh(t)
  const a = app.root
  await a.ok('projects/default', { version: 1, prepaid: true, budget: '900', name: 'Studio' })
  const account = async (name, role = 'member', p = project) => {
    const auth = { name, password: password() }
    const { id } = await a.ok('users', { ...auth, role, project: p })
    const x = app.client()
    await x.ok('login', auth)
    return { ...x, id }
  }
  return { ...app, a, account }
}

test('wallet adjusts once across racing retries, restarts and clones', async (t) => {
  const { a, pass, dir, close } = await setup(t)
  const request = {
    intent: password(),
    project,
    direction: 'credit',
    amount: '10.000000001',
    version: 1,
    note: 'Opening credit',
    reference: 'Bank-007a',
  }
  const both = await Promise.all([a.ok('adjust', request), a.ok('adjust', request)])
  assert.equal(both[0].id, both[1].id)
  assert.equal(both.filter((v) => v.repeated).length, 1)
  const original = both[0]
  assert.equal(original.balance, 10 * usd + 1)
  await a.expect(409, 'adjust', { ...request, amount: '11' })
  await a.expect(409, 'adjust', { ...request, note: 'another transaction' })
  await a.expect(400, 'adjust', { ...request, intent: 'short' })
  await a.expect(409, 'adjust', { ...request, intent: password() })
  await a.expect(409, 'adjust', {
    ...request,
    version: original.version,
    intent: password(),
    reference: 'bank - 007A',
  })
  await a.expect(402, 'adjust', {
    ...request,
    amount: '11',
    direction: 'debit',
    version: original.version,
    intent: password(),
    reference: 'debit-original',
  })
  const debit = await a.ok('adjust', {
    ...request,
    note: 'Manual correction',
    amount: '5',
    direction: 'debit',
    version: original.version,
    intent: password(),
    reference: 'debit-original',
  })
  assert.equal(debit.balance, 5 * usd + 1)
  const replay = await a.ok('adjust', request)
  assert.ok(replay.repeated)
  assert.equal(replay.balance, 5 * usd + 1)
  const records = await a.ok('finance/adjustments')
  assert.equal(records.rows.length, 2)
  assert.equal((await a.ok('finance/adjustments?q=Opening')).rows.length, 1)
  assert.equal((await a.ok('finance/adjustments?meta=1')).rows, undefined)
  const brief = await a.ok('wallet?compact=1')
  assert.equal(brief.hasMovements, true)
  assert.deepEqual(brief.movements, [])
  assert.equal((await a.ok('wallet')).movements.length, 2)
  assert.ok(records.rows.some((x) => x.id === original.id && x.hasReference))
  assert.equal((await a.ok('movements')).totals.n, 2)
  assert.equal((await a.ok('audit?subject=' + original.id)).rows.length, 1)
  await close()
  const dst = join(dir, 'cloned')
  clone(dir, dst)
  const next = await launch(t, dst),
    admin = next.client()
  await admin.ok('login', { name: 'operator', password: pass })
  assert.ok((await admin.ok('adjust', request)).repeated)
  assert.equal((await admin.ok('movements')).totals.n, 2)
})

test('dual control requires a different active operator, current balance, and another reviewer for threshold changes', async (t) => {
  const { a, account } = await setup(t)
  const policy = { version: 0, threshold: '10', action: 'propose' }
  await a.expect(400, 'finance/policy', policy)
  const b = await account('reviewer', 'admin')
  const observer = await account('viewer', 'viewer')
  await observer.expect(403, 'finance/adjustments')
  await observer.expect(403, 'finance/policy', policy)
  const rule = await a.ok('finance/policy', policy)
  assert.equal(rule.threshold, 10 * usd)
  const request = {
    intent: password(),
    project,
    direction: 'credit',
    amount: '10',
    version: 1,
    note: 'correction',
    reference: 'share-ref',
  }
  await a.expect(409, 'adjust', { ...request, policyVersion: 0 })
  await observer.expect(403, 'adjust', request)
  const held = await a.ok('adjust', request)
  assert.equal(held.status, 'pending')
  assert.equal(held.balance, 0)
  assert.ok((await a.ok('adjust', request)).repeated)
  assert.equal((await a.ok('finance/adjustments?status=pending')).pending, 1)
  const action = {
    id: held.id,
    project,
    expected: 10 * usd,
    version: 1,
    status: 'settled',
    direction: 'credit',
    decision: 'verified',
  }
  await a.expect(403, 'finance/decide', action)
  await b.expect(409, 'finance/decide', { ...action, expected: 9 * usd })
  await b.expect(409, 'finance/decide', { ...action, direction: 'debit' })
  await observer.expect(403, 'finance/decide', action)
  const instant = await b.ok('adjust', {
    ...request,
    amount: '1',
    reference: 'direct-ref',
    intent: password(),
  })
  assert.equal(instant.status, 'settled')
  await b.expect(409, 'finance/decide', action)
  const decision = { ...action, version: instant.version }
  const outcomes = await Promise.all([b.ok('finance/decide', decision), b.ok('finance/decide', decision)])
  assert.equal(outcomes.filter((x) => x.repeated).length, 1)
  assert.equal(outcomes[0].balance, 11 * usd)
  const locked = await a.ok('adjust', {
    ...request,
    intent: password(),
    direction: 'debit',
    version: outcomes[0].version,
    reference: 'void-1',
  })
  await a.ok('finance/decide', {
    ...action,
    id: locked.id,
    direction: 'debit',
    status: 'cancelled',
    decision: 'submitted in error',
  })
  const again = await a.ok('adjust', {
    ...request,
    intent: password(),
    direction: 'debit',
    version: outcomes[0].version,
    reference: 'void-1',
  })
  await b.ok('finance/decide', {
    ...action,
    id: again.id,
    direction: 'debit',
    status: 'declined',
    decision: 'recheck requested',
  })
  assert.equal((await a.ok('movements')).totals.n, 2)
  const changed = await a.ok('finance/policy', { version: 1, threshold: null, action: 'propose' })
  assert.equal(changed.threshold, 10 * usd)
  await a.expect(403, 'finance/policy', { action: 'approve', version: 2 })
  const final = await b.ok('finance/policy', { action: 'approve', version: 2 })
  assert.equal(final.threshold, null)
  assert.equal(final.pending, null)
})

test('voucher batches disclose secrets once, are project-bound, atomic to void and auditable after a race', async (t) => {
  const { a, account, dir, close } = await setup(t)
  const viewer = await account('observer', 'viewer')
  const member = await account('lin')
  const other = await a.ok('projects', { name: 'Other', prepaid: true })
  const wrong = await account('different', 'member', other.id)
  const request = { intent: password(), project, label: 'winter', count: 25, amount: '0.010000001', days: 3 }
  const batch = await a.ok('vouchers', request)
  assert.equal(batch.codes.length, 25)
  const replay = await a.ok('vouchers', request)
  assert.equal(replay.batch, batch.batch)
  assert.equal(replay.codes.length, 0)
  assert.equal(replay.repeated, true)
  await a.expect(409, 'vouchers', { ...request, count: 20 })
  await a.expect(400, 'vouchers', { ...request, count: 101 })
  await a.expect(400, 'vouchers', { ...request, project: 42 })
  await member.expect(403, 'vouchers', request)
  await member.expect(403, 'finance/vouchers')
  const secrets = batch.codes.map((c) => c.token)
  const page = await a.ok('finance/vouchers?status=available&q=winter')
  assert.ok(page.more)
  assert.equal(page.rows.length, 20)
  assert.equal(page.batches[0].available, 25)
  assert.equal((await a.ok('finance/vouchers?page=2&batch=' + batch.batch)).rows.length, 5)
  for (const s of secrets) assert.ok(!JSON.stringify(page).includes(s))
  const redeem = { project, token: secrets[0], intent: password() }
  await wrong.expect(400, 'redeem', { ...redeem, project: other.id })
  await viewer.expect(403, 'redeem', redeem)
  const claimed = await Promise.all([member.ok('redeem', redeem), member.ok('redeem', redeem)])
  assert.equal(claimed.filter((x) => x.repeated).length, 1)
  assert.equal(claimed[0].amount, 10_000_001)
  await member.expect(409, 'redeem', { ...redeem, token: secrets[1] })
  const ids = [batch.codes[1].id, batch.codes[0].id]
  const destroy = {
    intent: password(),
    ids,
    reason: 'reissue for spring',
    expectedCount: 2,
    expectedNano: '20000002',
  }
  await member.expect(403, 'finance/void', destroy)
  await a.expect(409, 'finance/void', destroy)
  assert.equal((await a.ok('finance/vouchers?status=claimed&q=lin')).rows.length, 1)
  assert.equal((await a.ok('finance/vouchers')).batches[0].available, 24)
  const voidOne = { ...destroy, ids: [ids[0]], expectedCount: 1, expectedNano: '10000001' }
  assert.equal((await a.ok('finance/void', voidOne)).count, 1)
  assert.ok((await a.ok('finance/void', voidOne)).repeated)
  const rest = {
    intent: password(),
    batch: batch.batch,
    reason: 'revoke batch',
    expectedCount: 23,
    expectedNano: String(23 * 10_000_001),
  }
  await a.expect(409, 'finance/void', { ...rest, expectedCount: 24 })
  assert.equal((await a.ok('finance/void', rest)).count, 23)
  const summary = await a.ok('finance/vouchers?status=revoked')
  assert.equal(summary.batches[0].available, 0)
  assert.equal(summary.counts.find((x) => x.status === 'revoked').n, 24)
  assert.equal((await a.ok('movements')).totals.n, 1)
  await member.expect(400, 'redeem', { project, token: secrets[1] })
  await close()
  const db = new Store({ dir })
  try {
    for (const table of ['vouchers', 'finance_codes', 'finance_actions', 'finance_batches', 'audit']) {
      const contents = JSON.stringify(db.all('SELECT * FROM ' + table))
      for (const secret of secrets) assert.ok(!contents.includes(secret), table)
    }
  } finally {
    db.close()
  }
})

test('offline order review is retryable, checks receipt references and scopes the searchable queue', async (t) => {
  const { a, account } = await setup(t)
  await a.ok('commerce', { project, version: 0, requests: true, billing: 'auto' })
  const member = await account('billing')
  const other = await account('another')
  const request = { project, amount: '2.30', note: 'invoice-42', intent: password() }
  const order = await member.ok('deposits', request)
  const action = {
    id: order.id,
    project,
    status: 'settled',
    expected: 2_300_000_000,
    intent: password(),
    decision: 'received',
    reference: 'RECEIPT A',
  }
  await member.expect(403, 'deposits/decide', action)
  assert.equal((await other.ok('finance/orders?id=' + order.id)).rows.length, 0)
  assert.equal((await member.ok('finance/orders?q=invoice')).rows[0].id, order.id)
  assert.equal((await a.ok('finance/orders?method=manual&status=open')).rows[0].id, order.id)
  await a.ok('deposits/decide', action)
  assert.ok((await a.ok('deposits/decide', action)).repeated)
  await a.expect(409, 'deposits/decide', { ...action, decision: 'different' })
  await a.expect(409, 'adjust', {
    project,
    amount: '1',
    direction: 'credit',
    intent: password(),
    version: 2,
    note: 'duplicate',
    reference: 'receiptA',
  })
  assert.equal((await a.ok('movements')).totals.n, 1)
})

test('only the buyer or an operator can return the last unstarted purchase to its original project wallet once', async (t) => {
  const { a, account } = await setup(t)
  await a.ok('commerce', { project, version: 0, plans: true, requests: true, billing: 'auto' })
  await a.ok('adjust', {
    project,
    amount: '50.000000001',
    version: 1,
    direction: 'credit',
    note: 'Opening balance',
  })
  const buyer = await account('buyer')
  const other = await account('nonbuyer')
  const view = await account('readonly', 'viewer')
  const plan = await a.ok('plans', {
    name: 'Plus',
    price: '3.01',
    quota: '5',
    unit: 'days',
    length: 30,
    cycle: 'day',
    overage: 'wallet',
  })
  const buy = async () => {
    const preview = await buyer.ok('purchase/preview', { project, plan: plan.id, planVersion: 1 })
    const order = { ...preview, confirmed: true, intent: password() }
    const res = await buyer.ok('purchase/confirm', order)
    await buyer.expect(409, 'purchase/confirm', { ...order, amount: order.amount + 1 })
    return res
  }
  const [active, next, tail] = [await buy(), await buy(), await buy()]
  const history = () => buyer.ok('subscriptions?project=' + project)
  const list = await history()
  assert.equal(list.refunds.count, 2)
  assert.equal(list.refunds.totalNano, '6020000000')
  assert.deepEqual(
    list.items.filter((x) => x.canReturn).map((x) => x.id),
    [tail.id],
  )
  const changed = await buyer.ok('purchase/preview', { project, plan: plan.id, planVersion: 1 })
  await buyer.expect(409, 'purchase/confirm', {
    ...changed,
    confirmed: true,
    intent: password(),
    terms: { ...changed.terms, starts: changed.terms.starts - 1 },
  })
  assert.equal((await history()).current.version, list.current.version)
  const request = (order) => ({
    project,
    id: order.id,
    version: list.current.version,
    expected: order.amount,
    starts: order.terms.starts,
    intent: password(),
  })
  const cancel = request(tail)
  await view.expect(403, 'finance/return', cancel)
  await other.expect(403, 'finance/return', cancel)
  await buyer.expect(409, 'finance/return', { ...cancel, project, expected: 1 })
  await buyer.expect(409, 'finance/return', request(active))
  await buyer.expect(409, 'finance/return', request(next))
  const both = await Promise.all([buyer.ok('finance/return', cancel), buyer.ok('finance/return', cancel)])
  assert.equal(both.filter((x) => x.repeated).length, 1)
  await buyer.expect(409, 'finance/return', request(next))
  const revised = await history()
  assert.equal(revised.refunds.count, 1)
  assert.ok(revised.items.find((x) => x.id === tail.id).returned)
  assert.equal(revised.current.id, active.id)
  const stop = { project, version: revised.current.version, note: 'Closing this project', fallback: 'pause' }
  await a.expect(409, 'subscriptions/stop', stop)
  await a.expect(409, 'subscriptions/stop', { ...stop, refunds: list.refunds })
  await a.ok('subscriptions/stop', { ...stop, refunds: revised.refunds })
  assert.equal((await history()).current.active, false)
  const partial = await buyer.ok('movements?kind=plan_return')
  assert.equal(partial.totals.n, 2)
  assert.equal(partial.totals.incoming, 6_020_000_000)
  const summary = await a.ok('finance/summary?audit=1')
  assert.equal(summary.statement.differenceNano, '0')
  assert.equal(summary.statement.closing, 46_990_000_001)
  assert.equal(summary.statement.incomingNano, '56020000001')
  assert.equal(summary.statement.outgoingNano, '9030000000')
  assert.deepEqual(
    summary.checks.filter((c) => !c.ok),
    [],
  )
})
test('summary scopes, period boundary, empty history, independent review and exact arithmetic', async (t) => {
  const { a, account } = await setup(t)
  const user = await account('reader')
  const b = await account('second', 'admin')
  await user.expect(403, 'finance/summary?project=elsewhere')
  await user.expect(403, 'finance/summary?audit=1')
  const empty = await user.ok('finance/summary?range=previous')
  assert.equal(empty.statement.opening, 0)
  assert.equal(empty.statement.closing, 0)
  assert.equal(empty.forecast.points.length, 15)
  assert.equal(empty.forecast.projectionNano, null)
  assert.equal(empty.checks, null)
  await a.ok('commerce', { project, version: 0, requests: true, billing: 'auto' })
  await a.ok('finance/policy', { action: 'propose', version: 0, threshold: '10' })
  const order = await a.ok('deposits', { project, amount: '10.01', note: 'test', intent: password() })
  const d = {
    id: order.id,
    project,
    status: 'settled',
    expected: 10_010_000_000,
    decision: 'approved',
    intent: password(),
  }
  const own = (await a.ok('finance/orders?mine=1')).rows
  assert.equal(own[0].requiresOther, true)
  assert.equal((await b.ok('finance/orders?mine=1')).rows.length, 0)
  await a.expect(403, 'deposits/decide', d)
  await b.ok('deposits/decide', d)
  const summary = await a.ok('finance/summary?range=7d&audit=1')
  assert.equal(summary.statement.incomingNano, '10010000000')
  assert.equal(summary.statement.netNano, '10010000000')
  assert.deepEqual(
    summary.checks.filter((c) => !c.ok),
    [],
  )
})
