import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { binary, env, launch, scratch } from './lab.mjs'

test('embedded app, QR module, API docs, health probe and temporary role sessions', async (t) => {
  const dir = scratch(t)
  const svc = await launch(t, dir, {}, ['--demo'])
  const version = readFileSync('Cargo.toml', 'utf8').match(/^version\s*=\s*"([^"]+)"/m)[1]
  const session = await svc.client().ok('session')
  assert.equal(session.demo, true)
  assert.equal(session.version, version)
  const probe = spawnSync(binary, ['--health'], {
    windowsHide: true,
    encoding: 'utf-8',
    env: env(dir, { NICEAPI_PORT: new URL(svc.url).port }),
    timeout: 9000,
  })
  assert.equal(probe.status, 0, probe.stderr)
  for (const [asset, expected] of [
    ['/', /NiceAPI/],
    ['/app.js', /NiceAPI/],
    ['/app.css', /--blue/],
    ['/mark.svg', /<svg/],
    ['/licenses.txt', /basecoat-css/],
    ['/qrcode.js', /export default qrcode/],
  ]) {
    const r = await svc.call(asset, { headers: { 'accept-encoding': 'gzip' } })
    assert.equal(r.status, 200, asset)
    assert.equal(r.headers.get('content-encoding'), 'gzip')
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/)
    assert.ok(expected.test(await r.text()), 'invalid embedded file ' + asset)
  }
  assert.equal((await (await svc.call('/openapi.json')).json()).info.version, version)
  for (const role of ['self', 'admin', 'viewer', 'team']) {
    const client = svc.client()
    const user = await client.ok('demo', { role })
    const page = await client.ok('state')
    assert.equal(page.user.id, user.user.id)
    if (role !== 'admin') await client.expect(403, 'audit')
  }
  assert.equal((await svc.call('/.env')).status, 404)
  assert.equal((await svc.call('/master.key')).status, 404)
  assert.equal(existsSync(join(dir, 'niceapi.sqlite')), false)
})
