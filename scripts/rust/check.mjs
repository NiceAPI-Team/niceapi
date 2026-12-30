// One entry point for local development and native release runners.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
const win = process.platform === 'win32'
const release = process.argv.includes('--release')
function run(tool, ...args) {
  const npm = tool === 'npm' && process.env.npm_execpath
  if (npm) {
    args.unshift(npm)
    tool = process.execPath
  }
  const step = spawnSync(tool, args, { stdio: 'inherit', windowsHide: true, shell: win && tool === 'npm' })
  if (step.error) throw step.error
  if (step.status !== 0) process.exit(step.status || 1)
}
const version = readFileSync('Cargo.toml', 'utf8').match(/^version\s*=\s*"([^"]+)"/m)[1]
assert.equal(
  JSON.parse(readFileSync('web/package.json')).version,
  version,
  'web and gateway version mismatch',
)
run(process.execPath, 'scripts/rust-schema.mjs', '--check')
run(process.execPath, 'scripts/rust-openapi.mjs', '--check')
if (!existsSync('web/node_modules/.package-lock.json'))
  run('npm', 'ci', '--prefix', 'web', '--no-fund', '--no-audit')
run('npm', 'run', 'check', '--prefix', 'web')
run('cargo', 'fmt', '--all', '--check')
run('cargo', 'clippy', '--locked', '--all-targets', '--', '-D', 'warnings')
run('cargo', 'test', '--locked')
run(process.execPath, 'scripts/rust/oidc.mjs')
run('cargo', 'build', '--locked', ...(release ? ['--release'] : []))
process.env.NICEAPI_BIN = resolve(
  process.env.CARGO_TARGET_DIR || 'target',
  release ? 'release' : 'debug',
  win ? 'niceapi.exe' : 'niceapi',
)
const tests = readdirSync('scripts/rust')
  .filter((s) => s.endsWith('.test.mjs'))
  .sort()
  .map((s) => join('scripts/rust', s))
run(process.execPath, '--test', '--test-reporter=spec', '--test-concurrency=1', ...tests)
