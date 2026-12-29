// Local-only OAuth protocol tests. Never follow a redirect to the provider.
import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { launch, fresh, scratch, password } from './lab.mjs'

test('GitHub defaults to off and ignores credentials without a fixed HTTPS origin', async (t) => {
  const { root, client } = await fresh(t, {
    NICEAPI_GITHUB_CLIENT_ID: 'test-identity',
    NICEAPI_GITHUB_CLIENT_SECRET: password(),
  })
  assert.deepEqual(await root.ok('identity/github/info'), { enabled: false, github: null })
  await root.expect(404, 'identity/github/begin', { mode: 'bind' })
  await client().expect(404, 'identity/github/begin', { mode: 'login' })
})
test('GitHub uses session-bound state, fixed redirect, S256 PKCE and clean cancellation', async (t) => {
  const host = 'identity.example.invalid'
  const clientId = 'niceapi-local'
  const secret = password()
  const svc = await launch(t, scratch(t), {
    NICEAPI_ORIGIN: 'https://' + host,
    NICEAPI_GITHUB_CLIENT_ID: clientId,
    NICEAPI_GITHUB_CLIENT_SECRET: secret,
  })
  function call(path, data, extra = {}) {
    return new Promise((resolve, reject) => {
      const req = request(
        svc.url + path,
        {
          method: data ? 'POST' : 'GET',
          headers: {
            host,
            'content-type': 'application/json',
            'x-niceapi': '1',
            ...extra,
          },
          signal: AbortSignal.timeout(15000),
        },
        (res) => {
          const bytes = []
          res.on('data', (chunk) => bytes.push(chunk))
          res.on('end', () => {
            const raw = Buffer.concat(bytes).toString()
            const json = res.headers['content-type']?.includes('application/json') ? JSON.parse(raw) : null
            resolve({
              status: res.statusCode,
              headers: res.headers,
              json,
              body: raw,
              cookie: res.headers['set-cookie']?.[0]?.split(';')[0],
            })
          })
        },
      )
      req.on('error', reject)
      req.end(data ? JSON.stringify(data) : undefined)
    })
  }
  const setup = await call('/api/setup', { name: 'operator', password: password(), token: svc.setup })
  assert.equal(setup.status, 200)
  const api = '/api/identity/github/'
  const admin = { cookie: setup.cookie, 'x-csrf-token': setup.json.csrf }
  assert.equal((await call(api + 'begin', { mode: 'bind' }, admin)).status, 403)
  assert.equal((await call(api + 'info', undefined, admin)).json.enabled, false)
  const viewer = { name: 'observer', password: password() }
  assert.equal(
    (await call('/api/users', { ...viewer, role: 'viewer', project: 'default' }, admin)).status,
    200,
  )
  const signed = await call('/api/login', viewer)
  assert.equal(signed.status, 200)
  const current = { cookie: signed.cookie, 'x-csrf-token': signed.json.csrf }
  assert.equal((await call(api + 'info', undefined, current)).json.enabled, true)
  const info = await call(api + 'info')
  assert.deepEqual(info.json, { enabled: true, github: null })
  assert.equal((await call('/api/identity/options')).json.github, true)
  assert.equal((await call(api + 'begin', { mode: 'bind' })).status, 401)
  assert.equal((await call(api + 'begin', { mode: 'bind' }, { cookie: signed.cookie })).status, 403)
  assert.equal((await call(api + 'begin', { mode: 'login' }, current)).status, 409)
  assert.equal(
    (await call(api + 'begin', { mode: 'login' }, { origin: 'https://another.invalid' })).status,
    403,
  )
  const start = await call(
    api + 'begin',
    { mode: 'bind', redirect_uri: 'https://another.invalid/', state: 'ignored' },
    current,
  )
  assert.equal(start.status, 200)
  const begin = await call(api + 'begin', { mode: 'login' })
  assert.equal(begin.status, 200)
  const auth = new URL(start.json.url)
  const state = auth.searchParams.get('state')
  assert.equal(auth.origin, 'https://github.com')
  assert.equal(auth.pathname, '/login/oauth/authorize')
  assert.equal(auth.searchParams.get('client_id'), clientId)
  assert.equal(auth.searchParams.get('redirect_uri'), 'https://' + host + '/auth/github/callback')
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(auth.searchParams.get('scope'), '')
  assert.match(auth.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/)
  assert.match(state, /^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(state, new URL(begin.json.url).searchParams.get('state'))
  assert.ok(!start.body.includes(secret))
  assert.doesNotMatch(start.body, /client_secret|code_verifier|nice_session|another.invalid/)
  const line = start.headers['set-cookie'][0]
  assert.match(
    line,
    /^__Host-nice_github=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=300/,
  )
  const nav = { cookie: start.cookie, 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'cross-site' }
  const path = '/auth/github/callback?state=' + state
  const visits = [
    await call(path + '&error=access_denied', undefined, { ...nav, cookie: begin.cookie }),
    await call(path + '&error=access_denied', undefined, nav),
    await call(path + '&error=access_denied', undefined, nav),
  ]
  for (const r of visits) {
    assert.equal(r.status, 303)
    assert.equal(r.headers.location, '/#/github')
    assert.equal(r.headers['cache-control'], 'no-store')
    assert.equal(r.headers['referrer-policy'], 'no-referrer')
    assert.equal(r.headers['set-cookie'], undefined)
    assert.equal(r.body, '')
  }
  const confirmed = await call(api + 'confirm', undefined, { cookie: start.cookie })
  assert.equal(confirmed.status, 409)
  assert.equal(confirmed.json.code, 'github_cancelled')
  assert.equal((await call(api + 'complete', { mode: 'bind' }, current)).status, 409)
  assert.equal((await call(api + 'info', undefined, current)).json.github, null)
  assert.equal(
    (await call(api + 'begin', { mode: 'bind' }, { ...current, host: 'other.invalid' })).status,
    421,
  )
  assert.ok(!svc.stderr().includes(secret))
})
