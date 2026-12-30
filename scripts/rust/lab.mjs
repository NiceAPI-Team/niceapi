import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, existsSync, realpathSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'

export const binary = resolve(
  process.env.NICEAPI_BIN ||
    join(
      process.env.CARGO_TARGET_DIR || 'target',
      'debug',
      process.platform === 'win32' ? 'niceapi.exe' : 'niceapi',
    ),
)
export const password = () => randomBytes(23).toString('hex')
const cleanups = new WeakMap()
function onEnd(t, fn) {
  if (!cleanups.has(t)) {
    const tasks = []
    t.after(async () => {
      for (const task of tasks.reverse()) await task()
    })
    cleanups.set(t, tasks)
  }
  cleanups.get(t).push(fn)
}
export function scratch(t) {
  const base = resolve('artifacts/rust-tests')
  mkdirSync(base, { recursive: true })
  const root = mkdtempSync(join(base, 'run-'))
  onEnd(t, () => {
    if (existsSync(root) && dirname(realpathSync(root)) === realpathSync(base))
      rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  })
  return root
}
export function env(dir, extra = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('NICEAPI_')),
  )
  return { ...env, NICEAPI_HOST: '127.0.0.1', NICEAPI_PORT: '0', NICEAPI_DATA: dir, ...extra }
}
export function clone(src, dest) {
  const result = spawnSync(binary, ['--clone', src, dest], {
    env: env(src),
    stdio: 'pipe',
    windowsHide: true,
    encoding: 'utf-8',
    timeout: 20000,
  })
  assert.equal(result.status, 0, result.stderr?.slice(-400))
}
export async function launch(t, dir, extra = {}, args = [], executable = binary) {
  const setup = password()
  const proc = spawn(executable, args, {
    env: env(dir, { NICEAPI_SETUP_TOKEN: setup, ...extra }),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  proc.stderr.on('data', (buf) => {
    stderr = (stderr + buf.toString()).slice(-2000)
  })
  const close = async () => {
    if (proc.exitCode == null && proc.signalCode == null) {
      const end = once(proc, 'exit')
      proc.kill()
      await end
    }
  }
  onEnd(t, close)
  let out = ''
  const url = await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(Error('startup timeout')), extra.NICEAPI_NODE_ROLE === 'standby' ? 65000 : 20000)
    proc.once('exit', () => {
      clearTimeout(timer)
      fail(Error('startup failed ' + stderr.slice(-350)))
    })
    proc.once('error', (e) => {
      clearTimeout(timer)
      fail(e)
    })
    proc.stdout.on('data', (buf) => {
      out += buf.toString()
      const match = out.match(/http:\/\/127\.0\.0\.1:[0-9]+/)
      if (match) {
        clearTimeout(timer)
        ok(match[0])
      }
    })
  })
  const call = async (path, init = {}) => fetch(url + path, { signal: AbortSignal.timeout(20000), ...init })
  function client() {
    let cookie = '',
      csrf = ''
    const req = async (path, data, options = {}) => {
      const resp = await call('/api/' + path, {
        method: data ? 'POST' : 'GET',
        headers: {
          'x-niceapi': '1',
          'x-csrf-token': csrf,
          'content-type': 'application/json',
          cookie,
          ...options,
        },
        body: data ? JSON.stringify(data) : undefined,
      })
      if (resp.headers.has('set-cookie')) cookie = resp.headers.get('set-cookie').split(';')[0]
      const v = resp.headers.get('content-type')?.includes('application/json')
        ? await resp.json()
        : await resp.text()
      if (v.csrf) csrf = v.csrf
      return { response: resp, data: v, status: resp.status }
    }
    const ok = async (path, d) => {
      const r = await req(path, d)
      assert.equal(
        r.status,
        200,
        path +
          ' ' +
          r.status +
          ' ' +
          (r.data.error?.code || '') +
          ' ' +
          (r.data.error?.message || '') +
          ' ' +
          stderr.slice(-290),
      )
      return r.data
    }
    const expect = async (status, ...args) => {
      const r = await req(...args)
      assert.equal(r.status, status, args[0] + ' ' + r.status + ' ' + (r.data.code || ''))
      return r.data
    }
    return { ok, expect, req, headers: () => ({ cookie, 'x-niceapi': '1', 'x-csrf-token': csrf }) }
  }
  return { url, setup, client, call, close, pid: proc.pid, stderr: () => stderr }
}
export async function fresh(t, extra = {}) {
  const dir = scratch(t),
    svc = await launch(t, dir, extra),
    root = svc.client(),
    pass = password()
  const session = await root.ok('setup', { name: 'operator', password: pass, token: svc.setup })
  assert.equal(session.user.role, 'admin')
  return { ...svc, dir, root, pass }
}
