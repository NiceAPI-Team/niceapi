# 媒体规格与异步视频

「模型管理」中，图片生成、图片编辑可按实际返回的有效张数结算，也可以和视频一样选择按规格、按请求或免费。按规格时每个组合只有一个单价，未列出的规格拒绝转发。采购成本可独立设置，按规格采购时需要覆盖所有在售规格。试算、模拟选路、预留、实际结算和历史回放使用同一套定价逻辑。

## 规格价表示例

以下金额仅用于说明格式，不是厂商报价。图片按张计价，`size` 和 `quality` 缺省分别取 `auto`。如果允许供应商自行决定，请显式给相应的自动选项定价。图片请求的数量上限由 `maxQuantity` 控制，默认 1，最高 10。按张或图片规格计价时先按请求的 `n` 预留，再按有效图片数结算，最多收取 `n` 张。空结果不收图片费。

```json
{
  "mode": "variants",
  "unit": "image",
  "values": {
    "1024x1024:high": "0.065",
    "1024x1024:low": "0.015",
    "auto:auto": "0.07"
  }
}
```

视频按秒计价，`resolution` 和 `generate_audio` 共同决定单价，`duration` 决定数量。这个例子中 720p 无声视频每秒 0.05 美元，5 秒预留 0.25 美元。若厂商按 Token 采购，应在后台记录可核实的单价或留空，避免把未知采购价记成零。调价不会重算已经受理的订单。

```json
{
  "mode": "variants",
  "unit": "second",
  "values": {
    "720p:silent": "0.05",
    "720p:audio": "0.08",
    "1080p:silent": "0.09",
    "1080p:audio": "0.12"
  }
}
```

## 方舟视频任务

