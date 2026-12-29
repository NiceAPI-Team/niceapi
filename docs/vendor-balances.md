# 上游余额

管理员从「上游渠道 → 上游余额」查看最近记录。打开页面、刷新列表或设置提醒都只读写本站数据。**默认只在管理员点击检查时联系厂商。** 如需持续观察，可逐条开启定时检查。 不发起推理、不改变路由、不自动停用渠道，余额不计入用户钱包。

## 检查一条或一批渠道

1. 使用[接入模板](extensions.md#上游渠道)配置官方 API 地址与该站点的访问密钥。通用兼容渠道也要匹配下表的精确地址。自建代理、镜像、来源白名单里的内网地址均不适用。
2. 打开「上游余额」，点左侧渠道名称查看上次成功时间，再选「检查此渠道」。多选后点「检查所选」。可从上游渠道列表预先勾选。每批上限 12 条，全站同时执行一批，最多 4 条并行。普通检查间隔 15 秒，厂商限流后至少等待 60 秒。
3. 选定一条已返回数值余额的渠道，输入门槛、核对币种后保存。余额**小于或等于**门槛时在渠道列表提示。检查失败保留上一次成功数值与时间，并单独标明本次失败。请勿据此判断当前可用金额。
4. 更换地址、凭据或认证方式后，需重新查询并设置门槛。收到的币种或额度范围改变时，原门槛暂停比较。关闭提醒不删除余额记录。提醒仅在本站显示，不会自动充值或外部推送。

## 定时检查与风险筛选

先在当前启用的渠道手动查成功一次，再在右侧选择间隔并点「开启定时」。可用「关闭定时」随时停止。关闭低余额提醒与关闭定时互相独立。

- 「全部」统计可查询的渠道。「余额风险」列出最新查询成功、余额已到门槛、额度耗尽或厂商报告不可用的渠道。「检查异常」显示查询失败、门槛失配和定时被中止的记录。「定时中」可查看已开启的渠道和下一次预计时间。各组可能重叠，金额不跨币种和账户求和。多条渠道可能共用一个厂商账户。
- 每条渠道可设 30 分钟至 24 小时。首次在一个间隔后执行。使用现有监控循环，每次最多一条，手动批次占用时顺延，重启后不补跑错过的检查。手动或自动检查完成后重新计算下次时间。
- 连接失败、限流等会按连续失败次数将检查间隔翻倍，最长 24 小时。连续失败 5 次或厂商拒绝访问、凭据失效时停止。检查成功后恢复正常间隔。已停止的任务需要手动查成功后再次开启。
- 修改渠道配置或暂停渠道会取消原计划，包括只修改名称。更换凭据时原有提醒和旧余额一并失效。关闭定时或修改间隔时，已发出的请求可能仍在传输，过期结果会丢弃。

## 支持的接口

| 厂商和渠道基础地址 | 网关请求 | 显示口径 |
| --- | --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/api/get-user-balance/) · `https://api.deepseek.com` 或以 `/v1` 结尾 | `GET /user/balance` | 按原币种分开显示 USD 和 CNY、总额、充值、赠金及厂商可用状态。不同币种不折算或相加。 |
| [Kimi 中国](https://platform.kimi.com/docs/api/balance) · `https://api.moonshot.cn/v1` | `GET /v1/users/me/balance` | CNY，显示可用余额、现金和代金券。现金可能为负，按官方可用余额判断。 |
| [Kimi 国际](https://platform.kimi.ai/docs/api/balance) · `https://api.moonshot.ai/v1` | `GET /v1/users/me/balance` | USD。国内和国际站凭据互不通用，查询失败不切换站点。 |
| [OpenRouter](https://openrouter.ai/docs/api_reference/limits) · `https://openrouter.ai/api/v1` | `GET /api/v1/credits` | 账户总额度减累计用量，单位 USD。仅当账户接口返回 403 时，改查同站 `GET /api/v1/key`。 |
| [Novita AI](https://docs.novita.ai/api-reference/basic-get-user-balance) · `https://api.novita.ai/openai/v1` | `GET /openapi/v1/billing/balance/detail` | 厂商以万分之一美元返回，面板换算为 USD，单列可用余额、充值余额、信用额度、待扣与欠款。 |

OpenRouter 的[当前密钥接口](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key)只显示该密钥的剩余额度、限额周期和累计用量。无限额时无法推断账户资金，也无法按不存在的数值设提醒。请保持渠道使用推理密钥，不要为了查询余额而改填高权限管理凭证。

对照 [New API 渠道余额实现](https://github.com/QuantumNous/new-api/blob/main/controller/channel-billing.go)时核实到，硅基流动[中国站公告](https://docs.siliconflow.cn/docs/release-notes/overview)和[国际站说明](https://docs.siliconflow.com/en/usercases/how-to-use-magpie-with-siliconflow-apis)均已宣布停用旧 `/v1/user/info`。NiceAPI 只显示对应控制台的外链，点击时不附带凭据。

## 控制台接口

需管理员登录会话，写入沿用[来源和 CSRF 检查](api.md#控制台接口)。调用方不能指定上游 URL、请求头或访问密钥。

- `GET /api/extensions/channels` 返回 `balances`，按支持查询的渠道 ID 索引。`last.at` 是最近成功时间，`checked` 是最后尝试时间，`retryAt` 是可重查时间，均为 Unix 毫秒。金额为原币种十进制字符串。
- `POST /api/extensions/balances/check` 传 `{"items":[{"id":"ch_example","version":1}]}`。先校验整批渠道与版本，再逐项检查。成功受理后在 `rows[]` 中逐条读取 `balance.issue`，记录时发现配置变更则返回该行 `error`，不覆盖新配置。
- `POST /api/extensions/balances/configure` 设置提醒时传 `id`、渠道 `version`、余额记录 `revision` 和 `threshold`。例如 `{"currency":"CNY","scope":"account","amount":"10"}` 为门槛对象。`scope` 取最新成功结果的 `account` 或 `key`。金额支持 0 至 100 万，最多 9 位小数。传 `threshold:null` 关闭。遇到版本冲突先重新读取。
- 同一配置接口设置定时时改传 `{"id":"ch_example","version":1,"revision":2,"minutes":360}`。`minutes` 取 30 至 1440 的整数分钟，传 `null` 关闭。一次只传 `threshold` 或 `minutes` 之一。响应中的 `canSchedule` 标明当前是否可开启，`schedule` 为 `null` 或包含 `minutes`、`nextAt`，`automatic` 指最后一次尝试是否为定时执行。`paused` 表示配置变更或失败导致的停止。

查询固定走公网 HTTPS，禁用重定向和系统代理。厂商原始响应、错误正文、账号标识和密钥不会返回面板。服务端仅保留归一化结果、失败类型、提醒与调度配置。审计记录检查、门槛和定时操作。演示环境不开放外部查询。

## 离线验证

```sh
cargo test --locked --offline balances
node --test --test-reporter=spec scripts/rust/vendor-balance.test.mjs
```

Rust 用固定样例和内存库验证目标地址、字段口径、状态保留、凭据轮换、定时授权、失败退避和关闭时的并发保护。Node 使用 `NICEAPI_BIN` 指定的本地网关、临时数据目录和模拟上游验证权限及拒绝路径。两组都无需登录厂商账户。
