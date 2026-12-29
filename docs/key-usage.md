# 密钥用量查询

从首页导航栏进入「密钥用量」或打开本站 `#/quota`，核对域名后输入本站签发的 `nk_` 密钥，点击「查询用量」。无需登录，也不发起模型调用。提交时页面立即清空输入框。可切换费用、请求和 Tokens，选择日期查看当天数值。免费模型有调用记录时，默认展示请求数。点击模型旁的复制按钮可复制调用名称。「清除结果」或离开页面后，本次结果随之清除。

只在可信 HTTPS 站点或本机地址使用。页面不读取网址中的密钥，不将密钥写入地址、浏览器存储或查询历史。请求只发往同源接口，不带站点 Cookie，也不跟随重定向。反向代理和监控工具应关闭认证头记录。密钥仍具备原有模型调用权限，切勿提交给第三方查询网站。

## 面向密钥持有人的接口

| 方法和路径 | 作用 |
| --- | --- |
| `GET /v1/usage/key` | 展示此密钥的各周期预算、近七个结算日趋势、可见模型与模型预算。 |
| `GET /api/usage/token/` | 为使用 New API 查询格式的工具提供整数配额。也接受不带尾斜线的 `/api/usage/token`。 |

两个接口只接受单个 `Authorization: Bearer nk_…` 请求头。请勿发送 URL 参数、请求体、`x-api-key` 或 `x-goog-api-key`。响应使用 `Cache-Control: no-store`。这里不会返回真实密钥、密钥名称或前缀、账号信息、项目共享用量、钱包、套餐余额、其他密钥、渠道或供应商信息。历史 `GET /v1/usage` 保留原有字段和行为，公开查询页使用新的专用接口。

以下示例用于已有安全密钥注入的服务端程序，站点地址应替换成自己的固定 HTTPS 地址。

```js
const response = await fetch('https://api.example.org/v1/usage/key', {
  headers: { authorization: 'Bearer ' + process.env.NICEAPI_ACCESS_KEY },
  redirect: 'error',
  cache: 'no-store',
  signal: AbortSignal.timeout(10000),
})
if (!response.ok) throw new Error('查询未完成，HTTP ' + response.status)
const { effective_remaining, binding_period } = await response.json()
```

### 原生结果

- `object` 为 `key_usage`，`currency` 为 `USD`。金额是十进制美元字符串，最多 9 位小数。时间戳以毫秒为单位，`zone` 是结算时区，`as_of` 是查询时间。
- `period` 为主预算周期，可能是 `day`、`week`、`month` 或 `lifetime`。`since_ms` 和 `reset_ms` 分别表示周期起点和下次重置时间。累计预算起点为 `0`，重置时间为 `null`。
- `spent` 是本期实际费用，退款计回原请求所属日期。`held` 是已预留但未结算的金额。`limit` 是本期适用于该密钥的预算上限，`remaining` 为扣除支出和预留后的剩余金额，最低为零。未设置此周期上限时，后两项为 `null`。
- `windows` 只包含设有上限的周期。项目规定的每把密钥上限和此密钥自设上限同时生效时，使用较低值。`effective_remaining` 是各密钥级周期剩余金额的最小值，`binding_period` 指出对应周期。无任何密钥级总预算时，这两项为 `null`，`unlimited` 为 `true`。单个模型上限、共享项目预算、钱包、套餐、速率及其他调用条件仍然有效。
- `daily` 按结算时区从早到晚返回过去六天和今天。每一天的 `date` 为 `YYYY-MM-DD`，`spent` 与 `held` 分别是全天支出和预留，空日期补零。免费调用也会计入请求趋势。
- `daily[].requests` 统计进入账本的请求，包括失败和在途请求。`reported_requests` 表示其中已上报用量的请求数，`tokens` 为这些请求的输入和输出 Token 总和，输入已包含缓存读写。没有上报时 `tokens` 为 `0`，可用 `reported_requests` 区分未上报和真实零值。
- 每天按密钥及时间索引统计最近 2,048 次请求，并额外检查一行。`truncated` 为 `true` 时，`requests`、`reported_requests` 和 `tokens` 仅代表下限，图中用 ≥ 标明。支出和预留直接读取每日汇总，不受这项限制。查询不读取请求正文。
- `available_models` 为此密钥当前能在 `/v1/models` 看到的模型别名。`models` 只列有单独预算的可见模型，按主周期提供 `limit`、`spent`、`held`、`remaining`。
- `expires` 为此凭据的到期毫秒时间戳，`null` 表示未设置。密钥轮换宽限期内，旧凭据的 `rotated` 为 `true`，其有效期不会晚于宽限期截止时间。新旧凭据共享同一把密钥的账目。

### 兼容格式和差异

按 New API 的[路由](https://github.com/QuantumNous/new-api/blob/main/router/api-router.go)、[用量返回字段](https://github.com/QuantumNous/new-api/blob/main/controller/token.go)、[模型权限表](https://github.com/QuantumNous/new-api/blob/main/model/token.go)及[默认单位](https://github.com/QuantumNous/new-api/blob/main/common/constants.go)实现。认证与来源检查仍采用本实例的 NiceAPI 规则。

成功响应包含 `code: true`、`success: true`、`message: "ok"` 和 `data`。其中 `object` 为 `token_usage`，`name` 固定为 `NiceAPI`，不传递项目或用户余额。`expires_at` 是 Unix 秒，`0` 表示不限期。存在模型白名单时，`model_limits_enabled` 为 `true`，`model_limits` 只将当前可用的授权别名映射到 `true`，否则返回空对象。

`total_granted`、`total_used`、`total_available` 使用最先限制本密钥的周期，分别对应上限、实际支出和扣除预留后的可用金额。每美元按 500,000 个整数配额单位换算，不足一个单位的部分向下取整。若无密钥级总预算，`unlimited_quota` 为 `true`，上限与可用金额均按 `0` 占位，已用额按主周期计算。读取精确小额或多周期账目时请使用原生结果。

## 访问控制与测试

沿用模型访问密钥的有效期、停用、撤销、轮换、源地址和开放时段校验。已耗尽预算的有效密钥仍可查询。按实例共享独立的滚动 60 秒查询限制，同一来源最多 90 次，同一密钥最多 30 次。若该密钥或项目的正数 RPM 更低，按其中最低值作为单密钥查询频率上限。两种接口和轮换宽限期内的新旧凭据共用限额。查询不会扣减模型调用次数、占用推理 RPM 或生成推理账单。

无效请求返回 `400`，密钥无效或过期返回 `401`，来源或时段受限等返回 `403`，方法不支持返回 `405`。`429` 请在一分钟后重试，`503` 表示暂时繁忙。建议按需查询，避免后台轮询。

设置 `NICEAPI_BIN` 为本机测试二进制后，执行 `node --test --test-reporter=spec scripts/rust/key-usage.test.mjs`。测试仅使用临时数据和本地模拟上游，覆盖预留、结算、退款、免费模型、缓存用量、按日截断、权限隔离、轮换与限频。
