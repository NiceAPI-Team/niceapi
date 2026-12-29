import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { seal, unseal } from './snapshot.mjs'

test('protected transfer round-trips without exposing content and uses fresh salt and nonce', () => {
  const original = randomBytes(8000).toString('base64url')
  const key = randomBytes(24).toString('base64url')
  const wrapped = seal(original, key)
  assert.ok(wrapped.startsWith('sealed3.') && !wrapped.includes(original) && !wrapped.includes(key))
  assert.notEqual(wrapped, seal(original, key))
  assert.equal(unseal(wrapped, key), original)
  assert.equal(unseal(undefined, key), undefined)
  assert.equal(unseal(original, key), original)
})

test('an incomplete envelope or wrong deployment secret stops provisioning', () => {
  const key = randomBytes(24).toString('base64url')
  const original = randomBytes(120).toString('base64url')
  const wrapped = seal(original, key)
  const rejected = /Cannot authenticate preview checkpoint/
  assert.throws(() => unseal(wrapped, randomBytes(24).toString('base64url')), rejected)
  assert.throws(() => unseal(wrapped), rejected)
  assert.throws(() => unseal(wrapped.slice(0, -4), key), rejected)
  assert.throws(() => unseal('sealed3.', key), rejected)
  assert.throws(() => seal(original, ''), rejected)
})
