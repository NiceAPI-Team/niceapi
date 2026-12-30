// Exercise the production decoder with freshly signed fixtures only.
import { generateKeyPairSync, createHash, sign } from 'node:crypto'
import { spawnSync } from 'node:child_process'
const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 })
const { privateKey, publicKey } = pair()
const key = { ...publicKey.export({ format: 'jwk' }), kid: 'example', use: 'sig', alg: 'RS256' }
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const token = (aud, signer) => {
  const iat = Math.floor(Date.now() / 1000)
  const nonce = createHash('sha256').update('niceapi.oidc.v1:verifier').digest('hex')
  const claims = {
    iss: 'https://login.example.com/realm/a',
    sub: 'team-member',
    iat,
    exp: iat + 600,
    nonce,
    aud,
  }
  const body = encode({ alg: 'RS256', kid: key.kid, typ: 'JWT' }) + '.' + encode(claims)
  return body + '.' + sign('sha256', Buffer.from(body), signer).toString('base64url')
}
const data = {
  jwks: { keys: [key] },
  valid: token('app-id', privateKey),
  untrusted: token('app-id', pair().privateKey),
  wrongAudience: token('elsewhere', privateKey),
}
const result = spawnSync('cargo', ['test', '--locked', 'oidc::tests'], {
  env: { ...process.env, NICEAPI_TEST_OIDC: JSON.stringify(data) },
  stdio: 'inherit',
  windowsHide: true,
})
process.exitCode = result.status ?? 1
