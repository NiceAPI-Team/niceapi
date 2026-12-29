// Browser-equivalent, isolated WebAuthn ceremonies. No system credential
// manager, real site or remote authenticator is involved.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { request } from 'node:http'
import { launch, scratch, password, fresh } from './lab.mjs'

const host = 'login.example.invalid'
const origin = 'https://' + host
const routes = 'identity/passkeys/'
const base64 = (b) => b.toString('base64url')
const hash = (b) => createHash('sha256').update(b).digest()
const hex = (s) => Buffer.from(s, 'hex')

function authenticator() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const { x, y } = publicKey.export({ format: 'jwk' })
  const raw = randomBytes(32)
  const id = base64(raw)
  const base = { id, rawId: id, type: 'public-key' }
  let handle
  let count = 0
  function create(opts, flags = 0x45) {
    handle = opts.user.id
    // CBOR COSE EC2 / ES256 / P-256, followed by a "none" attestation.
    const cose = Buffer.concat([
      hex('a5010203262001215820'),
      Buffer.from(x, 'base64url'),
      hex('225820'),
      Buffer.from(y, 'base64url'),
    ])
    const authData = Buffer.concat([
      hash(host),
      Buffer.from([flags]),
      Buffer.alloc(20),
      Buffer.from([0, raw.length]),
      raw,
      cose,
    ])
    const cbor = Buffer.concat([
      hex('a363666d74646e6f6e656761747453746d74a068617574684461746158'),
      Buffer.of(authData.length),
      authData,
    ])
    const client = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', origin, challenge: opts.challenge, crossOrigin: false }),
    )
    return {
      ...base,
      response: { clientDataJSON: base64(client), attestationObject: base64(cbor), transports: ['internal'] },
      clientExtensionResults: { credProps: { rk: true } },
    }
  }
  function get(opts, overrides = {}) {
    const client = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        origin,
        challenge: opts.challenge,
        crossOrigin: false,
        ...overrides.client,
      }),
    )
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(overrides.count ?? ++count)
    const authData = Buffer.concat([
      hash(overrides.domain ?? host),
      Buffer.of(overrides.flags ?? 0x05),
      counter,
    ])
    const signature = sign('sha256', Buffer.concat([authData, hash(client)]), privateKey)
    return {
      ...base,
      response: {
        clientDataJSON: base64(client),
        authenticatorData: base64(authData),
        signature: base64(signature),
        userHandle: overrides.handle ?? handle,
      },
      clientExtensionResults: {},
    }
  }
  return { create, get, id }
}

