// Two isolated copies of exactly the same v16 store. Never reads the user's data.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { spawnSync } from 'node:child_process'
import { readFileSync, cpSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cpus } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { fixture } from '../provider.js'
import { saveChannel, batch } from '../../src/catalog.js'
import { saveKey } from '../../src/access.js'
import { Store } from '../../src/store.js'
import { version } from '../../src/version.js'
import { scratch, launch } from './lab.mjs'
const exe = resolve(
  process.env.NICEAPI_BIN ||
    join(
      process.env.CARGO_TARGET_DIR || 'target',
      'release',
      process.platform === 'win32' ? 'niceapi.exe' : 'niceapi',
    ),
)
const flags = new Map(process.argv.slice(2).map((x) => x.replace(/^--/, '').split('=')))
function count(name, defaultValue, high) {
  const n = Number(flags.get(name) || defaultValue)
  assert.ok(Number.isSafeInteger(n) && n >= 1 && n <= high, 'invalid --' + name)
  return n
}
const n = count('n', 200, 5000),
  c = count('c', 8, 64),
  rounds = count('rounds', 3, 8),
  warm = Math.min(n, 40)
const round = (x) => Math.round(x * 100) / 100
async function availablePort() {
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  listener.close()
  await once(listener, 'close')
  return String(port)
}
function rss(pid) {
  try {
    if (process.platform === 'linux')
      return round(Number(readFileSync('/proc/' + pid + '/status', 'utf8').match(/VmRSS:\s*(\d+)/)[1]) / 1024)
    const win = process.platform === 'win32'
    const child = win
      ? spawnSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id ' + pid + ').WorkingSet64'],
          { windowsHide: true },
        )
      : spawnSync('ps', ['-o', 'rss=', '-p', String(pid)])
    const bytes = Number(child.stdout.toString().trim()) * (win ? 1 : 1024)
    if (Number.isFinite(bytes) && bytes > 0) return round(bytes / 1048576)
  } catch {}
  return null
}
const model = 'gpt-4o-mini'
function seed(data, url) {
  const db = new Store({ dir: data })
  try {
    const actor = { role: 'admin', name: 'bench' }
    const channel = saveChannel({ db, allow: new Set([url]) }, actor.name, {
      name: 'Local',
      provider: 'openai',
      url: url + '/v1',
      apiKey: 'mock-only',
      parallel: 128,
    }).id
    batch(db, actor.name, {
      models: [
        {
          name: model,
          rate: { mode: 'tokens', input: '0.15', output: '0.6', read: '0.075' },
          lanes: [{ channel, upstream: model }],
        },
      ],
    })
    db.run('UPDATE projects SET budget=?', 5000000000000)
    return saveKey(db, actor, {
      project: 'default',
      name: 'SDK',
      budget: '5000',
      period: 'lifetime',
      modelCaps: { [model]: '5000' },
      rpm: 100000,
      parallel: 128,
    }).token
  } finally {
    db.close()
  }
}
async function run(svc, token, stream, total) {
  const body = JSON.stringify({
    model,
    messages: [{ role: 'user', content: 'Briefly introduce this service.' }],
    max_tokens: 128,
    stream,
    ...(stream && { stream_options: { include_usage: true } }),
  })
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
  let next = 0
  const times = [],
    first = []
  const started = performance.now()
  async function worker() {
    while (next++ < total) {
      const start = performance.now()
      const r = await svc.call('/v1/chat/completions', { method: 'POST', headers, body })
      assert.equal(r.status, 200, 'unexpected http ' + r.status)
      let text = '',
        visible = false
      if (stream) {
        const decoder = new TextDecoder()
        for await (const chunk of r.body) {
          text += decoder.decode(chunk, { stream: true })
          if (!visible && /"content"\s*:\s*"[^"]/.test(text)) {
            first.push(performance.now() - start)
            visible = true
          }
        }
        assert.ok(visible && text.includes('[DONE]'))
      } else {
        text = await r.text()
      }
      assert.ok(text.includes('你好'))
      times.push(performance.now() - start)
    }
  }
  await Promise.all(Array.from({ length: c }, worker))
  return { times, first, elapsed: performance.now() - started }
}
function percentile(values, p) {
  const a = values.toSorted((x, y) => x - y)
  return a.length ? round(a[Math.ceil(a.length * p) - 1]) : null
}
const cleanup = [],
  ctx = { after: (fn) => cleanup.push(fn) }
const dir = scratch(ctx)
const source = join(dir, 'seed')
const local = await fixture()
try {
  const key = seed(source, local.url)
  const svcs = {},
    result = {},
    order = ['node', 'rust']
  for (const id of order) {
    const env = { NICEAPI_ALLOW_ORIGINS: local.url, NICEAPI_PORT: await availablePort() }
    const dest = join(dir, id)
    cpSync(source, dest, { recursive: true })
    const svc =
      id === 'node'
        ? await launch(ctx, dest, env, ['src/main.js'], process.execPath)
        : await launch(ctx, dest, env, [], exe)
    svcs[id] = svc
    result[id] = { initialMiB: rss(svc.pid) }
  }
  for (const stream of [false, true]) {
    const measurements = { node: [], rust: [] }
    for (const name of order) await run(svcs[name], key, stream, warm)
    for (let r = 0; r < rounds; r++) {
      for (const name of (r + Number(stream)) % 2 ? order.toReversed() : order)
        measurements[name].push(await run(svcs[name], key, stream, n))
    }
    for (const name of order) {
      const rows = measurements[name],
        times = rows.flatMap((v) => v.times),
        first = rows.flatMap((v) => v.first)
      assert.equal(times.length, n * rounds)
      result[name][stream ? 'stream' : 'json'] = {
        total: times.length,
        rps: round((times.length * 1000) / rows.reduce((a, b) => a + b.elapsed, 0)),
        p50: percentile(times, 0.5),
        p95: percentile(times, 0.95),
        p99: percentile(times, 0.99),
        firstContentP50: percentile(first, 0.5),
        firstContentP95: percentile(first, 0.95),
        afterMiB: rss(svcs[name].pid),
      }
    }
  }
  for (const name of order) {
    const db = new DatabaseSync(join(dir, name, 'niceapi.sqlite'), { readOnly: true })
    try {
      const totals = db
        .prepare(
          "SELECT count(*) n, sum(charged) charged, sum(hold) held, sum(status!='ok') failures FROM requests",
        )
        .get()
      assert.equal(totals.n, 2 * (warm + n * rounds))
      assert.equal(totals.held, 0)
      assert.equal(totals.failures, 0)
      result[name].ledger = totals
    } finally {
      db.close()
    }
  }
  assert.deepEqual(result.rust.ledger, result.node.ledger)
  const rustVersion = spawnSync(exe, ['--version'], { windowsHide: true, encoding: 'utf8' }).stdout.trim()
  console.log(
    JSON.stringify(
      {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        nodeApp: version,
        rustApp: rustVersion,
        cpu: cpus()[0].model,
        n,
        rounds,
        c,
        warm,
        ms: true,
        result,
      },
      null,
      2,
    ),
  )
} finally {
  try {
    for (const fn of cleanup.reverse()) await fn()
  } finally {
    await local.close()
  }
}
