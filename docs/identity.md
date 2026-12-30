# 账号、项目模板与登录安全

适用于 NiceAPI 0.4 测试版。升级后自助注册、GitHub 登录和团队登录默认关闭。已有的成员邀请、项目和登录方式保持原样。

## 从哪里开始

已有 New API 用户的团队可以先[迁入成员和余额](migration.md#成员和余额)，再逐人核验身份和签发一次性找回码。

| 要做的事 | 入口 | 影响范围 |
| --- | --- | --- |
| 邀请同事使用现有项目 | 用户管理 → 生成邀请 | 指定团队和项目 |
| 给每位用户独立开通 | 用户管理 → 策略模板 → 注册设置 | 每人独立的预付费项目 |
| 核对申请、批准或拒绝 | 用户管理 → 注册审批 | 单份回执 |
| 统一调整项目授权 | 用户管理 → 策略模板 → 批量应用已保存的版本 | 预览时选中的项目 |
| 协助成员找回密码 | 用户管理 → 管理 → 协助用户 | 该成员的会话、管理凭证、找回码 |
| 查看登录记录和设备 | 个人设置 → 安全与设备 | 当前账号 |
| 绑定团队账号 | 个人设置 → 安全与设备 → 团队登录 | 当前成员或观察员 |
| 自动生成报表或接入监控 | 个人设置 → 安全与设备 → 管理凭证 | 见[只读管理 API](identity-automation.md) |

### 用一份模板管理项目

在模板中给出名称、美元月消费上限、每分钟请求数、同时请求数以及可用模型。每份模板需要明确选择 1 至 80 个已启用的模型，后续添加的新模型不会自动授权。每站最多保存 48 份模板。

月预算是消费上限。填写 `0` 时只能进行无需费用的调用。预付费项目还要有足够可用余额。模板不会向现有项目入账，也不会覆盖有效期、钱包模式、额外预算窗口、密钥规则和安全保护。

- 新用户开通时会复制一份模板快照。修改模板不会追溯更新已有项目。
- 模板中任一模型停用或下架时，注册和开通都会暂停。申请的原有效期保持不变，恢复模型后可继续办理。
- 正在用于注册的模板会锁定。需要修改时，可以先复制一份，调整后在注册设置中切换。
- 批量应用前会展示每个项目的新旧预算、速率、并发和模型授权变化。应用时核对操作者、模板和全部目标项目的版本。任一项不符会取消整批更新。
- 每次最多操作 24 个项目。仅保留最近一次批量应用的撤回记录，保留 30 分钟。只要有一个项目在应用后被再次修改，就不会撤回任何项目。撤回不修改期间产生的账单、余额或请求记录。

### 邀请、审核与直接注册

1. 默认「仅邀请」继续允许使用已有团队邀请和已授权的邀请奖励入口。
2. 「申请后审核」先收集用户名、用途和可选的注册口令。用户保存一次性展示的回执，在登录页的「查询申请」查看进度。提交时不收集密码。
3. 通过审核后，用户持原回执设置密码并开通账号。回执从提交起有效 72 小时。开通会在一个事务中消费回执、创建项目和成员、完成可选入账并登录。重复提交无法重复开通或领取。
4. 审批时可以为**这份申请**设置体验金，默认 `$0`，需要明确确认，金额不能高于模板的月预算。只有成功激活才会产生钱包流水。拒绝、撤回、撤销或过期均不入账。
5. 「直接注册」由用户填写用户名和密码后即时创建。公共注册接口不能指定角色、项目或赠送额度。用户默认为普通项目成员，初始余额 `$0`，敏感密钥保护默认拦截，由用户自行创建模型访问密钥。

用户名长度为 2 至 48 个字符。新密码要求 12 至 256 个字符。建议在注册说明中写明审核周期、用途要求及联系渠道，避免要求申请人填写敏感信息。

**名额和回执**

- 按站点时区的自然日计数，站点每天 1 至 500 份，同一网络每天 1 至 50 份。成功提交申请或直接注册时计入名额。此后即使撤回或被拒绝也不退还。当前最多保留 250 份未过期回执。
- 注册名额按 IPv4 地址、IPv6 的 /64 前缀区分。使用每天轮换的随机盐派生计数标识，不在注册设置和审核日志中记录原始地址。反向代理部署必须正确设置可信代理，否则多个用户可能共用同一个名额池。
- 申请人可以撤回，管理员可以撤销尚未开通的回执。拒绝时立即释放用户名并移除用途。过期回执不再可用，下一次申请或更新规则时清理。
- 仅改说明或名额会保留已提交的申请。更换模式、模板或注册口令可能使现有回执失效。保存时要勾选确认，系统还会检查回执清单和审批版本，如有变化需重新核对。
- 注册口令、申请回执、找回码等原文只在签发时展示。服务端保存摘要，无法补读原文。遗失注册口令时重新生成，遗失回执时请管理员撤销后重新申请。

## 设备与找回

个人设置中显示当前设备和有效会话，可单独退出，也可以只保留当前会话。设备标签来自浏览器声明，仅供辨认。安全记录展示最近 10 次登录和保护操作。

管理员在独立可信渠道核实成员身份后，使用自己的密码以及已启用的动态码或恢复码，签发一枚 15 分钟有效的找回码。签发会让旧码失效，退出该成员的所有设备并吊销管理凭证。可在同一入口主动撤销。无法为自己或另一位管理员签发。

成员在登录页选择「忘记密码」，填写用户名、找回码和新密码。启用两步验证的账号仍要提供验证器动态码或一次性恢复码。成功重置后需重新登录。修改密码、调整安全验证或变更账号身份会使旧找回码失效。找回密码不会解除已经绑定的 GitHub 或团队身份。若怀疑账号被他人使用，请在安全设置核对第三方绑定、已登录设备，再到访问密钥页单独轮换模型调用密钥。

找回流程参考 [OWASP 忘记密码指南](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)。受控站点应事先建立成员身份核实流程。

## 升级与管理员登录

**升级前请确认管理员可以使用本地用户名和密码登录，已启用两步验证的管理员还应核对验证器或未使用的恢复码。** 建议在保留当前会话的同时，先用独立浏览器窗口试一次本地登录。若曾依赖 GitHub 登录，请在升级前完成这一步。

升级后，GitHub 和团队登录仅向成员与观察员开放。成员晋升管理员后，已有第三方绑定和未完成的登录确认都不能用于管理员登录。管理员仍能在「个人设置 → 安全与设备」查看并解除旧绑定。若账号将来降回成员角色，保留的绑定可能重新可用，建议清理不再需要的关联。

确认页对应一次具体授权。若在另一标签页重新发起授权，请使用最新的确认页。旧页面不能取消或完成新流程。解除绑定只针对当前显示的那次关联，遇到变更请刷新后重新核对。

## 可选的 GitHub 登录

1. 确保站点已使用固定 HTTPS 来源，例如 `https://api.example.org`。
2. 按 [GitHub OAuth App 注册说明](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) 注册应用，将 Authorization callback URL 精确设置为 `https://api.example.org/auth/github/callback`。
3. 在部署环境设置 `NICEAPI_ORIGIN`、`NICEAPI_GITHUB_CLIENT_ID` 和 `NICEAPI_GITHUB_CLIENT_SECRET`。应用密钥通过部署平台的机密变量传递，切勿写入客户端、源文件或普通日志。重启实例后生效。演示模式与非 HTTPS 来源不会启用此入口。
4. 成员与观察员首次使用需先用原账号登录，在「安全与设备」绑定 GitHub，并以当前密码和已开启的两步验证完成确认。之后可以从登录页选择 GitHub。管理员关闭功能后仍可由账号本人解除原有绑定。

每个 GitHub 身份只能关联一个现有账号。不会按邮箱、登录名或展示名自动合并，不会自动开通新用户或提升角色。绑定和解绑都会退出其他设备。两步验证开启后，使用 GitHub 登录仍需动态码或一次性恢复码。

实现遵循 [GitHub OAuth Apps 网页授权流程](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)，使用独立的 HttpOnly 浏览器随机数、单次 `state`、S256 PKCE 和固定回调来源。签发流程有效 5 分钟，回调后的确认最多保留 2 分钟。状态暂存在实例内存，重启后需要重新发起。跨实例部署需要让这几步回到同一实例。

网关仅在服务端换取授权并访问 [GitHub 当前用户接口](https://docs.github.com/en/rest/users/users#get-the-authenticated-user)。绑定记录只使用 GitHub 数字 ID 和本地版本标识，不保存头像、邮箱、GitHub 授权令牌或仓库信息。OAuth 协议的临时 `code` 和 `state` 只出现在授权回调，随后以 303 跳转到无参数的 `/#/github`。请确保反向代理和监控系统不会记录回调查询串。用户也可在 GitHub 的授权应用页撤销对 OAuth App 的授权。

## 通过团队账号登录

成员或观察员先用本地账号登录，在「个人设置 → 安全与设备 → 团队登录」中选择身份源。前往授权前，核对显示的域名。返回 NiceAPI 后，确认账号标识，输入当前本地密码和已启用的两步验证码。以后在登录页选择已绑定的身份源即可登录，仍会校验两步验证。

每个身份源的一个外部身份只能关联一个本地账号。团队登录不会创建本地账号，不按邮箱匹配，也不会授予角色。管理员不能绑定或通过这些团队身份源登录。成员晋升管理员后，原绑定将停止登录，账号本人仍可解绑。更改绑定会退出其他设备，并作废尚未使用的找回码。管理员移除配置后，成员也可用本地密码登录并自行清理旧绑定。

### 部署配置

这些登录方式默认关闭。使用固定的 HTTPS `NICEAPI_ORIGIN`，在部署平台将 `NICEAPI_OAUTH_PROVIDERS` 设为 JSON 数组。以下示例有两个应用，实际使用时仅保留需要的条目并替换应用 ID。

```json
[
  {"id":"gitlab","template":"gitlab","clientId":"replace-with-application-id"},
  {"id":"studio","label":"设计团队","template":"custom","clientId":"replace-with-client-id","origin":"https://login.example.org","authorizePath":"/oauth/authorize","tokenPath":"/oauth/token","userinfoPath":"/api/me","subjectPath":"data.profile.uid","scope":"read:profile"}
]
```

1. 每个应用使用独立的机密环境变量。示例对应 `NICEAPI_OAUTH_GITLAB_SECRET` 和 `NICEAPI_OAUTH_STUDIO_SECRET`，变量名由身份源 `id` 转为大写后拼接。不要把应用密钥写进 JSON、仓库或浏览器。
2. 在服务商登记完整回调地址。站点为 `https://api.example.org` 时，示例分别使用 `https://api.example.org/auth/oauth/gitlab/callback` 和 `https://api.example.org/auth/oauth/studio/callback`。每个来源都有独立路径。请在反向代理和监控系统中屏蔽回调查询串。
3. 重启后，在管理员的「个人设置 → 安全与设备」查看已加载的身份源。配置不完整、重复、格式错误或缺少密钥时，这批团队登录入口会一起关闭，管理员可在此处看到提示。原有密码登录和 GitHub 登录独立运行。

每站最多 6 个身份源。`id` 为 2 至 24 个字符，以小写字母开头，可用小写字母、数字、下划线。`github` 保留给独立接口。`label` 可省略。固定身份源标识和客户端 ID，避免复用旧标识。修改显示名或轮换同一应用的密钥可保留绑定。若修改身份源地址、端点、客户端 ID 或用户标识映射，用户需以本地密码登录，解除原绑定后重新授权。

| `template` | 注册应用与权限 | 身份来源 |
| --- | --- | --- |
| `gitlab` | 参考 [GitLab 授权码和 PKCE](https://docs.gitlab.com/api/oauth2/) 与 [read_user 权限](https://docs.gitlab.com/integration/oauth_provider/)。默认 GitLab.com，自托管可指定 `origin`。 | [当前用户](https://docs.gitlab.com/api/users/#retrieve-the-current-user) 的 `id` |
| `discord` | 参考 [Discord OAuth2](https://docs.discord.com/developers/topics/oauth2)，申请 `identify`。 | [当前用户](https://docs.discord.com/developers/resources/user#get-current-user) 的 `id` |
| `google` | 按 [Google Web 应用授权流程](https://developers.google.com/identity/protocols/oauth2/web-server) 注册应用，申请 `openid profile`。 | [Google UserInfo](https://developers.google.com/identity/openid-connect/openid-connect#obtainuserinfo) 的 `sub` |
| `linuxdo` | [Linux DO Connect](https://wiki.linux.do/Community/LinuxDoConnect)，可设 `minTrustLevel` 为 0–4。只接受活跃、未禁言且信任等级达标的账号 | 数字 `id` |
| `wechat` | [微信开放平台](https://open.weixin.qq.com/)已审核的网站应用。使用网站扫码授权，密钥只经服务器提交到微信的固定地址 | 应用内 `openid` |
| `telegram` | [Telegram Login](https://core.telegram.org/bots/telegram-login) 的 Web Login 客户端 ID 与 Secret，声明 `openid`，使用 RS256 | 已验证 ID Token 的 `sub` |
| `oidc` | 支持授权码、PKCE、nonce 及 RS256 的企业身份源。显式配置授权、令牌、JWKS 路径 | 已验证 ID Token 的 `sub` |
| `custom` | 适用于可信、自托管并支持 S256 PKCE 的 OAuth 2.0 服务。只配置允许读取基本身份的权限。 | `subjectPath` 指定的稳定用户 ID |

自定义身份源的三个端点均需使用同一公开 HTTPS 域名，并提供以 `/` 开头的路径。地址不接受 IP、非默认端口、查询串、凭据或重定向。请求使用服务端公共网络客户端，私网目标不受上游模型白名单放行。默认使用 `client_secret_post`，自定义源可显式设 `"tokenAuth":"client_secret_basic"`。用户资料接口需要支持 Bearer 认证的 GET 请求并返回 JSON 对象。示例从 `{"data":{"profile":{"uid":"u-42"}}}` 提取 `u-42`。支持最多六层对象，末级用 `id`、`uid`、`sub`、`user_id`、`employee_id` 等稳定标识字段。禁止使用邮箱、用户名或可由用户自行修改的字段。

企业与第三方登录配置示例

```json
[
  {"id":"corp","template":"oidc","clientId":"app-id","origin":"https://login.example.org","issuerPath":"/realms/office","authorizePath":"/realms/office/protocol/openid-connect/auth","tokenPath":"/realms/office/protocol/openid-connect/token","jwksPath":"/realms/office/protocol/openid-connect/certs"},
  {"id":"community","template":"linuxdo","clientId":"app-id","minTrustLevel":2},
  {"id":"tg","template":"telegram","clientId":"bot-id"},
  {"id":"wx","template":"wechat","clientId":"app-id"}
]
```

OIDC 的 `issuerPath` 默认为空。令牌中的发行者需与来源及路径完全相同。按 [OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) 对照发行者、签名、受众、有效时间和随机数。只接受客户端本身为唯一受众、签发时间在十分钟内、具有唯一密钥编号的 RS256 令牌。默认以 Basic 方式交换授权码，企业源可选 `client_secret_post`。不开启自动发现、隐式登录和组织角色同步。

浏览器授权通过一次性 `state` 和独立 HttpOnly Cookie 绑定。微信按平台网站应用协议扫码，其余模板附带 S256 PKCE。每步外部请求最多 10 秒，响应体最多 64 KiB。授权有效 5 分钟，返回站点后最多再保留 2 分钟，且不能超过原有效期。多实例部署需要会话粘性。令牌只在网关内短暂用于读取资料，绑定记录保存来源、标识摘要、显示提示和版本。只有 OIDC 与 Telegram 模板以签名身份令牌作为身份依据。实现参考 [OAuth 安全最佳实践](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.4.2.2)。

## 按职责授权后台工作

管理员进入「角色与权限」从示例建立角色，分别选择查看和操作。分配前确认成员、项目范围、到期时间、变更理由和登录凭据。成员重新登录，打开「授权工作台」，再次验证身份后使用获授能力。默认的「服务值班」可以查看渠道与模型状态并认领服务告警。成员仍用原身份访问项目。

资金复核可限定项目与单笔金额，不能复核本人提交或本项目的充值。项目范围只约束项目概况及资金复核，服务告警、模型、渠道等全站权限在分配时明确展示。渠道、模型均不允许改写地址、凭据、线路和定价。撤回授权或更改角色会令相关受托会话失效。角色回滚不恢复已撤销的授权。可在变更记录查看具体操作。

## 快速验证

使用本机测试二进制并设置 `NICEAPI_BIN`。以下命令只使用临时数据库和模拟服务，OAuth 测试不访问真实账号。

```sh
cargo test --locked auth::
node --test --test-concurrency=1 scripts/rust/identity.test.mjs scripts/rust/identity-github.test.mjs scripts/rust/identity-oauth.test.mjs scripts/rust/identity-automation.test.mjs
```

已安装 Playwright 和 Chromium 时，可在测试环境设置 `NICEAPI_CHECK_IDENTITY_UI=1`。可选变量 `NICEAPI_CHROMIUM` 用于指定 Chromium 可执行文件。请使用已嵌入当前前端资产的本机二进制。以下用例会在随机端口启动隔离数据库，完整走过模板撤回、申请与激活、协助找回和管理凭证轮换，不会连接实际部署。

```sh
node --test --test-name-pattern="desktop account lifecycle" scripts/rust/identity.test.mjs
```
