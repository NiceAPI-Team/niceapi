// The local backup and the preview runtime share the deployment's existing
// random bootstrap secret. Only an authenticated envelope crosses the API.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'

const prefix = 'sealed3.'
const context = Buffer.from('NiceAPI/preview/initial-checkpoint/v3', 'ascii')
const fail = () => { throw new Error('Cannot authenticate preview checkpoint. Verify the deployment secret.') }

function keyFor(secret, salt) {
  if (typeof secret !== 'string' || secret.length < 20) fail()
  return scryptSync(secret, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
}

export function seal(value, secret) {
  if (typeof value !== 'string' || !/^[\w-]{1,79999}$/.test(value)) fail()
  const salt = randomBytes(16)
  const nonce = randomBytes(12)
  const key = keyFor(secret, salt)
  const clear = Buffer.from(value, 'base64url')
  try {
    if (!clear.length || clear.toString('base64url') !== value) fail()
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 })
    cipher.setAAD(context)
    const ciphertext = Buffer.concat([cipher.update(clear), cipher.final()])
    return prefix + Buffer.concat([salt, nonce, cipher.getAuthTag(), ciphertext]).toString('base64url')
  } finally {
    key.fill(0)
    clear.fill(0)
  }
}

export function unseal(value, secret) {
  // Preserve existing unsealed v1/v2 installations. A malformed new envelope
  // never falls back to a fresh database or legacy decoding.
  if (!value || !value.startsWith(prefix)) return value
  const payload = value.slice(prefix.length)
  if (!/^[\w-]{60,80100}$/.test(payload)) fail()
  const bytes = Buffer.from(payload, 'base64url')
  if (bytes.toString('base64url') !== payload || bytes.length < 45) fail()
  const key = keyFor(secret, bytes.subarray(0, 16))
  let clear
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(16, 28), { authTagLength: 16 })
    decipher.setAAD(context)
    decipher.setAuthTag(bytes.subarray(28, 44))
    clear = decipher.update(bytes.subarray(44))
    decipher.final()
    return clear.toString('base64url')
  } catch {
    fail()
  } finally {
    key.fill(0)
    clear?.fill(0)
  }
}
