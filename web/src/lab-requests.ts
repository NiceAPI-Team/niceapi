import { kinds } from './data'

export type CatalogEntry = {
  id: string
  kind: string
  max_output_tokens: number
  native_count?: boolean
  endpoints?: string[]
  pricing?: unknown
}

const paths: Record<string, string> = {
  chat: '/v1/chat/completions',
  responses: '/v1/responses',
  compactResponses: '/v1/responses/compact',
  toolsSearch: '/v1/tools/search',
  toolsFetch: '/v1/tools/fetch',
  realtime: '/v1/realtime?model={model}',
  messages: '/v1/messages',
  generate: '/v1beta/models/{model}:generateContent',
  countMessages: '/v1/messages/count_tokens',
  countGenerate: '/v1beta/models/{model}:countTokens',
  countResponses: '/v1/responses/input_tokens',
  embedding: '/v1/embeddings',
  embedContent: '/v1beta/models/{model}:embedContent',
  batchEmbedContents: '/v1beta/models/{model}:batchEmbedContents',
  rerank: '/v1/rerank',
  image: '/v1/images/generations',
  imageEdit: '/v1/images/edits',
  speech: '/v1/audio/speech',
  transcription: '/v1/audio/transcriptions',
  translation: '/v1/audio/translations',
  moderation: '/v1/moderations',
  completion: '/v1/completions',
  mj: '/mj/submit/imagine',
  video: '/v1/video/tasks',
}
export function endpoints(m: CatalogEntry) {
  const list: Record<string, string> =
    m.kind === 'chat'
      ? {
          chat: 'Chat Completions',
          messages: 'Anthropic Messages',
          generate: 'Gemini 原生',
          responses: 'Responses',
        }
      : { [m.kind]: kinds[m.kind] || m.kind }
  if (m.kind === 'embedding')
    Object.assign(list, { embedContent: 'Gemini · 单条向量', batchEmbedContents: 'Gemini · 批量向量' })
  if (m.endpoints?.includes('compactResponses')) list.compactResponses = 'Responses 上下文压缩'
  if (m.native_count) {
    if (m.kind === 'chat')
      Object.assign(list, { countMessages: 'Messages 输入计数', countGenerate: 'Gemini 输入计数' })
    if (m.kind === 'chat' || m.kind === 'responses') list.countResponses = 'Responses 输入计数'
  }
  return m.endpoints?.length
    ? Object.fromEntries(Object.entries(list).filter(([k]) => m.endpoints!.includes(k)))
    : list
}
export const endpointPath = (name: string, kind: string) =>
  paths[kind].replace('{model}', encodeURIComponent(name))
export const formEndpoint = (kind: string) => ['imageEdit', 'transcription', 'translation'].includes(kind)

export function example(m: CatalogEntry, kind: string) {
  const model = m.id,
    size = Math.min(128, m.max_output_tokens || 128)
  const input = '请用一句话介绍智能路由。'
  const messages = [{ role: 'user', content: input }]
  const contents = [{ role: 'user', parts: [{ text: input }] }]
  switch (kind) {
    case 'chat':
    case 'messages':
      return { model, messages, max_tokens: size }
    case 'countMessages':
      return { model, messages }
    case 'responses':
      return { model, input, max_output_tokens: size }
    case 'compactResponses':
      return {
        model,
        input: [
          { role: 'user', content: '请规划一个离线文本处理工具，默认保留原件。' },
          { role: 'assistant', content: '先读取本机文件，再把处理结果写入独立副本。' },
          { role: 'user', content: '结果还需要可以撤销。' },
        ],
      }
    case 'toolsSearch':
      return { query: 'Rust async 官方文档', count: 3 }
    case 'toolsFetch':
      return { url: 'https://www.rust-lang.org/' }
    case 'countResponses':
      return { model, input }
    case 'generate':
      return { contents, generationConfig: { maxOutputTokens: size } }
    case 'countGenerate':
      return { contents }
    case 'completion':
      return { model, prompt: 'NiceAPI', max_tokens: size }
    case 'embedding':
      return { model, input: '向量检索示例' }
    case 'embedContent':
      return { content: { parts: [{ text: '向量检索示例' }] } }
    case 'batchEmbedContents':
      return {
        requests: ['向量检索', '项目预算'].map((text) => ({
          model: 'models/' + model,
          content: { parts: [{ text }] },
        })),
      }
    case 'rerank':
      return {
        model,
        query: '如何设置预算？',
        documents: ['在项目与预算中设置月度上限。', '在个人设置里修改头像。'],
      }
    case 'image':
      return { model, prompt: '蓝色的海面上有一只橙色帆船。', n: 1 }
    case 'imageEdit':
      return { model, prompt: '将背景更换为浅蓝色。' }
    case 'transcription':
    case 'translation':
      return { model, response_format: 'json' }
    case 'speech':
      return { model, voice: 'alloy', input: '欢迎使用 NiceAPI。', response_format: 'mp3' }
    case 'mj':
      return { model, action: 'IMAGINE', prompt: 'Blue and orange waves of light over a mountain lake' }
    case 'video':
      return {
        model,
        content: [{ type: 'text', text: '清晨的湖边，薄雾在山间缓慢流动。' }],
        duration: 5,
        resolution:
          model === 'kling-2.6-pro' || JSON.stringify(m.pricing || {}).includes('native:')
            ? 'native'
            : '720p',
        generate_audio: false,
      }
    default:
      return { model, input }
  }
}
export function parseBody(m: CatalogEntry, kind: string, source: string): Record<string, unknown> {
  if (kind === 'realtime' || m.kind === 'realtime') throw Error('实时会话仅支持本机 WebSocket 接入。')
  let data: unknown
  try {
    data = JSON.parse(source)
  } catch {
    throw Error('请检查 JSON 中的引号、括号和逗号。')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('请求体需要一个 JSON 对象。')
  const body = data as Record<string, unknown>
  if (body.stream || body.background) throw Error('此处只运行非流式请求。请在对话页体验流式输出。')
  if (body.model !== undefined && body.model !== m.id)
    throw Error('请求中的模型名与所选模型不同，请先修改或重置示例。')
  if (!paths[kind].includes('{model}')) body.model = m.id
  if (formEndpoint(kind)) {
    for (const [k, v] of Object.entries(body)) {
      if (
        ['image', 'image[]', 'file', 'mask'].includes(k) ||
        !['string', 'number', 'boolean'].includes(typeof v)
      )
        throw Error('附件请用文件选择器添加，表单中的其他参数请填写文字、数字或开关。')
    }
  }
  return body
}
export function withFiles(
  kind: string,
  body: Record<string, unknown>,
  max: number,
  file?: File,
  mask?: File,
) {
  if (!formEndpoint(kind)) return body
  if (!file?.size) throw Error(kind === 'imageEdit' ? '请选择原图。' : '请选择非空音频文件。')
  if (file.size + (mask?.size || 0) >= max) throw Error('已超过站点单次上传限制，请选择更小的文件。')
  const form = new FormData()
  for (const [k, v] of Object.entries(body)) form.set(k, String(v))
  form.set(kind === 'imageEdit' ? 'image' : 'file', file)
  if (kind === 'imageEdit' && mask?.size) form.set('mask', mask)
  return form
}
