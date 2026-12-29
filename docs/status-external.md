# 用 Uptime Kuma 对照公开服务状态

管理员打开「平台设置 → 服务状态页」，先发布至少一项有对外名称的服务，再展开「站外观测」。访客会在[本站状态页](operations.md)已有的服务下看到独立一行，包含外部探测结果、24 小时可用率和观测时间。**站外结果不改变本站成功率、故障判定、选路或账单。**

## 先试离线导入

1. 在你管理的 Uptime Kuma 公开状态页确认页面标识。例如 `https://status.example.com/status/demo` 的标识是 `demo`。将同一站点的 `/api/status-page/heartbeat/demo` 另存为 JSON。
2. 点击「导入心跳文件」，选中 JSON。浏览器本地提取数值，文件上限 1 MiB，最多 256 项监控，每项最多 200 条心跳。无需提供站点登录信息。
3. 为要展示的服务逐项选择监控编号。可在 Kuma 的监控详情地址中核对编号。一个编号只关联一个公开服务，最多 24 项。选择「不展示」可跳过某个服务。
4. 点「预览站外观测」，核对访客可见内容，再确认公开。每次发布都替换整组映射。离线快照不会自动更新，发布离线快照会停止原有在线读取。

文件只在浏览器本地解析。只有选中的监控编号、对应的内部服务、最后心跳时间、状态码和可用率会进入管理员预览请求。名称、地址、标签、错误消息和完整心跳历史都不上传。离线快照由管理员提供，网关无法独立验证其来源。

## 开启定时对照

默认关闭。由部署者设置一个固定环境变量并重启网关。

```dotenv
NICEAPI_UPTIME_KUMA_PAGE=https://status.example.com/status/demo
```

将示例换成自己控制的公网 HTTPS 站点。只支持规范的小写域名和 `/status/<页面标识>`，标识用 1 至 64 个小写英文字母、数字、连字符或下划线，首字符需为字母或数字。不接受账号、端口、IP 地址、查询、片段、额外路径、末尾斜杠或重定向。仅设置环境变量不会开始同步。

1. 管理员点击「读取公开心跳」。每分钟最多手动读取一次，候选数据保留在内存中，10 分钟内可用于预览和发布。重新读取、变更状态页版本或网关重启会使旧候选失效。
2. 按监控编号映射并预览，确认后开始更新。在线检查只向指定站点发出 `GET /api/status-page/heartbeat/<页面标识>`，超时 6 秒。请求不含账号、密钥或用户请求头。网关使用公网 DNS 过滤，禁用系统代理、重定向和推理渠道内网白名单。
3. 复用现有后台循环，约每 5 分钟更新。失败后按 10、20、30 分钟退避，恢复后回到 5 分钟。访客访问或刷新页面只读取本站快照。`--demo` 环境只支持离线导入。
4. 在「关闭站外观测」中确认撤下全部映射，也可关闭整个状态页。删除服务、改名或更换对应模型会移除该项映射。更换网关环境地址会使原数据不可用，需重新读取并核对。停用后仍在传输的响应不会恢复旧映射。

## 读懂状态

对照 [New API 的 Uptime Kuma 接入](https://github.com/QuantumNous/new-api/blob/main/controller/uptime_kuma.go)和 [Kuma 公开心跳路由](https://github.com/louislam/uptime-kuma/blob/master/server/routers/status-page-router.js)，NiceAPI 只读取 `heartbeatList` 和 `uptimeList`。使用[最新 UTC 时间](https://github.com/louislam/uptime-kuma/blob/master/server/model/monitor.js)选取心跳，兼容不同的数组排序。`<编号>_24` 表示 Kuma 过去 24 小时的可用比例，0 至 1 换算成百分比，缺失时不填 0。

| 面板 | 说明 |
| --- | --- |
| 探测正常、探测异常、正在重试、维护中 | 对应 [Kuma 心跳状态](https://github.com/louislam/uptime-kuma/blob/master/server/model/heartbeat.js) 1、0、2、3。 |
| 观测已过期 | 最近心跳超过 15 分钟。保留观测时间，隐藏旧可用率。 |
| 无可用数据 | 请求失败、来源变更、监控缺失、时间超前超过 60 秒或心跳无效。不能据此推断服务发生故障。 |
| 未配置 | 本站其他服务已接入，但这项服务未映射。全部关闭时不显示站外观测行。 |

## 接口和验证

- `GET /api/status-page` 供管理员读取 `external`，含映射、最近检查、错误类别和下次预计时间。`POST /api/status-page/external/check` 只接受 `{"version":1}`，版本用当前状态页版本替换。沿用登录会话、管理员权限及 CSRF 检查。
- 沿用 `POST /api/status-page/preview` 和 `/api/status-page/publish` 的版本、预览摘要与公开确认。`change.action` 为 `external`。在线模式 `live` 提交本次 `probe` 和 `bindings:[{model,monitor}]`。离线模式 `offline` 在每条映射中附加 `sample:{at,status,ratio}`，时间为 Unix 毫秒，比例可空。`off` 只传操作与模式。
- `/status.json` 和 `/api/status` 只在启用映射时增加 `services[].external`，仅含 `mode`、`state`、`observedAt` 和 `uptime24`。服务和监控 ID、源站名称与地址不公开。`/status.atom` 保持仅发布本站公告。

```sh
cargo test --locked --offline status::external
node --test --test-reporter=spec scripts/rust/status-external.test.mjs
```

测试使用构造的公开心跳、临时网关与本地模拟服务，不请求真实 Kuma 站点。
