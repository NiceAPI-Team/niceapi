# 从 New API 迁入渠道、模型和成员

渠道清单只整理管理员授权的渠道元数据与可识别的价格字段。[成员清单](#成员和余额)独立转换在用普通成员和余额。两种流程都不需要连接旧站网络接口。客户令牌、上游密钥、密码、订阅、对话和请求记录不会搬到新站。新站的售价和可用模型必须单独确认。

## 准备清单

请使用自己有权迁移的可信 SQLite 一致性备份，或 JSON 渠道导出。正在运行的 WAL 数据库请先用原有备份流程生成快照，避免只拿主文件遗漏最新事务。只在本机运行离线转换器。

```sh
./niceapi --migrate old-backup.db --group=default
./niceapi --migrate old-backup.db --group=default --out=review.niceapi.json
./niceapi --migrate channels.json --group=team --out=team.niceapi.json
```

不传 `--out` 只检查数量和告警。指定新文件时拒绝覆盖。SQLite 使用只读模式，按列读取 `channels` 和 `options` 中列明的价表项。JSON 支持渠道数组、`channels`、`data.items` 或 `items`，可选 `options` 字典或 key/value 数组。JSON 中的密钥字段不输出。清单仍包含内部主机名、路径、模型名和定价。若原站把敏感内容写在备注式渠道名、服务路径或模型名内，先人工清理再迁入。

## 复核后导入

1. 管理员打开「模型管理 → 迁入模型」或「平台设置 → 运行诊断 → 迁入模型」，选择 `.niceapi.json`。不要提交原始数据库与原站完整导出。已有脱敏 CSV、TSV 或 JSON 的用户可直接使用[本地预览与字段映射](diagnostics.md#选择迁移方式)。演示模式仅提供内置样例。
2. 核对分组、域名、协议、上游名与优先级。可添加统一前缀，前缀只影响新站渠道名和对外模型名。冲突、未授权内网来源或格式错误会阻止整批写入。单批上限为 2 MiB、200 个渠道、500 个模型、每模型 32 条线路。
3. 选择「检查冲突与价格」，复核后勾选确认，再点击「保存到待核对列表」。这会创建停用渠道和未发布模型，不会主动探测上游。按渠道检查 Base URL，配置新密钥或明确选择无认证，再启用和检测。原站的多密钥渠道只迁入一条未配置的渠道，可为其余凭据另建渠道。
4. 从「模型管理 → 待核对」核对模型类型、售价、线路与调度策略。启用前先用受限项目和小额测试密钥校验。发布同名模型后原草稿移除。放弃迁移时，可按模型或迁入分组筛选并批量移除草稿，再归档不使用的渠道。

为了避免将受限渠道暴露给其他项目，建议在新安装中完成迁移，或预先核对现有项目和密钥的允许列表。空允许列表包括未来启用的模型。

## 转换边界

- 依据 [Channel 结构](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/model/channel.go#L28-L81)和[渠道类型](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/constant/channel.go)识别 OpenAI、Ollama、Anthropic、OpenRouter、Gemini、Moonshot、SiliconFlow、DeepSeek，以及有显式兼容地址的 vLLM 和 SGLang。转换成候选协议与版本路径，无法保证每个服务都启用了对应端点。未知协议和含身份信息、查询串的 URL 会跳过。
- 每份清单只读取一个分组，按优先级相对次序从 1 编号。零权重、原站非启用渠道不会自动参与调度。多步映射会追到末端，循环跳过。不继承自定义头、参数覆盖、身份代理或脚本。
- 价格按[官方倍率说明](https://docs.newapi.ai/zh/docs/guide/console/settings/rate-settings)和[计价流程](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/relay/helper/price.go#L65-L135)生成待审建议。固定次价乘所选分组倍率。每百万输入的美元建议价为 `模型倍率 × 分组倍率 × 1,000,000 ÷ 每美元配额点数`，输出再乘显式补全倍率。缺省配额单位 500,000，缺省分组倍率 1。读取、写入和一小时写入采用显式倍率或[缓存回退](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/setting/ratio_setting/cache_ratio.go#L7-L10)以及[一小时系数](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/types/price_data.go#L13)。建议价保留至多六位小数，实际计费使用 NiceAPI 整数算法。
- [内置补全倍率](https://github.com/QuantumNous/new-api/blob/47c24526664ac48bb851670f39020f603bc1064b/setting/ratio_setting/model_ratio.go#L445-L480)可能覆盖显式值。表达式、特殊分组、音视频和插件规则无法逐项对应。检测到表达式或缺少必要单价时不生成建议值。没有任何建议价会被直接发布。

## 成员和余额

先停旧站写入并核对钱包和进行中的订单，使用可信的 SQLite 备份副本或授权用户列表。以下命令中的 `studio` 是你的固定来源代号，用 2 至 36 位小写英文、数字、短横或下划线，以小写英文字母开头。将 `N` 换成原站经核实的每美元额度整数。站点之间可能不同，工具不会猜测。

```sh
niceapi --migrate-members old.db --source=studio --quota-per-usd=N
niceapi --migrate-members old.db --source=studio --quota-per-usd=N --out=members-01.niceapi.json
```

- 每批最多 64 人。若还有下一批，按命令行提示追加 `--after=上一批最后一个ID` 并更换输出文件名。保持来源代号、快照和换算率一致。输出文件含姓名和余额，请限制读取权限，完成核对后按内部制度清理。
- 仅选择普通在用且未删除的账号。字段依据 [New API 用户定义](https://github.com/QuantumNous/new-api/blob/main/model/user.go) 和 [角色、状态常量](https://github.com/QuantumNous/new-api/blob/main/common/constants.go)。JSON 支持数组、`users`、`data.items` 或 `data`。需包含 `id`、`username`、`role`、`status`、`deleted_at`（或 `DeletedAt`）、`quota`。角色与状态均为 1 且删除时间为 null 才会选取。可选 `used_quota`、`request_count` 仅作迁移凭据，历史消耗不会生成新账单。
- 后台「账号管理 → 迁入成员」选择生成的清单和已生效的策略模板。先预览，再核对逐人折算、总额和冲突。金额使用整数运算，按十亿分之一美元四舍五入，负额度、异常值、重名或同来源 ID 对应不同记录都会阻止写入。可在清单中修正不合规的账号名，但不要改动来源和 ID。遇到已导入的金额差异，请走独立调账并记录原因。
- 管理员确认密码，有双重验证时还需动态码或恢复码。模板、复核策略或清单内容变化后须再次预览。一次提交只在一个事务中创建成员、独立预付费项目和入账凭据。整批新增余额达到双人复核门槛时，所有正金额逐笔送审。待审或已驳回的款项均不会因重新导入而再次申请。模板月预算仍单独生效。
- 确认迁入后，请核对原站用户身份，再逐人通过「协助用户」签发 15 分钟的一次性找回码。成员自行设置密码和新密钥。原站账号与密钥请自行停用，避免两边重复消费。

## 验证

`npm run check:rust` 包含 Rust 版迁入测试。保留的 Node 基线 `node --test test/migrate.test.js` 包含读取前后数据库逐字节比对、分组优先级、敏感字段、重名、隔离、权限和发布测试。在 Windows 上另可用 `node scripts/compare.js <官方版本路径> 8 2 1 --verify-import` 创建一套临时 [v1.0.0-rc.53](https://github.com/QuantumNous/new-api/releases/tag/v1.0.0-rc.53) 实例，验证其实际 SQLite 结构、单条渠道映射和权重。此验证不涵盖其他数据库方言或所有历史版本。
