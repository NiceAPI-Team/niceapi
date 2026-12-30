# 请求规则与渠道运维

这些功能位于管理后台的「插件中心」和「上游渠道」。新装或升级后默认没有线上请求规则，已有渠道继续沿用原有认证方式。配置保存在本站数据库。默认 SQLite 模式无需额外进程。

## 从一个项目开始

1. 在「插件中心 → 请求规则」确认新规则的默认项目，选「稳定问答」「隐私优先」「纯文本助手」之一，或单独添加规则。
2. 列表左侧选择、排序，右侧调整规则、开关、项目、模型与接口。每个维度可多选，维度之间取交集。清空一个维度表示全部，也会匹配日后新建的项目或模型。
3. 进入「预演与发布」，使用虚构的样例。在线上版本与草稿间比较命中情况，查看新补入的参数、未匹配的规则、拦截原因和潜在冲突。
4. 核对新增、调整和移除项，填写变更说明后发布。新配置从下一次请求受理时生效。可在「版本历史」选择旧版本，重新预演后恢复。恢复也会产生新版本，保留最近 10 个历史版本。
5. 「内置能力」仍可按项目配置输入保护、来源限制、上游白名单与异步处理，并前往路由、目录、计价、状态页和审计。

草稿只留在当前页面，离开前请完成发布。预演只向本站提交样例，检查项目模型范围、规则、输入保护和请求结构。不会调用上游、检查真实访问密钥的配额或产生账单。若要核对实际额度和候选渠道，请使用对应密钥请求 `/v1/estimate`。样例正文和凭据不写入规则历史或审计。

### 规则包库

「插件中心 → 请求规则 → 规则包库」提供公开体验站、私密对话、代码协作、创意写作四套起点。选择目标项目，核对每条限制，加入草稿后仍需走预演和发布。再次导入同项目同 ID 的包会预览替换位置，其他项目保持原样。恢复较早版本请使用版本历史。

可下载后在其他站点复用。每个包不超过 16 KiB，含 1 至 16 条内置规则。包不携带项目、模型、用户或脚本权限，安装时在所选项目的全部适用模型上生效。分发前请检查自定义名称是否包含内部信息。`POST /api/extensions/packages/preview` 接受当前版本、规则草稿、目标项目及如下 `package` 对象，仅返回合并预览。

```json
{"format":"niceapi.rules/v1","info":{"id":"studio","name":"体验上限","version":1},"rules":[{"name":"温度上限","kind":"temperatureLimit","value":0.7}]}
```

### 支持的规则

| 类型 | 如何执行 |
| --- | --- |
| `temperature` | 未指定时补入默认温度，范围 0–2。包含 Messages 接口时上限为 1 |
| `topP` | 默认核采样，范围 0.001–1。按协议映射到 `top_p` 或 `generationConfig.topP` |
| `temperatureLimit` | 拒绝超过阈值的温度，包括刚补入的默认值 |
| `messageLimit` | 限制本次请求提交的消息或输入项数，范围 1–4096。文本补全接口不适用 |
| `outputLimit` | 检查有效输出上限，范围 1–1,000,000 tokens。未填写时按模型上限检查，超出即拒绝 |
| `textOnly` | 拒绝常见图片、音视频、文件和无法检查的上游历史引用 |
| `noTools` | 拒绝工具定义、工具配置和常见调用记录 |
| `stateless` | 拒绝存储、上游会话与缓存内容引用 |
| `secrets` | 调用内置密钥检测，拒绝疑似凭据和无法检查的附件。属于启发式检测，仍需在客户端妥善管理机密 |

规则作用于文本生成接口 `chat`、`messages`、`responses`、`generate`、`completion` 及对应的原生计数接口 `countMessages`、`countGenerate`、`countResponses`。计数接口不注入生成参数，也不检查温度和输出上限。媒体生成、向量等独立接口沿用原有权限和项目保护。

网关先验证调用方和模型权限，再应用默认参数和限制，随后继续项目输入保护、协议检查、选路和费用预留。每个字段由第一条匹配的默认规则补入，显式传入的 0 会保留。Messages 已指定温度或核采样之一时，不额外补入另一项。规则不提供脚本、网络回调、密钥读取、任意请求改写或价格覆盖能力。默认参数可能略微增加按请求体估算的预留，不调整单价。

