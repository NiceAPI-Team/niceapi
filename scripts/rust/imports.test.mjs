import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { binary, fresh, scratch } from './lab.mjs'
import { convert } from '../migrate.js'

const command = (source, out, status = 0) => {
  const p = spawnSync(binary, ['--migrate', source, '--out=' + out], { windowsHide: true, encoding: 'utf8' })
  assert.equal(p.status, status, p.stderr.slice(-248))
  assert.doesNotMatch(p.stderr + p.stdout, /fake-secret|forbidden-server/)
}
test('native converter reads a narrow SQLite projection and writes a new private draft only', async (t) => {
  const dir = scratch(t),
    source = join(dir, 'backup.sqlite'),
    out = join(dir, 'ready.niceapi.json')
  const db = new DatabaseSync(source)
  db.exec(`CREATE TABLE channels(id INTEGER,type INTEGER,"key" TEXT,name TEXT,models TEXT,model_mapping BLOB,status INTEGER,weight INTEGER,priority INTEGER,"group" TEXT,base_url TEXT);
 INSERT INTO channels VALUES (5,1,'fake-secret','primary','sky,other,loop','{"sky":"bright","bright":"moon","loop":"cycle","cycle":"loop"}',1,90,100,'default','');
 INSERT INTO channels VALUES (3,1,'fake-secret','backup','sky','{}',0,40,11,'default','');
 INSERT INTO channels VALUES (9,1,'fake-secret','forbidden-server','sky','{}',1,10,100,'work','');
 INSERT INTO channels VALUES (10,1,'fake-secret','unsafe','sky','{}',1,10,100,'default','https://example.com?token=fake-secret');
 CREATE TABLE options("key" TEXT,value TEXT);
 INSERT INTO options VALUES ('ModelRatio','{"sky":1.5}'),('GroupRatio','{"default":1.25}'),('CompletionRatio','{"sky":3}'),('CacheRatio','{"sky":0.25}'),('AnotherSecret','fake-secret');
 CREATE TABLE tokens(token TEXT);
 INSERT INTO tokens VALUES('fake-secret');`)
  db.close()
  const snap = readFileSync(source)
  command(source, out)
  command(source, out, 1)
  assert.deepEqual(readFileSync(source), snap)
  const payload = readFileSync(out, 'utf8')
  assert.doesNotMatch(payload, /fake-secret|forbidden-server|AnotherSecret|token=/)
  const d = JSON.parse(payload)
  assert.deepEqual([d.filtered, d.skipped, d.channels.length, d.models.length], [1, 1, 2, 2])
  const sky = d.models.find((m) => m.name === 'sky')
  assert.deepEqual(sky.rate, convert(source).models.find((m) => m.name === 'sky').rate)
  assert.equal(sky.rate.input, '3.75')
  assert.equal(sky.rate.output, '11.25')
  assert.deepEqual(
    sky.lanes.map((l) => [l.upstream, l.weight, l.priority]),
    [
      ['sky', 0, 1],
      ['moon', 90, 2],
    ],
  )
  assert.equal(d.models.find((m) => m.name === 'other').rate, null)
})
test('staged JSON drafts require admin review, keep channels inert and detect stale edits', async (t) => {
  const dir = scratch(t),
    source = join(dir, 'channels.json'),
    out = join(dir, 'x.niceapi.json')
  writeFileSync(
    source,
    JSON.stringify({
      data: {
        items: [
          {
            id: 1,
            name: 'A',
            type: 1,
            status: 1,
            models: ['sky', 'sky-embed'],
            key: 'fake-secret',
            weight: 10,
            channel_info: { is_multi_key: true },
          },
        ],
      },
      options: {
        ModelPrice: { sky: 0.05, 'sky-embed': 1 },
        'billing_setting.billing_expr': { 'sky-embed': 'extra' },
      },
    }),
  )
  command(source, out)
  const draft = JSON.parse(readFileSync(out, 'utf8'))
  assert.equal(draft.channels[0].multi, true)
  assert.equal(draft.models[1].rate, null)
  const input = { draft, prefix: 'local-' }
  const a = (await fresh(t)).root
  const p = await a.ok('imports/preview', input)
  assert.equal(p.proposed, 1)
  assert.equal((await a.ok('channels')).length, 0)
  const raw = structuredClone(input)
  raw.draft.channels[0].key = 'fake-secret'
  await a.expect(400, 'imports/stage', raw)
  const blocked = structuredClone(input)
  blocked.draft.channels[0].url = 'http://127.0.0.1:7000/v1'
  assert.equal((await a.ok('imports/preview', blocked)).blocked.length, 1)
  await a.expect(400, 'imports/stage', blocked)
  assert.equal((await a.ok('imports/stage', input)).drafts, 2)
  assert.equal((await a.ok('imports/preview', input)).conflicts.length, 3)
  await a.expect(409, 'imports/stage', input)
  const [ch] = await a.ok('channels')
  assert.equal(ch.enabled, false)
  assert.equal(ch.configured, false)
  await a.expect(400, 'channels/' + ch.id, { ...ch, enabled: true })
  const drafts = await a.ok('imports'),
    model = drafts.find((d) => d.name === 'local-sky')
  assert.equal((await a.ok('state')).draftCount, 2)
  assert.equal(model.spec.lanes[0].channel, ch.id)
  assert.equal(model.spec.enabled, false)
  await a.expect(409, 'models/publish', { models: [model.spec] })
  const data = { models: [{ ...model.spec, draftAt: model.at }] }
  await a.ok('models/preview', data)
  assert.equal((await a.ok('imports')).length, 2)
  await a.ok('models/publish', data)
  assert.equal((await a.ok('imports')).length, 1)
  await a.expect(409, 'imports/discard', { names: ['local-sky-embed', 'local-sky'] })
  assert.equal((await a.ok('imports')).length, 1)
  await a.ok('imports/discard', { names: ['local-sky-embed'] })
  assert.equal((await a.ok('imports')).length, 0)
})
