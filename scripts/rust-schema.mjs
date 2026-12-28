// Reference snapshot for the Rust port. Never open a live store to generate the schema.
import { Store } from '../src/store.js'
import { readFileSync, writeFileSync } from 'node:fs'
const db = new Store({ memory: true })
try {
  const { user_version } = db.get('PRAGMA user_version')
  if (user_version !== 16) throw new Error('Review the migration before replacing schema v16')
  const rows = db.all(
    "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid",
  )
  const source =
    '-- NiceAPI SQLite v16. Generated from an empty Alpha.2 store by scripts/rust-schema.mjs.\n' +
    rows.map(({ sql }) => sql.trim() + ';').join('\n\n') +
    '\nPRAGMA user_version=16;\n'
  const file = new URL('../gateway/schema.sql', import.meta.url)
  if (process.argv.includes('--check')) {
    if (readFileSync(file, 'utf8').replaceAll('\r\n', '\n') !== source)
      throw new Error('SQLite schema changed. Review v16 compatibility before regenerating.')
  } else {
    writeFileSync(file, source)
  }
} finally {
  db.close()
}
