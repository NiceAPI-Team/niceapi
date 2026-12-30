// Keep the public contract shared between the two gateways. Node is only
// required for regenerating the checked-in spec, never for serving it.
import { readFileSync, writeFileSync } from 'node:fs'
import { openapi } from '../src/openapi.js'
const src = readFileSync(new URL('../Cargo.toml', import.meta.url), 'utf8')
const spec = openapi()
spec.info.version = src.match(/^version\s*=\s*"([^"]+)"/m)[1]
// Rust's additional fields are applied here so the legacy Node contract
// continues to describe only the capabilities of that runtime.
const schemas = spec.components.schemas
const band = { type: 'string', enum: ['off_peak', 'peak'] }
const maybeBand = { anyOf: [band, { type: 'null' }] }
const bps = { type: 'integer', minimum: 1, maximum: 10000 }
const serviceBps = { type: 'integer', minimum: 1, maximum: 1000000 }
const maybeFactor = { anyOf: [bps, { type: 'null' }] }
const dollars = schemas.EstimateResult.properties.reserve
const text = { type: 'string' }
const count = { type: 'integer', minimum: 0 }
const maybeText = { type: ['string', 'null'] }
const rate = schemas.Model.properties.pricing
const agreement = {
  type: 'object',
  description: '当前项目适用的协议价。模型单价仍为站点原价，试算预留和回单已经应用协议。',
  properties: {
    version: count,
    label: text,
    bps: {
      ...bps,
      maximum: 9999,
      description:
        '在时段、批量与服务档位调整后收取的比例，8000 表示按 80% 收取。附加费、工具和最低消费除外。',
    },
    expires: { type: ['integer', 'null'], description: '失效时刻，Unix 毫秒。空值表示长期。' },
  },
  required: ['version', 'label', 'bps', 'expires'],
}
const versionGuard = {
  ...count,
  description: '当前协议价版本，0 表示无协议。版本不一致时返回 409，避免按变更后的价格执行。',
}
const terms = { agreement: { anyOf: [agreement, { type: 'null' }] }, agreement_version: versionGuard }
schemas.Model.properties.endpoints = {
  type: 'array',
  items: text,
  uniqueItems: true,
  description:
    '当前授权且存在启用线路的接入方式。使用这些名称作为 estimate 的 endpoint，实际可用性还需校验请求参数。',
}
const extra = {
  type: 'object',
  properties: Object.fromEntries(
    [
      'audioInput',
      'audioRead',
      'audioOutput',
      'imageInput',
      'imageRead',
      'imageOutput',
      'videoInput',
      'videoRead',
      'reasoning',
      'write30m',
      'write12h',
    ].map((k) => [k, dollars]),
  ),
}
const tier = {
  type: 'object',
  properties: {
    above: count,
    input: dollars,
    read: dollars,
    output: dollars,
    write: dollars,
    write1h: dollars,
    extra,
  },
  required: ['above', 'input', 'output'],
}
const rule = {
  type: 'object',
  properties: {
    zone: { ...text, description: '计价所用 IANA 时区' },
    days: {
      type: 'array',
      uniqueItems: true,
      minItems: 1,
      maxItems: 7,
      items: { type: 'integer', minimum: 1, maximum: 7 },
    },
    offDates: { type: 'array', maxItems: 400, items: { type: 'string', format: 'date' } },
    periods: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      items: { type: 'string', examples: ['09:00-12:00'] },
    },
    peak: { type: 'object', description: '高峰时段的单价，起始分钟包含在内，结束分钟不包含在内' },
  },
  required: ['zone', 'days', 'periods', 'peak'],
}
rate.properties.mode.enum.push('metered')
const quantity = { type: 'integer', minimum: 1, maximum: 1000000 }
const metric = {
  type: 'string',
  enum: ['total', 'input', 'read', 'write', 'write1h', 'output', 'reasoning', 'tokens'],
}
const conditionalRates = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    input: dollars,
    read: dollars,
    write: dollars,
    write1h: dollars,
    output: dollars,
    ...extra.properties,
  },
}
const conditionBranch = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'when'],
  anyOf: [{ required: ['rates'] }, { required: ['fee'] }, { required: ['bands'] }],
  properties: {
    name: { ...text, maxLength: 28 },
    when: {
      type: 'array',
      maxItems: 4,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['metric', 'op', 'value'],
        properties: { metric, op: { type: 'string', enum: ['gt', 'gte', 'lt', 'lte', 'eq'] }, value: count },
      },
    },
    rates: conditionalRates,
    fee: dollars,
    bands: {
      type: 'array',
      minItems: 1,
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['metric', 'after', 'unit'],
        properties: { metric, after: count, through: count, unit: dollars },
      },
    },
  },
}
Object.assign(rate.properties, {
  agreement,
  conditions: {
    type: 'array',
    maxItems: 8,
    items: conditionBranch,
    description: '按顺序匹配首个满足所有条件的分支。指定项目覆盖基础单价，附加费和区间加收另计。',
  },
  step: quantity,
  minQuantity: quantity,
  maxQuantity: quantity,
  basis: { ...quantity, description: '单价涵盖的数量。音频每分钟 60 秒，文本每百万字符，图片每张。' },
  schedule: rule,
  current_window: band,
  priceWindow: band,
  timeZone: text,
  pricedAt: count,
  effective: { type: 'object' },
  extra,
  tier,
  extraTiers: { type: 'array', items: tier, maxItems: 7 },
  fees: {
    type: 'object',
    properties: {
      perRequest: dollars,
      minimum: dollars,
      webSearch: dollars,
      webFetch: dollars,
      toolLimit: count,
    },
  },
  batch: { type: 'object', properties: { bps, cache: { enum: ['input', 'normal'] } } },
  batchApplied: { type: 'boolean' },
  serviceBps: {
    type: 'object',
    description: '按上游实际服务档位调整 Token 金额。未回报时按标准价，10000 基点为原价。',
    properties: Object.fromEntries(
      ['priority', 'fast', 'flex', 'scale', 'batch'].map((k) => [k, serviceBps]),
    ),
  },
})
const billing = schemas.Request.properties.billing.properties
Object.assign(billing, {
  agreement,
  savings: dollars,
  price_window: band,
  time_zone: text,
  priced_at_ms: count,
  batch_bps: bps,
  service_bps: serviceBps,
  service_tier: text,
  input_above: count,
})
billing.lines.items.properties.factorBps = { type: ['number', 'null'], exclusiveMinimum: 0, maximum: 1000000 }
Object.assign(billing.lines.items.properties, {
  observed: count,
  basis: quantity,
  minimum: count,
  step: quantity,
})
schemas.Image.properties.n = {
  type: 'integer',
  minimum: 1,
  maximum: 10,
  description: '默认 1。请以模型定价 maxQuantity 为准。按张计费时只扣已交付的有效图片。',
}
const consumption = schemas.Request.properties.usage.anyOf.find((v) => v.type === 'object')
consumption.properties.detail = {
  type: 'object',
  description: '细分 Token 不重复计数。工具按次，音频时长、图片张数和合成字符独立记录。',
  properties: {
    serviceTier: text,
    images: count,
    characters: count,
    audioSeconds: count,
    webSearch: count,
    webFetch: count,
  },
}
Object.assign(schemas.EstimateResult.properties, {
  ...terms,
  price_window: maybeBand,
  time_zone: maybeText,
  route_reason: maybeText,
  session_route: {
    type: ['string', 'null'],
    enum: ['new', 'optimal', 'reused', 'priority', 'sampling', 'slower', 'unavailable', null],
    description: '多线路智能路由的本次预演结果。实际请求会重新选择，复用不保证命中缓存。',
  },
  reservation_input: { ...count, description: '预留和限流使用的保守输入量' },
  service_reserve_bps: { anyOf: [serviceBps, { type: 'null' }] },
  capacity_ok: { type: 'boolean' },
  capacity_reason: maybeText,
  request_rules: {
    type: ['object', 'null'],
    properties: { version: count, matched: count, fields: { type: 'array', items: text } },
  },
  batch_bps: maybeFactor,
})
schemas.EstimateResult.properties.input_estimate = {
  ...count,
  description: '用于上下文检查的近似输入 Token 数，不用于最终扣费',
}
schemas.BatchCreate.properties.price_window = maybeBand
schemas.BatchCreate.properties.agreement_version = versionGuard
Object.assign(schemas.BatchPreview.properties, { ...terms, price_window: maybeBand, batch_bps: maybeFactor })
for (const path of Object.values(spec.paths)) {
  const params = path.post?.parameters
  const session = params?.find((p) => p.name === 'X-NiceAPI-Session')
  if (session)
    session.description =
      '应用为每个会话分配的不含隐私的短标识。会话粘性使用确定性分流。启用会话复用的智能路由可能沿用上次健康线路。'
  if (
    params?.some((v) => v.name === 'X-NiceAPI-Price-Version') &&
    !params.some((v) => v.name === 'X-NiceAPI-Agreement-Version')
  ) {
    params.push({
      name: 'X-NiceAPI-Agreement-Version',
      in: 'header',
      required: false,
      schema: versionGuard,
      description: versionGuard.description,
    })
  }
  if (
    params?.some((v) => v.name === 'X-NiceAPI-Price-Version') &&
    !params.some((v) => v.name === 'X-NiceAPI-Price-Window')
  ) {
    params.push({
      name: 'X-NiceAPI-Price-Window',
      in: 'header',
      required: false,
      schema: band,
      description: '与预估的计价时段不一致时阻止转发。',
    })
  }
}
spec.paths['/v1/responses'].get = {
  operationId: 'connectResponseSocket',
  summary: 'Responses WebSocket',
  description:
    'HTTP/1.1 Upgrade。使用 Authorization: Bearer 请求头鉴权。客户端发送 response.create 文本帧，按 stream_id 接收有序 JSON 事件。每轮都检查授权，独立结算。禁止在 URL 中传密钥。',
  security: [{ bearer: [] }],
  responses: {
    101: { description: '握手成功。最多 32 个具名流、4 个同时执行的请求，空闲两分钟断开。' },
    400: { description: '无效握手或包含查询参数' },
    401: { description: '密钥无效' },
    403: { description: '权限或来源受限' },
    503: { description: '连接数已满' },
  },
  'x-websocket': {
    clientEvents: ['response.create', 'response.cancel'],
    example: { type: 'response.create', stream_id: 'main', model: 'your-model', store: false, input: '你好' },
    terminalEvents: ['response.completed', 'response.incomplete', 'response.cancelled', 'error'],
  },
}
spec.paths['/v1/realtime'] = {
  get: {
    operationId: 'connectRealtimeSession',
    summary: 'Realtime 文本与语音会话',
    description:
      'HTTP/1.1 WebSocket Upgrade，Authorization Bearer 鉴权。只允许一个 model 参数，使用已发布的 realtime 别名。收到 session.created 后按一个会话结算。最长 120 秒、最多 8 次回复，空闲 30 秒断开。JSON 文本帧最多 512 KiB，双向各 8 MiB。无需上游密钥。',
    security: [{ bearer: [] }],
    parameters: [
      {
        in: 'query',
        name: 'model',
        required: true,
        schema: { type: 'string', minLength: 1, maxLength: 160 },
      },
      ...spec.paths['/v1/chat/completions'].post.parameters.filter(
        (p) => p.in === 'header' && /^X-NiceAPI-|^Idempotency-Key$/i.test(p.name),
      ),
    ],
    responses: {
      101: { description: '进入专用实时连接，首帧为 session.created 或 error。' },
      400: { description: '无效握手、参数、路由偏好或错误类型的模型' },
      401: { description: '需要有效的访问密钥' },
      402: { description: '预算或单次上限不足' },
      403: { description: '项目策略、来源或访问时段不允许实时会话' },
      404: { description: '模型不可用' },
      409: { description: '价格或计费时段已变化' },
      429: { description: '次数上限已满' },
      503: { description: '没有可用线路或连接已满' },
    },
    'x-websocket': {
      clientEvents: [
        'session.update',
        'conversation.item.create',
        'conversation.item.truncate',
        'conversation.item.delete',
        'input_audio_buffer.append',
        'input_audio_buffer.clear',
        'input_audio_buffer.commit',
        'response.create',
        'response.cancel',
      ],
      example: { type: 'response.create', response: { output_modalities: ['text'] } },
      serverEvents: [
        'session.created',
        'response.output_text.delta',
        'response.output_audio.delta',
        'response.done',
        'error',
      ],
      sessionLimits: { seconds: 120, replies: 8, frameBytes: 524288, bytesPerDirection: 8388608 },
    },
  },
}
// Both reads require a key, never a browser login or URL arguments.
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] })
const object = (properties) => ({ type: 'object', required: Object.keys(properties), properties })
const yes = { type: 'boolean' }
const meter = { spent: dollars, held: dollars, limit: nullable(dollars), remaining: nullable(dollars) }
const cycle = {
  ...meter,
  period: { type: 'string', enum: ['day', 'week', 'month', 'lifetime'] },
  since_ms: count,
  reset_ms: nullable(count),
}
schemas.KeyUsage = object({
  ...cycle,
  object: { const: 'key_usage' },
  currency: { const: 'USD' },
  zone: text,
  as_of: count,
  expires: nullable(count),
  rotated: yes,
  unlimited: yes,
  effective_remaining: nullable(dollars),
  binding_period: maybeText,
  windows: { type: 'array', items: object(cycle) },
  daily: {
    type: 'array',
    minItems: 7,
    maxItems: 7,
    items: object({
      date: text,
      spent: dollars,
      held: dollars,
      requests: count,
      tokens: count,
      reported_requests: count,
      truncated: {
        type: 'boolean',
        description: '为真时请求数与 token 只统计当日最近的部分记录，费用仍是完整汇总。',
      },
    }),
  },
  available_models: { type: 'array', items: text },
  models: { type: 'object', additionalProperties: object(meter) },
})
schemas.CompatibleUsage = object({
  code: { const: true },
  success: { const: true },
  message: text,
  data: object({
    object: { const: 'token_usage' },
    name: { const: 'NiceAPI' },
    total_granted: count,
    total_used: count,
    total_available: count,
    unlimited_quota: yes,
    model_limits: { type: 'object', additionalProperties: yes },
    model_limits_enabled: yes,
    expires_at: count,
  }),
})
function usagePath(operationId, summary, description, schema) {
  return {
    get: {
      operationId,
      summary,
      description,
      security: [{ bearer: [] }],
      responses: {
        200: {
          description: '只含当前密钥的信息，禁止缓存。',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/' + schema } } },
        },
        400: { description: '不接受参数' },
        401: { description: '无有效密钥' },
        403: { description: '来源、时段或策略限制' },
        405: { description: '只读接口' },
        429: { description: '查询过于频繁' },
      },
    },
  }
}
spec.paths['/v1/usage/key'] = usagePath(
  'keyUsage',
  '单密钥用量明细',
  '按站点时区汇总当日及前六天的消费和预留。只返回本密钥适用的预算和可用模型，未设置限额并不代表项目无限额。',
  'KeyUsage',
)
spec.paths['/api/usage/token'] = usagePath(
  'compatibleUsage',
  '密钥用量兼容接口',
  '可带末尾斜线。每美元折算 500000 单位，取整。到期时间为 Unix 秒，0 表示无期限。需要精确金额请用 /v1/usage/key。',
  'CompatibleUsage',
)
// Extra Rust relay operations use the same accounting headers and error shape.
const nativeOperation = (path, id, name, description, request, reply, base = '/v1/embeddings') => {
  const op = structuredClone(spec.paths[base].post)
  op.operationId = id
  op.summary = name
  op.description = description
  op.requestBody.content['application/json'].schema = request
  if (reply) op.responses[200].content['application/json'].schema = reply
  spec.paths[path] = { post: op }
  return op
}
const cInput = schemas.Responses.properties
schemas.CompactInput = {
  type: 'object',
  required: ['model'],
  anyOf: [{ required: ['input'] }, { required: ['previous_response_id'] }],
  properties: {
    model: cInput.model,
    input: cInput.input,
    previous_response_id: cInput.previous_response_id,
    instructions: text,
    prompt_cache_key: text,
    tools: cInput.tools,
    reasoning: { type: 'object' },
    text: { type: 'object' },
    parallel_tool_calls: { type: 'boolean' },
    truncation: text,
    stream: { const: false },
    background: { const: false },
    store: { const: false },
  },
  additionalProperties: false,
}
schemas.CompactResult = {
  type: 'object',
  required: ['id', 'object', 'output'],
  properties: {
    id: text,
    object: { const: 'response.compaction' },
    created_at: count,
    output: {
      type: 'array',
      items: { type: 'object' },
      contains: {
        type: 'object',
        required: ['type', 'encrypted_content'],
        properties: { type: { const: 'compaction' }, encrypted_content: { type: 'string', minLength: 1 } },
      },
    },
    usage: { type: ['object', 'null'] },
  },
}
nativeOperation(
  '/v1/responses/compact',
  'compactResponses',
  '压缩长对话上下文',
  '仅对已开放 compactResponses 的原生 Responses 线路可用。将 output 按原顺序带入下一轮。压缩会按模型价格结算，返回编号不能作为续接标识。',
  { $ref: '#/components/schemas/CompactInput' },
  { $ref: '#/components/schemas/CompactResult' },
  '/v1/responses/input_tokens',
).tags = ['对话']
const legacyEmbedding = nativeOperation(
  '/v1/engines/{alias}/embeddings',
  'engineEmbedding',
  '按路径指定向量模型',
  '把路径里的公开模型名编码为单个片段。请求体中的 model 可省略，如填写则必须与路径相同。',
  { ...schemas.Embedding, required: ['input'] },
)
legacyEmbedding.parameters.push(structuredClone(spec.paths['/v1/models/{alias}'].get.parameters[0]))
const publicUrl = {
  type: 'string',
  format: 'uri',
  pattern: '^https://',
  maxLength: 8192,
  description: '公开 HTTPS 链接，不接受用户凭据、非默认端口或签名参数',
}
const searchText = { type: 'string', minLength: 1 }
const searchInput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    type: { enum: ['text', 'text_to_image', 'image_to_image'], default: 'text' },
    query: searchText,
    ori_question: searchText,
    count: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
    need_content: { type: 'boolean' },
    image: {
      type: 'object',
      properties: { url: publicUrl, base64: { type: 'string' }, region: { type: 'object' } },
      oneOf: [{ required: ['url'] }, { required: ['base64'] }],
    },
    model: { const: 'deepseek-search' },
    stream: { const: false },
  },
  if: { required: ['type'], properties: { type: { const: 'image_to_image' } } },
  then: { required: ['image'] },
  else: { required: ['query'], not: { required: ['image'] } },
}
nativeOperation(
  '/v1/tools/search',
  'toolsSearch',
  '独立联网搜索',
  '需授权 deepseek-search。仅向 DeepSeek 官方发送公开检索请求，成功且结果非空才按一次计费。搜索结果属于外部数据。',
  searchInput,
  {
    type: 'object',
    required: ['type', 'results'],
    properties: {
      type: text,
      results: {
        type: 'array',
        items: { type: 'object', required: ['title', 'url'], properties: { title: text, url: text } },
      },
    },
  },
)
nativeOperation(
  '/v1/tools/fetch',
  'toolsFetch',
  '提取公开网页正文',
  '需授权 deepseek-fetch。由 DeepSeek 官方提取内容。网关不会向目标网页发送 HTTP 请求。成功且正文非空才按一次计费。',
  {
    type: 'object',
    additionalProperties: false,
    required: ['url'],
    properties: { url: publicUrl, model: { const: 'deepseek-fetch' }, stream: { const: false } },
  },
  { type: 'object', required: ['title', 'content'], properties: { title: text, content: text } },
)
schemas.Video.properties.resolution.enum.push('native')
const jobCreated = {
  type: 'object',
  required: ['code', 'result', 'request_id'],
  properties: { code: { const: 1 }, result: text, request_id: text, description: text },
}
nativeOperation(
  '/mj/submit/imagine',
  'mjImagine',
  '提交绘图任务',
  '默认公开模型名为 midjourney。支持 Authorization Bearer 或 mj-api-secret，异步完成后结算。',
  {
    type: 'object',
    required: ['prompt'],
    additionalProperties: false,
    properties: { model: text, prompt: { type: 'string', minLength: 1, maxLength: 4000 } },
  },
  jobCreated,
)
nativeOperation(
  '/mj/submit/change',
  'mjChange',
  '放大、变体或重绘',
  '需要同一项目、密钥、模型及原任务网关。放大和变体需指定图片序号，重绘省略序号。',
  {
    type: 'object',
    required: ['taskId', 'action'],
    additionalProperties: false,
    properties: {
      model: text,
      taskId: text,
      action: { enum: ['UPSCALE', 'VARIATION', 'REROLL'] },
      index: { type: 'integer', minimum: 1, maximum: 4 },
    },
  },
  jobCreated,
)
const fetchImage = structuredClone(spec.paths['/v1/video/tasks/{id}'].get)
fetchImage.operationId = 'mjFetch'
fetchImage.summary = '查询绘图任务'
fetchImage.description = '仅接受当前密钥的网关任务号。成功后可在 24 小时内查询图片地址。'
fetchImage.responses[200].content['application/json'].schema = {
  type: 'object',
  required: ['id', 'status', 'request_id'],
  properties: {
    id: text,
    action: text,
    status: { enum: ['SUBMITTED', 'IN_PROGRESS', 'SUCCESS', 'FAILURE', 'REVIEW'] },
    imageUrl: text,
    request_id: text,
  },
}
spec.paths['/mj/task/{id}/fetch'] = { get: fetchImage }
const files = spec.paths['/v1/files']
const purposes = ['user_data', 'assistants']
files.post.summary = '上传批处理输入或检索文档'
files.post.description +=
  '项目单独启用文档检索后，也接受 user_data 和 assistants 用途的 UTF-8 TXT、MD、CSV、TSV 文件。每份最多 128 KiB，独立按密钥保存 1 至 24 小时。'
