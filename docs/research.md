# NiceAPI 设计依据与验收场景

这份记录用于解释取舍。它不把功能建议、历史问题和当前缺陷混为一谈，也不以功能数量判定某个网关更好。

## 样本与方法

2026 年 12 月 27 日读取 [New API 源码快照](https://github.com/QuantumNous/new-api/tree/47c24526664ac48bb851670f39020f603bc1064b)，按 GitHub Issue 标题搜索。关键词为计费、价格、倍率、扣费、额度、重试、渠道、日志、界面、操作、流式、缓存、pricing、billing、UX、模型映射、并发、负载均衡、权限和备份。每个关键词按更新时间取前 50 条，只取 Issue，合计 664 个命中，按编号去重后 562 条，当时有 152 条开放。重点核对下列场景。召回受语言、标题和日期影响，不能从这个样本推断发生率。链接状态会变化，关闭也可能意味着重复、已有替代方案或不计划支持。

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

## 直接核对源码后的决定

同档权重为 80 和 20、没有会话亲和时，新版 New API 的[内存分支](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/model/channel_cache.go#L209-L247)按相对权重选取。[数据库分支](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/model/ability.go#L163-L227)给两项各加 10 并使用小于等于的判断。[随机函数](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/common/utils.go#L251-L254)从 0 开始。枚举 0 到 119 共 120 种取值，第一条占 91 个。NiceAPI 只保留一套路由计算。权重 0 明确表示停用，所有线路都为 0 时不发布启用配置。

[原项目的重试判定](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/service/relay_error.go#L20-L57)和[流式测试](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/relay/channel/claude/relay_claude_test.go#L315-L351)提醒我们要把请求出错、客户端取消、上游已接受但结果未知分开。NiceAPI 将选择策略、实际尝试顺序和结算快照分开记录。

## 补充参照

- [OpenRouter 路由文档](https://openrouter.ai/docs/guides/routing/provider-selection)帮助区分成本、延迟与回退策略。NiceAPI 只在管理员显式关联的候选中选择。
- [Vercel 网关预算](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets)和[可观测性](https://vercel.com/docs/ai-gateway/observability-and-spend/observability)帮助确定分维度查看消耗的需求。
- 协议参考包括 [Chat Completions](https://developers.openai.com/api/reference/resources/chat)、[Anthropic 流式事件](https://platform.claude.com/docs/en/build-with-claude/streaming)、[Gemini GenerateContent](https://ai.google.dev/api/generate-content) 和 [DeepSeek Chat](https://api-docs.deepseek.com/api/create-chat-completion/)。兼容范围以本仓库的契约测试和说明为准。
- 运营风险参考 [OWASP 对出站请求的建议](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)、[密码存储](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 和[会话管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。这些是开发参照，不代表已经完成第三方审计。

本项目独立实现。上述资料用于了解需求和验证行为，仓库不包含 New API 源码、样式、图标或其内置价格表。
