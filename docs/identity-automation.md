# 只读管理 API

个人设置 → 安全与设备 → 管理凭证，可为报表脚本或监控程序创建单独的访问凭证。已有凭证可以查看权限、最近访问、轮换或吊销。模型调用继续使用访问密钥。

## 最小授权

| GET 路径 | 权限 | 可授予角色 | 返回内容 |
| --- | --- | --- | --- |
| `/api/management/v1/whoami` | 随凭证提供 | 所有角色 | 凭证公开编号、绑定的项目编号、授权项、到期时间和限速 |
| `/api/management/v1/usage` | `usage` | 所有角色 | 本项目请求计数、状态分布、输入、输出、缓存、扣费、预留金额 |
| `/api/management/v1/ledger` | `ledger` | 成员、管理员 | 本项目钱包、流水编号、时间、交易类别、金额和交易后余额 |
| `/api/management/v1/keys` | `keys` | 成员、管理员 | 本项目密钥编号、启用状态、预算、限速和到期时间 |
| `/api/management/v1/health` | `health` | 管理员 | 全站渠道编号、启用状态、健康状态、并发、失败数和当前速率 |
| `/api/management/v1/audit` | `audit` | 管理员 | 全站审计事件按动作分类的统计 |

默认仅授权 `usage`，有效期 7 天。有效期可设 1 小时至 90 天，每个账号最多同时启用 20 份。普通账号只能选择所属项目。管理员也必须指定一个项目，只有显式选择的 `health` 和 `audit` 具有全站范围。

凭证不授予模型调用、管理凭证签发或吊销、会话管理、备份、配置及财务写入能力。响应仅包含报表所需字段，排除上游 URL、令牌、模型请求内容、备注、渠道密钥、密钥前缀及审计详情。即使浏览器已有登录会话，管理 API 仍会独立验证 Bearer 凭证。

## 在脚本中使用

创建凭证时输入当前密码和已开启的两步验证码。原文只返回一次，妥善保管在脚本环境的机密存储中。服务端仅保存摘要和元数据。脚本示例假定已通过部署环境注入 `NICEAPI_MANAGEMENT_TOKEN`，请替换示例站点地址。

```sh
printf 'Authorization: Bearer %s\n' "$NICEAPI_MANAGEMENT_TOKEN" |
  curl -q -fsS -H @- 'https://api.example.org/api/management/v1/whoami'

printf 'Authorization: Bearer %s\n' "$NICEAPI_MANAGEMENT_TOKEN" |
  curl -q -fsS -H @- 'https://api.example.org/api/management/v1/usage?window=24h&limit=1000'
```

Windows 用户可以在「示例命令语言」中选择 PowerShell。

```powershell
Invoke-RestMethod -Uri 'https://api.example.org/api/management/v1/usage' -MaximumRedirection 0 -Headers @{
  Authorization = "Bearer $env:NICEAPI_MANAGEMENT_TOKEN"
}
```

[cURL 的 `-H @-` 参数](https://curl.se/docs/manpage.html#-H)从标准输入读取请求头，避免把凭证原文写进 cURL 的命令行参数。[PowerShell 的 `-MaximumRedirection 0` 参数](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/invoke-restmethod#-maximumredirection)禁止自动跟随重定向。

`nmg_` 开头的管理凭证只能放在请求头中。禁止写入 URL、截图或普通日志。管理 API 不接受登录 Cookie、`nk_` 模型访问密钥或其他用途的令牌作为授权依据。不要尝试在参数中切换项目。

### 分页与单位

- `usage` 和 `audit` 支持 `window=1h`、`window=24h` 或 `window=7d`。默认 24 小时，`limit` 取值 1 到 1000。**每页返回本页小计**。`from` 和 `through` 是窗口起止时间，游标将窗口固定在首个请求的时间点。处理有未结算调用的窗口时可稍后重新拉取。
- `ledger`、`keys` 和 `health` 每页最多 100 项，可用 `limit` 缩小每页数量。钱包余额为当前值，不参与按页累加。
- 当 `nextCursor` 非空时，将该值作为同一路径的 `cursor` 查询参数，并保留原始时间范围。直至 `nextCursor` 为 `null`。聚合分页游标的窗口终点最多保留 24 小时。请勿跨项目、凭证或报表复用游标。
- 所有时间使用 Unix 毫秒，所有 `Usd` 结尾的金额使用美元十进制字符串，建议按十进制定点计算。没有钱包或预算时，相关金额可能为 `null`。

可用 Python 标准库汇总一天的实际扣费。将 `NICEAPI_REPORT_ORIGIN` 设为本站固定 HTTPS 来源。

```python
import json
import os
from decimal import Decimal
from http.client import HTTPSConnection
from urllib.parse import urlencode, urlsplit

origin = urlsplit(os.environ["NICEAPI_REPORT_ORIGIN"])
if origin.scheme != "https" or not origin.hostname or origin.username:
    raise ValueError("请设置固定 HTTPS 来源")
conn = HTTPSConnection(origin.hostname, origin.port, timeout=15)
headers = {"Authorization": "Bearer " + os.environ["NICEAPI_MANAGEMENT_TOKEN"]}
query = {"window": "24h", "limit": 1000}
total = Decimal("0")
while True:
    endpoint = "/api/management/v1/usage?" + urlencode(query)
    conn.request("GET", endpoint, headers=headers)
    with conn.getresponse() as response:
        if response.status != 200:
            raise RuntimeError(f"查询失败，HTTP {response.status}")
        report = json.load(response)
    total += Decimal(report["chargedUsd"])
    cursor = report["nextCursor"]
    if cursor is None:
        break
    query["cursor"] = cursor
conn.close()
print(total)
```

### 轮换、吊销和失效

- 轮换立即替换旧凭证。新凭证继承原有项目、授权项和到期时间。变更权限时先创建最小范围的新凭证，更新脚本，再吊销旧凭证。
- 修改密码、启动管理员协助找回、改变角色、调整项目归属、停用账号、开关两步验证会吊销该账号已有的管理凭证。暂停项目或项目到期期间，管理 API 不会授权查询。
- 每份凭证单独限速 60 次 / 分钟。页面可查看累计调用数和最近 12 次已认证访问的时间、资源、状态码。签发、轮换、吊销及账号保护触发的失效写入安全记录。
- `400` 表示参数或游标无效。`401` 表示凭证无效、已失效或项目不可用。`403` 表示未授权该资源。`429` 表示当前分钟的限额已用完。`--demo` 模式不签发管理凭证。

## 设计参考

对照 [New API 安全与访问指南](https://docs.newapi.ai/zh/docs/guide/feature-guide/user/security) 及[访问令牌和控制台路由源码](https://github.com/QuantumNous/new-api/blob/main/router/api-router.go) 中对脚本授权和模型调用的区分。NiceAPI 0.3 使用独立只读路径，按项目和资源约束访问范围。

关联说明见[账号、项目模板与登录安全](identity.md)。