本地批次的整批预估、提交检查和每行实际执行共用相同的受理路径。排队期间修改规则可能影响尚未开始的行。可从估算响应的 `request_rules` 或管理员调用记录的 `requestRules` 查看版本、命中数量和补入字段，不包含具体规则名称或请求正文。

### 管理 API

沿用控制台管理员会话及写操作的 CSRF 校验。配置最多 32 条规则，规范化 JSON 不超过 32 KiB，预演样例正文不超过 64 KiB。项目和模型各最多选 32 个。

| 请求 | 用途 |
| --- | --- |
| `GET /api/extensions` | 获取 `live` 和 `versions` |
| `POST /api/extensions/preview` | 校验 `version`、`rules` 和可选 `sample`，返回 `sample`、`baseline`、`notices`、`changed` 及 `review` |
| `POST /api/extensions/publish` | 提交相同 `version`、`rules`，附加 `review` 和 `reason` |
| `POST /api/extensions/rollback` | 预演和恢复时都用 `target` 替代 `rules`，恢复时附加 `review` 与 `reason` |

一次预演可使用以下示例。请将版本号、项目和模型名替换成当前站点的值。

```json
{
  "version": 0,
  "rules": [
    { "name": "客服温度", "kind": "temperature", "value": 0.3, "projects": ["default"], "models": ["studio"], "endpoints": ["chat"] },
    { "name": "客服输出", "kind": "outputLimit", "value": 1024, "projects": ["default"], "models": ["studio"] }
  ],
  "sample": {
    "project": "default",
    "model": "studio",
    "endpoint": "chat",
    "body": { "model": "studio", "messages": [{ "role": "user", "content": "如何查看账单？" }], "max_tokens": 96 }
  }
}
```

预演中 `sample.ok=false` 可用来验证预期的拦截场景。`review` 只用于校验配置一致性。版本过期、内容已变化或重复发布时返回 409，请重新读取当前版本再核对。

## 上游渠道

选择「接入模板」可搜索厂商或地区、复制基础地址、打开官方文档。新增后先拉取模型目录，核对模型与采购价再发布。模板只设置地址、协议和认证方式，具体能力和权限以账号为准。