files.post.requestBody.content['multipart/form-data'].schema.properties.purpose.enum.push(...purposes)
files.get.parameters.find((p) => p.name === 'purpose').schema.enum.push(...purposes)
schemas.BatchFile.properties.purpose.enum.push(...purposes)
schemas.BatchFile.properties.redacted = { type: 'boolean' }
spec.paths['/v1/files/{id}'].get.summary = '查看文件信息'
spec.paths['/v1/files/{id}/content'].get.responses[200].content['text/plain'] = { schema: text }
const vr = '/v1/vector_stores',
  vi = vr + '/{vector_store_id}',
  vf = vi + '/files',
  vfi = vf + '/{file_id}'
const obj = (properties, required = []) => ({ type: 'object', properties, required })
const vector = obj(
  {
    id: text,
    name: text,
    created_at: count,
    expires_at: count,
    object: { const: 'vector_store' },
    file_counts: obj({ completed: count, total: count }),
    usage_bytes: count,
    retrieval: { const: 'local_sparse' },
  },
  ['id', 'name', 'created_at', 'expires_at', 'file_counts', 'usage_bytes'],
)
const attached = obj(
  {
    id: text,
    vector_store_id: text,
    filename: text,
    status: { const: 'completed' },
    attributes: { type: 'object' },
    usage_bytes: count,
  },
  ['id', 'vector_store_id', 'filename', 'status', 'usage_bytes'],
)
const listed = (items) =>
  obj(
    {
      object: { const: 'list' },
      first_id: maybeText,
      last_id: maybeText,
      data: { type: 'array', items },
      has_more: { type: 'boolean' },
    },
    ['object', 'data', 'has_more'],
  )
