// Generate a standalone Node.js example. The browser never opens a socket or needs a user key.
export function realtimeExample(url: string, audio: boolean) {
  const response = audio
    ? `{
      output_modalities: ['audio'],
      audio: { output: { format: { type: 'audio/pcm', rate: 24000 } } }
    }`
    : "{ output_modalities: ['text'] }"
  const imports = audio ? "import { writeFileSync } from 'node:fs'\nconst chunks = []\n" : ''
  const onDelta = audio
    ? "if (event.type === 'response.output_audio.delta') chunks.push(Buffer.from(event.delta, 'base64'))"
    : "if (event.type === 'response.output_text.delta') process.stdout.write(event.delta)"
  const onDone = audio
    ? `if (chunks.length) {
      const pcm = Buffer.concat(chunks)
      if (pcm.length % 2) {
        console.error('音频数据不完整，未保存文件。')
        return ws.close()
      }
      // 24 kHz · 16-bit · mono
      const header = Buffer.alloc(44)
      header.write('RIFF', 0)
      header.writeUInt32LE(36 + pcm.length, 4)
      header.write('WAVEfmt ', 8)
      header.writeUInt32LE(16, 16)
      header.writeUInt16LE(1, 20)
      header.writeUInt16LE(1, 22)
      header.writeUInt32LE(24000, 24)
      header.writeUInt32LE(48000, 28)
      header.writeUInt16LE(2, 32)
      header.writeUInt16LE(16, 34)
      header.write('data', 36)
      header.writeUInt32LE(pcm.length, 40)
      const path = 'niceapi-' + Date.now() + '.wav'
      writeFileSync(path, Buffer.concat([header, pcm]), { flag: 'wx' })
      console.log('已保存语音回复', path)
    } else console.warn('没有收到语音，请检查模型是否支持语音回复。')`
    : "process.stdout.write('\\n')"
  return `import WebSocket from 'ws'
${imports}
const key = process.env.NICEAPI_KEY?.trim()
if (!key?.startsWith('nk_')) throw new Error('请先在本机设置 NICEAPI_KEY')

const ws = new WebSocket(${JSON.stringify(url)}, {
  headers: { Authorization: 'Bearer ' + key },
  perMessageDeflate: false,
  handshakeTimeout: 10000,
  maxPayload: 512 * 1024
})
const send = event => ws.send(JSON.stringify(event))
let started = false
let done = false
ws.on('message', data => {
  const event = JSON.parse(data.toString())
  if (event.type === 'session.created' && !started) {
    started = true
    send({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user',
        content: [{ type: 'input_text', text: '请用一句话问好。' }] }
    })
    send({ type: 'response.create', response: ${response} })
  }
  ${onDelta}
  if (event.type === 'response.done') {
    done = true
    if (event.response?.status !== 'completed') console.warn('回复未完整生成')
    ${onDone}
    ws.close()
  }
  if (event.type === 'error') {
    console.error('会话错误', event.error?.code)
    ws.close()
  }
})
ws.on('error', () => console.error('连接失败，请检查密钥、项目限制和 WebSocket 代理。'))
ws.on('close', code => {
  if (!done) console.warn('会话提前结束，请核对调用记录后再决定是否重试。', code)
})`
}
