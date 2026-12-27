<p align="center"><img src="public/mark.svg" width="76" height="76" alt="NiceAPI"></p>
<h1 align="center">NiceAPI</h1>
<p align="center"><strong>一个模型名，按需切换多条线路。</strong><br>为开发者和团队打造的轻量自托管 AI 网关</p>
<p align="center">
  <a href="https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.1.0-alpha.2"><strong>下载 v0.1.0-alpha.2</strong></a> &nbsp;·&nbsp;
  <a href="#快速体验">本机演示</a> &nbsp;·&nbsp;
  <a href="#接入自己的模型">接入模型</a> &nbsp;·&nbsp;
  <a href="docs/api.md">接口手册</a> &nbsp;·&nbsp;
  <a href="docs/migration.md">从 New API 迁移</a> &nbsp;·&nbsp;
  <a href="README.en.md">English</a>
</p>

接入 OpenAI、Anthropic 或 Gemini 后，让应用一直使用同一个模型名。你可以在控制台切换供应商、模拟故障、调整价格、限制支出，再按请求编号查清每一笔费用。

<picture>
  <source media="(max-width: 540px) and (prefers-color-scheme: dark)" srcset="brand/cover-mobile-dark.png">
  <source media="(max-width: 540px)" srcset="brand/cover-mobile.png">
  <source media="(prefers-color-scheme: dark)" srcset="brand/cover-dark.png">
  <img src="brand/cover-light.png" width="100%" alt="NiceAPI 站点首页，切换低延迟、高速度和低成本，查看不同的线路选择示例">
</picture>

<p align="center"><a href="brand/desk.png">工作台</a> &nbsp;·&nbsp; <a href="brand/profile.png">个人中心</a> &nbsp;·&nbsp; <a href="brand/wallet.png">钱包</a> &nbsp;·&nbsp; <a href="brand/rewards.png">邀请与奖励</a></p>
<p align="center"><a href="brand/simulator.png">路由模拟</a> &nbsp;·&nbsp; <a href="brand/price-board.png">定价台</a> &nbsp;·&nbsp; <a href="brand/insights.png">用量分析</a> &nbsp;·&nbsp; <a href="brand/status.png">访客状态页</a></p>

