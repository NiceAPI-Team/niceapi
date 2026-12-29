import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, password } from './lab.mjs'

test('reference catalogs require an admin and only accept explicitly supported sources', async (t) => {
  const { root, client } = await fresh(t)
  const path = 'pricing/catalog?source=openrouter'
  const member = client()
  await member.expect(401, path)
  const { token } = await root.ok('invitations', { role: 'member', project: 'default' })
  await member.ok('join', { token, name: 'reader', password: password() })
  await member.expect(403, path)
  for (const input of ['', '?source=local', '?source=https://example.org']) {
    const body = await root.expect(400, 'pricing/catalog' + input)
    assert.equal(body.code, 'invalid_request')
  }
})
