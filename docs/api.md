# 接入 NiceAPI

客户端使用网关签发的 `nk_` 密钥。上游的实际服务商密钥仅由服务端持有。所有网关 API 都在服务域名根路径下。请求默认使用 UTF-8 JSON，管理接口另有会话验证。

## 最小示例

在客户端服务进程中配置 `NICEAPI_KEY`，把示例中的模型改为控制台的对外模型名。下例适用于支持 `fetch` 的 Node.js。

```js
const base = 'http://127.0.0.1:4198/v1'
const headers = {
  'Content-Type': 'application/json',
  Authorization: 'Bearer ' + process.env.NICEAPI_KEY
}
const request = {
  model: 'my-chat',
  messages: [{ role: 'user', content: '请给出一句欢迎语。' }],
  max_tokens: 120
}
async function post(path, body) {
  const r = await fetch(base + path, {
    method: 'POST', headers, body: JSON.stringify(body)
  })
  const result = await r.json()
  if (!r.ok) throw new Error(result.error.message)
  return result
}
const preview = await post('/estimate', { request })
console.log(preview)
if (preview.route_available && preview.budget_ok && preview.capacity_ok && preview.price_ok && preview.limit_ok) {
  headers['X-NiceAPI-Price-Version'] = String(preview.price_version)
  headers['X-NiceAPI-Agreement-Version'] = String(preview.agreement_version)
  if (preview.price_window) headers['X-NiceAPI-Price-Window'] = preview.price_window
  headers['X-NiceAPI-Max-USD'] = preview.reserve
  console.log(await post('/chat/completions', request))
}
```

## 网页调试

在「模型体验」或「模型测试」打开[接口调试](../brand/rust/lab.png)，使用当前应用的访问密钥连接网关。界面从 `/v1/models` 读取这枚密钥可用的模型，按接口提供 JSON 示例。选定文件后点击「预估并检查」，预估请求只发送参数。核对价表和费用上限后点「确认发送」，这一步才上传附件。请求使用同源访问、独立的项目密钥和幂等标识。可下载响应或按幂等标识查询本次收据。网关支持的非流式接口以[接口定义](../gateway/openapi.json)为准，流式对话在模型体验页进行。

演示站的 `sample/embedding`、`sample/rerank` 和 `sample/transcription` 返回固定样例，仅用于验证接口格式。请不要上传真实用户的文件。常规实例会访问实际供应商，发送之前请核对授权和预算。

## 中转接口

`GET /openapi.json` 下载网关的 [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html) 文件，服务器地址取当前服务根路径。文档不含账户、渠道、密钥或私有模型。可在「开发文档」下载对应的接口定义并查看示例。文件描述网关的公共参数与媒体类型，供应商特有字段和返回结构仍应核对对应原生文档。