const deleted = obj({ id: text, deleted: { const: true } }, ['id', 'deleted'])
const fields = {
  name: { ...text, minLength: 1, maxLength: 80 },
  metadata: { type: 'object', maxProperties: 16, additionalProperties: text },
}
const autoChunk = obj({ type: { const: 'auto' } }, ['type'])
const queryFields = {
  query: { oneOf: [text, { type: 'array', items: text, minItems: 1, maxItems: 4 }] },
  max_num_results: { type: 'integer', minimum: 1, maximum: 50 },
  filters: { type: 'object' },
  ranking_options: obj({
    score_threshold: { type: 'number', minimum: 0, maximum: 1 },
    ranker: { const: 'auto' },
  }),
  rewrite_query: { const: false },
}
const searchResult = obj(
  {
    file_id: text,
    filename: text,
    score: { type: 'number', minimum: 0, maximum: 1 },
    attributes: { type: 'object' },
    content: { type: 'array', items: obj({ type: { const: 'text' }, text }, ['type', 'text']) },
  },
  ['file_id', 'filename', 'score', 'content'],
)
function libraryOp(path, method, operationId, summary, result, input) {
  const parameters = Array.from(path.matchAll(/\\{(\\w+)\\}/g), (m) => ({
    in: 'path',
    name: m[1],
    required: true,
    schema: text,
  }))
  if (method === 'get' && (path === vr || path === vf))
    parameters.push(...files.get.parameters.filter((p) => p.name !== 'purpose'), {
      in: 'query',
      name: 'before',
      schema: text,
    })
  const responses = structuredClone(files.get.responses)
  responses[200].content = { 'application/json': { schema: result } }
  const op = {
    operationId,
    summary,
    tags: ['文档检索'],
    description:
      '仅使用当前密钥在本站管理加密文本。需开启项目文档检索。资料库固定保留 24 小时，独立文件到期后不再参与检索。采用本地稀疏向量排序，不调用上游。',
    parameters,
    responses,
  }
  if (input)
    op.requestBody = {
      required: true,
      content: { 'application/json': { schema: { ...input, additionalProperties: false } } },
    }
  spec.paths[path] ??= {}
  spec.paths[path][method] = op
}
libraryOp(vr, 'get', 'listVectorStores', '列出资料库', listed(vector))
libraryOp(
  vr,
  'post',
  'createVectorStore',
  '创建资料库',
  vector,
  obj({
    ...fields,
    file_ids: { type: 'array', items: text, maxItems: 12, uniqueItems: true },
    chunking_strategy: autoChunk,
  }),
)
libraryOp(vi, 'get', 'getVectorStore', '读取资料库', vector)
libraryOp(vi, 'post', 'updateVectorStore', '更新名称或元数据', vector, obj(fields))
libraryOp(vi, 'delete', 'deleteVectorStore', '解散资料库，保留原始文件', deleted)
libraryOp(vf, 'get', 'listVectorFiles', '列出关联文档', listed(attached))
libraryOp(
  vf,
  'post',
  'attachVectorFile',
  '关联一个已上传的文档',
  attached,
  obj({ file_id: text, attributes: { type: 'object', maxProperties: 16 }, chunking_strategy: autoChunk }, [
    'file_id',
  ]),
)
libraryOp(vfi, 'get', 'getVectorFile', '读取关联文档信息', attached)
libraryOp(vfi, 'delete', 'detachVectorFile', '移出资料库，保留原始文件', deleted)
libraryOp(
  vi + '/search',
  'post',
  'searchVectorStore',
  '本地文本分段检索',
  obj(
    {
      object: { const: 'vector_store.search_results.page' },
      search_query: { type: 'array', items: text },
      data: { type: 'array', items: searchResult },
      has_more: { type: 'boolean' },
    },
    ['object', 'data', 'search_query'],
  ),
  obj(queryFields, ['query']),
)
const out = new URL('../gateway/openapi.json', import.meta.url)
const body = JSON.stringify(spec) + '\n'
if (process.argv.includes('--check')) {
  if (readFileSync(out, 'utf8').trimEnd() !== body.trimEnd())
    throw new Error('OpenAPI changed. Run node scripts/rust-openapi.mjs')
} else {
  writeFileSync(out, body)
}
