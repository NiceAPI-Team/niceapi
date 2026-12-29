# NiceAPI 设计依据与验收场景

这份记录用于解释取舍。它不把功能建议、历史问题和当前缺陷混为一谈，也不以功能数量判定某个网关更好。

## v0.3 的复查

追加核对了 [06d1b71 的管理路由](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/router/api-router.go)与[中转路由](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/router/relay-router.go)。将实际使用问题、对应实现、测试位置与仍需独立对接的协议集中在[功能对照](coverage.md)。

## 样本与方法

2026 年 12 月 27 日读取 [New API 源码快照](https://github.com/QuantumNous/new-api/tree/47c24526664ac48bb851670f39020f603bc1064b)，用 GitHub 搜索语句 `repo:QuantumNous/new-api is:issue in:title 关键词` 分两轮收集需求。每个关键词按更新时间倒序取前 50 条，排除 PR。61 组检索共命中 1,570 次，按编号去重为 1,180 条，当时 299 条开放。以下是挑选后对照阅读的重点案例。标题搜索容易遗漏问题，无法据此推断故障率。关闭可能意味着已修复、重复、已有替代方案或不计划支持。

<details><summary>检索词和覆盖范围</summary>

首轮围绕交易与控制台，检索计费、价格、倍率、扣费、额度、重试、渠道、日志、界面、操作、流式、缓存、pricing、billing、UX、模型映射、并发、负载均衡、权限、备份。

第二轮扩展到运维、开发者、运营和迁移，检索延迟、速度、限速、故障、健康检查、监控、告警、测试、自动禁用、过期、兑换码、订阅、套餐、权重、多key、密钥、模型列表、注册、分组、导入、迁移、统计、数据库、dashboard、响应时间、Responses、协议、视频、绘图、任务、兼容、重置、邀请、二次验证、审计、webhook、隐私、安全、TPS、首字、latency。

</details>

## 从反馈到产品行为

| 主题 | 反馈样本 | 验收动作 |
| --- | --- | --- |
| 价格难以预测 | [#8705](https://github.com/QuantumNous/new-api/issues/8705) · [#5979](https://github.com/QuantumNous/new-api/issues/5979) · [#5141](https://github.com/QuantumNous/new-api/issues/5141) | 一个模型一张生效价表。不能自动给无价模型推断价格。明确选择免费。预览当前行和整批改动，恢复旧版本只影响目标模型的未来请求。 |
| 采购和用户计价混淆 | [#7862](https://github.com/QuantumNous/new-api/issues/7862) · [#4602](https://github.com/QuantumNous/new-api/issues/4602) | 将渠道采购单价与用户单价分开。允许不同渠道采购价格，用户价格随模型版本固定。分组差异化售价暂以不同公开模型名隔离。 |
| 缓存重复或遗漏 | [#6353](https://github.com/QuantumNous/new-api/issues/6353) · [#3309](https://github.com/QuantumNous/new-api/issues/3309) · [#8597](https://github.com/QuantumNous/new-api/issues/8597) | OpenAI 的输入内含命中量，Anthropic 的输入与缓存分列。流式累计量不得重复相加。缺失最终用量要可核对。 |
| 预算竞争与权限 | [#2748](https://github.com/QuantumNous/new-api/issues/2748) · [#6460](https://github.com/QuantumNous/new-api/issues/6460) · [#7312](https://github.com/QuantumNous/new-api/issues/7312) · [#6957](https://github.com/QuantumNous/new-api/issues/6957) | 同时提交两个可能耗尽额度的请求。检查只允许其一占用预算。再核对项目隔离、角色和单个模型子预算。 |
| 错误的切换和取消统计 | [#6571](https://github.com/QuantumNous/new-api/issues/6571) · [#7134](https://github.com/QuantumNous/new-api/issues/7134) · [#4236](https://github.com/QuantumNous/new-api/issues/4236) · [#4290](https://github.com/QuantumNous/new-api/issues/4290) | 同一渠道在同一请求内最多尝试一次。已经输出后禁止拼接第二个回答。取消应与上游失败分开统计。 |
| 负载和亲和 | [#7863](https://github.com/QuantumNous/new-api/issues/7863) · [#1469](https://github.com/QuantumNous/new-api/issues/1469) | 按优先级过滤，再按策略选择。忙碌和冷却可解释。在确定性会话、加权、延迟和成本之间按模型选择。 |
| 看板和审计 | [#5432](https://github.com/QuantumNous/new-api/issues/5432) · [#8828](https://github.com/QuantumNous/new-api/issues/8828) · [#5840](https://github.com/QuantumNous/new-api/issues/5840) · [#6700](https://github.com/QuantumNous/new-api/issues/6700) | 自然日与滚动 24 小时分开。可按模型、项目、密钥、渠道筛选。记录操作人、受影响对象和金额，不记录提示词。 |
| 管理体验 | [#8305](https://github.com/QuantumNous/new-api/issues/8305) · [#6650](https://github.com/QuantumNous/new-api/issues/6650) · [#5969](https://github.com/QuantumNous/new-api/issues/5969) · [#6884](https://github.com/QuantumNous/new-api/issues/6884) | 不跨渠道混用模型候选。批量修改可预检。长名称可以查看。保留本地可校验的备份路径。 |

### 扩展用例

- [续期与权限回退 #5561](https://github.com/QuantumNous/new-api/issues/5561)、[短周期额度 #5057](https://github.com/QuantumNous/new-api/issues/5057)和[按月订阅 #2598](https://github.com/QuantumNous/new-api/issues/2598)促成独立的套餐排期。订阅不改项目授权。可在到期后暂停或恢复原规则，退款只冲抵原单和原周期。详见[套餐示例](subscriptions.md)。

- [动态吞吐量调度 #7863](https://github.com/QuantumNous/new-api/issues/7863)、[首包空帧 #8530](https://github.com/QuantumNous/new-api/issues/8530) 和 [逐帧延后 #7005](https://github.com/QuantumNous/new-api/issues/7005) 对应三个独立测量。记录真实首个内容块、完成整个调用的时间以及首尾内容块之间的生成速度。空角色帧不记为首字。用最近一段时间的慢尾部延迟和低分位生成速率做选择，避免只看单次最快值。
- [Prometheus #2402](https://github.com/QuantumNous/new-api/issues/2402) 和 [重复提醒 #5984](https://github.com/QuantumNous/new-api/issues/5984) 影响监控和通知设计。指标有独立令牌，告警按类别和对象合并，认领和静默均保留历史。外部签名通知需由部署者启用。验收包含失败重试、送达顺序、变更接收方和重复告警合并。
- [防刷和邀请 #6197](https://github.com/QuantumNous/new-api/issues/6197) 和 [自然日消费 #8828](https://github.com/QuantumNous/new-api/issues/8828) 影响团队默认值。成员凭限时一次性邀请入组，无公开注册奖励。预算按配置时区的自然日计算。
- [复测停用密钥 #8515](https://github.com/QuantumNous/new-api/issues/8515) 和 [多密钥异步任务 #7789](https://github.com/QuantumNous/new-api/issues/7789) 提醒我们将凭据的生命周期与完整线路绑定。目前一个渠道对应一份加密凭据，相同端点的不同凭据可拆成独立渠道，分别计算健康度。
- [过期请求覆盖编辑界面 #5174](https://github.com/QuantumNous/new-api/issues/5174) 和 [兑换码多选 #6481](https://github.com/QuantumNous/new-api/issues/6481) 用于复查控制台。重点关注切换编辑对象后迟到的数据、批量操作的对象范围和能否恢复。

## 集中管理价格

[价格配置优化 #4423](https://github.com/QuantumNous/new-api/issues/4423)、[缓存单价同步 #2679](https://github.com/QuantumNous/new-api/issues/2679)、[峰谷时段 #5849](https://github.com/QuantumNous/new-api/issues/5849)和[误触全局重置 #5979](https://github.com/QuantumNous/new-api/issues/5979)推动了[定价台](pricing.md)的设计。验收包括隐藏筛选行仍显示在发布确认中、跨采购档位的单价检查、整批撤回不覆盖后来修改的路由、到期时遇到版本冲突整批停止。当前支持一次性定时发布，尚未提供重复的峰谷日历规则。

## 异步任务与媒体

结合[独立的任务预检需求 #7961](https://github.com/QuantumNous/new-api/issues/7961)、[图片视频按参数定价 #3449](https://github.com/QuantumNous/new-api/issues/3449)、[多凭据轮询 #7789](https://github.com/QuantumNous/new-api/issues/7789)和[退款与请求编号 #4609](https://github.com/QuantumNous/new-api/issues/4609)，NiceAPI 将任务查询、价格快照和结果权限绑定到同一订单。实际验收覆盖同账号连续查询、服务重启后只查询不重发、应用用户不能互查、上游账号更换后转核对，以及执行中改价不影响旧订单。实际协议范围见[视频任务说明](tasks.md)。

在[这次审阅的文件路由](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/router/relay-router.go#L170-L173)中，四个 Files 路径指向 `RelayNotImplemented`。[用户提出的文件访问需求 #2299](https://github.com/QuantumNous/new-api/issues/2299)还包括向量检索。NiceAPI 先实现了独立的[批处理文件和队列](batches.md)，支持 SDK 上传、预检、逐条调度、取消和断点核对。该范围不含向量存储或 Responses 内置文件检索。

## 直接核对源码后的决定

同档权重为 80 和 20、没有会话亲和时，新版 New API 的[内存分支](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/model/channel_cache.go#L209-L247)按相对权重选取。[数据库分支](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/model/ability.go#L163-L227)给两项各加 10 并使用小于等于的判断。[随机函数](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/common/utils.go#L251-L254)从 0 开始。枚举 0 到 119 共 120 种取值，第一条占 91 个。NiceAPI 只保留一套路由计算。权重 0 明确表示停用，所有线路都为 0 时不发布启用配置。

[原项目的重试判定](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/service/relay_error.go#L20-L57)和[流式测试](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/relay/channel/claude/relay_claude_test.go#L315-L351)提醒我们要把请求出错、客户端取消、上游已接受但结果未知分开。NiceAPI 将选择策略、实际尝试顺序和结算快照分开记录。

## 如何呈现服务状态

New API 的[官方概览](https://docs.newapi.pro/en/docs/guide/feature-guide/user/overview)和[访客路由](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/router/api-router.go#L28-L37)分别说明公告、Uptime Kuma 和站点状态。对照[流式请求的统计争议 #7637](https://github.com/QuantumNous/new-api/issues/7637)与[历史公告格式问题 #5900](https://github.com/QuantumNous/new-api/issues/5900)，NiceAPI 采用整次请求的最终结果、独立公开名称、纯文本进展和可选维护窗口。公开前展示访客预览。页面只能观察自身能够收到的请求，整站不可达仍需要站外探测。

## 用量分析和退款

[多维筛选 #5432](https://github.com/QuantumNous/new-api/issues/5432)、[退款核对 #3286](https://github.com/QuantumNous/new-api/issues/3286)、[缓存读取 #4963](https://github.com/QuantumNous/new-api/issues/4963) 和[写入量 #5069](https://github.com/QuantumNous/new-api/issues/5069)提出了不同的分析需求。[请求计数讨论 #5253](https://github.com/QuantumNous/new-api/issues/5253)也提示了“执行成功”和“费用已结算”的区别。NiceAPI 分开记录这两种状态，比较费用时用实付，估计响应表现时只看成功样本，单列原请求退款和到账流水。[实现口径](insights.md)给出了跨日对账示例。

## 主动实测与备用渠道

New API 的[任务调度](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/controller/system_task_handlers.go#L50-L92)和[渠道选择](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/controller/channel-test.go#L1109-L1178)已支持自动检测的间隔、并发与不同执行模式。手动停用的渠道会被排除。早期问题单是需求背景，不能直接代表当前版本仍有同样的问题。

[检查成本 #3454](https://github.com/QuantumNous/new-api/issues/3454)、[跳过自动测试 #5205](https://github.com/QuantumNous/new-api/issues/5205)、[并发控制 #5033](https://github.com/QuantumNous/new-api/issues/5033)及[流式渠道测试 #3298](https://github.com/QuantumNous/new-api/issues/3298)促使 NiceAPI 采用[逐模型逐渠道授权](operations.md#主动实测)。用户可以限制预算和次数，忙时让路，只在缺样本时补充选路数据，并能区分普通请求与实测的证据。

## 同时限制多个周期

[把日、周和月上限组合起来的需求 #4978](https://github.com/QuantumNous/new-api/issues/4978)和[并发预留争议 #8368](https://github.com/QuantumNous/new-api/issues/8368)涉及两个问题，哪些费用计入哪些周期，以及两个请求会不会同时花掉最后一笔钱。参照版本的[套餐周期计算](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/model/subscription.go#L359-L403)按一种重置方式求下次边界。[余额补差反馈 #8600](https://github.com/QuantumNous/new-api/issues/8600)也说明要区分额度发放与支付来源。以上链接用于确定需要验证的场景，不能据此断定发布版本仍有相同问题。

NiceAPI 将周期发放额度、消费上限、补差授权分开。管理员能对所有密钥统一设限，成员可以进一步收紧。发放订单时冻结规则。逐笔受理只需一次事务，预检和实际受理共用预算计算。回归测试覆盖夏令时、按旧日历退回、并发竞争、余额补差、模板更新和备份汇总损坏。

## 工具调用与流式协议

[重复工具调用 #6278](https://github.com/QuantumNous/new-api/issues/6278)、[工具历史 #6396](https://github.com/QuantumNous/new-api/issues/6396)、[推理摘要事件 #7193](https://github.com/QuantumNous/new-api/issues/7193) 与[最终输出为空 #4362](https://github.com/QuantumNous/new-api/issues/4362) 提供了具体的回归场景。根据 [Responses 事件文档](https://developers.openai.com/api/reference/resources/responses/streaming-events) 和 [Chat 流式事件](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events)，转换时分别跟踪调用编号、条目编号和片段顺序。对同一工具的增量、完成事件和最终数组合并去重。测试检查 SDK 的最终对象，也覆盖并行函数、上下文回传和输出后的异常中止。

## 向量请求兼容

[原生向量请求 #8681](https://github.com/QuantumNous/new-api/issues/8681) 涉及多模态、批量和用量差异。对照 [Google 向量 API](https://ai.google.dev/api/embeddings) 与 [Express 模式地址](https://docs.cloud.google.com/gemini/platform/models/start/express-mode)，使用官方 JavaScript 客户端对接本机模拟服务。实现两种同步原生方法与 OpenAI 文本到 Gemini 的转换，增加索引、维度和用量完整性检查。具体范围见[向量接口](api.md#向量接口)，标准云项目 IAM 还需独立适配。

## 已连接却没有输出

[流式空回 #2989](https://github.com/QuantumNous/new-api/issues/2989) 提醒我们，HTTP 200 与角色事件都不足以证明有有效回答。NiceAPI 在明确开启首字等待上限的纯文本请求里暂存空事件，允许首条线路停滞时取消并切换。把部分输出、工具调用、明确拒答和客户端取消作为禁止按此规则重发的场景测试。取消后的上游费用可能仍存在，需要独立核对。

## 访客、成员与站点运营

第二轮对照了 [New API 首页](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/web/src/features/home/index.tsx)、[个人设置](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/web/src/features/profile/index.tsx)、[签到日历](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/web/src/features/profile/components/checkin-calendar-card.tsx)、[钱包](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/web/src/features/wallet/index.tsx)、[推荐处理](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/web/src/features/wallet/hooks/use-affiliate.ts)和[套餐卡片](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/web/src/features/wallet/components/subscription-plans-card.tsx)。阅读[钱包说明](https://docs.newapi.pro/en/docs/guide/feature-guide/user/wallet)与[个人设置说明](https://docs.newapi.pro/zh/docs/guide/feature-guide/user/personal-setting)后，按用户任务设计了以下验收场景。

| 任务 | NiceAPI 的验收方式 |
| --- | --- |
| 接入前判断是否合用 | 访客只看运营者选定的模型和基础价。临时查密钥用量只访问本站，不产生上游请求。 |
| 每天反复使用 | 登录后从常用入口和星标模型继续。低余额、预算、到期和待核对通知能直达对应项目。系统减少动态效果时停用转场。 |
| 确定套餐能否覆盖下一次请求 | 参考[有关余额与套餐切换的反馈](https://github.com/QuantumNous/new-api/issues/6911)，在四种偏好下对比实际预留、费用预检、退款与用量窗口。 |
| 决定是否续费 | [自动续费建议](https://github.com/QuantumNous/new-api/issues/7850)反映了续订需求。本版先让用户预览排期与剩余余额，确认一次购买后不再持续扣款。 |
| 推荐新用户 | 好友有独立项目，不能借此查看邀请人的请求、余额或密钥。审批和两份奖励一并提交。奖励池不足时全部回滚。 |

以上议题用于挑选测试场景，不判定上游当前版本仍存在同类问题。实现和可复查的测试分别见[工作区指南](workspace.md)、[浏览器流程](https://github.com/NiceAPI-Team/niceapi/blob/ff894abf6f0a26fe73e202ce0c0b0951df3d2128/scripts/portal-ui.cjs)、[奖励测试](https://github.com/NiceAPI-Team/niceapi/blob/ff894abf6f0a26fe73e202ce0c0b0951df3d2128/test/rewards.test.js)与[钱包测试](https://github.com/NiceAPI-Team/niceapi/blob/ff894abf6f0a26fe73e202ce0c0b0951df3d2128/test/commerce.test.js)。

## 补充参照

- [OpenRouter 路由文档](https://openrouter.ai/docs/guides/routing/provider-selection)和 [LiteLLM 策略](https://docs.litellm.ai/docs/router/learn/strategies)帮助区分成本、延迟与回退策略。NiceAPI 只在管理员显式关联的候选中选择。
- [Vercel 网关预算](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets)和[可观测性](https://vercel.com/docs/ai-gateway/observability-and-spend/observability)帮助确定分维度查看消耗的需求。
- 协议参考包括 [Chat Completions](https://developers.openai.com/api/reference/resources/chat)、[Anthropic 流式事件](https://platform.claude.com/docs/en/build-with-claude/streaming)、[Gemini GenerateContent](https://ai.google.dev/api/generate-content) 和 [DeepSeek Chat](https://api-docs.deepseek.com/api/create-chat-completion/)。兼容范围以本仓库的契约测试和说明为准。
- 运营风险参考 [OWASP 对出站请求的建议](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)、[密码存储](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 和[会话管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。这些是开发参照，不代表已经完成第三方审计。

本项目独立实现。上述资料用于了解需求和验证行为，仓库不包含 New API 源码、样式、图标或其内置价格表。