| 路径 | 支持的渠道 | 说明 |
| --- | --- | --- |
| `GET /v1/models` | 全部 | 当前授权模型、可用接口 `endpoints`、能力限制、输出上限、价表版本、费率和适用的项目协议 |
| `GET /v1beta/models` | Gemini | 只列出绑定了启用的 Gemini 线路的别名 |
| `GET /v1/models/{alias}` 或 `GET /v1beta/models/{alias}` | 授权范围内 | 单个模型详情。无权查看与不存在均返回 404 |
| `GET /v1/usage/key` | 本机 | [密钥用量](key-usage.md)、每日费用、请求数、Tokens 和可用模型。仅接受 Bearer，无 URL 参数 |
| `GET /api/usage/token` | 本机 | 密钥用量兼容格式。每美元折合 500,000 单位，支持末尾斜线 |
| `GET /v1/usage` | 本机 | 当前密钥的主周期、各周期限额、支出、预留、剩余预算、模型子预算和容量 `capacity`，金额是美元十进制字符串 |
| `GET /v1/requests` | 本机 | 当前逻辑密钥的请求记录，按时间倒序，支持按模型和状态筛选 |
| `GET /v1/requests/{id}` | 本机 | 原请求的状态、计费明细、资金来源与退款 |
| `GET /v1/requests/by-idempotency-key` | 本机 | 在请求头提供原始 `Idempotency-Key`，查询同一操作 |
| `GET /v1/refunds` | 本机 | 当前密钥的逐笔退款、按到账时间过滤的总额和条数 |
| `POST /v1/estimate` | 本机 | 传入 `{ "endpoint": "chat", "request": { ... } }`。可用线路与预算仅为当前快照，无扣费或占用，也不会验证供应商账号 |
| `POST /v1/chat/completions` | OpenAI 兼容、Anthropic、Gemini | 文本、流式 SSE、部分图像输入、函数工具调用。一次只生成一个回答 |
| `POST /v1/messages` | Anthropic、可选 OpenAI 兼容 | 原生消息和 SSE，接受 `x-api-key`。支持按线路启用 [Messages 转 Chat](#messages-转-chat) |
| `POST /v1beta/models/{alias}:generateContent` | Gemini | 接受 `x-goog-api-key`，流式使用 `:streamGenerateContent?alt=sse` |
| `POST /v1/responses` | OpenAI 兼容 | 原生 Responses 和 SSE。对话模型也可逐线路配置[双向转换](#chat-与-responses-双向转换) |
| `GET /v1/realtime?model={alias}` | OpenAI 兼容 | [Realtime 实时会话](realtime.md)，专用模型，Authorization Bearer 鉴权，免费或按会话收取固定价 |
| `GET /v1/responses` 升级连接 | OpenAI 兼容 | [Responses WebSocket](#responses-websocket)，支持多流、取消与本连接续接 |
| `POST /v1/embeddings` | OpenAI 兼容、Gemini | 文本向量，按输入用量、按次或免费，支持指定维度、float 和 base64 |
| `POST /v1beta/models/{alias}:embedContent` | Gemini | 单条向量，可带文本或上游支持的媒体片段 |
| `POST /v1beta/models/{alias}:batchEmbedContents` | Gemini | 同步批量向量，一批 1 至 100 条 |
| `POST /v1/rerank` | OpenAI 兼容路径 | `query` 与 `documents`，要求上游返回 `results` |
| `POST /v1/images/generations` | OpenAI 兼容 | 按张、规格、按次或免费。支持多张的模型可传 `n` |
| `POST /v1/video/tasks` | 火山方舟 | [视频任务与规格计费](tasks.md)，GET 读取列表，GET 追加任务编号获取状态和结果 |
| `POST /v1/audio/speech` | OpenAI 兼容 | 返回二进制音频，按字符、按次或免费，不超过 32 MiB |
| `POST /v1/completions` | OpenAI 兼容 | [旧版文本补全](https://developers.openai.com/api/reference/resources/completions/methods/create)，支持 SSE，`best_of` 和 `n` 只接受 1 |
| `POST /v1/moderations` | OpenAI 兼容 | [内容审核](https://developers.openai.com/api/reference/resources/moderations/methods/create)，要求显式指定对外模型，按次或免费 |
| `POST /v1/images/edits` | OpenAI 兼容 | [图片编辑](https://developers.openai.com/api/reference/resources/images/methods/edit)，`image` 或多份 `image[]`，可选 PNG 蒙版。输出张数按已发布的模型上限 |
| `POST /v1/audio/transcriptions` | OpenAI 兼容 | [音频转写](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create)，使用 `file` 文件字段 |
| `POST /v1/audio/translations` | OpenAI 兼容 | [音频翻译](https://developers.openai.com/api/reference/resources/audio/subresources/translations/methods/create)，使用 `file` 文件字段 |
| `POST /v1/messages/count_tokens` | Anthropic | [Messages 输入计数](https://platform.claude.com/docs/en/api/messages/count_tokens) |
| `POST /v1/responses/compact` | OpenAI 兼容 | [原生上下文压缩](compaction.md)，默认关闭，同步调用，按当前模型计费 |
| `POST /v1/tools/search` 和 `POST /v1/tools/fetch` | DeepSeek 官方 | [独立搜索、搜图和网页提取](search-tools.md)，按次或免费，空结果释放预留 |
| `POST /v1/engines/{alias}/embeddings` | OpenAI 兼容、Gemini | 按路径指定向量模型，模型名编码为一个路径片段。若请求体含 model，必须与路径一致 |
| `POST /v1/responses/input_tokens` | OpenAI 兼容 | [Responses 输入计数](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count) |
| `POST /v1beta/models/{alias}:countTokens` | Gemini | [Gemini 输入计数](https://ai.google.dev/api/tokens)，支持 `contents` 或 `generateContentRequest` |

路径中的模型别名作为一个整体编码。例如 `org/gem+fast` 查询时用 `/v1/models/org%2Fgem%2Bfast`，JSON 正文中的模型名保留原文。

推荐统一使用 `Authorization: Bearer nk_…`。也可使用上表的密钥请求头。密钥禁止写入 URL。原生协议保留其内部消息结构，外层模型名映射为指定的上游标识。不要把「兼容 Chat」理解为支持每个第三方扩展，特别是实时双工、内置工具、跨会话资源句柄和厂商私有字段。请先用测试项目验证所需功能。

批量推理使用 [Files 和 Batches 子集](batches.md)，提供上传、整批预览、建批、查询、取消、结果下载和清理等接口。需要项目明确授权。

### 文档与媒体任务

- [文件与资料库](library.md)使用 `/v1/files`、`/v1/vector_stores`。以 `purpose` 区分临时文档与[批量任务](batches.md)。每个项目分别授权，密钥之间不共享文件。
- [绘图与视频](tasks.md)说明 MJ 任务提交与进度查询、可灵规格价和方舟任务。确认返回的站内任务 ID，再用同一密钥查询进度。

### 多模态与预检

图片编辑、语音转写、翻译使用 `multipart/form-data`，暂不接受流式上传响应。每种接口需使用相应类型的独立模型。上传只在内存解析。网关只转发白名单字段，重建文件名、类型和表单边界。不会清理文件内部的 EXIF、标签等元数据，请在上传前自行检查。每个表单默认不超过 8 MiB，单进程同时在处理的原始请求体总额最多 128 MiB，实际内存还包括解析、转发和响应缓冲。图片接受 PNG、JPEG 或 WebP，最多 16 个输入文件和一份可选蒙版。音频按文件扩展名接受 FLAC、MP3、MP4、MPEG、MPGA、M4A、OGG、WAV、WebM，具体编码由供应商校验。字幕和纯文本统一用 `text/plain` 返回。

```sh
curl http://127.0.0.1:4198/v1/audio/transcriptions \
  -H "Authorization: Bearer $NICEAPI_KEY" \
  --form-string 'model=my-transcriber' \
  --form-string 'response_format=json' \
  -F 'file=@voice.wav'
```

`/v1/estimate` 不连接上游。`endpoint` 可填 `chat`、`responses`、`compactResponses`、`toolsSearch`、`toolsFetch`、`messages`、`generate`、`completion`、`embedding`、`embedContent`、`batchEmbedContents`、`rerank`、`moderation`、`speech`、`image`、`imageEdit`、`transcription`、`translation`、`countMessages`、`countResponses` 或 `countGenerate`。上传类预检仅需 JSON 表单参数，不检查文件和上游实际解码。Gemini 可用顶层 `model` 指定别名。

按张或按图片规格计费的模型可在 `maxQuantity` 内请求多张，缺省一张。转写和翻译按时长计费时，`response_format` 可省略或使用 `json`、`verbose_json`、`diarized_json`。预检返回的 `selection` 显示本次计量或规格，音频时长按配置上限预留。详见[实际数量与计费单位](pricing.md#按实际数量计费)。

### Chat 与 Responses 双向转换

在「模型管理」编辑**对话**模型，给每条 OpenAI 兼容线路指定上游对话接口。默认保持客户端协议。如果上游仅开放 Chat Completions，可选择「转换为 Chat Completions」供 Responses 请求使用。反向转换选择「转换为 Responses」。原生请求仍走原生接口。管理员可以在同一模型的不同线路中混合设置。独立的 Responses 类型仍然只开放自己的原生接口。

支持单轮或完整历史、系统指令、文本和用户图片、函数型工具和调用结果、JSON 输出约束、推理强度、普通及流式返回。工具参数保留原始字符串，响应中的增量和结束快照按项目标识合并。未指定参数的函数仍会生成空对象参数定义。明文推理摘要与 `reasoning_content` 之间的映射取决于上游实现。无法转换的参数会在预留前跳过对应线路，保留支持它们的原生线路。加密推理状态、服务端续接、内置搜索、音频、部分高级选项需要原生协议。转换流的累计正文、工具参数等采用 8 MiB 保护上限。

预检 `POST /v1/estimate` 返回可用线路涉及的 OpenAI 协议转换目标 `conversions`。若全部不兼容，`conversion_issue` 可说明阻塞字段。实际调用前重新校验。某些模型即使接受相同格式，其工具执行和严格模式的语义也可能不同。正式使用前用同一组业务样本验证。`GET /v1/requests/{id}` 的 `converted_to` 给出最后一次尝试的 OpenAI 转换目标，未进行这种转换时为 `null`。计费使用对外模型的单份价格快照与真实上游用量，缺失用量仍遵循待核对规则。

三种厂商计数会把请求实际发往上游，需管理员为对话或 Responses 模型勾选「开放厂商 Token 计数」。该选项默认关闭。计数仍校验授权、限流和并发，按单独的免费记录记账，计数结果不会重复累加到推理用量中。请先确认上游价格和支持情况。独立计数时的采购成本记为未知。[体验台](workspace.md#工作台和个人中心)默认带入最近 8 轮，可在 0 至 30 轮内调整。重新发送的上下文会计入下一次费用。

### Messages 转 Chat

在「模型管理 → 对话模型 → 兼容性与容量限制」为支持 Chat Completions 的 OpenAI 兼容线路启用「也接收 Messages 请求」。对应配置为 `lanes[].constraints.messagesViaChat=true`，默认关闭。仅可配合 `dialect=native` 或 `chat`。客户端仍向 `/v1/messages` 提交 Messages 请求，支持普通返回和 SSE。

- 可转换系统文本、用户文本和图片、函数定义、并行工具调用和匹配的文本结果。图片来源为支持的 Base64 图片或无登录信息的 HTTPS 地址。
- 缓存控制、扩展思考、服务端工具等需要原生 Messages。遇到不能完整转换的选项，网关在预留前排除此线路，仍可选择符合条件的 Anthropic 原生线路。只有转换线路时，预检可能给出 `route_available:false` 和 `conversion_issue`，正式请求返回 `400 unsupported_conversion`。请改用原生线路或明确调整请求。
- `/v1/messages/count_tokens` 只走启用计数的 Anthropic 线路。查看 `GET /v1/models/{alias}` 的 `endpoints` 区分 `messages` 和 `countMessages`。以 `endpoint:"messages"` 预检，`conversions` 中的 `chat` 表示可能转换，收据 `converted_to` 表示实际采用的转换目标。

### Responses 会话续接

`/v1/responses` 默认发送 `store: false`。管理员可在对话或 Responses 模型的「Responses 续接有效期」中设置 1 到 720 小时，默认 0 小时。启用后，调用方仍要显式传 `store: true` 才会创建可用的本地续接标识。项目无状态规则优先。[OpenAI 的会话说明](https://developers.openai.com/api/docs/guides/conversation-state)指出保存的响应默认可保留 30 天，续接时历史输入仍按输入计费。实际保留期、处理和费用取决于使用的上游和账号。

```js
const first = await post('/responses', {model:'my-model', input:'我在杭州。', store:true})
const next = {model:'my-model', input:'为我推荐附近的博物馆。', previous_response_id:first.id}
const quote = await post('/estimate', {endpoint:'responses', request:next})
if (quote.budget_ok && quote.route_available) console.log(await post('/responses', next))
await post('/responses/forget', {id:first.id})
```

网关把本地随机标识绑定到项目、密钥记录、对外模型名、原上游渠道、账号版本与上游模型。数据库里仅记录本地标识的摘要、加密的供应商标识、路由与用量元数据。轮换同一把项目密钥后仍可续接。首次未选择保存、其他密钥或别名、已过期、渠道账号发生变更均不能用此标识续接。原线路不可用时不会自动切到另一个账号。流式调用请等待完成事件再发下一轮。

`history_estimate` 是预留费用时额外计入的历史 Token 估计，优先按上一轮报告的输入加输出计，缺失时沿用保守上限。实际结算仍依据上游用量。`POST /v1/responses/forget` 仅移除本地续接关联，不向上游发起删除。Responses 后台任务、外部 Conversation、存储模板、直接引用上游文件、向量库或其他未绑定资源暂不开放。

### Realtime WebSocket

`GET /v1/realtime?model={alias}` 为独立的实时文字与音频接口。用 `POST /v1/estimate` 和 `{"endpoint":"realtime","model":"voice-demo","request":{}}` 查询授权、预扣与价格版本。每个会话最长 120 秒、最多 8 次回复。请先看[建立连接与按会话结算的条件](realtime.md)。

### Responses WebSocket

用能设置握手请求头的服务端客户端连接 `wss://你的域名/v1/responses`，反向代理需允许 WebSocket 升级。推荐用 `Authorization: Bearer nk_…` 认证。握手拒绝查询串、子协议、重复认证和连接级 `Idempotency-Key`。一条连接共用同一密钥和握手中的费用保护头。每轮重新检查授权，建议为实际调用逐轮设置不同的 `idempotency_key`，最多 128 字节。

每次发送一条 JSON 文本消息。仅支持前台流式请求，省略 `stream` 和 `background` 即可。

```json
{"type":"response.create","stream_id":"main","model":"my-chat","input":"接下来都用一句话回答。","store":false,"idempotency_key":"demo-turn-1"}
```

收到 `response.completed` 后，用事件里的 `response.id` 替换示例值。续接时需要相同的模型别名。

```json
{"type":"response.create","stream_id":"main","model":"my-chat","previous_response_id":"resp_ws_…","input":"什么是缓存？","idempotency_key":"demo-turn-2"}
```

- **分流与取消。** 省略 `stream_id` 使用默认流。具名流使用 1 至 256 个英文字母、数字、`_`、`-` 或 `.`。同流串行，跨流事件可交错，按返回的 `stream_id` 分发。同流不会自动拼接历史。`{"type":"response.cancel","stream_id":"main"}` 只停止该流正在执行的一轮，可另带 `response_id` 校验目标。排队项继续。中断后仍需[查收据](#断线后查收据)。
- **本连接续接。** 默认 `store:false`。每个流在内存中保留最近一份可重放的文本及函数调用历史，单流 128 KiB，全连接共 512 KiB，超过总量时淘汰最早的记录。可从同一连接另一流的有效标识分叉。媒体、隐藏推理、托管资源等无法重放。重连或记录被替换后，收到 `previous_response_not_found` 请重发必要上下文。历史作为新输入重新预检和计费。每轮显式提供所需的 `instructions` 等参数。
- **持久续接与预热。** `store:true` 创建的 `resp_nice_…` 按上节的授权和有效期跨连接使用，要求原生线路。`generate:false` 仅为短文本或函数调用建立本连接预热上下文，返回空输出，不调用模型、不产生用量。预热不能保证下一轮的预算、容量或可用性。
- **边界。** 单连接最多 32 个具名流、4 轮同时执行、16 轮排队。整台网关最多 32 个连接。每条入站消息及补齐历史后的请求上限为 512 KiB 与站点请求体限制中的较小值。空闲 120 秒或连接满 1 小时后断开。请处理 `error`、`response.incomplete` 和 `response.completed`，保存实际生成结束事件中的 `niceapi_request_id`。

### 密钥切换与数据保护

过渡期的旧密钥会收到 `X-NiceAPI-Key-Retire-At` UTC 截止时间。`GET /v1/usage` 的 `rotated` 为 true 时应更新应用配置。新旧密钥共享相同的权限、账单、并发与幂等标识。批处理、文件和文档检索不接受过渡期旧密钥。

`GET /v1/usage` 保留原主周期字段。`windows` 按周期列出密钥预算与项目规定的单密钥预算中更严格的一项。`subscription.windows` 列出当前订单的消费上限，包含余额补差。每项返回 `scope`、`period`、`since_ms`、`reset_ms`、`limit`、`spent`、`held` 和 `remaining`。重置时间为 Unix 毫秒，累计不重置时为 `null`。站点时区的周一零点切换自然周。

`POST /v1/estimate`、批次预检和预算不足的 402 响应分别在 `constraint` 或 `error.constraint` 标识当前可用金额最少的来源。`scope` 可为 `project`、`project_key`、`key`、`model`、`subscription`、`plan`、`plan_wallet`、`wallet` 或 `expired`。例如 `{"scope":"project_key","period":"week","reset_ms":1803830400000}` 表示项目为这把密钥设置的周上限。无金额上限时预检中的 `constraint` 为 `null`。周期结束后仍需检查其他上限，应用应重新预检。详见[多个周期如何同时生效](subscriptions.md)。

`capacity.key` 和 `capacity.project` 返回各自的配置用量，未设置时为 `null`。`calls` 按日、周、月或累计统计已受理请求，含免费和失败记录。`tpm` 按滚动 60 秒统计，在途按输入预留量加输出上限占用。`/v1/estimate` 的 `capacity_ok`、`capacity_reason` 反映这些次数和 Token 限额。预检本身不占用次数。来源和开放时段限制也会影响查询，违反时直接返回 403。

管理员可以按项目限制来源网段和上游渠道。可选的[请求规则](extensions.md)先于文本保护和计价应用，预检通过 `request_rules` 返回匹配信息。文本保护启用后，预检的 `redactions` 仅包含匹配类型与替换数量，调用时 `X-NiceAPI-Redactions` 表示替换总数。`source_denied`、`sensitive_input`、`stateless_required` 和 `uninspectable_input` 均表示请求已在本地被拒绝，不能通过重试切换渠道。

### 费用保护和请求能力

在 `POST /v1/estimate` 和推理调用时可选用以下四个请求头。预检只返回是否符合约束。实际调用会在请求入账和转发前重新检查，账号预算与可用余额仍同时生效。

- `X-NiceAPI-Price-Version` 指定预检返回的 `price_version`。价表更新后预检的 `price_ok` 为 false，实际请求返回 409 和 `price_changed`。仅调整线路且售价不变时继续生效。
- `X-NiceAPI-Price-Window` 指定预检返回的 `price_window`（`peak` 或 `off_peak`）。统一价请省略。即使价表版本相同，在高低峰交界时也会校验。时段不匹配返回 409，请重新预检。
- `X-NiceAPI-Agreement-Version` 指定预检返回的 `agreement_version`，包括没有适用协议时的 `0`。协议修改、撤销、到期或新增可能导致 `price_ok:false`，正式请求返回 `409 price_changed`。请重新预检并核对。网关响应头会回传采用的协议版本。
- `X-NiceAPI-Max-USD` 使用最多九位小数的美元字符串。预计预留高于该值时，`limit_ok` 为 false，实际请求返回 402 和 `request_limit_exceeded`。0 仅允许无预留请求。

`GET /v1/models` 中分时模型的 `pricing.current_window` 和 `pricing.effective` 显示当前结果，`pricing.schedule` 提供完整时段。`pricing.agreement` 仅在协议适用时出现。服务档位倍率按实际响应结算，预检用 `service_reserve_bps` 表示预留倍率。`billing.price_window`、`billing.time_zone` 和 `billing.input_above` 用于还原收据。详见[定价规则](pricing.md)。

`required` 列出网关识别出的工具、图像、音频、结构化输出和流式需求。管理员可以在对应模型的线路中勾选不支持的能力，并设定长度上限。上下文按输入估计加最大输出检查。未声明的厂商限制无法从模型名可靠推断。需要协议转换时，网关还会先检查能否保留参数。跳过不兼容的线路不消耗尝试次数。

### 按次选择路由偏好

先查看 `GET /v1/models` 中每个模型的 `routing_preferences`。管理员在模型编辑器的调度目标中按模型开放，默认关闭。应用可在 `/v1/estimate` 和推理请求中设置相同的 `X-NiceAPI-Preference` 请求头。

| 值 | 如何选择 |
| --- | --- |
| `default` 或不传 | 使用已发布的模型策略 |
| `adaptive` | 兼顾首字耗时、预计输出长度、持续速度、在途负载和失败率 |
| `latency` | 让交互式回答尽早开始 |
| `throughput` | 优先持续生成速度，适合长回答 |
| `economy` | 在通过质量门槛的同档候选中优先降低预计采购成本。要求每条非零权重线路已填写采购单价 |

非流式没有首字和持续速度样本，前三种性能策略以总耗时和负载、失败率排序。对于所有自动策略，样本不足先按权重开始，同优先级的探索流量可以持续更新观测。设置严格模式时，已观测到的超标线路会被排除。尚无足够观测时不承诺一定达到目标。

偏好不会改动调用方价格、能力限制、尝试上限、项目出口白名单、会话续接绑定或质量门槛。无效或未开放的值会在发送给上游之前返回 HTTP 400。未开放时错误码为 `preference_unavailable`。预检响应的 `preference` 和推理响应的同名请求头会确认采用的选项。供应商不会收到此请求头。

### 首字等待上限

对话模型的「智能调度」里可设首字等待上限，单位毫秒，默认 0 关闭，开启范围 100 到 120000。首字 P90 目标筛选历史表现较好的线路，首字等待上限处理本次请求遇到的停顿。只有最多尝试次数大于 1 且当前具备多条可用线路时，首条线路生效。

适用于 `/v1/chat/completions` 的纯文本流式请求。仅接受普通 system、developer、user、assistant 文本消息与常规输出长度、采样、推理强度及流式用量参数。工具、多模态、上游会话存储或未知扩展参数都跳过此功能。应用可从预检的 `first_content_limit_ms` 读取本次是否启用，返回 `null` 表示未启用。

从首条线路发起请求起开始计时。空角色和空内容暂存在网关，不会提前发送给客户端。等待超限或上游在输出前只返回空事件时，网关先取消这次连接，复核权限后再试备选。已经输出内容、客户端取消、明确的安全拦截和输出长度截断均不会按此规则重发。后续线路沿用正常渠道超时。当前请求仍仅有一张收据，按最终线路结算，`first_content_switched` 反映是否实际发生这种切换。

上游取消不保证免单。可能有额外上游开销的切换会标记在管理员请求轨迹内，采购成本保留为未知，避免高估毛利。长推理模型应先观察其正常首字分布，再决定是否开启。

### 重试和标识

- `X-NiceAPI-Session` 请使用非敏感的随机标识，最长 160 字节。「会话粘性」按标识确定性分流。智能优选中的[线路复用](operations.md#同一会话优先沿用线路)会检查实时负载、健康与评分容差。预检的 `session_route` 为 `new`、`optimal`、`reused`、`priority`、`sampling`、`slower`、`unavailable` 或 `null`，只表示本次预演。
- `Idempotency-Key` 最长 160 个字符。同一密钥重复使用时返回 409 和原请求编号。轮换密钥不重置已用标识。记录不保存原始响应，因此不会重放原文。
- 响应携带 `x-request-id`。非流式已结算请求还会返回 `x-niceapi-status` 与 `x-niceapi-charge-nano-usd`。流式请求在发送头部后结算，最终费用请以收据为准。
- 单次请求只会在未发送下游事件且存在明确可切换错误或满足首字等待切换规则时尝试备用线路。已输出的流中断时会发出错误事件，不与其他回答拼接。超时和中断若无法确认上游消耗，会保留预留。
- 流式 Chat 会向兼容上游请求用量。下游显式传入 `"stream_options":{"include_usage":true}` 时才接收独立用量帧。只发角色或空 delta 的帧不计为首字。

### 断线后查收据

在提交前为一次业务操作生成一个稳定的幂等标识。保存响应头 `x-request-id`。流式响应发送头部时可能还没有结算结果。连接提前结束后可以只读取收据，不会触发第二次推理。

```sh
curl -sS "$NICEAPI_ORIGIN/v1/requests/by-idempotency-key" \
  -H "Authorization: Bearer $NICEAPI_KEY" \
  -H "Idempotency-Key: $ORIGINAL_OPERATION_ID"

curl -sS "$NICEAPI_ORIGIN/v1/requests/$REQUEST_ID" -H "Authorization: Bearer $NICEAPI_KEY"
```

`status` 是账务状态。`pending` 仍在处理，`review` 表示等待核对，`confirmed` 与 `released` 分别为人工确认与释放。`outcome` 保留原执行结果，成功生成的回答也可能因为上游缺少用量而等待核对。金额以美元十进制字符串返回。`billing.lines` 是按原价表计算的项目，`uncovered` 是超出预留上限且由网关承担的部分。`before_credits` 减去 `credits` 等于 `charged`，`held` 是当前尚未结算的预留。`funding` 区分套餐、预付和常规预算。时间字段 `*_ms` 使用毫秒。

列表接受 `model`、`status`、`limit`（默认 20，最大 100）和 `before`。将 `next_before` 作为下一页的 `before`，保持过滤条件一致。明细只允许同一逻辑密钥在同一项目内读取，轮换后保留历史，其他密钥和不存在的编号均返回 404。只有已创建预留记录的请求可以查到。查不到时请检查受理时间、凭据和幂等标识，不能据此断定上游已经终止。查询不返回内部备注、原始提示、实际回答或采购成本。

项目协议命中时，`billing.agreement` 记录当时的条款，`billing.savings` 反映协议节省额。服务档位见 `billing.service_tier` 和 `billing.service_bps`。这些数据可与[计费规则](pricing.md)核对。

旧版只记录实付总额时，明细中的 `billing.legacy_total_only` 为真，`lines` 为空。原价表和 Token 不会用来推测历史分项。

### 按退款时间对账

```sh
curl -sS "$NICEAPI_ORIGIN/v1/refunds?limit=25&from_ms=1704067200000&to_ms=1735689600000" \
  -H "Authorization: Bearer $NICEAPI_KEY"
```

时间条件使用 Unix 毫秒，包含开始时刻，不含结束时刻。只对本密钥在本项目下的退款按 `at_ms` 降序排列。可选 `model`、`request_id`、`limit`（默认 20，最大 100）与 `before`。同毫秒记录使用退款编号稳定排序。`total_count` 和 `total_amount` 对应所有匹配结果，翻页时金额无需相加。将 `next_before` 作为下一页的 `before` 并保持原过滤条件。跨页期间新退款仍会影响合计。

`data[]` 包含退款编号 `id`、`request_id`、`at_ms`、原请求时间 `started_ms`、`model`、`endpoint`、`amount` 和 `currency`。金额是十进制美元字符串。预留释放没有扣过款，不列入退款。参考[跨日核对与导出](insights.md)。

### 常见错误

| HTTP | 含义 | 处理方式 |
| --- | --- | --- |
| 400 / 415 | 格式、模型类型或协议转换不支持 | 核对接口、输出上限、Content-Type 和工具字段 |
| 401 / 403 | 密钥不可用、项目失效、来源或开放时段不符 | 检查有效期、项目和密钥的网段与访问时段 |
| 402 | 单次上限、预算或预付可用余额不足 | 核对错误代码和可用余额，必要时降低 `max_tokens` |
| 404 | 模型不可用或未授权 | 先查询 `/v1/models` |
| 409 | 同一幂等标识已经使用，或价表、时段、协议有变 | 用原编号核对状态，或重新预检价格 |
| 429 | 当前密钥或项目受限 | 区分并发、RPM、`*_token_limit` 与 `*_call_limit`。周期次数耗尽时等待重置或调整限额 |
| 502 / 503 / 504 | 上游失败、没有合适线路或超时 | 用请求编号查询路径及核对状态，避免无条件重发 |

## 向量接口

配置「向量」模型时，可把同一模型的多个部署放在一起，支持 OpenAI 兼容和 Gemini 渠道。向量库依赖相同的模型版本和向量空间，维数相同无法保证语义一致。可选固定维数，客户端遗漏时网关自动补充，输入与要求不符时在调用上游前拒绝。返回的数量、索引和维度也会核对。若供应商没有明确的索引，按其返回顺序关联输入。

```sh
curl http://127.0.0.1:4198/v1beta/models/my-vector:batchEmbedContents \
  -H "x-goog-api-key: $NICEAPI_KEY" -H 'Content-Type: application/json' \
  -d '{"requests":[{"content":{"parts":[{"text":"价格"}]}},{"content":{"parts":[{"text":"用量"}]}}]}'
```

同样提供 `/v1/models/`、`/v1/publishers/google/models/`、`/v1beta1/publishers/google/models/` 三种前缀下的两个向量方法。客户端使用网关密钥和别名，目标由渠道固定。Gemini Developer API 渠道地址通常到 `/v1beta`，使用 API Key 的 Google Cloud Express 渠道到 `/v1/publishers/google`。标准云项目 IAM、带项目和地区的路径、`:predict` 与异步批量接口不在此转换范围内。输入字段需适配实际模型。原生媒体还要满足请求大小和项目保护规则。

OpenAI 文本输入可转换为 Gemini 的单条或批量请求。Token ID、用户字段或其他无法无损转换的选项会跳过 Gemini 路线。按次价格对一次 HTTP 请求只收一次，包括批量输入。按量优先取整批 `usageMetadata.promptTokenCount`，缺失时要求每一项均有有效统计，否则保留预留、列入核对，不从文本字节数推定实际消费。

## 账单口径

1 美元等于 1,000,000,000 个记账单位。批量发布的单价和金额建议发送十进制字符串。Token 费率最多六位小数，预算和退款最多九位。计费细项先按普通输入、缓存读取、缓存写入、一小时写入、输出互斥分摊，已设置细分单价的部分从对应总项扣除。金额先以整数累加，再按请求舍入到纳美元。输入恰好等于某一门槛时仍使用前一档。

预留基于请求序列化字节数、消息开销、输出上限和可能适用的较高单价。输入未使用供应商分词器。远程媒体、历史句柄、隐藏用量可能超过预估，最终用户扣款不超过本次预留，差额在收据标注。未配置采购单价时成本显示未知。按次计费的有效上游结果可在没有 Token 用量时结算。

## 控制台接口

控制台使用独立的 HttpOnly 会话。`GET /api/session` 返回初始化状态、已登录角色和 CSRF 令牌。变更请求使用 `POST`、`application/json`、`X-NiceAPI: 1` 与登录后返回的 `X-CSRF-Token`，并由服务端核对来源。管理员可通过 `POST /api/pricing/simulate` 传入 `rate`、`sample` 和可选 `batch`，独立试算未发布的按量或按次价表。`sample.detail.serviceTier` 可模拟服务档位。按实际数量计量的价表传 `rate` 与 `quantity`，按规格还需要 `spec`。`sample.input` 只填未命中且不含写入的输入量，`read`、`write`、`write1h` 另填。`base` 和可选 `peak` 以纳美元返回。模型批量预览和发布分别使用 `/api/models/preview` 和 `/api/models/publish`，旧版本的提交返回 409。普通转发密钥不能访问管理接口。

控制台内使用以下路由。它们随界面一起升级，应用集成请使用上文列出的网关接口。

| 用途 | 读取 | 提交 |
| --- | --- | --- |
| [站点与公告](site.md) | `/api/site` 获取公开首页，`/api/site/news` 获取当前账号消息 | 管理员在 `/api/homepage` 获取版本并发布。成员以 `/api/site/news` 标记消息 |
| 模型对比 | `/api/state` 提供登录后的授权目录 | `/api/site/compare` 仅比较公开模型，`/api/market/compare` 对登录账号按授权试算，最多 4 款 |
| [密钥与容量](workspace.md#访问密钥与容量) | `/api/projects`、`/api/keys` | `/api/keys/bulk` 批量创建、启用、暂停或撤销 |
| [项目协议价](pricing.md#项目协议价) | `/api/pricing/agreements?project=…` | `/api/pricing/agreements/preview`、`/api/pricing/agreements/publish` |
| [运行诊断](diagnostics.md)与[请求规则](extensions.md) | `/api/diagnostics`、`/api/extensions`、`/api/extensions/channels` | `/api/extensions/preview`、`/api/extensions/publish`、`/api/extensions/rollback` |
| 个人中心与工作台 | `/api/profile`、`/api/desk?project=…` | `/api/profile` 按当前用户、字段白名单和版本保存。`/api/profile/reminders` 保存[项目提醒](site-reminders.md) |
| 钱包 | `/api/commerce?project=…`、`/api/deposits?project=…`。`/api/movements` 和 `/api/movements.csv` 共享项目、类型与日期筛选 | `/api/commerce` 配置项目，`/api/deposits` 申请，`/api/deposits/decide` 审批或撤销 |
| 套餐自购 | 通过项目钱包获取可售模板 | `/api/purchase/preview`、`/api/purchase/confirm` 复核金额、各项版本、排期和订单标识 |
| 好友推荐及签到 | `/api/rewards`、管理员的 `/api/referrals` 和 `/api/reward-program` | `/api/referrals/link`、`/api/enroll`、`/api/referrals/decide`、`/api/rewards/daily`、`/api/rewards/transfer` |
| 可选托管支付 | 充值记录返回本站订单号与状态 | `/api/checkout/start`、`/api/checkout/sync`。另有 [Creem 固定档充值](finance.md#creem-固定档充值)。`/webhooks/stripe` 与 `/webhooks/creem` 接收相应支付服务端的签名通知 |

项目成员邀请使用 `/api/join`，好友推荐使用 `/api/enroll`。两者在未登录时凭相应链接办理，不能混用。站点设置、权限、订单状态与使用边界见[工作区与钱包](workspace.md)。
