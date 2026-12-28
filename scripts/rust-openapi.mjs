// Keep the public contract shared between the two gateways. Node is only
// required for regenerating the checked-in spec, never for serving it.
import { readFileSync, writeFileSync } from 'node:fs'
import { openapi } from '../src/openapi.js'
const src = readFileSync(new URL('../Cargo.toml', import.meta.url), 'utf8')
const spec = openapi()
spec.info.version = src.match(/^version\s*=\s*"([^"]+)"/m)[1]
const out = new URL('../gateway/openapi.json', import.meta.url)
const body = JSON.stringify(spec) + '\n'
if (process.argv.includes('--check')) {
  if (readFileSync(out, 'utf8').trimEnd() !== body.trimEnd())
    throw new Error('OpenAPI changed. Run node scripts/rust-openapi.mjs')
} else {
  writeFileSync(out, body)
}
