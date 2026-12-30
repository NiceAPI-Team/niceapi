import assert from 'node:assert/strict'
import test from 'node:test'
import { fresh, launch } from './lab.mjs'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = 'vector_stores'
const payload = (content, name = 'handbook.md', purpose = 'user_data') => {
  const d = new FormData()
  d.set('file', new Blob([content]), name)
  d.set('purpose', purpose)
  return d
}
const active = { documents: true, secrets: 'block', contact: 'mask' }
async function setup(t) {
  const app = await fresh(t)
  const a = app.root
  const first = await a.ok('keys', { name: 'main', project: 'default' })
  const other = await a.ok('keys', { name: 'other', project: 'default' })
  const project = (version, protection) => a.ok('projects/default', { name: 'Docs', version, protection })
  let instance = app
  const api = async (path, d, status = 200, key = first.token) => {
    const form = d instanceof FormData,
      headers = { authorization: 'Bearer ' + key }
    if (!form && d) headers['content-type'] = 'application/json'
    const r = await instance.call('/v1/' + path, {
      method: d === null ? 'DELETE' : d ? 'POST' : 'GET',
      headers,
      body: form ? d : d ? JSON.stringify(d) : undefined,
    })
    const result = r.headers.get('content-type').includes('application/json')
      ? await r.json()
      : await r.text()
    assert.equal(r.status, status, [path, r.status, result?.error?.code, result?.error?.message].join(' '))
    return result
  }
  return {
    app,
    api,
    other: other.token,
    project,
    reopen: async () => {
      instance = await launch(t, app.dir)
    },
  }
}
test('encrypted local files: opt-in, strict purpose isolation, input protection and current key', async (t) => {
  const { app, api, project, other, reopen } = await setup(t)
  await api(root, undefined, 403)
  await api('files', payload('test'), 403)
  await app.root.expect(400, 'projects/default', {
    version: 1,
    name: 'Docs',
    protection: { documents: true, stateless: true },
  })
  await project(1, active)
  const line = '手册 contact staff@example.org for sundial-zebra-785.\r\n'
  const file = await api('files', payload(line, 'sealed-handbook.txt'))
  assert.equal(file.redacted, true)
  assert.equal(file.purpose, 'user_data')
  const url = 'files/' + file.id
  assert.equal(await api(url + '/content'), line.replace('staff@example.org', '[EMAIL]'))
  assert.deepEqual(
    (await api('files')).data.map((x) => x.id),
    [file.id],
  )
  await api('files?purpose=batch', undefined, 403)
  await api('files', payload('PRIVATE KEY-----'), 403)
  await api('files', payload('x', 'no.pdf'), 400)
  await api('files', payload('a'.repeat(131073)), 400)
  await api(url, undefined, 404, other)
  await api(url + '/content', undefined, 404, other)
  await api(url, null, 404, other)
  const store = await api(root, { name: 'sealed-vault-name', file_ids: [file.id] })
  assert.equal(store.file_counts.completed, 1)
  const base = root + '/' + store.id
  await api(base, undefined, 404, other)
  await api(base + '/search', { query: 'test' }, 404, other)
  await api(root, { file_ids: [file.id] }, 404, other)
  await api(base + '/files/' + file.id, null, 404, other)
  await api(base, null, 404, other)
  await project(2, { batches: true })
  assert.deepEqual((await api('files')).data, [])
  await api(url + '/content', undefined, 403)
  await api(base + '/files', undefined, 403)
  await project(3, active)
  assert.doesNotMatch(
    JSON.stringify(await app.root.ok('audit')),
    /sundial-zebra|sealed-handbook|sealed-vault|staff@example/,
  )
  await app.close()
  for (const file of readdirSync(app.dir, { withFileTypes: true }).filter((x) => x.isFile())) {
    const bytes = readFileSync(join(app.dir, file.name))
    for (const text of ['sundial-zebra', 'staff@example.org', 'sealed-handbook', 'sealed-vault-name'])
      assert.equal(bytes.includes(text), false)
  }
  await reopen()
  assert.equal((await api(base + '/search', { query: 'sundial' })).data[0].file_id, file.id)
  await api(url, null)
  assert.equal((await api(base)).file_counts.total, 0)
  assert.deepEqual((await api(base + '/search', { query: 'sundial' })).data, [])
})
test('local sparse ranking handles CJK and English, pagination, typed filters and detachment', async (t) => {
  const { api, project } = await setup(t)
  await project(1, active)
  const a = await api('files', payload('天气预报只适用于周末，注意带伞。', 'rain.txt', 'assistants'))
  const b = await api('files', payload('企业退款流程。请在七日内申请退款。 Billing terms.', 'billing.md'))
  const lib = await api(root, { name: 'Help', file_ids: [a.id] }),
    folder = root + '/' + lib.id
  await api(folder + '/files', { file_id: b.id, attributes: { lang: 'zh', revision: 3 } })
  assert.equal((await api(folder)).usage_bytes, a.bytes + b.bytes)
  const top = await api(folder + '/files?limit=1')
  assert.ok(top.has_more)
  assert.equal((await api(folder + '/files?after=' + top.last_id)).data.length, 1)
  const find = (q) => api(folder + '/search', q)
  const first = await find({ query: '如何申请退款', max_num_results: 1 })
  assert.equal(first.data[0].file_id, b.id)
  assert.ok(first.data[0].score > 0 && first.data[0].score <= 1)
  assert.equal(
    (
      await find({
        query: ['billing', '天气'],
        filters: {
          type: 'and',
          filters: [
            { type: 'eq', key: 'lang', value: 'zh' },
            { type: 'gte', key: 'revision', value: 3 },
          ],
        },
      })
    ).data.length,
    1,
  )
  assert.equal((await find({ query: 'billing', ranking_options: { score_threshold: 1 } })).data.length, 0)
  await api(folder + '/search', { query: 'hi', rewrite_query: true }, 400)
  await api(folder + '/search', { query: 'hi', filters: { type: 'bogus' } }, 400)
  await api(folder + '/search', { query: 'hi', max_num_results: 55 }, 400)
  await api(folder + '/files/' + b.id, null)
  assert.deepEqual((await find({ query: 'billing' })).data, [])
  assert.equal((await api('files/' + b.id)).filename, 'billing.md')
  await api(folder, null)
  await api(folder, undefined, 404)
  assert.equal((await api('files')).data.length, 2)
})
