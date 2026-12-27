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
if (preview.route_available && preview.budget_ok) {
  headers['X-NiceAPI-Price-Version'] = String(preview.price_version)
  headers['X-NiceAPI-Max-USD'] = preview.reserve
  console.log(await post('/chat/completions', request))
}
```

## 中转接口

| 路径 | 支持的渠道 | 说明 |
| --- | --- | --- |
| `GET /v1/models` | 全部 | 当前授权模型、类型、输出上限、价表版本和费率 |
| `GET /v1beta/models` | Gemini | 只列出绑定了启用的 Gemini 线路的别名 |
| `GET /v1/usage` | 本机 | 当前密钥的周期、支出、预留、剩余预算和模型子预算，金额是美元十进制字符串 |
| `POST /v1/estimate` | 本机 | 传入 `{ "endpoint": "chat", "request": { ... } }`。可用线路与预算仅为当前快照，无扣费或占用，也不会验证供应商账号 |
| `POST /v1/chat/completions` | OpenAI 兼容、Anthropic、Gemini | 文本、流式 SSE、部分图像输入、函数工具调用。一次只生成一个回答 |
| `POST /v1/messages` | Anthropic | 原生消息和 SSE，接受 `x-api-key` |
| `POST /v1beta/models/{alias}:generateContent` | Gemini | 接受 `x-goog-api-key`，流式使用 `:streamGenerateContent?alt=sse` |
| `POST /v1/responses` | OpenAI 兼容 | 原生 Responses 和 SSE，要求对应渠道也提供此接口 |
| `POST /v1/embeddings` | OpenAI 兼容 | 文本向量，按输入用量、按次或免费 |
| `POST /v1/rerank` | OpenAI 兼容路径 | `query` 与 `documents`，要求上游返回 `results` |
| `POST /v1/images/generations` | OpenAI 兼容 | 单次生成，按次或免费 |
| `POST /v1/audio/speech` | OpenAI 兼容 | 返回二进制音频，按次或免费，不超过 32 MiB |

推荐统一使用 `Authorization: Bearer nk_…`。也可使用上表的密钥请求头。密钥禁止写入 URL。原生协议保留其内部消息结构，外层模型名映射为指定的上游标识。不要把「兼容 Chat」理解为支持每个第三方扩展，特别是实时双工、内置工具、跨会话资源句柄和厂商私有字段。请先用测试项目验证所需功能。

### 费用保护和请求能力

在 `POST /v1/estimate` 和推理调用时可选用以下两个请求头。预检只返回是否符合约束。实际调用会在请求入账和转发前重新检查，账号预算与可用余额仍同时生效。

- `X-NiceAPI-Price-Version` 指定预检返回的 `price_version`。价表更新后预检的 `price_ok` 为 false，实际请求返回 409 和 `price_changed`。仅调整线路且售价不变时继续生效。
- `X-NiceAPI-Max-USD` 使用最多九位小数的美元字符串。预计预留高于该值时，`limit_ok` 为 false，实际请求返回 402 和 `request_limit_exceeded`。0 仅允许无预留请求。

`required` 列出网关识别出的工具、图像、音频、结构化输出和流式需求。管理员可以在对应模型的线路中勾选不支持的能力，并设定长度上限。上下文按输入估计加最大输出检查。未声明的厂商限制无法从模型名可靠推断。需要协议转换时，网关还会先检查能否保留参数。跳过不兼容的线路不消耗尝试次数。

### 重试和标识

- `X-NiceAPI-Session` 用于会话亲和，可使用不含客户隐私的短标识。作用域是访问密钥和会话的组合。
- `Idempotency-Key` 最长 160 个字符。同一密钥重复使用时返回 409 和原请求编号。轮换密钥不重置已用标识。记录不保存原始响应，因此不会重放原文。
- 响应携带 `x-request-id`。非流式已结算请求还会返回 `x-niceapi-status` 与 `x-niceapi-charge-nano-usd`。流式请求在发送头部后结算，最终费用请以收据为准。
- 单次请求只会在未发送下游事件且存在明确可切换错误时尝试备用线路。已输出的流中断时会发出错误事件，不与其他回答拼接。超时和中断若无法确认上游消耗，会保留预留。
- 流式 Chat 会向兼容上游请求用量。下游显式传入 `"stream_options":{"include_usage":true}` 时才接收独立用量帧。只发角色或空 delta 的帧不计为首字。

### 常见错误

| HTTP | 含义 | 处理方式 |
| --- | --- | --- |
| 400 / 415 | 格式、模型类型或协议转换不支持 | 核对接口、输出上限、Content-Type 和工具字段 |
| 401 / 403 | 密钥不可用、项目失效或权限不足 | 检查密钥有效期、项目和状态 |
| 402 | 单次上限、预算或预付可用余额不足 | 核对错误代码和可用余额，必要时降低 `max_tokens` |
| 404 | 模型不可用或未授权 | 先查询 `/v1/models` |
| 409 | 同一幂等标识已经使用或价表改变 | 用原编号核对状态，或重新预检价格 |
| 429 | 当前密钥或项目过载 | 减少并发并退避，检查 RPM |
| 502 / 503 / 504 | 上游失败、没有合适线路或超时 | 用请求编号查询路径及核对状态，避免无条件重发 |

## 账单口径

1 美元等于 1,000,000,000 个记账单位。批量发布的单价和金额建议发送十进制字符串。Token 费率最多六位小数，预算和退款最多九位。计费细项按普通输入、缓存读取、缓存写入、一小时写入、输出互斥分摊。金额先以整数累加，再按请求舍入到纳美元。输入恰好等于长上下文门槛时仍使用基础档。

预留基于请求序列化字节数、消息开销、输出上限和可能适用的较高单价。输入未使用供应商分词器。远程媒体、历史句柄、隐藏用量可能超过预估，最终用户扣款不超过本次预留，差额在收据标注。未配置采购单价时成本显示未知。按次计费的有效上游结果可在没有 Token 用量时结算。

## 控制台接口

控制台使用独立的 HttpOnly 会话。`GET /api/session` 返回初始化状态、已登录角色和 CSRF 令牌。变更请求使用 `POST`、`application/json`、`X-NiceAPI: 1` 与登录后返回的 `X-CSRF-Token`，并由服务端核对来源。模型批量预览和发布分别使用 `/api/models/preview` 和 `/api/models/publish`，旧版本的提交返回 409。普通转发密钥不能访问管理接口。
