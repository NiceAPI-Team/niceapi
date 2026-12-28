import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { id } from './model/infer.mjs'
import { general } from './llm/engine.mjs'
import { decode, keySpec } from './restore.mjs'

const pack = s => gzipSync(Buffer.from(JSON.stringify(s))).toString('base64url')
function example() {
  return {
    v: 2, tz: 'Asia/Shanghai',
    project: { id: 'default', enabled: true, budget: 5e9, rules: {
      models: [id, general], billing: 'wallet', prepaid: true
    }},
    ledger: { balance: 5e9, held: 0 }, policy: { billing: 'wallet' },
    models: [id, general].map(name => ({ name, enabled: true })),
    channels: [{ enabled: true }, { enabled: true }],
    keys: [{ name: 'fixture', project: 'default', created: 1, enabled: false, version: 2, models:[id], revoked: 6 }],
    events: [
      { id:'one', model:id, provider:'openai', hasChannel:true, upstream:id, status:'ok', outcome:'ok',
        trail:[], keySlot:0, started:2, ended:3, receipt:{amount:0} },
      { id:'two', model:general, status:'failed', outcome:'failed', hasChannel:false,
        trail:[], keySlot:0, started:4, ended:5, receipt:null, error:'no_route' },
    ],
    payments: [{kind:'credit',amount:5e9,balance:5e9}], rewards:[]
  }
}

test('restore preserves revocations, restricted model scopes and failed requests', () => {
  const original = example()
  const s = decode(pack(original))
  assert.deepEqual(s,original)
  const key = keySpec(s.keys[0],[id,general],s.v)
  assert.equal(key.enabled,false)
  assert.deepEqual(key.models,[id])
  assert.equal(decode(),null)
})

test('do not bootstrap a dirty, paid or unsupported snapshot', () => {
  for(const edit of [
    s=>s.keys[0].enabled=true,
    s=>s.keys[0].token='not-a-credential',
    s=>s.keys[0].models=['other'],
    s=>s.events[0].hold=1,
    s=>s.events[0].cost=1,
    s=>s.events[0].charged=1,
    s=>s.events[0].status='pending',
    s=>s.events[0].keySlot=9,
    s=>s.events[0].model='other',
    s=>s.ledger.balance++,
    s=>s.tz='UTC',
    s=>s.v=3,
  ]) {
    const s=example()
    edit(s)
    assert.throws(()=>decode(pack(s)),/Invalid preview checkpoint/)
  }
})
test('original single-model snapshots still load', () => {
  const s=example()
  s.v=1
  s.events.pop()
  Object.assign(s.keys[0],{revoked:null,enabled:true})
  assert.deepEqual(decode(pack(s)),s)
})
