# 异步批处理

适合离线分类、摘要、向量生成和评测。应用把输入文件留在网关，网关按普通模型配置逐项调用上游。关掉客户端不影响队列。按 NiceAPI 发布的原单价逐条结算，不套用厂商批处理折扣，也不保证 24 小时内全部成功。

## 直接试用

1. 正式环境先在「插件中心 → 异步批处理」开启异步批处理。默认关闭，不能与「仅允许无状态调用」同时开启。演示站的默认项目已经开启。
2. 从「模型体验」或管理员的「模型测试」进入[批处理](../brand/rust/batch.png)，填入自己的访问密钥。密钥仅保留在当前页面内存中，重新进入时需要再次输入。演示可使用临时密钥。每行输入一条提示词，或者上传自己的 JSONL 文件。每个文件用同一模型和接口。
3. 点击「上传并预估」。文件会加密保存在网关，不会调用上游。核对任务数、当前可用线路、预算、价表版本和预留估算。无需继续时可以删除输入文件。
4. 确认提交后可离开。用同一逻辑密钥重新打开「近期任务」，查看进度、下载结果和错误文件。先按 `custom_id` 关联原始业务记录，再用 `response.request_id` 查询[收据](api.md#断线后查收据)。
5. 点击「取消剩余请求」后，已发出的调用继续完成和结算。批次结束后，若输入文件仍在，可导出从未受理的行，核对后另行上传。

## 使用 OpenAI SDK

实现参考 [OpenAI 批处理流程](https://developers.openai.com/api/docs/guides/batch)、[上传文件](https://developers.openai.com/api/reference/resources/files/methods/create)和[创建批次](https://developers.openai.com/api/reference/resources/batches/methods/create)的常用子集。网关只接收批处理专用的输入文件。不能把网关签发的文件编号传给上游的检索、对话、微调或图像接口。

输入文件 `input.jsonl` 使用 UTF-8，一行一个对象。替换示例模型名。`custom_id` 在同一文件内唯一，长度不超过 128 字符。只接受 POST 和非流式请求。不要在文件中放密钥、请求头、上游存储、后台模式或历史续接标识。

```jsonl
{"custom_id":"a1","method":"POST","url":"/v1/chat/completions","body":{"model":"nova-chat","messages":[{"role":"user","content":"概括一次日食的成因"}],"max_tokens":128}}
{"custom_id":"a2","method":"POST","url":"/v1/chat/completions","body":{"model":"nova-chat","messages":[{"role":"user","content":"概括一次月食的成因"}],"max_tokens":128}}
```

```js
import {createReadStream} from "node:fs";
import {writeFile} from "node:fs/promises";
import {setTimeout as pause} from "node:timers/promises";
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.NICEAPI_KEY,
  baseURL: "http://127.0.0.1:4198/v1",
  maxRetries: 0
});
const input = await client.files.create({file: createReadStream("input.jsonl"), purpose: "batch"});
const spec = {input_file_id: input.id, endpoint: "/v1/chat/completions", completion_window: "24h"};
let job = await client.batches.create(spec, {headers: {"Idempotency-Key": "analyze-" + input.id}});
console.log(job.id);
while (["in_progress", "cancelling"].includes(job.status)) {
  await pause(5000);
  job = await client.batches.retrieve(job.id);
}
for (const [label, id] of [["results", job.output_file_id], ["errors", job.error_file_id]]) {
  if (id) {
    const contents = await client.files.content(id);
    await writeFile(job.id + "-" + label + ".jsonl", await contents.text(), {flag: "wx", mode: 0o600});
  }
}
console.log(job.status, job.request_counts);
```

支持 `/v1/chat/completions`、`/v1/responses`、`/v1/embeddings`、`/v1/completions`、`/v1/moderations`。另外支持网关自己的 `/v1/messages` 和 `/v1/rerank`。不支持批量图像、音频或视频。单个输入文件最多 100 行、2 MiB，每行最多 256 KiB。项目脱敏规则会在入库前以及执行时检查请求体，输入下载内容是经过规范化和项目脱敏的版本。

## 接口和故障处理

| 方法和资源 | 用途 |
| --- | --- |
| `POST /v1/files` | 上传 multipart，字段为 `purpose=batch` 和 `file`。可传 `expires_after[anchor]=created_at` 和 `expires_after[seconds]`。 |
| `GET /v1/files`、`GET /v1/files/{id}` | 查询输入及已发布的结果文件。列表可传 `purpose=batch` 或 `batch_output`。 |
| `GET /v1/files/{id}/content`、`DELETE /v1/files/{id}` | 下载 JSONL，或删除已不用的文件。任务未结束时不能删除输入。 |
| `POST /v1/batches/preview` | 传 `input_file_id`、`endpoint`。返回 `route_ready`、`price_version`、`reserve_usd`、`available_usd` 和 `budget_ok`。预览不冻结预算。 |
| `POST /v1/batches` | 在预览参数上增加 `completion_window="24h"`。可附加 `price_version`、`max_total_usd`、`metadata` 与 `output_expires_after`。 |
| `GET /v1/batches`、`GET /v1/batches/{id}` | 看状态、条数和文件编号。文件和批次列表均支持 `limit` 1 至 100、`after` 和 `order`。 |
| `POST /v1/batches/{id}/cancel` | 停止后续受理。没有在途项时立即取消。 |
| `GET /v1/batches/{id}/remaining` | 下载从未生成受理记录的原始行。已受理但失败的行和未知结果的行不会进入该文件。 |

创建批次时使用一次性幂等标识，提交参数与标识均相同时取回原批次。改变参数或用不同标识重复消费同一个文件将被拒绝。网络超时后应先查询，避免重新上传同样的业务数据。幂等查询保留至批次清理，文件和批次均没有跨备份回滚的全局去重保证。

每批内部串行，整台网关同时处理最多两条。每个密钥最多 4 个在运行的批次，整个实例最多 32 个。密钥与项目的并发、频率、预算和现有的路由规则仍然生效。频率或线路暂时不足时进入等待，`niceapi.waiting_for` 显示原因。切换模型配置、更新价格或轮换密钥会阻止后续派发。旧密钥即使处于过渡期也不能使用批处理。新密钥可查看原逻辑密钥的文件与进度。

批次按照受理时的上限逐笔预留，累计预留受建批时的整批估算限制。实际结算、人工复核和退回沿用同一份账本。`completed` 表示处理完毕，可能存在失败行。以 `request_counts` 和错误文件为准。结果行的 `niceapi.billing` 给出当时的结算状态。最终金额以收据为准。若执行期间网关重启，已派发的未决请求进入待核对，其余排队请求正常继续。**从旧备份恢复时会停止快照内未结束的批次**，不提供这些批次的未受理行下载。必须与原系统核对之后再重提。

## 保留与容量

输入自上传时、结果自发布时分别默认保留 24 小时，可缩短到 1 至 24 小时。批次截止时间取输入到期和提交后 24 小时较早者。停止新的派发后，会等待已经发出的调用。批次元数据保留至结束后 24 小时。文件内容、文件名、自定义元数据和执行授权材料使用本地密钥加密。控制台请求记录不会显示正文。删除文件不会抹掉账务记录，也不能回收已进入备份、上游或外部系统的数据。数据库维护时须同时保护主密钥、备份和 WAL。

每批结果累计达到 16 MiB 后停止派发，保留最后一条完整结果。服务器在文件总量达到 256 MiB 时停止接收和派发，已在途的响应可能使总量暂时超出。单密钥达到 60 个文件或 64 MiB 时限制新建。磁盘还需容纳加密、索引、日志、备份等开销。关闭项目批处理会取消排队项，现有文件仍按原保留期限失效。可以用当前密钥主动删除。到期后不再提供文件下载，后台通常在一分钟内清理，仍在处理的输入等任务结束后清理。
