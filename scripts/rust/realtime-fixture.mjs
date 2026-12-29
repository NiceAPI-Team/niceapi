// Test-only, loopback-only RFC 6455 peer. It implements just the small,
// single-frame text messages and control frames used by these fixtures.
// The downstream client is Node's built-in WebSocket.
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

export const alias = 'voice-demo'
export const remote = 'upstream-voice-for-tests'
export const providerKey = 'unused-local-provider-credential'
const guid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function frame(type, data) {
  const len = data.length
  assert.ok(len < 65536)
  const prefix =
    len < 126 ? Buffer.from([0x80 | type, len]) : Buffer.from([0x80 | type, 126, len >> 8, len & 255])
  return Buffer.concat([prefix, data])
}

function listen(socket, head, receive, errors) {
  let buffered = Buffer.alloc(0)
  function incoming(chunk) {
    buffered = Buffer.concat([buffered, chunk])
    try {
      while (buffered.length >= 2) {
        const opcode = buffered[0] & 15
        if (!(buffered[0] & 0x80) || !(buffered[1] & 0x80)) throw Error('expected one masked frame')
        let len = buffered[1] & 127
        if (len === 127) throw Error('fixture payload too long')
        let offset = 2
        if (len === 126) {
          if (buffered.length < 4) return
          len = buffered.readUInt16BE(2)
          offset = 4
        }
        const start = offset + 4
        if (buffered.length < start + len) return
        const payload = Buffer.from(buffered.subarray(start, start + len))
        for (let i = 0; i < len; i++) payload[i] ^= buffered[offset + (i % 4)]
        buffered = buffered.subarray(start + len)
        if (opcode === 8) {
          socket.end(frame(8, payload))
          return
        }
        if (opcode === 9) {
          socket.write(frame(10, payload))
          continue
        }
        if (opcode === 10) continue
        if (opcode !== 1) throw Error('unexpected binary upstream frame')
        receive(JSON.parse(payload.toString()))
      }
    } catch (e) {
      errors.push(e.name + ' while reading upstream frames')
      socket.destroy()
    }
  }
  socket.on('data', incoming)
  if (head.length) incoming(head)
}

export async function upstream(t) {
  const sockets = new Set(),
    calls = [],
    errors = []
  let rejectCreation = false
  const server = createServer((_r, res) => {
    res.writeHead(404)
    res.end()
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
  })
  server.on('upgrade', (req, socket, head) => {
    const call = { path: req.url, headers: req.headers, events: [], turns: 0 }
    calls.push(call)
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + guid)
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' +
        accept +
        '\r\n\r\n',
    )
    let serial = 0
    const send = (type, body) =>
      socket.write(frame(1, Buffer.from(JSON.stringify({ type, event_id: 'evt_' + ++serial, ...body }))))
    if (rejectCreation) {
      rejectCreation = false
      send('error', {
        error: {
          type: 'invalid_request_error',
          code: 'upstream_private',
          message: 'internal detail ' + providerKey,
        },
      })
      socket.end(frame(8, Buffer.alloc(0)))
      return
    }
    const session = {
      id: 'sess_fixture',
      type: 'realtime',
      object: 'realtime.session',
      model: remote,
      client_secret: { value: providerKey },
    }
    listen(
      socket,
      head,
      (event) => {
        call.events.push(event)
        switch (event.type) {
          case 'session.update':
            send('session.updated', { session: { ...session, ...event.session } })
            break
          case 'conversation.item.create':
            send('conversation.item.added', { item: { ...event.item, id: 'item_' + serial } })
            break
          case 'response.create': {
            const n = ++call.turns,
              id = 'resp_' + n,
              usage = { input_tokens: 4 + n, output_tokens: 2 + n, total_tokens: 6 + 2 * n }
            send('response.output_text.delta', {
              response_id: id,
              item_id: 'out_' + n,
              output_index: 0,
              content_index: 0,
              delta: '答复 ' + n,
            })
            send('response.done', {
              response: { object: 'realtime.response', id, status: 'completed', usage, output: [] },
            })
            break
          }
        }
      },
      errors,
    )
    send('session.created', { session })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    for (const peer of sockets) peer.destroy()
    await new Promise((resolve) => server.close(resolve))
  })
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    calls,
    errors,
    rejectNext() {
      rejectCreation = true
    },
  }
}

export async function waitFor(check, message, ms = 8000) {
  const deadline = Date.now() + ms
  do {
    const result = await check()
    if (result) return result
    await delay(20)
  } while (Date.now() < deadline)
  throw Error(message)
}

export async function connect(t, svc, key, model = alias) {
  const ws = new WebSocket(
    svc.url.replace(/^http/, 'ws') + '/v1/realtime?model=' + encodeURIComponent(model),
    {
      headers: {
        authorization: 'Bearer ' + key.token,
        cookie: 'client_only=testing',
        'x-client-note': 'not-forwarded',
        'openai-organization': 'customer-do-not-forward',
      },
    },
  )
  const inbox = [],
    seen = []
  ws.onmessage = (e) => {
    const event = JSON.parse(e.data)
    inbox.push(event)
    seen.push(event)
  }
  t.after(() => {
    if (ws.readyState === 1) ws.close()
  })
  await once(ws, 'open', { signal: AbortSignal.timeout(8000) })
  const send = (obj) => ws.send(JSON.stringify(obj))
  const read = (type) =>
    waitFor(() => {
      const index = inbox.findIndex((m) => m.type === type || m.type === 'error')
      if (index !== -1) {
        const [evt] = inbox.splice(index, 1)
        assert.equal(evt.type, type, 'unexpected realtime event ' + evt.type + ' ' + (evt.error?.code || ''))
        return evt
      }
      if (ws.readyState === 3) throw Error('realtime closed before ' + type)
    }, 'missing realtime event ' + type)
  const closed = () => waitFor(() => ws.readyState === 3, 'realtime connection did not close', 10000)
  return { ws, send, read, seen, closed }
}

// Inspect the HTTP rejection before Node converts it into a generic WS error.
export function handshake(svc, key, query, extra = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      svc.url + '/v1/realtime' + query,
      {
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': randomBytes(16).toString('base64'),
          ...(key ? { authorization: 'Bearer ' + key.token } : {}),
          ...extra,
        },
        signal: AbortSignal.timeout(8000),
      },
      (res) => {
        res.resume()
        resolve(res.statusCode)
      },
    )
    req.on('upgrade', (_, socket) => {
      socket.destroy()
      resolve(101)
    })
    req.on('error', reject)
    req.end()
  })
}
