import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
async function checker(doc, errors) {
  if (!process.env.NICEAPI_VALIDATE_OAS) return () => {}
  await require('@apidevtools/swagger-parser').validate(structuredClone(doc))
  const Ajv = require('ajv/dist/2020')
  const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true })
  return (schema, payload, label) => {
    const verify = ajv.compile({ components: doc.components, ...schema })
    if (!verify(payload)) errors.push({ label, errors: verify.errors })
  }
}

export async function publicContract(t, s, chat, hidden, refundFirst) {
  const r = await fetch(s.url + '/openapi.json')
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-type'), /application\/json/)
  const doc = await r.json()
  const source = JSON.stringify(doc)
  for (const text of [hidden, s.k1.token, s.fake.url, 'fixture-test-only', '/api/setup'])
    assert.ok(!source.includes(text))
  const issues = []
  const check = await checker(doc, issues),
    operations = new Map(),
    completed = new Set()
  for (const [path, item] of Object.entries(doc.paths))
    for (const [method, op] of Object.entries(item)) {
      assert.ok(!operations.has(op.operationId), 'duplicate operation ' + op.operationId)
      operations.set(op.operationId, { path, method, op })
    }
  async function run(id, data, headers = {}, values = {}, expected = 200) {
    const { op, path, method } = operations.get(id)
    let url = path.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(values[name] ?? 'nice'))
    if (id === 'streamGenerateContent') url += '?alt=sse'
    const request = {
      method: method.toUpperCase(),
      headers: { authorization: 'Bearer ' + s.k1.token, ...headers },
    }
    const form = op.requestBody?.content['multipart/form-data']
    if (form) {
      check(form.schema, data, id + ' form')
      request.body = new FormData()
      for (const [name, value] of Object.entries(data)) {
        if (name === 'image' || name === 'file')
          request.body.append(
            name,
            new Blob([
              id === 'uploadBatchFile'
                ? Array.from({ length: 8 }, (_, i) =>
                    JSON.stringify({
                      custom_id: 'item-' + i,
                      method: 'POST',
                      url: '/v1/chat/completions',
                      body: chat,
                    }),
                  ).join('\n')
                : 'fixture',
            ]),
            value,
          )
        else request.body.append(name, value)
      }
    } else if (data) {
      if (expected === 200) check(op.requestBody.content['application/json'].schema, data, id + ' body')
      request.headers['content-type'] = 'application/json'
      request.body = JSON.stringify(data)
    }
    const res = await fetch(s.url + url, request)
    const mime = res.headers.get('content-type').split(';')[0]
    const set = op.responses[expected] || op.responses.default
    const media = set.content[mime] ?? set.content[mime.split('/')[0] + '/*']
    assert.ok(media, 'undocumented response type ' + id + ' ' + mime)
    const answer = mime === 'application/json' ? await res.json() : await res.text()
    assert.equal(res.status, expected, id + ' ' + JSON.stringify(answer?.error))
    assert.ok(res.headers.get('x-request-id'))
    check(media.schema, answer, id + ' response')
    if (expected === 200) completed.add(id)
    return answer
  }
  const contents = [{ role: 'user', parts: [{ text: 'hi' }] }]
  const idem = { 'Idempotency-Key': 'request-1' }
  const input = { model: 'responses', input: 'hi' }
  for (const op of ['listModels', 'getModel', 'listGeminiModels', 'getGeminiModel', 'usage', 'listRefunds'])
    await run(op)
  if (operations.has('keyUsage')) {
    assert.equal((await run('keyUsage')).daily.length, 7)
    assert.equal((await run('compatibleUsage')).data.object, 'token_usage')
  }
  await run('estimate', { request: chat })
  await run('chat', chat, idem)
  await run('chat', chat, idem, {}, 409)
  await run('chat', { ...chat, stream: true })
  const list = await run('listRequests')
  const original = list.data[0]
  await refundFirst(original.id)
  const refunds = await run('listRefunds')
  assert.equal(refunds.data[0].request_id, original.id)
  await run('getReceipt', null, {}, list.data[0])
  await run('receiptByTag', null, idem)
  await run('messages', chat)
  await run('countMessages', chat)
  const response = await run('responses', { ...input, store: true })
  await run('forgetResponse', { id: response.id })
  await run('countResponses', input)
  if (operations.has('compactResponses')) {
    const reply = await run('compactResponses', input)
    assert.equal(reply.output[0].type, 'compaction')
    await run('engineEmbedding', { input: 'sample' }, {}, { alias: 'embedding' })
    // These providers have fixed public destinations. Never issue paid requests in CI.
    // Check both contracts, and verify that no matching grant fails closed at the gateway.
    for (const [id, body, result] of [
      ['toolsSearch', { query: 'public docs', count: 2 }, { type: 'text', results: [] }],
      ['toolsFetch', { url: 'https://www.rust-lang.org/' }, { title: 'Example', content: 'Test' }],
    ]) {
      const { op } = operations.get(id)
      check(op.requestBody.content['application/json'].schema, body, id + ' input')
      check(op.responses[200].content['application/json'].schema, result, id + ' sample')
      const denied = await run(id, body, {}, {}, 404)
      assert.equal(denied.error.code, 'model_not_found')
      completed.add(id)
    }
  }
  // The legacy Node API only exposes HTTP. Exercise the upgrade whenever advertised.
  const socket = operations.get('connectResponseSocket')
  if (socket) {
    assert.equal(socket.method, 'get')
    assert.ok(socket.op.responses[101])
    const ws = new WebSocket(s.url.replace(/^http/, 'ws') + socket.path, {
      headers: { authorization: 'Bearer ' + s.k1.token },
    })
    const signal = AbortSignal.timeout(10000)
    try {
      await once(ws, 'open', { signal })
      const result = new Promise((resolve, reject) => {
        ws.onmessage = (event) => {
          try {
            const message = JSON.parse(event.data)
            if (message.type === 'response.completed') resolve(message)
            if (message.type === 'error') reject(new Error('WS ' + message.error?.code))
          } catch (error) {
            reject(error)
          }
        }
        ws.onerror = () => reject(new Error('Response socket failed'))
        ws.onclose = () => reject(new Error('Response socket ended early'))
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      ws.send(JSON.stringify({ type: 'response.create', ...input, generate: false, store: false }))
      const message = await result
      assert.deepEqual(message.response.output, [])
      completed.add(socket.op.operationId)
    } finally {
      ws.close()
    }
  }
  const realtime = operations.get('connectRealtimeSession')
  if (realtime) {
    assert.equal(realtime.method, 'get')
    assert.equal(realtime.path, '/v1/realtime')
    assert.ok(realtime.op.responses[101])
    await run('estimate', { model: s.alias, endpoint: 'realtime', request: {} })
    const session = await s.realtime()
    try {
      assert.equal((await session.read('session.created')).session.model, s.alias)
      session.send(realtime.op['x-websocket'].example)
      assert.equal((await session.read('response.done')).response.status, 'completed')
      completed.add(realtime.op.operationId)
    } finally {
      session.ws.close()
      await session.closed()
    }
  }
  for (const action of ['generateContent', 'streamGenerateContent', 'countTokens'])
    await run(action, { contents })
  for (const prefix of ['', 'v1_', 'express_', 'expressBeta_']) {
    const row = { model: 'models/native-vector', content: { parts: [{ text: 'hello' }] } }
    const args = { alias: 'native-vector' }
    await run(prefix + 'embedContent', row, {}, args)
    await run(prefix + 'batchEmbedContents', { requests: [row, row] }, {}, args)
  }
  for (const kind of ['embedding', 'moderation', 'speech']) await run(kind, { model: kind, input: 'sample' })
  await run('rerank', { model: 'rerank', query: 'text', documents: ['text', 'data'] })
  await run('completion', { model: 'completion', prompt: 'sample' })
  await run('image', { model: 'image', prompt: 'sample' })
  await run('imageEdit', { model: 'imageEdit', prompt: 'sample', image: 'fixture.png' })
  for (const kind of ['transcription', 'translation']) await run(kind, { model: kind, file: 'sample.wav' })
  for (const suffix of ['', 'Ark', 'V1']) {
    const job = await run('video' + suffix, {
      model: 'video',
      duration: 5,
      resolution: '720p',
      generate_audio: false,
      content: [{ type: 'text', text: 'sample' }],
    })
    await run('listVideo' + suffix)
    await run('getVideo' + suffix, null, {}, job)
  }
  if (operations.has('mjImagine')) {
    const out = await run('mjImagine', { model: 'midjourney', prompt: 'Illustration' })
    let parent
    for (let i = 0; i < 32; i++) {
      parent = await run('mjFetch', null, {}, { id: out.result })
      if (parent.status === 'SUCCESS') break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    assert.equal(parent.status, 'SUCCESS')
    await run('mjChange', { taskId: out.result, action: 'UPSCALE', index: 1 })
  }
  if (operations.has('createVectorStore')) {
    const doc = await run('uploadBatchFile', { purpose: 'user_data', file: 'notes.md' })
    await run('batchContent', null, {}, doc)
    const folder = await run('createVectorStore', { name: 'Handbook' })
    const ids = { vector_store_id: folder.id, file_id: doc.id }
    await run('updateVectorStore', { name: 'Guide' }, {}, ids)
    await run('listVectorStores')
    await run('getVectorStore', null, {}, ids)
    await run('attachVectorFile', { file_id: doc.id }, {}, ids)
    await run('getVectorFile', null, {}, ids)
    await run('listVectorFiles', null, {}, ids)
    const matches = await run('searchVectorStore', { query: 'messages' }, {}, ids)
    assert.equal(matches.data[0].file_id, doc.id)
    await run('detachVectorFile', null, {}, ids)
    await run('deleteVectorStore', null, {}, ids)
    await run('deleteBatchFile', null, {}, doc)
  }
  const file = await run('uploadBatchFile', { purpose: 'batch', file: 'fixture.jsonl' })
  await run('listBatchFiles')
  await run('batchFile', null, {}, file)
  await run('batchContent', null, {}, file)
  const data = { input_file_id: file.id, endpoint: '/v1/chat/completions', completion_window: '24h' }
  await run('previewBatch', data)
  const batch = await run('createBatch', data)
  await run('listBatches')
  await run('getBatch', null, {}, batch)
  let final = await run('cancelBatch', null, {}, batch)
  for (let i = 0; i < 60 && ['in_progress', 'cancelling'].includes(final.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    final = await run('getBatch', null, {}, batch)
  }
  assert.equal(final.status, 'cancelled')
  await run('unsubmitted', null, {}, batch)
  await run('deleteBatchFile', null, {}, file)
  const remaining = [...operations.keys()].filter((id) => !completed.has(id))
  assert.deepEqual(remaining, [])
  assert.deepEqual(issues, [])
  t.diagnostic(
    'Validated ' +
      completed.size +
      ' operations' +
      (process.env.NICEAPI_VALIDATE_OAS ? ' with Swagger Parser and Ajv' : ''),
  )
}