> **Alpha 测试版** · 单进程、内置 SQLite，运行时无需安装 npm 包、前端构建工具或 Redis。适合单机试用和团队内测。请使用独立目录和测试数据，接入真实上游前阅读[运行限制](#运行限制)。

## 快速体验

**免安装包**附带 Node.js 运行时。先在 [Releases](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.1.0-alpha.2) 选择对应平台，按[校验说明](docs/releases.md)核对 `SHA256SUMS`，再完整解压。

| 平台 | 选哪个包 | 本机演示 | 使用自己的数据 |
| --- | --- | --- | --- |
| [Windows](docs/windows.md) | x64 或 ARM64，`.zip` | 双击 `NiceAPI-Demo.cmd` | 双击 `NiceAPI.cmd` |
| Linux（glibc） | x64 或 ARM64，`.tar.gz` | `./niceapi demo` | `./niceapi start` |
| macOS | Apple 芯片选 ARM64，Intel 选 x64 | `./niceapi demo` | `./niceapi start` |

**从源码体验**需要 Node.js 24.14 或更新的 24.x，运行以下命令即可。

```sh
git clone https://github.com/NiceAPI-Team/niceapi.git
cd niceapi
node scripts/demo.js
```

打开终端显示的地址，默认是 [127.0.0.1:4199](http://127.0.0.1:4199/)。无需注册或厂商密钥。示例请求只发往本机模拟上游，退出后数据清空。本机用户能以演示管理员身份进入，请勿输入真实凭据或对外开放演示端口。 点击首页的「进入演示」即可打开工作台。

### 找到你每天会用的功能

![工作台，可切换项目、打开常用入口、核对最近请求和项目余额](brand/desk.png)

| 想做什么 | 从哪里开始 |
| --- | --- |
| 接入前看价格，查一把密钥的剩余额度 | 首页的「模型目录」和「接入指南」。查询只访问本站，后台模型和采购价默认保密。 |
| 每次登录直接打开常用工具 | 「个人中心」设置起始页、默认项目、常用入口、侧栏、主题和动效。在「模型广场」点星标，回工作台直接试用。 |
| 弄清预算、余额和套餐如何扣费 | 「钱包」分别列出余额、预留、月预算与套餐。可查流水、兑换额度、申请充值，或预览后用项目余额购买套餐。 |
| 邀请新用户并发放奖励 | 「邀请与奖励」可签到、分享链接、查看进度，确认后把个人奖励转入项目。好友注册独立项目，经审核才生效。 |

演示已开启示例活动。真实实例的公开目录、充值、成员自购和奖励均需管理员主动开启。详见[工作区与钱包指南](docs/workspace.md)。

<details>
<summary>查看手机端的个人中心、钱包和奖励日历</summary>

<p align="center">
  <img src="brand/profile-mobile.png" width="31%" alt="手机端个人资料与快捷入口">
  <img src="brand/wallet-mobile.png" width="31%" alt="手机端项目钱包与当月收支">
  <img src="brand/rewards-mobile.png" width="31%" alt="手机端个人奖励余额与签到日历">
</p>

</details>

### 从一次请求开始

1. **先发一条消息。** 在「体验台」生成演示密钥，勾选另一个模型，预检费用后同时发送两条流式请求。点开收据查看输入、输出和缓存分别花了多少。
2. **让一条线路离线。** 进入「模型与定价」，点击线路数量，模拟停用当前首选。尝试缩短首字目标或提高生成速度要求，观察候选顺序与估算成本。模拟不影响在线请求。
3. **试一份新价表。** 修改模型的缓存单价，在发布前回放最近 7 天的相同用量。切到「用量分析」，比较费用、响应速度、缓存与错误分布。

<details>
<summary>继续试用媒体、批处理和团队额度</summary>

- 在「接口调试」选择 `sample/transcription`，从本地选择一段测试音频。预检不会上传文件，点击发送会获得模拟结果。
- 在「体验台 → 批处理」生成演示密钥，填入示例后上传。预览金额，确认三条请求，再下载 JSONL，按每行请求编号核对收据。
- 在「项目与成员」启用预付余额，在「钱包」发放或兑换额度，观察余额和月度支出上限如何分别生效。

</details>

## 接入自己的模型

已有 New API 站点可以先阅读[只读迁移指南](docs/migration.md)。可从 SQLite 备份或 JSON 整理渠道、模型映射和待核对的价格建议。迁入的渠道默认停用，模型保留为草稿。

从源码运行时，在项目根目录执行以下命令。

```sh
node src/main.js
```

初次运行会在终端显示一次性初始化口令。从首页进入「初始化工作区」，或直接打开 [控制台](http://127.0.0.1:4198/#login)，设置管理员账号和至少 12 个字符的密码。Windows 也可以双击 `NiceAPI.cmd`，该脚本会读取存在的 `.env` 文件。

1. 在「上游渠道」选择预设或填入兼容服务的 Base URL 和 API Key。只读取模型列表的检测不代表模型推理成功。
2. 在「模型与定价」填写别名、上游模型和售价。可按百万 Token、按请求、按规格或明确免费。只有成本优先策略必须填写每条线路的成本。
3. 创建项目密钥，保存只出现一次的原文。把现有客户端的 Base URL 设为 `http://127.0.0.1:4198/v1`，模型改为上一步的别名。
4. 通过体验台或 [SDK](docs/api.md#最小示例) 验证实际返回内容、用量与账单。连接真实厂商后，推理请求会产生实际费用。

```sh
# 将 NICEAPI_KEY 设置为新建的访问密钥，替换模型名
curl http://127.0.0.1:4198/v1/chat/completions \
  -H "Authorization: Bearer $NICEAPI_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"my-chat","messages":[{"role":"user","content":"你好"}],"max_tokens":120,"stream":true}'
```

数据默认位于 `.data/`。**数据库与主密钥缺一不可。** 首次部署先备份 `master.key`，或在首次启动前用独立密钥管理系统提供 `NICEAPI_MASTER_KEY`。外网访问需要显式设置 `NICEAPI_ORIGIN`，并在可信反向代理上启用 HTTPS。详见[运维手册](docs/operations.md)。

### 从源码构建容器

```sh
docker compose up -d --build
docker compose logs gateway
```

默认只向本机开放 4198 端口。初始化口令属于敏感信息，限制容器日志访问。容器卷为 `niceapi-data`，请勿将同一数据目录挂载到两个在线写入实例。

## 网关如何处理请求

| 环节 | 行为 |
| --- | --- |
| 接入 | 同一个对外模型名下可绑定多个上游账号，按线路选择原生协议，或者在 [Chat 与 Responses 之间转换](docs/api.md#chat-与-responses-双向转换)。 |
| 选路 | 先核对模型能力、授权和可用容量，再按首字时间、生成速度、负载或采购成本选择线路。可在客户端[按次指定偏好](docs/api.md#按次选择路由偏好)。 |
| 预算 | 预检会指出是哪条日、周、月或累计上限生效。请求可绑定[价表版本和费用上限](docs/api.md#费用保护和请求能力)。切换供应商不会临时改掉用户单价。 |
| 结算 | 查看每次尝试和最终用量。断线时凭[请求编号或幂等标识](docs/api.md#断线后查收据)找回收据。缺少最终用量的记录会进入人工核对。 |

<details>
<summary>按角色查看完整功能与文档</summary>

| 参与者 | 任务 | 实际行为 |
| --- | --- | --- |
| 应用开发者 | 接入与调试 | [Chat / Responses 双向转换](docs/api.md#chat-与-responses-双向转换)、查询授权模型和费率，调用前预检，双模型多轮对比，调试原生协议与文件上传，复制 cURL、Python、Node.js 或 PowerShell 示例。 |
| SDK 开发者 | 导入与对账 | 下载 OpenAPI 3.1.1，搜索请求参数和响应格式。按[原请求或幂等标识找回收据](docs/api.md#断线后查收据)，查询原始用量、退款与净实付。 |
| 离线评测与数据处理 | [异步批处理](docs/batches.md) | 按行输入或用 SDK 上传 JSONL，预览整批金额、限制价格、跨会话取回结果、取消剩余请求、导出从未受理的行。 |
| 分析与财务人员 | [用量分析与退款](docs/insights.md) | 项目、密钥、渠道、模型和接口联动。对比费用、质量分位、时段高峰、缓存读写和错误分布。按到账或原请求核对退款。 |
| 多模态应用 | 媒体与文本服务 | [异步视频与规格计费](docs/tasks.md)、图像生成与编辑、语音合成、转写与翻译、[Gemini 与 OpenAI 向量](docs/api.md#向量接口)、重排、内容审核和文本补全。 |
| 项目管理员 | 访问和数据保护 | 限制允许的渠道和来源网段、识别并替换常见敏感文本、限定无状态调用、设置密钥轮换过渡期和提前停用。 |
| 渠道管理员 | 自动调度 | 依照首字 P90、持续生成速度 P10、错误率和并发决定是否降级。可设置观测窗口、最少样本、探索流量和无达标线路时的行为。可选[本次首字等待上限](docs/api.md#首字等待上限)，纯文本流式对话卡住时切换备用。 |
| 值班人员 | [备用线路主动实测](docs/operations.md#主动实测) | 选择仅手动或定时、空闲时优先、流式或非流式。逐线路限制次数和采购预算。可选用近期实测补充调度样本，真实请求优先。 |
| 渠道管理员 | [账号组与目录检查](docs/operations.md#账号组和上游目录) | 批量增加独立账号，按原权重拆分或设置备用。逐个检查模型目录，自动对比新增和缺少的标识。 |
| 价格管理员 | [定价台](docs/pricing.md) | 按行修改单价、批量调幅、按目标毛利推算、检查倒挂、近 7 天回放、定时发布、整批撤回。支持缓存、长上下文和规格价。 |
| 项目负责人 | [控制支出](docs/subscriptions.md) | 叠加日、周、月和累计上限。按项目共享、每个密钥、单模型和订单分别设限。预检会指出限制来源和当前周期截止时间。另有项目有效期、模型授权、并发与频率限制。 |
| 运营人员 | 套餐与对账 | [套餐模板和续期](docs/subscriptions.md)、分时重置、余额补差、一次性项目邀请、单次兑换码、额度流水、人工核对、部分退回、筛选后的 CSV 和审计。 |
| 维护人员 | 定位异常 | 查看每次尝试和真实上游标识，观察切换成功率、冷却、预算和异常提示。[告警事件](docs/operations.md#告警处理和签名通知)支持认领、静默、自动恢复和可选签名投递，另有存活检查、受保护指标与在线备份。 |
| 服务运营者 | [访客状态页](docs/operations.md#访客状态页) | 自选对外名称，展示日成功率、首字 P90、计划维护和故障更新。支持网页、JSON 和 Atom 订阅。 |
| 所有成员 | [工作台与个人中心](docs/workspace.md) | 查看最近收据，收藏模型，设置余额、预算、套餐和密钥到期提醒，按账号保存界面偏好。 |
| 管理员 | 站点与运营 | 预览和发布首页，配置充值渠道、扣费顺序、套餐售价、签到奖励、推荐条件和月奖励上限。 |
| 所有成员 | 保护账号 | 验证器扫码绑定、一次性恢复码、查看并退出其他登录设备。 |

</details>

### 为什么会选中这条线路

![路由模拟，基于本地演示库](brand/simulator.png)

「模型与定价 → 路由模拟」用同一组观测并排比较八种策略。尝试更长的输出、限制到某个项目或密钥、勾选能力需求、模拟首选渠道故障。试调目标后，可以带入模型编辑器复核，只有确认发布才会生效。管理员还可允许应用[按次选择路由偏好](docs/api.md#按次选择路由偏好)。

先排除协议不兼容、停用、权重为零、处于冷却期或达到容量上限的渠道。对于智能择优，优先考虑达标线路，再看优先级。调度估算等待首字和生成回答所需的时间，并考虑当前负载及失败率。少量探索流量用于更新可选线路的观测值。尚无可靠样本时使用权重，界面会指出样本不足。另有低延迟、生成速度、成本、会话亲和、负载均衡和权重策略。

「达标后选低价」先检查服务质量，再从同档线路中按预计采购成本选取。每条线路可以声明上下文和输出长度上限，以及不支持的工具、图片、结构化输出等能力。调用方也可以[指定价表版本和本次费用上限](docs/api.md#费用保护和请求能力)。

一次请求只尝试同一渠道一次。已输出的流不会接入另一条回答。连接超时或响应中断时，如果供应商是否实际消耗不明确，保留可核对的预留。真实用量缺失时不直接拿预估值扣款。

## 运行限制

这是独立开发的早期版本，适合在单机和受控团队中试用。多协议转换只覆盖[文档列明的范围](docs/api.md)。上游服务随账号、地域和版本变化，上线前请用自己有权使用的模型执行小额验证。默认只记录站内额度。可选的 [Stripe Checkout](docs/workspace.md#可选的-stripe-checkout) 仅做过本机模拟验证，未实测真实收款。退款和争议需另行处理。项目尚未通过独立安全审计，也不提供多机共享写入能力。

[设计依据](docs/research.md)给出 New API 源码位置和用户反馈样本。[本机对照记录](docs/benchmark.md)列出相同输入下的串行、并发和流式测量，包括原始数据与局限。 同一浏览器直接打开用量概览和钱包，Alpha.2 的静态资源传输量比 Alpha.1 分别减少 86.1% 和 81.5%。详见[工作区测量方法](docs/benchmark.md#工作区资源量)。

## 测试反馈

- 查看[版本变更](CHANGELOG.md)和[已知反馈](https://github.com/NiceAPI-Team/niceapi/issues)。报告问题时请注明版本、平台、接口和最小复现步骤，使用合成数据，参见[反馈指南](CONTRIBUTING.md)。
- 涉及凭据、越权或用户数据的情况，请使用[私密报告渠道](SECURITY.md)。请勿在公开 Issue 上传真实请求、账单、密钥、备份或完整日志。

## 开发与验证

<details>
<summary>查看测试命令、浏览器检查和 SDK 兼容性验证</summary>

```sh
npm test
npm run smoke
npm run bench -- --n=500 --c=8 --history=20000
node scripts/backup.js create
node scripts/backup.js verify
```

测试使用本机模拟服务。可选浏览器检查需要当前 Node 环境能加载 `playwright` 和 Chromium。运行 `npm run test:ui` 检查真实点击流程，或 `node scripts/browser.cjs home models channels logs` 导出亮色、暗色和移动端截图到 `artifacts/`。

`npm run test:clients` 使用三家官方 Node SDK 通过 HTTP 调用本机临时网关，网关仅连接回环地址上的测试服务。测试环境需能加载 `openai@7.82.1`、`@anthropic-ai/sdk@1.25.0` 和 `@google/genai@3.12.0`，可在独立目录安装并设置 `NODE_PATH`。这些包不参与部署。检查覆盖模型发现、普通及流式响应、计数和媒体上传。真实上游的权限、价格、模型能力及网络延迟需要另行验证。

`test/contract.test.js` 对下载到的每个 OpenAPI 操作实际发起本机 HTTP 调用。若独立测试环境能加载 `@apidevtools/swagger-parser@12` 和 `ajv@8`，设置 `NICEAPI_VALIDATE_OAS=1` 可额外验证规范与请求响应样本。

核心代码位于 [src](https://github.com/NiceAPI-Team/niceapi/tree/main/src)，控制台位于 [public](https://github.com/NiceAPI-Team/niceapi/tree/main/public)，[品牌文件](brand/README.md)包含标志、矢量版本和使用说明。验证器设置和好友邀请按需加载本地的 [MIT 二维码组件](THIRD_PARTY_NOTICES.md)。

</details>
