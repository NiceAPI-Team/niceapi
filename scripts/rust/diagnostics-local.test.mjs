import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

// Execute the exact pure TypeScript used by the browser. No DOM, web build,
// network access, runtime compiler dependency, or separate conversion logic.
const source = readFileSync(new URL('../../web/src/diagnostics-import.tsx', import.meta.url), 'utf8')
const { parseLocal, assemble, groups, projection, validatePrefix, sampleCsv } = await import(
  'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64')
)

test('local import maps CSV, TSV and a sanitized New API channel projection before any upload', () => {
  const sample = parseLocal('channels.CSV', sampleCsv)
  const draft = assemble(sample, 'default')
  assert.equal(draft.channels.length, 2)
  assert.equal(draft.models.length, 1)
  assert.equal(draft.models[0].lanes.length, 2)
  assert.equal(draft.models[0].rate.input, '1.2')
  assert.deepEqual(
    draft.models[0].lanes.map((l) => l.priority),
    [2, 1],
  )
  assert.equal(projection(draft).warnings, undefined)
  validatePrefix('custom-', draft)
  assert.throws(() => validatePrefix('sk-test-0123456789', draft))
  const tsv = parseLocal(
    'x.tsv',
    'custom\t协议\t基础地址\t模型\t型号\n主站\topenai\thttps://example.org/v1\thello\talpha',
  )
  assert.throws(() => assemble(tsv, 'default'))
  tsv.mapping[0] = 'channel'
  tsv.mapping[4] = 'upstream'
  assert.equal(assemble(tsv, 'default').models[0].lanes[0].upstream, 'alpha')
  const data = {
    items: [
      {
        id: 3,
        type: 43,
        name: 'primary',
        status: 1,
        models: ['simple', 'chat'],
        model_mapping: { simple: 'alias', alias: 'end' },
        priority: 90,
        weight: 50,
        group: 'A,B',
      },
      { id: 4, type: 24, name: 'backup', status: 2, models: 'chat', priority: 30, weight: 80, group: 'A' },
      {
        id: 6,
        type: 3,
        name: 'azure',
        base_url: 'https://example.openai.azure.com',
        status: 1,
        models: 'chat',
        weight: 1,
        group: 'C',
      },
    ],
  }
  const table = parseLocal('channels.json', JSON.stringify(data))
  assert.deepEqual(groups(table), ['A', 'B', 'C'])
  const a = assemble(table, 'A')
  assert.equal(a.filtered, 1)
  assert.equal(a.channels[0].url, 'https://api.deepseek.com/v1')
  assert.equal(a.channels[1].provider, 'gemini')
  assert.equal(a.models.find((m) => m.name === 'simple').lanes[0].upstream, 'end')
  assert.deepEqual(
    a.models.find((m) => m.name === 'chat').lanes.map((l) => l.weight),
    [50, 0],
  )
  assert.equal(assemble(table, 'C').channels[0].profile, 'azure')
  assert.equal(assemble(table, 'C').channels[0].url, 'https://example.openai.azure.com/openai/v1')
  const quoted = parseLocal(
    'channels.csv',
    'name,type,base_url,models,model_mapping,status,weight\n"west, region",1,https://example.org/v1,"alpha,beta","{""alpha"":""abc""}",1,16',
  )
  const west = assemble(quoted, 'default')
  assert.equal(west.channels[0].name, 'west, region')
  assert.equal(west.models.length, 2)
  assert.equal(west.models[0].lanes[0].upstream, 'abc')
  assert.equal(parseLocal('offline.niceapi.json', JSON.stringify(west)).models.length, 2)
})
test('local import blocks secret fields, hidden formulas, remote input, malformed metadata and inconsistent mapping', () => {
  const row = {
    name: 'west',
    type: 1,
    base_url: 'https://example.org/v1',
    models: 'a',
    weight: 100,
    status: 1,
  }
  const read = (override) => parseLocal('a.json', JSON.stringify([{ ...row, ...override }]))
  for (const extra of [
    { api_key: '' },
    { token: null },
    { password: 'redacted' },
    { key: '' },
    { authorization: 'x' },
    { original_secret: 'x' },
    { 密钥: '' },
    { channel_info: {} },
    { name: 'Bearer dummy' },
    { models: 'sk-test-not-a-real-key' },
    { name: '=external()' },
    { model_mapping: { api_key: 'fake' } },
  ])
    assert.throws(() => read(extra))
  for (const url of [
    'https://user:pass@example.org/v1',
    'https://foo.test/v1?key=b',
    'https://foo.test/v1#fragment',
    'file:///example',
    'https://foo.test/%6bey',
  ])
    assert.throws(() => read({ base_url: url }))
  for (const raw of [
    'https://remote.invalid/list.json',
    'a,b\n1,2,3',
    'a,b\n"a,b',
    'a,b\n1,=3',
    'name,base_url,models,token\na,b,c,',
  ])
    assert.throws(() => parseLocal('one.csv', raw))
  assert.throws(() => assemble(read({ model_mapping: { a: 'b', b: 'a' } }), 'default'))
  assert.throws(() => assemble(read({ type: 99 }), 'default'))
  assert.throws(() => assemble(read({ input: '1', output: '1.0000001' }), 'default'))
  const different = parseLocal(
    'two.json',
    JSON.stringify([row, { ...row, name: 'north', input: 0.7, output: 0.4 }]),
  )
  assert.throws(() => assemble(different, 'default'))
  const original = assemble(read({}), 'default')
  for (const change of [
    (d) => (d.warnings = [{ password: 'hidden' }]),
    (d) => (d.channels[0].key = 'hidden'),
    (d) => (d.models[0].lanes[0].key = 'hidden'),
    (d) => (d.models[0].rate = { mode: 'request', each: '0.1', password: 'hidden' }),
    (d) => (d.models[0].warning = 'token=hidden'),
    (d) => (d.channels[0].name = 'Bearer dummy'),
  ]) {
    const copy = structuredClone(original)
    change(copy)
    assert.throws(() => parseLocal('offline.niceapi.json', JSON.stringify(copy)))
  }
})
