// Local-only OAuth protocol tests. Never follow a redirect to the provider.
import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { launch, fresh, scratch, password } from './lab.mjs'

const host = 'identity.example.invalid'
const origin = 'https://' + host
const oauth = '/api/identity/oauth/'
const choices = [
  { id: 'gitlab', template: 'gitlab', clientId: 'test-gitlab' },
  { id: 'chat', template: 'discord', clientId: '12345678' },
  { id: 'google', template: 'google', clientId: 'test.apps.googleusercontent.com' },
  {
    id: 'studio',
    template: 'custom',
    label: '工作账号',
    clientId: 'test-team',
    origin: 'https://login.example.invalid',
    authorizePath: '/authorize',
    tokenPath: '/session/token',
    userinfoPath: '/api/me',
    subjectPath: 'data.profile.uid',
    scope: 'read:profile',
  },
]
const secrets = Object.fromEntries(
  choices.map((p) => ['NICEAPI_OAUTH_' + p.id.toUpperCase() + '_SECRET', password()]),
)
async function fixture(t, providers = choices) {
  const svc = await launch(t, scratch(t), {
    NICEAPI_ORIGIN: origin,
    NICEAPI_OAUTH_PROVIDERS: JSON.stringify(providers),
    ...secrets,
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

  const admin = { cookie: setup.cookie, 'x-csrf-token': setup.json.csrf }
  const user = { name: 'Member', password: password() }
  assert.equal((await call('/api/users', { ...user, role: 'member', project: 'default' }, admin)).status, 200)
  const login = await call('/api/login', user)
  assert.equal(login.status, 200)
  const member = { cookie: login.cookie, 'x-csrf-token': login.json.csrf }
  return { call, admin, member, svc }
}
test('OAuth identity sources default off and fail closed on partial or invalid deployment settings', async (t) => {
  const { root, client } = await fresh(t, { NICEAPI_OAUTH_PROVIDERS: JSON.stringify(choices), ...secrets })
  assert.equal((await root.ok('identity/options')).oauth, undefined)
  assert.equal((await root.ok('identity/oauth/info')).invalid, true)
  await client().expect(404, 'identity/oauth/begin', { provider: 'studio', mode: 'login' })
  const { call, admin, member } = await fixture(t, [
    choices[0],
    { ...choices[3], userinfoPath: '//other.invalid/me' },
  ])
  assert.equal((await call('/api/identity/options')).json.oauth, undefined)
  assert.equal((await call(oauth + 'info', undefined, admin)).json.invalid, true)
  assert.equal((await call(oauth + 'info', undefined, member)).json.invalid, false)
  assert.equal((await call(oauth + 'begin', { mode: 'bind', provider: 'studio' }, member)).status, 404)
})

test('OAuth configuration: member-only binding, administrator exclusion, separate callbacks and no secret leakage', async (t) => {
  const { call, admin, member, svc } = await fixture(t)
  const options = await call('/api/identity/options')
  assert.deepEqual(
    options.json.oauth.map((p) => p.id),
    choices.map((p) => p.id),
  )
  assert.doesNotMatch(options.body, /clientId|subjectPath|userinfoPath|tokenPath|session\/token|profile\.uid/)
  assert.equal((await call(oauth + 'info')).status, 401)
  const info = await call(oauth + 'info', undefined, member)
  assert.equal(info.json.canBind, true)
  assert.deepEqual(info.json.links, [])
  assert.deepEqual(info.json.providers, options.json.oauth)
  assert.equal((await call(oauth + 'info', undefined, admin)).json.canBind, false)
  const attempt = { provider: 'studio', mode: 'bind' }
  assert.equal((await call(oauth + 'begin', attempt, admin)).status, 403)
  assert.equal((await call(oauth + 'begin', attempt, { cookie: member.cookie })).status, 403)
  assert.equal((await call(oauth + 'begin', attempt)).status, 401)
  assert.equal((await call(oauth + 'begin', { ...attempt, mode: 'login' }, member)).status, 409)
  assert.equal((await call(oauth + 'begin', { ...attempt, provider: 'absent' }, member)).status, 404)
  const origins = [
    'https://gitlab.com/oauth/authorize',
    'https://discord.com/oauth2/authorize',
    'https://accounts.google.com/o/oauth2/v2/auth',
    'https://login.example.invalid/authorize',
  ]
  const scopes = ['read_user', 'identify', 'openid profile', 'read:profile']
  const states = new Set()
  for (const [i, p] of choices.entries()) {
    const start = await call(
      oauth + 'begin',
      {
        mode: 'bind',
        provider: p.id,
        redirect_uri: 'https://other.invalid',
        origin: 'https://other.invalid',
        state: 'ignored',
        role: 'admin',
      },
      member,
    )
    assert.equal(start.status, 200)
    const url = new URL(start.json.url)
    assert.equal(url.origin + url.pathname, origins[i])
    assert.equal(url.searchParams.get('scope'), scopes[i])
    assert.equal(url.searchParams.get('client_id'), p.clientId)
    assert.equal(url.searchParams.get('response_type'), 'code')
    assert.equal(url.searchParams.get('redirect_uri'), origin + '/auth/oauth/' + p.id + '/callback')
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
    assert.match(url.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/)
    assert.match(url.searchParams.get('state'), /^[A-Za-z0-9_-]{43}$/)
    states.add(url.searchParams.get('state'))
    assert.match(
      start.headers['set-cookie'][0],
      /^__Host-nice_oauth=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=300/,
    )
    assert.doesNotMatch(start.body, /client_secret|code_verifier|nice_session|other.invalid/)
    for (const secret of Object.values(secrets))
      assert.ok(
        !start.body.includes(secret) && !options.body.includes(secret) && !svc.stderr().includes(secret),
      )
  }
  assert.equal(states.size, 4)
})

test('OAuth cancellation consumes state only for the matching source and browser, with a clean local redirect', async (t) => {
  const { call, member } = await fixture(t)
  const start = await call(oauth + 'begin', { mode: 'bind', provider: 'studio' }, member)
  const second = await call(oauth + 'begin', { mode: 'login', provider: 'studio' })
  const state = new URL(start.json.url).searchParams.get('state')
  const get = (provider, cookie) =>
    call('/auth/oauth/' + provider + '/callback?state=' + state + '&error=access_denied', undefined, {
      cookie,
      'sec-fetch-mode': 'navigate',
      'sec-fetch-site': 'cross-site',
    })
  const read = async () => (await call(oauth + 'confirm', undefined, { cookie: start.cookie })).json.code
  for (const wrong of [await get('google', start.cookie), await get('studio', second.cookie)]) {
    assert.equal(wrong.status, 303)
    assert.equal(wrong.headers.location, '/#/oauth')
  }
  assert.equal(await read(), 'oauth_expired')
  const denied = await get('studio', start.cookie)
  assert.equal(denied.status, 303)
  assert.equal(denied.headers.location, '/#/oauth')
  assert.equal(denied.headers['cache-control'], 'no-store')
  assert.equal(denied.headers['referrer-policy'], 'no-referrer')
  assert.equal(denied.headers['set-cookie'], undefined)
  assert.equal(denied.body, '')
  assert.equal(await read(), 'oauth_cancelled')
  assert.equal((await get('studio', start.cookie)).status, 303)
  assert.equal(await read(), 'oauth_cancelled')
  assert.equal(
    (
      await call(
        oauth + 'complete',
        { mode: 'login', provider: 'studio', confirmation: 'not-valid' },
        { cookie: start.cookie },
      )
    ).status,
    409,
  )
  assert.deepEqual((await call(oauth + 'info', undefined, member)).json.links, [])
  assert.equal(
    (await call(oauth + 'begin', { mode: 'login', provider: 'studio' }, { origin: 'https://other.invalid' }))
      .status,
    403,
  )
  assert.equal(
    (await call(oauth + 'begin', { mode: 'login', provider: 'studio' }, { host: 'other.invalid' })).status,
    421,
  )
})
