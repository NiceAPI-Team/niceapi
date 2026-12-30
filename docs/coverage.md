# 能力对照与使用边界

NiceAPI v0.4.0-alpha.1 覆盖个人接入、团队运营和可选的多节点部署。对照 [New API 的管理入口](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/router/api-router.go)、[中转入口](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/router/relay-router.go)、[请求调度](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/controller/relay.go)和[令牌模型](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/model/token.go)，按用户需要完成的任务检查功能。问题单记录了具体使用诉求，状态和复现情况会随版本改变。早期样本和方法见[调研记录](research.md)。

## 选用前先看

| 实际任务 | 本版如何操作 | 需要确认的范围 |
| --- | --- | --- |
| 用户从零接入 | [首页与公告](site.md)选择公开模型，在模型详情复制模型名、Base URL、完整接口和示例，在工作台预检 | 预检不调用上游，无法保证上游接受实际请求。客户端工具、视觉和上下文上限应按模型能力填写 |
| 为项目选模型 | [模型广场](workspace.md)对比最多 4 款，切换项目模型榜，调输出长度看等待首字和后续生成的估算 | 最近 24 小时、7 天或 30 天，最多 10,000 条项目样本。模型不可用或缺少该指标时不参与对应排名。少于 3 条会标注 |
| 试用和调试 | 双栏对话、可选本机历史、提示词、Markdown、接口调试与[批处理](batches.md) | 两栏分别计量。浏览器本机历史应避免在共用设备打开。另有[文本检索](library.md)，使用本地稀疏向量 |
| 适配不同接口 | [Chat、Responses、Messages、Gemini](api.md)，支持 SSE、Responses WebSocket、指定渠道的 Messages 转 Chat | 同连接可续接。缓存指令、内置工具等不完整转换项需要原生渠道。[实时会话](realtime.md)需要单独发布实时模型 |
| 多上游调度 | [渠道模板、发现与批量维护](extensions.md)，[上游余额与风险](vendor-balances.md)，可按[近期输出长度](operations.md#智能选路)、延迟、速度、成本或综合表现选路，支持[同一会话优先沿用健康线路](operations.md#同一会话优先沿用线路)、探测、回退和告警 | 先有资格过滤，再比较候选。只有一条可用线路时没有切换空间。人工停用的线路不会靠探测自动恢复 |
| 解释失败与重试 | 在运营总览点选项目、模型和线路，查看耗时、错误和收据。关联[站外观测](status-external.md)或导出[脱敏运行诊断](diagnostics.md) | 站内采样图是有界统计。报警与公开状态只反映实例收到的信号，整站不可达需站外监控 |
| 不同厂商与团队单独结算 | [计价规则](pricing.md)支持[多条件改价和累进加收](conditional-pricing.md)、缓存、长上下文、分时、分档、工具、附加费、最低消费、批次和项目协议。可[换算币种、单位和毛利率](price-convert.md)，导入[公开报价](price-sync.md)，用[采购价或表格](price-bulk.md)生成草稿 | 先核对价格单位、计量来源和适用时段。服务档以实际回报为准。固定费、工具费与最低消费不随项目协议打折 |
| 图片、音视频与异步任务 | [媒体规格](tasks.md)支持返回张数、音频时长、合成字符、可灵和 MJ 网关，收据中核对使用量 | 图片数量上限默认 1，可配至 10。转写按实计时需要上游报告时长。具体接口以 [OpenAPI](../gateway/openapi.json) 为准 |
| 发放和收回凭据 | [项目和访问密钥](workspace.md)支持访问时段、IP、请求周期、分钟 Token 预算、批量操作与轮换。可[自助查询密钥额度](key-usage.md)。脚本用[只读管理凭据](identity-automation.md) | 模型访问密钥、后台报表凭据与上游凭据分离。自动化凭据不能调账或管理用户 |
| 个人与团队身份 | [邀请、申请审核与模板](identity.md)、GitHub、GitLab、Discord、Google、微信、Telegram、Linux DO、OIDC、限时委派、双重验证、设备、找回和[个人提醒](site-reminders.md) | 外部登录与公开注册需配置。当前仅支持文档列出的认证方式 |
| 充值与运营 | [钱包、双人复核和对账](finance.md)、[订阅](subscriptions.md)、兑换码、签到、邀请、Stripe、Creem 与易支付 V2 | 商户准入、真实支付、税费及外部退款需要运营者核实。站内测试无真实资金流转 |
| 接入规则与迁入 | [内置请求规则](extensions.md)支持试跑、查看影响与回滚。先用[脱敏表格](diagnostics.md)或[离线迁入](migration.md)生成停用草稿 | 不执行外部上传的任意代码。[普通成员和余额](migration.md#成员和余额)分开迁入。密码、密钥和历史请求不复制 |
| 备份与回退 | 默认单实例 SQLite，可选 [PostgreSQL / MySQL 多节点](cluster.md)。使用[快照验证、离线复制与恢复](backup.md) | SQLite 目录不能被多个实例共用。灾备恢复后核对快照之后的撤销、支付和消费记录 |

## 迁入与接入流程

- [成员和余额](migration.md#成员和余额)使用离线清单，按来源和旧用户 ID 防重。
- [多条件计费](conditional-pricing.md)可组合单价替换、按次和超出部分累进加收。符合限制的旧报价可转换为静态分支。
- [按分组迁入公开价格](price-sync-newapi.md)支持离线比价与草稿，旧站表达式不执行。
- [通行密钥](passkeys.md)支持添加、登录和撤销，需固定 HTTPS 域名。测试覆盖虚拟认证器、账号变更和失效挑战。
- [原生上下文压缩](compaction.md)需要上游支持。旧应用还可用 `POST /v1/engines/{alias}/embeddings`。
- [独立搜索与网页提取](search-tools.md)可按次收费。`/v1/alpha/search` 涉及专用客户端协议，返回 501，不会转发至其他服务。

## 从反馈到测试

| 公开反馈 | 验证方式 |
| --- | --- |
| [#8828](https://github.com/QuantumNous/new-api/issues/8828) 当日消费、[#8742](https://github.com/QuantumNous/new-api/issues/8742) 客户端接入 | 以普通成员登录，按站点时区看今日费用。切换完整地址与根地址，检查剪贴板并预检。[桌面用例](../scripts/rust/desktop.mjs) |
| [#8773](https://github.com/QuantumNous/new-api/issues/8773) 生成速度、[#8658](https://github.com/QuantumNous/new-api/issues/8658) 首字口径 | [计量逻辑](../gateway/quality.rs)区分等待首个有效输出与后续生成。对 1 个和多个 token 分别检查预计耗时、缺值与排序。[模型榜测试](../scripts/rust/model-rank.test.mjs) |
| [#8758](https://github.com/QuantumNous/new-api/issues/8758) 空图计费、[#8730](https://github.com/QuantumNous/new-api/issues/8730) 按时长收费 | [返回校验](../gateway/quality.rs)、[媒体单元](../gateway/media.rs)及[转发回归](../scripts/rust/relay.test.mjs)检查空结果和实际用量。未包含厂商原生实时 ASR |
| [#8671](https://github.com/QuantumNous/new-api/issues/8671) 档位展示、[#8666](https://github.com/QuantumNous/new-api/issues/8666) 实际档位、[#8678](https://github.com/QuantumNous/new-api/issues/8678) 工具费 | [费率运算](../gateway/tariff.rs)与[售价对比](../scripts/rust/market.test.mjs)核对预留、实扣与独立费用。[批次](../scripts/rust/batch.test.mjs)检查受理后改协议 |
| [#8762](https://github.com/QuantumNous/new-api/issues/8762) 密钥周期、[#8769](https://github.com/QuantumNous/new-api/issues/8769) 上游请求标识 | [周期和时段限制](../gateway/capacity.rs)与[调用记录](../scripts/rust/relay.test.mjs)覆盖限额和尝试记录。请求标识依赖上游返回 |
| [#8845](https://github.com/QuantumNous/new-api/issues/8845) 重试调账 | [资金操作测试](../scripts/rust/finance.test.mjs)覆盖并发重试、二人复核与恢复后重复提交。[恢复测试](../scripts/rust/backup.test.mjs)验证签名支付事件不能重复入账 |
| [#8715](https://github.com/QuantumNous/new-api/issues/8715) 消息转换、[#8834](https://github.com/QuantumNous/new-api/issues/8834) 工具参数 | [消息转换](../gateway/messages.rs)和[协议测试](../scripts/rust/relay.test.mjs)检查文本、工具参数、流式事件及无法转换时的处理 |
| [#8858](https://github.com/QuantumNous/new-api/issues/8858) 语音会话 | [Realtime 会话回归](../scripts/rust/realtime.test.mjs)验证独立 `/v1/realtime` 连接、限额、多轮计费和中断。`/v1/live/sessions` 以及实时同传仍未实现 |

## 还需独立验证或开发的项目

迁移依赖特定供应商时，请逐项比对目标路径、鉴权、计量与回调。MJ 网关覆盖绘图、放大、变体、重绘和进度查询。文档检索限短期 UTF-8 文本，不包含 PDF 解析、稠密语义检索和模型自主检索。Vertex AI 服务账号可续期，其他长期访问凭据按渠道文档更新。企业身份源需满足文档列明的 OIDC 约束。规则包不运行第三方脚本。支付、上游真实速度、身份提供方联调和生产容量需按各自环境核验。

运行 `npm run check:rust` 检查生成契约、控制台、Rust 和 HTTP 工作流。浏览器验收可在已有 Playwright 和 Chromium 的环境用 `node --test --test-concurrency=1 scripts/rust/desktop.mjs scripts/rust/console.mjs scripts/rust/desktop-04.mjs` 执行，设置 `NICEAPI_BIN` 指向已构建的网关。用例只创建本机隔离实例。