| 模式 | 接入细节 |
| --- | --- |
| [Azure OpenAI v1](https://learn.microsoft.com/en-us/azure/foundry/openai/api-version-lifecycle) | 使用资源名或以 `/openai/v1` 结尾的官方地址。`azure` 用 `api-key`，`azure-entra` 用 Bearer 访问令牌。上游模型填 Deployment 名称。[模型目录](https://learn.microsoft.com/en-us/rest/api/microsoft-foundry/azureopenai/models/)只作参考，部署名不参与目录缺失判定 |
| [本地 Ollama](https://docs.ollama.com/api/openai-compatibility) | `ollama` 通过 `/v1` 转发，用 [`/api/tags`](https://docs.ollama.com/api/tags) 检查本机可见模型。明确选择无需认证，不接受上游凭据 |
| [OpenRouter](https://openrouter.ai/docs/quickstart) | `openrouter` 使用 Bearer 和官方 `https://openrouter.ai/api/v1`，上游填写完整模型标识。拒绝客户端提交 [`models` 备用列表](https://openrouter.ai/docs/guides/routing/model-fallbacks)，请在平台配置备用线路 |
| [Gemini 原生 OAuth](https://ai.google.dev/gemini-api/docs/oauth) | `gemini-oauth` 用 Bearer 访问令牌和 Google Cloud 配额项目 ID，通过 `x-goog-user-project` 发送。使用官方 `generativelanguage.googleapis.com` 的 `/v1beta` 或 `/v1` |
| Vertex AI | `vertex` 使用访问令牌，`vertex-sa` 仅接受 Google 服务账号 JSON，令牌自动换取并在到期前更新。确认官方项目、区域和 Google 发布商路径。上游只填 Google 模型 ID |
| Amazon Bedrock | `bedrock` 使用区域运行时根地址与 Bedrock API Key，通过 Converse / ConverseStream 对接。填模型或推理配置 ID，暂不接受 ARN 和长期 AWS 密钥对 |
| Dify / Coze | `dify` 填会话应用密钥，支持单条用户消息。`coze` 选择扣子国内或国际站，填已发布的 Bot ID。应用决定内部调用和提示，采购和销售均只支持免费或按次。请核对所需变量与数据保留策略 |
| 绘图与视频 | `mj` 连接你已授权的 MJ 任务网关，`fal-kling` 连接 fal 队列上的可灵 2.6 Pro。详见[媒体任务](tasks.md) |
| 常用兼容地址 | [OpenAI](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)、[Anthropic](https://platform.claude.com/docs/en/build-with-claude/working-with-messages)、[Gemini](https://ai.google.dev/api/generate-content)、[DeepSeek](https://api-docs.deepseek.com/)、[百炼](https://help.aliyun.com/zh/model-studio/base-url)、[智谱](https://docs.bigmodel.cn/cn/guide/develop/openai/introduction)、[Kimi](https://platform.moonshot.cn/docs/guide/start-using-kimi-api)、[硅基流动](https://docs.siliconflow.cn/docs/userguide/quickstart) 和 [Mistral](https://docs.mistral.ai/api/endpoint/chat) 沿用对应的标准协议 |

- 渠道 API 保留 `provider` 为 `openai`、`anthropic` 或 `gemini`。可选的 `limits.profile` 指定上表模式，Gemini OAuth 另填 `limits.quotaProject`。访问令牌填入凭据栏，去掉 `Bearer ` 前缀。只有 `vertex-sa` 接受服务账号 JSON 并自动换取令牌，其他模式需在凭据到期前更新。
- 云服务专用模式仅接受所选服务的官方 HTTPS 地址。修改地址、认证模式或配额项目后需重新提供凭据。Ollama 例外，必须由运维侧用 `NICEAPI_ALLOW_ORIGINS` 明确批准来源。例如网关与 Ollama 同机时，批准 `http://127.0.0.1:11434`，在渠道中填写 `http://127.0.0.1:11434/v1`。容器中的回环地址指向容器本身。不要将本地模型服务直接暴露到公网。
- 「健康度」显示路由状态、当前并发和最近一分钟负载。近 15 分钟的样本统计按模型展示。目录响应时间与推理首字耗时分开记录。主动实测会调用模型，需另设采购价和当日预算。
- 目录支持新增、移除、未接入和线路缺失筛选，记录最近 30 次检查。失败保留上次成功快照。确认变动仅更新比较基准，模型和价格保持原样。

### 批量维护

在列表勾选渠道，设置分组、调整限额、启用、暂停或检查目录。预览会列出每条修改，停服检查同时考虑启用模型、非零权重线路和项目渠道白名单。风险预览反映配置状态，不代表其他线路在运行时一定可用。分组只用于筛选和管理。

| 请求 | 用途 |
| --- | --- |
| `GET /api/extensions/channels` | 查看分组与轻量目录摘要 |
| `POST /api/extensions/channels/preview` | 提交 `action` 和 `items`，每项包含渠道 `id` 和 `version`，一次最多 100 条。操作有 `pause`、`resume`、`label`、`limits` |
| `POST /api/extensions/channels/apply` | 提交原参数与 `review`。`impact.needsConfirmation` 为真时需额外提交 `confirm=true`。在同一数据库事务中重新检查影响，再整体更新并审计 |
| `POST /api/inventory/check` | `channels` 指定最多 12 个 ID。可附 `versions` 映射和 `compact=true`。最多同时检查 3 条，结果保持输入顺序 |

`label` 为空时移除分组。`limits` 仅接受 `parallel`、`timeout`、`rpm`、`tpm`，省略的项目保持原值。不会覆盖凭据、接入方式和配额项目。

在「配置渠道」中单独关闭启用开关时，也会自动检查同样的影响。保存时，管理端将单条 `pause` 预览的 `review` 填入 `pauseReview`，有中断风险需勾选确认并传 `confirmImpact=true`。渠道或影响范围变化会导致保存失败，需重新检查。旧版直接调用渠道接口且未提供 `pauseReview` 时仍保留原行为。

## 验证

```sh
cargo build --locked
cargo test --locked official_cloud_requests_are_built_without_network_io
node --test scripts/rust/extensions.test.mjs scripts/rust/extensions-providers.test.mjs
```

使用临时数据库和回环模拟上游。云服务只验证请求构造、配置校验与权限边界，不连接真实账户。设计调研参考了 New API 的[请求插件接口](https://github.com/QuantumNous/new-api-plugins/blob/main/docs/plugin-api/v1.md)和[渠道批量操作](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/model/channel.go)。NiceAPI 采用固定规则与版本预演，不加载第三方执行代码。
