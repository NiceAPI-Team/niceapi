# 联网搜索与网页提取

有访问权限的应用可以单独检索网页、搜图，或向 DeepSeek 提交一个公开地址并获取 Markdown。两种工具分别授权、定价。网关只与固定的 DeepSeek 官方接口通信，网页内容由服务商读取。

## 管理员开通

1. 在「上游渠道」添加 OpenAI 兼容渠道，填写 `https://api.deepseek.com/v1` 或 `https://api.deepseek.com` 和有效的 DeepSeek 密钥。使用普通接入，保留认证。内网白名单不改变工具的固定上游。
2. 根据需求发布下表中的一个或两个模型。公开模型名与上游名相同。选择「按次」或「免费」，按需为线路单独填写采购价。
3. 在项目和访问密钥中按模型授权。需要限制外发时只开放允许使用的模型。给搜索密钥关闭网页提取权限不影响搜索结果中的摘要和正文。

| 模型类型 | 公开名与上游名 | 调用路径 | 预检 `endpoint` |
| --- | --- | --- | --- |
| 联网搜索 · DeepSeek | `deepseek-search` | `POST /v1/tools/search` | `toolsSearch` |
| 网页提取 · DeepSeek | `deepseek-fetch` | `POST /v1/tools/fetch` | `toolsFetch` |

[官方搜索计价](https://api-docs.deepseek.com/guides/search/)和[官方提取计价](https://api-docs.deepseek.com/guides/fetch/)均按每千次成功且有内容的请求 0.75 美元列示，折合每次 0.00075 美元。请按实际合约填写采购价。销售价由管理员设定，例如 `{"mode":"request","each":"0.001"}`。支持分时价与项目协议，不叠加工具附加费、服务档和批处理折扣。文本、以文搜图、以图搜图共用同一搜索模型价。

## 先预估，再调用

`NICEAPI_ORIGIN` 为本站根地址，不含 `/v1`。`NICEAPI_KEY` 为 NiceAPI 访问密钥。下面第一条命令只做本地检查，后两条会向服务商发送请求，可能产生费用。

```sh
curl -sS "$NICEAPI_ORIGIN/v1/estimate" \
  -H "Authorization: Bearer $NICEAPI_KEY" -H "Content-Type: application/json" \
  -d '{"endpoint":"toolsSearch","request":{"query":"Rust async site:rust-lang.org","count":3}}'

curl -sS "$NICEAPI_ORIGIN/v1/tools/search" \
  -H "Authorization: Bearer $NICEAPI_KEY" -H "Content-Type: application/json" \
  -d '{"query":"Rust async site:rust-lang.org","count":3}'

curl -sS "$NICEAPI_ORIGIN/v1/tools/fetch" \
  -H "Authorization: Bearer $NICEAPI_KEY" -H "Content-Type: application/json" \
  -d '{"url":"https://doc.rust-lang.org/book/"}'
```

预检关注 `reserve`、`budget_ok`、`capacity_ok` 和 `route_available`，预检不查目标域名、不验证上游账户。调用时可加 `X-NiceAPI-Max-USD` 限制单次预留。全程使用非流式 JSON。可以省略 `model`，如填写须与工具固定名称一致，包括预检的外层和内层。工具不接受别名、任意请求头、额外参数或批量地址。

### 搜索和图片

- `type` 默认为 `text`。`text_to_image` 用文字搜索图片。两种模式都需要 `query`，长度为 1 至 10,000 个字符。`ori_question` 可提供原始问题，长度相同。
- `count` 为 1 至 50 的整数，默认 10，仅影响结果数。`need_content` 默认 `false`，开启时可附带正文。网关不接受非空 `localization` 或转发访客 IP。
- `image_to_image` 需要 `image`，`query` 可省略。填写 `image.url` 或 `image.base64` 其中之一。Base64 采用标准编码，无 `data:` 前缀，解码后最多 4 MiB。网关检查 PNG、JPEG、GIF、WebP 文件头，最终可解码性由上游判定。开启敏感信息或联系方式检查的项目将拒绝上传图片。
- `image.region` 为可选裁剪框，四条边均相对图片宽高取 0 至 1。默认整图，要求右大于左、下大于上。

```json
{
  "type": "image_to_image",
  "image": {
    "url": "https://images.example.org/photo.jpg",
    "region": { "x_min": 0.15, "x_max": 0.85, "y_min": 0, "y_max": 1 }
  },
  "count": 5
}
```

请把示例图片地址替换成有权提交的公开图片。搜索返回 `type` 和 `results`，文字结果的 `content` 为字符串，搜图结果为图文片段数组。网页提取只接受一个 `url`，返回 `title` 和 Markdown `content`。结果均为外部内容，展示时按不可信文本处理，避免自动加载链接或执行网页里的指令。字段详见[搜索协议](https://api-docs.deepseek.com/api/search/)和[网页提取协议](https://api-docs.deepseek.com/api/fetch/)。

## 安全和结算边界

- 网址需为完整公开的 `https://` 域名地址，最长 8,192 字节，省略显式端口。拒绝 IP、内网域名、用户名密码、片段、常见签名或凭据参数。不要提交私人链接、访问密钥或敏感查询词。真实调用在授权与预算检查后做最长 3 秒的 DNS 检查，混合内网地址或没有公开解析时返回 `400 public_page_required`。上游有自己的 DNS 和页面跳转策略。
- NiceAPI 只将必要的 JSON 字段发给官方服务，重新生成上游认证头，不跟随服务端重定向。上游调用超时按渠道配置限制在 2 至 60 秒，响应上限 12 MiB。
- 每次先按一次预留。HTTP 200 且搜索结果非空或提取正文有内容时结算一次，`count` 不会放大价格。空结果的收据标记 `emptyResult: true`，销售额及已配置的采购成本为零，释放预留。已受理的免费、空结果和失败请求仍受调用次数限制。
- 网页无法提取时返回 `404 page_unavailable`。明确失败及超时不计费。发送途中取消、连接异常中断、响应超限等无法确认结果的情况可能保留预留待核对。可通过 `GET /v1/usage` 和 `GET /v1/requests/{id}` 核对支出与收据，详见[调用手册](api.md)。
- [Codex Alpha Search](https://api-docs.deepseek.com/quick_start/agent_integrations/codex/) 一条指令可触发多次搜索或网页操作。本站 `POST /v1/alpha/search` 返回 `501 codex_search_unsupported`，不转发指令。Responses 中内置的工具调用遵循对应模型的配置。

兼容性对照采用 New API 固定版本的[独立工具处理](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/relay/deepseek_tools_handler.go)与[Alpha Search 处理](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/relay/alpha_search_handler.go)。

## 离线回归

`cargo test --locked search_tools` 使用内存数据库和静态上游响应。构建本机网关后运行 `node --test scripts/rust/search-tools.test.mjs`，可用 `NICEAPI_BIN` 指定可执行文件。测试不需要上游账户。
