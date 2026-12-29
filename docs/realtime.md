# Realtime 语音和文字会话

使用实时语音模型时，前往「接入应用」，选该模型并复制 WebSocket 地址。页面可生成 Node.js 文字或语音回复示例。密钥通过环境变量 `NICEAPI_KEY` 在自己的服务端提供。示例只在你运行后连接上游，语音示例把 24 kHz 单声道 PCM16 汇总为 WAV 文件。

## 管理员准备

1. 在「上游渠道」配置已支持 [OpenAI Realtime WebSocket](https://developers.openai.com/api/docs/guides/realtime-websocket/) 的原生 OpenAI 兼容渠道。填写 HTTPS 根地址（例如 `https://api.openai.com/v1`）和上游密钥。请确认供应商实际支持会话所需的文字、音频和输出格式。
2. 在模型管理中选择「实时语音 · WebSocket」（`realtime`），填写用户可见的别名和每条线路对应的上游模型。示例用 `voice-demo`。普通对话模型不会经由此接口转发。请选择标准原生渠道，避免特殊认证模板。线路需要允许流式和音频，并且不能设置单轮上下文或输出额度。
3. 设为免费或按会话计价，可选分时定价。上游实际可能按音频或文本用量计费。**本站固定会话费无法直接覆盖厂商的实际成本**，请先单独核价、限流并控制并发。计量、按 Token、工具、服务档位、批处理价及按规格收费不可用于实时会话。
4. 把别名授权给指定项目和访问密钥。每条连接按一次请求占用项目、密钥与渠道并发。请求次数、预算、来源、时段、指定渠道等限制仍生效。项目必须允许有状态会话。实时音频无法逐字脱敏，启用文本保护的项目会被拒绝。无法在整条会话开始前确定 Token 数，因此拒绝设置了 TPM 的项目、密钥或渠道。请按需使用单独的限额项目并保留其他项目的保护。
5. 反向代理需允许 HTTP/1.1 Upgrade，超时需覆盖会话。只有建连阶段会选择备用线路。会话开始后不会自动重放用户的音频、指令或文字。断线重连会新建会话。

## 连接与试算

用 `POST /v1/estimate` 并设置 `Authorization: Bearer <本站密钥>`，正文如下。试算本身不请求厂商。

```json
{"endpoint":"realtime","model":"voice-demo","request":{}}
```

连接 `wss://你的域名/v1/realtime?model=voice-demo`。查询串只允许一个经过 URL 编码的 `model`。访问密钥只放入 `Authorization: Bearer` 请求头。禁止在 URL、子协议、网页或仓库中存放访问密钥。需要限制价格时，沿用[预检和费用保护头](api.md#最小示例)。可用一次性的 `Idempotency-Key` 保护一次会话购买，同一编号不能用作重新连接。

成功 Upgrade 后，网关才会再次检查权限并预留资金。**网关将上游的 `session.created` 写入客户端连接后，整个会话计费一次**。同一连接内可以多轮交谈。握手失败或上游未能建立会话将释放预扣。会话建立后，主动退出、网络中断或后续事件出错均可能产生该笔费用。已收到的合法 `response.done` 用量按轮累计，用户可在用量明细核对会话。若部分轮次未上报用量，明细只统计有依据的部分。未使用 Token 统计来改变固定会话费。

## 事件顺序

等待 `session.created` 后按顺序发送下面两个 JSON 文本帧，分别表示用户消息和生成请求。

```jsonl
{"type":"conversation.item.create","item":{"type":"message","role":"user","content":[{"type":"input_text","text":"用一句话介绍你自己。"}]}}
{"type":"response.create","response":{"output_modalities":["text"]}}
```

- 文字片段从 `response.output_text.delta` 读取。语音改用 `output_modalities: ["audio"]`，从 `response.output_audio.delta` 取 Base64。每轮在 `response.done` 核对状态。遇到 `error` 请先检查调用记录。
- `session.update` 可修改指令、音频格式、语音、回合检测与输出方式。语音输入使用 `input_audio_buffer.append` 分段发送，手动模式下用 `input_audio_buffer.commit` 提交并请求生成。支持清空输入、取消生成和截断已播放的内容。详细事件见[上游事件说明](https://developers.openai.com/api/docs/guides/realtime-conversations/)及[本站接口契约](../gateway/openapi.json)。
- 每个会话最长 120 秒、最多 8 次回复，30 秒没有业务消息会关闭。单帧上限为 512 KiB 与站点请求限制中的较小值，每方向累计上限 8 MiB 或 10,000 帧。连接期间反复检查授权、渠道与模型版本。更改模型、撤销密钥或修改渠道可能中断连接。
- 不支持自动切换上游模型、工具调用、外部提示模板、独立实时转写、跨会话资源、WebRTC、SIP、`/v1/live/sessions` 或浏览器公开密钥。音频与文本由用户选择的上游处理。网关记录请求、状态、计量和定价，不在账本保存逐帧内容。

[本机回环验收](../scripts/rust/realtime.test.mjs)覆盖真实 WebSocket 握手、事件转发、多轮只收一笔、建连失败释放预扣、密钥撤销与错误脱敏。测试不向真实厂商发送数据。
