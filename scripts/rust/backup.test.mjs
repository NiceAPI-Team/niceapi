import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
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