在上游选择「火山方舟 · Ark」或相同的 Bearer 认证，Base URL 需要包含 `/api/v3`。在视频任务模型中填写有权限的供应商推理接入点或模型版本。网关只使用配置的上游标识，不根据输入名称猜测账号、价格或协议。调用格式参考方舟[提交任务](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh)与[查询任务](https://docs.volcengine.com/docs/ark/get-video-generation-task-api?lang=zh)。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| POST | `/v1/estimate` | `endpoint` 传 `video`。不访问厂商、不上传素材、不占用额度 |
| POST | `/v1/video/tasks` | 返回网关生成的 `id`、`request_id` 和 `status` |
| GET | `/v1/video/tasks/{id}` | 只读本地状态。原密钥可取结果链接和费用 |
| GET | `/v1/video/tasks?page_size=20&page_num=1` | 同一密钥的任务列表，可按 `filter.status` 过滤。列表不含下载地址 |

也支持 `/api/v3/contents/generations/tasks` 和 `/v1/contents/generations/tasks` 路径以及追加任务 ID 的查询形式。返回 ID 是不透明的本地标识。所有路径都需网关密钥。原生列表接口仅支持上述筛选。没有开放远程删除，因为[厂商的同一个 DELETE 接口](https://docs.volcengine.com/docs/ark/cancel-or-delete-video-generation-tasks-api?lang=zh)在排队和完成状态下分别执行取消和删除，状态竞争可能导致误删结果。

网关支持显式 4 到 30 秒的定长请求，要求提供分辨率和是否生成声音。不同上游模型允许的时长和分辨率可能更少。当前支持单段提示词和 HTTPS 参考素材，不支持自动时长、提示词尾部的旧式参数、资产库标识、草稿、异步回调、附加付费工具和需要自动时长的视频编辑。启用项目文本保护后无法提交远程媒体。只提交有权处理的内容，音视频链接的访问授权由应用方负责。

```js
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'

const base = 'http://127.0.0.1:4198/v1'
const headers = { Authorization: 'Bearer ' + process.env.NICEAPI_KEY }
const request = {
  model:'my-video',
  content:[{type:'text',text:'镜头慢慢靠近晨雾里的湖面'}],
  resolution:'720p', duration:5, generate_audio:false
}
async function send(path, body, extra = {}) {
  const response = await fetch(base + path, {
    method:body ? 'POST' : 'GET',
    headers:{...headers, 'Content-Type':'application/json', ...extra},
    body:body ? JSON.stringify(body) : undefined
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error.message)
  return data
}
const estimate = await send('/estimate', {endpoint:'video', request})
if (!estimate.route_available || !estimate.budget_ok) throw new Error('预算或线路不可用')
// 在业务系统中持久保存幂等键。网络错误后不要为同一订单生成新键。
const order = randomUUID()
const task = await send('/video/tasks', request, {
  'Idempotency-Key':order,
  'X-NiceAPI-Price-Version':String(estimate.price_version),
  'X-NiceAPI-Max-USD':estimate.reserve
})
for (let i = 0; i < 120; i++) {
  const state = await send('/video/tasks/' + task.id)
  if (!['queued','running'].includes(state.status)) {
    console.log(state.id, state.status, state.billing)
    // 通过 state.content?.video_url 取得临时链接，不写进日志
    break
  }
  await wait(Math.max(2000, state.poll_after_ms || 3000))
}
```

## 可灵 2.6 Pro 文生视频

选择「可灵 2.6 · fal.ai」渠道，使用 fal.ai 的密钥和队列地址。上游名固定为 `kling-2.6-pro`。按 [fal.ai 的文生视频接口](https://fal.ai/models/fal-ai/kling-video/v2.6/pro/text-to-video/api) 发送一段文本、5 或 10 秒、宽高比 `16:9`、`9:16` 或 `1:1`。使用 `/v1/video/tasks` 请求和查询。选择 `resolution: "native"`，明确 `generate_audio`，每秒按 `native:silent` 或 `native:audio` 设置价格。网关只访问固定队列地址，不跟随任意回调链接。

## MJ 兼容绘图任务

在插件中心使用 MJ 绘图网关模板，填写已授权的服务地址（以 `/mj` 结尾）与网关密钥。模型类型选「MJ 绘图任务」，上游 ID 固定 `midjourney`。只按成功任务收费或免费。自定义公开模型名时在每次提交的 `model` 字段中指定。上游需提供兼容的 [MJ 网关任务协议](https://github.com/novicezk/midjourney-proxy)。NiceAPI 不登录 Discord，也不会创建供应商账号。

| 操作 | 接口和输入 |
| --- | --- |
| 绘图 | `POST /mj/submit/imagine` 传 `{"prompt":"A mountain lake"}`，得到 `result` 网关任务号 |
| 进度 | `GET /mj/task/{id}/fetch`，成功后查看 `imageUrl`。结果保留 24 小时，实际链接可用期取决于服务商 |
| 放大或变体 | `POST /mj/submit/change` 传 `{"taskId":"job_…","action":"UPSCALE","index":2}`，变体选 `VARIATION`。序号为 1–4 |
| 重绘 | 同一后续操作接口传 `{"taskId":"job_…","action":"REROLL"}` |

请在 `Authorization: Bearer …` 或 `mj-api-secret` 中传入 NiceAPI 访问密钥。后续操作另计一次，必须使用原密钥、原项目、原模型及原渠道，并在未过期的已完成任务上操作。渠道凭据变化、放大后的图片或未知的远端任务不能继续。网关不接受自定义回调地址。

## 状态与账务

- 提交时预留预算。明确限流等可在接单前切换。若服务器异常或断开导致不确定是否已接单，保留待核对项，不再向其他渠道投递。可用幂等冲突的 `original` 请求编号与任务列表的 `request_id` 对应。
- 受理后保留一条未结订单和一个密钥并发名额，轮询使用下单时的上游渠道、凭据版本和加密任务号。修改模型路由和售价均不改变正在执行的任务。每次轮询不另计费，也不作为推理响应速度样本。
- `succeeded` 且规格正常时结算一次。`expired`、`cancelled` 或 `failed` 释放预留。成功但返回的时长、分辨率、声音与约定不一致时保留结果并暂缓扣费。检查 `billing.status` 是否为 `review`。
- 任务号已提交到数据库时，服务重启后继续查询，不重发原文。每个进程最多并行检查 4 个任务。状态查询持续失败会退避，连续 10 次失败、超过 50 小时、上游被禁用或账号变更后进入人工核对。变更上游凭据前请先检查未完成的任务。
- 网关只保留加密的临时结果链接和最少的结果元数据，完成后最多提供 24 小时。上游链接可能更早过期或有下载次数限制。网关不代理下载，不代存音视频文件，不把结果地址写进用量收据或审计。数据库备份中可能保留加密的旧记录，请按业务规则管理备份。