function agent(svc) {
  return async function call(path, body, headers = {}, status = 200) {
    const { code, data, cookies } = await new Promise((resolve, reject) => {
      const h = { host, origin, 'x-niceapi': '1', 'content-type': 'application/json', ...headers }
      if (h.origin === null) delete h.origin
      const req = request(
        svc.url + '/api/' + path,
        { method: body ? 'POST' : 'GET', headers: h, signal: AbortSignal.timeout(15000) },
        (res) => {
          const chunks = []
          res.on('data', (b) => chunks.push(b))
          res.on('end', () => {
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString())
              resolve({ code: res.statusCode, data, cookies: res.headers['set-cookie'] || [] })
            } catch {
              reject(Error(path + ' non-JSON response ' + res.statusCode))
            }
          })
        },
      )
      req.on('error', reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
    assert.ok([status].flat().includes(code), path + ' ' + code + ' ' + (data.error?.code ?? data.code ?? ''))
    const cookie = cookies.find((c) => c.startsWith('nice_session='))?.split(';')[0]
    const pending = cookies.find((c) => c.startsWith('__Host-nice_passkey='))
    if (pending) assert.match(pending, /Path=\/; SameSite=Strict; HttpOnly; Secure/)
    return {
      data,
      status: code,
      pending: pending?.split(';')[0],
      auth: cookie ? { cookie, 'x-csrf-token': data.csrf } : null,
    }
  }
}

async function setup(t) {
  const dir = scratch(t)
  const svc = await launch(t, dir, { NICEAPI_ORIGIN: origin })
  const call = agent(svc)
  const current = password()
  const { auth } = await call('setup', { name: 'Operator', password: current, token: svc.setup })
  const key = authenticator()
  async function register(actor = auth, pw = current, k = key, code) {
    const begin = await call(routes + 'register/begin', { name: 'Desk', current: pw, code }, actor)
    const options = begin.data.publicKey
    assert.equal(options.rp.id, host)
    assert.equal(options.authenticatorSelection.userVerification, 'required')
    assert.equal(options.authenticatorSelection.residentKey, 'required')
    const body = { flow: begin.data.flow, credential: k.create(options) }
    const h = { ...actor, cookie: actor.cookie + '; ' + begin.pending }
    const { data } = await call(routes + 'register/finish', body, h)
    await call(routes + 'register/finish', body, h, 409)
    return data.credential
  }
  async function start(overrides = {}, k = key) {
    const begin = await call(routes + 'login/begin', {})
    assert.equal(begin.data.publicKey.userVerification, 'required')
    assert.equal(begin.data.publicKey.rpId, host)
    assert.deepEqual(begin.data.publicKey.allowCredentials ?? [], [])
    return [
      { flow: begin.data.flow, credential: k.get(begin.data.publicKey, overrides) },
      { cookie: begin.pending },
    ]
  }
  async function grant() {
    const [body, h] = await start()
    const signed = await call(routes + 'login/finish', body, h)
    assert.ok(!signed.auth && signed.pending && signed.pending !== h.cookie)
    assert.notEqual(signed.data.flow, body.flow)
    return signed
  }
  return { svc, dir, call, current, auth, key, register, start, grant }
}

test('Passkeys: discoverable registration, one-use grant, account summary, rename, conflict and revocation', async (t) => {
  const { call, auth, current, key, register, grant } = await setup(t)
  assert.equal((await call('identity/options')).data.passkeys, true)
  const first = await register()
  assert.equal(first.name, 'Desk')
  assert.equal(first.active, true)
  assert.equal(first.lastUsed, null)
  assert.equal(JSON.stringify(first).includes(key.id), false)
  const signed = await grant()
  assert.equal(signed.data.twoFactor, false)
  const input = { flow: signed.data.flow }
  await call(routes + 'login/complete', input, {}, 409)
  const headers = { cookie: signed.pending }
  const session = await call(routes + 'login/complete', input, headers)
  assert.equal(session.data.user.role, 'admin')
  assert.equal(session.data.user.name, 'Operator')
  await call(routes + 'login/complete', input, headers, 409)
  const info = (await call(routes + 'info', undefined, auth)).data
  assert.equal(info.credentials.length, 1)
  const item = info.credentials[0]
  assert.ok(item.lastUsed >= item.created)
  assert.deepEqual(Object.keys(item).sort(), ['active', 'created', 'id', 'lastUsed', 'name', 'version'])
  const edit = { id: item.id, name: 'Office', current }
  await call(routes + 'rename', { ...edit, version: first.version }, auth, 409)
  await call(routes + 'rename', { ...edit, version: item.version }, auth)
  const again = await grant()
  const next = (await call(routes + 'info', undefined, auth)).data.credentials[0]
  assert.equal(next.name, 'Office')
  const revoke = await call(routes + 'revoke', { current, id: item.id, version: next.version }, auth)
  assert.equal(revoke.data.revoked, 1)
  await call(routes + 'login/complete', { flow: again.data.flow }, { cookie: again.pending }, 401)
  await call(routes + 'info', undefined, session.auth, 401)
  assert.deepEqual((await call(routes + 'info', undefined, auth)).data.credentials, [])
})

test('Passkeys: fixed origin, cookie and CSRF scope, user verification, challenge and handle binding', async (t) => {
  const { call, auth, current, key, register, start } = await setup(t)
  for (const headers of [
    { origin: null },
    { origin: 'https://other.example.invalid' },
    { 'sec-fetch-site': 'same-site' },
    { 'x-niceapi': '0' },
  ])
    await call(routes + 'login/begin', {}, headers, 403)
  await call(routes + 'info', undefined, {}, 401)
  await call(routes + 'login/begin', {}, auth, 409)
  await call(routes + 'register/begin', { current, name: 'Laptop' }, { cookie: auth.cookie }, 403)
  const begin = await call(routes + 'register/begin', { current, name: 'Unverified' }, auth)
  const response = { flow: begin.data.flow, credential: key.create(begin.data.publicKey, 0x41) }
  await call(
    routes + 'register/finish',
    response,
    { ...auth, cookie: auth.cookie + '; ' + begin.pending },
    401,
  )
  await register()
  for (const wrong of [
    { flags: 1 },
    { handle: base64(randomBytes(16)) },
    { client: { origin: 'https://sibling.example.invalid' } },
    { domain: 'example.invalid' },
    { client: { challenge: base64(randomBytes(32)) } },
    { client: { crossOrigin: true } },
  ]) {
    const [body, h] = await start(wrong)
    await call(routes + 'login/finish', body, {}, 409)
    await call(routes + 'login/finish', body, h, 401)
    await call(routes + 'login/finish', body, h, 409)
  }
  await call(routes + 'login/begin', {})
  await call(routes + 'login/begin', {}, {}, 429)
})

function otp(secret) {
  const bits = [...secret]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('')
  const key = Buffer.from(bits.match(/.{8}/g).map((v) => parseInt(v, 2)))
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const digest = createHmac('sha1', key).update(b).digest()
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0')
}
test('Passkeys never replace account MFA, and failed MFA consumes the grant', async (t) => {
  const { call, auth, current, register, grant } = await setup(t)
  const { secret } = (await call('security/enroll', { current }, auth)).data
  const { codes } = (await call('security/confirm', { code: otp(secret) }, auth)).data
  await call(routes + 'register/begin', { current, name: 'Laptop' }, auth, 401)
  await register(auth, current, undefined, codes[0])
  const signed = await grant()
  assert.equal(signed.data.twoFactor, true)
  const h = { cookie: signed.pending }
  await call(routes + 'login/complete', { flow: signed.data.flow }, h, 401)
  await call(routes + 'login/complete', { flow: signed.data.flow, code: codes[1] }, h, 409)
  const retry = await grant()
  const result = await call(
    routes + 'login/complete',
    { flow: retry.data.flow, code: codes[1] },
    { cookie: retry.pending },
  )
  assert.equal(result.data.twoFactor, true)
  assert.equal(result.data.user.role, 'admin')
  await call(routes + 'info', undefined, auth, 401)
})

test('Passkeys survive normal restart, remain removable while disabled and are cleared by a password change', async (t) => {
  const { svc, dir, current, auth, register } = await setup(t)
  await register()
  const second = await register(auth, current, authenticator())
  await svc.close()
  const disabled = await launch(t, dir, { NICEAPI_ORIGIN: origin, NICEAPI_PASSKEYS: '0' })
  const call = agent(disabled)
  assert.equal((await call('identity/options')).data.passkeys, undefined)
  await call(routes + 'login/begin', {}, {}, 404)
  const info = (await call(routes + 'info', undefined, auth)).data
  assert.equal(info.enabled, false)
  assert.equal(info.credentials.length, 2)
  assert.equal(
    info.credentials.every((c) => !c.active),
    true,
  )
  await call(routes + 'revoke', { id: second.id, version: second.version, current }, auth)
  const updated = await call('password', { current, password: password() }, auth)
  assert.deepEqual((await call(routes + 'info', undefined, updated.auth)).data.credentials, [])
  await disabled.close()
  const local = await fresh(t)
  assert.equal((await local.root.ok('identity/options')).passkeys, undefined)
  assert.equal((await local.root.ok(routes + 'info')).enabled, false)
})

test('Passkeys never cross owners or follow a viewer into an administrator role', async (t) => {
  const { call, auth, current, register, grant } = await setup(t)
  const account = { name: 'Reader', password: password() }
  const { id } = (await call('users', { ...account, role: 'viewer', project: 'default' }, auth)).data
  const viewer = (await call('login', account)).auth
  const first = await register(viewer, account.password)
  assert.deepEqual((await call(routes + 'info', undefined, auth)).data.credentials, [])
  const edit = { current, id: first.id, version: first.version }
  await call(routes + 'revoke', edit, auth, 404)
  const signed = await grant()
  const login = await call(
    routes + 'login/complete',
    { flow: signed.data.flow, role: 'admin', name: 'Operator' },
    { cookie: signed.pending },
  )
  assert.equal(login.data.user.role, 'viewer')
  assert.equal(login.data.user.id, id)
  const pending = await grant()
  await call('users/' + id, { role: 'admin', enabled: true }, auth)
  await call(routes + 'login/complete', { flow: pending.data.flow }, { cookie: pending.pending }, 401)
  const promoted = await call('login', account)
  assert.equal(promoted.data.user.role, 'admin')
  assert.deepEqual((await call(routes + 'info', undefined, promoted.auth)).data.credentials, [])
})

test('Passkeys: a reset invalidates pending authentications and old credentials', async (t) => {
  const { call, auth, current, register, grant } = await setup(t)
  const account = { name: 'Member', password: password() }
  const { id } = (await call('users', { ...account, role: 'member', project: 'default' }, auth)).data
  const member = await call('login', account)
  await register(member.auth, account.password)
  const pending = await grant()
  const reset = await call('identity/reset/issue', { id, name: account.name, current }, auth)
  const updated = { name: account.name, password: password() }
  await call('identity/recover', { ...updated, token: reset.data.token })
  await call(routes + 'login/complete', { flow: pending.data.flow }, { cookie: pending.pending }, 401)
  const next = await call('login', updated)
  assert.deepEqual((await call(routes + 'info', undefined, next.auth)).data.credentials, [])
})

test('Passkeys: concurrent duplicate requests, invalid signature, counter rollback and rotation of flow cookies', async (t) => {
  const { call, register, start } = await setup(t)
  await register()
  const [challenge, header] = await start()
  const [other, h2] = await start()
  await call(routes + 'login/finish', challenge, h2, 409)
  const results = await Promise.all(
    [0, 1].map(() => call(routes + 'login/finish', challenge, header, [200, 409])),
  )
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const { data, pending } = results.find((r) => r.status === 200)
  await call(routes + 'login/complete', { flow: data.flow }, header, 409)
  other.credential.response.signature = base64(randomBytes(64))
  await call(routes + 'login/finish', other, h2, 401)
  const [rollback, rh] = await start({ count: 1 })
  await call(routes + 'login/finish', rollback, rh, 401)
  const sessions = await Promise.all(
    [0, 1].map(() => call(routes + 'login/complete', { flow: data.flow }, { cookie: pending }, [200, 409])),
  )
  assert.equal(sessions.filter((r) => r.auth).length, 1)
})

test('Passkeys reject a registration confirmed by a different session or stale CSRF token', async (t) => {
  const { auth, current, call, key } = await setup(t)
  const alternate = await call('login', { name: 'Operator', password: current })
  for (const [other, status] of [
    [alternate.auth, 409],
    [{ ...auth, 'x-csrf-token': 'wrong' }, 403],
  ]) {
    const begin = await call(routes + 'register/begin', { current, name: 'Desktop' }, auth)
    const credential = key.create(begin.data.publicKey)
    const body = { credential, flow: begin.data.flow }
    await call(
      routes + 'register/finish',
      body,
      { ...other, cookie: other.cookie + '; ' + begin.pending },
      status,
    )
    await call(routes + 'register/finish', body, { ...auth, cookie: auth.cookie + '; ' + begin.pending }, 409)
  }
  assert.deepEqual((await call(routes + 'info', undefined, auth)).data.credentials, [])
})
