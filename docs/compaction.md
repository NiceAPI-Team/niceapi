# 让长对话继续工作

`POST /v1/responses/compact` 把一段仍能放入上下文的会话交给支持该接口的原生 Responses 上游。应用保存返回的 `output`，作为下次请求的开头。压缩条目对客户端不透明，应保留完整内容、字段与顺序。此前已超出模型上下文的请求，或客户端在发送前就遇到的工具定义超限，仍需先缩短输入。

## 在控制台启用

1. 在「模型管理」编辑对话或 Responses 模型，展开「计数、上下文压缩与多轮续接」。
2. 核对原生线路是否都支持独立压缩并使用相同的计价方式，再打开「原生上下文压缩」。默认关闭。仅支持原生 Responses 的 OpenAI 兼容线路，不会走 Chat 转换。如果上游按不同单价结算，单独发布一个压缩用模型名。
3. 在接口调试中选择「Responses 上下文压缩」。公开 `GET /v1/models` 的 `endpoints` 出现 `compactResponses` 后，也可在应用里调用。预检使用 `POST /v1/estimate`，传 `{"endpoint":"compactResponses","request":{...}}`。预检不会发送对话。

## 无状态续聊

在可信服务端的 Node.js 环境设置 `NICEAPI_URL` 为站点源地址，`NICEAPI_KEY` 为访问密钥。将示例模型名替换为自己启用过压缩的公开别名。运行后会真实调用两次上游，可能产生费用。

```js
const base = new URL(process.env.NICEAPI_URL)
const model = 'studio'
async function send(path, body) {
  const r = await fetch(new URL('/v1/' + path, base), {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + process.env.NICEAPI_KEY,
    },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error(path + ' HTTP ' + r.status)
  return r.json()
}
const input = [
  { role: 'user', content: '设计一款离线的笔记应用。' },
  { role: 'assistant', content: '先保存到本机，再按需导出。' },
  { role: 'user', content: '还要支持撤销。' },
]
const compacted = await send('responses/compact', { model, input })
const reply = await send('responses', {
  model,
  input: [...compacted.output, { role: 'user', content: '列出下一步要测试的操作。' }],
  store: false,
  max_output_tokens: 128,
})
console.log(reply.status)
```

压缩不会创建新的续接绑定。响应顶层 `cmp_nice_…` 仅用于区分本次操作。若传 `previous_response_id`，只能用当前密钥在同一个模型上创建的有效 `resp_nice_…` 标识。网关会校验项目、密钥、上游和授权版本，原绑定失效时要求重新提供上下文。需要跨轮复用上游特有的压缩条目时，请绑定兼容的上游账号和模型。

## 费用与限制

- 只支持同步调用。不要要求存储、后台处理或流式推送。不要传入上游托管文件、外部连接凭据与远程资源标识。
- 压缩和下一次问答分别产生收据。压缩按当前模型的价表、项目协议、预算和通道成本核算。上游接口没有可强制执行的输出上限，网关按配置的最大输出预留，无法将 `max_output_tokens` 传给它。运营者应核对上游输出范围。按量计价但缺少用量时进入待核对，超预留部分记录为未覆盖金额。
- 仅返回普通文本、没有有效压缩条目或上游报错的请求不会被当作成功压缩。不要把密钥、原始对话或返回条目写入日志。
- 接口测试使用本地合成上游，厂商账户是否可用、实际账单和压缩效果需自行核对。[接口参考](https://developers.openai.com/api/reference/resources/responses/methods/compact/)与[上下文压缩指南](https://developers.openai.com/api/docs/guides/compaction/)。
