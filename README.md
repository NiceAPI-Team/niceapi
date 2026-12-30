<p align="center"><img src="web/brand/01-Logo/mark.svg" width="76" height="76" alt="NiceAPI"></p>
<h1 align="center">NiceAPI</h1>
<p align="center"><strong>让每一次调用，都更好。</strong><br>给个人、团队和平台运营者的自托管 AI 网关</p>
<p align="center">
  <a href="https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.4.0-alpha.1"><strong>下载 Rust 测试版</strong></a> &nbsp;·&nbsp;
  <a href="#快速体验">本机演示</a> &nbsp;·&nbsp;
  <a href="#接入自己的模型">接入模型</a> &nbsp;·&nbsp;
  <a href="docs/api.md">接口手册</a> &nbsp;·&nbsp;
  <a href="docs/rust.md">升级与性能</a> &nbsp;·&nbsp;
  <a href="README.en.md">English</a>
</p>

应用只需记住一个模型名。NiceAPI 按最近的首字延迟、输出速度、成本和可用性选择线路，保留每次尝试和实际扣费的收据。运营者可以回放一周用量，先看新价格会带来什么变化，再决定是否发布。

<picture>
  <source media="(max-width: 540px)" srcset="brand/rust/home-mobile.png">
  <img src="brand/rust/home.png" width="100%" alt="NiceAPI 首页与交互式路由演示">
</picture>

<p align="center"><a href="brand/rust/work.png">工作台</a> · <a href="brand/rust/rank.png">项目模型榜</a> · <a href="brand/rust/compare.png">模型对比</a> · <a href="brand/rust/studio.png">并排对话</a> · <a href="brand/rust/search.png">快捷搜索</a> · <a href="brand/rust/wallet.png">钱包</a> · <a href="brand/rust/admin.png">运营总览</a> · <a href="brand/rust/routing.png">选线预演</a> · <a href="brand/rust/agreement.png">项目协议价</a> · <a href="brand/rust/convert.png">单价换算</a></p>

> **v0.4.0-alpha.1** 为公开测试版。默认 Rust 包内置网页与 SQLite，解压即可启动。另提供 Linux x64 的 [PostgreSQL / MySQL 版](docs/cluster.md)。请使用独立数据目录，先核对上游兼容性和账单。旧版用户从[升级步骤](docs/rust.md#从旧版升级)开始。

## 这版可以先试什么

| 想完成的事 | 从这里开始 |
| --- | --- |
| 让同事帮忙值班 | 从[角色与权限](docs/identity.md#按职责授权后台工作)分配有期限的职责，成员在[独立工作台](brand/rust/duties.png)操作 |
| 按实际用量定价 | 用[条件计费](docs/conditional-pricing.md)组合上下文、缓存和推理量，分别试算整笔换价与超出部分加收 |
| 迁入一批现有成员 | [离线转换](docs/migration.md#成员和余额)后核对[逐人余额](brand/rust/member-import.png)，保留复核和防重流程 |
| 在资料中找原文 | 用[文档检索](docs/library.md)在本站查找中英文段落，可复制原文、文件 ID 和接入示例 |
| 为项目统一限制 | 在[规则包库](brand/rust/packages.png)选择场景，先看影响，再[预演发布](docs/extensions.md#规则包库) |

## 快速体验

在 [Releases](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.4.0-alpha.1) 选择对应架构，按[下载指南](docs/releases.md)核对 `SHA256SUMS`，完整解压。浏览器打开 [127.0.0.1:4198](http://127.0.0.1:4198/)，点击「登录」选择体验身份。

| 平台 | 安装包 | 本机演示 | 独立实例 |
| --- | --- | --- | --- |
| [Windows](docs/windows.md) | x64 或 ARM64，.zip | 双击 `NiceAPI-Demo.cmd` | 双击 `NiceAPI.cmd` |
| Linux | x64 或 ARM64，.tar.gz | `./niceapi demo` | `./niceapi` |
| macOS | Apple 芯片选 ARM64，Intel 选 x64 | `./niceapi demo` | `./niceapi` |

演示使用本机模拟上游和内存数据库，按 Ctrl+C 退出后清空。本机其他用户也能以管理员身份进入。请勿使用真实凭据或将演示端口开放给他人。

### 试用时可以从四个问题开始

1. **短回答和长回答，该选同一个模型吗？** 以个人身份打开「模型广场」，查看项目实测，改变输出长度。先比较预计耗时和费用，再进入[双栏对话](brand/rust/studio.png)。按 `Ctrl + K` 或 `⌘ K` 搜索模型，到「复制模型名」按回车。工作台可以复制根地址或完整调用地址，接入检查不发推理请求。
2. **某个项目为什么变慢了？** 以管理员身份在「运营总览」从项目追到模型和线路，展开重试记录与收据。在「智能路由」拖动预演上限，比较短问答与长文的预计耗时，再模拟首选线路不可用。可指定上次使用的线路，预演[何时沿用、何时切换](docs/operations.md#同一会话优先沿用线路)。
3. **给一个团队优惠，会影响其他项目吗？** 在「定价中心」试算[缓存、分时、长上下文和服务档位](docs/pricing.md)。预览[项目协议价](brand/rust/agreement.png)，检查历史费用和成本缺口后再确认。也可[对比 OpenRouter 与 LiteLLM 报价](docs/price-sync.md)，或[按采购成本加价、粘贴表格](docs/price-bulk.md)。
4. **采购报价按人民币每千 tokens，应该怎样填？** 在「单价换算」选择币种、单位和汇率，再按目标毛利率或成本加价率生成美元单价。[查看换算示例](docs/price-convert.md)

切换到团队成员或只读身份查看不同的项目、权限和账单。试用数据来自本机模拟，实际站点的项目统计只使用自己的请求样本。

<picture>
  <source media="(max-width: 540px)" srcset="brand/rust/work-mobile.png">
  <img src="brand/rust/work.png" width="100%" alt="个人工作台与项目用量">
</picture>

<details>
<summary>查看后台、模型对比和个人钱包</summary>

![运营总览与管理员导航](brand/rust/admin.png)
![同一用量下比较模型](brand/rust/compare.png)
![个人钱包与套餐](brand/rust/wallet.png)

</details>

## 接入自己的模型

启动独立实例后，在本机使用终端显示的一次性口令创建管理员。数据默认写到当前目录的 `.niceapi`，请单独保管主密钥。已有 New API 站点可用[本地迁入向导](docs/diagnostics.md)检查脱敏表格，或用[离线转换器](docs/migration.md)生成停用的渠道和模型草稿。

1. 在「上游渠道」添加自己有权使用的服务，在「模型管理」绑定实际模型、对外别名、候选线路与计价方式。
2. 在「项目与预算」设置授权和额度，创建受限的「访问密钥」。上游凭据只交给网关，应用使用 `nk_` 开头的访问密钥。
3. 将应用的 Base URL 指向 `http://127.0.0.1:4198/v1`。先用以下命令查询授权模型，调用真实上游可能产生费用。

```sh
curl -fsS http://127.0.0.1:4198/v1/models -H "Authorization: Bearer $NICEAPI_KEY"
```

[首个请求](docs/api.md#最小示例)会先预估费用，再带上价表版本、适用时段与本次支出上限。完整的 [OpenAPI 文件](gateway/openapi.json)也可从实例的 `/openapi.json` 获取。

### 使用容器

```sh
docker compose up -d --build
docker compose logs gateway
```

默认仅映射本机 4198 端口，使用独立的 `niceapi-rust-data` 卷。日志含首次初始化口令，请限制访问。对外服务前配置 HTTPS 反向代理、固定来源和备份，详见[运维手册](docs/operations.md)。

## 功能与边界

| 场景 | 入口 |
| --- | --- |
| 更多接入 | [Vertex AI、Bedrock、Dify、Coze](docs/extensions.md#上游渠道) · [可灵与 MJ 任务](docs/tasks.md) · [易支付 V2](docs/finance.md#易支付-v2) |
| 使用指南 | [通行密钥](docs/passkeys.md) · [旧站报价迁入](docs/price-sync-newapi.md) · [上下文压缩](docs/compaction.md) · [独立搜索与网页提取](docs/search-tools.md) |
| 版本速览 | [0.3 工作流](docs/gateway-alpha3.md) · [功能对照与已知差距](docs/coverage.md) |
| 开发接入 | [HTTP、Responses WebSocket、Messages 与 Gemini](docs/api.md) · [Realtime 语音会话](docs/realtime.md) · [媒体与视频](docs/tasks.md) · [JSONL 批处理](docs/batches.md) |
| 运营与路由 | [学习常用输出长度](docs/operations.md#智能选路) · [线路观测](docs/operations.md#主动实测) · [站外状态](docs/status-external.md) · [上游余额](docs/vendor-balances.md) · [渠道管理和请求规则](docs/extensions.md) · [运行诊断](docs/diagnostics.md) |
| 个人与团队 | [个人空间、签到与邀请](docs/workspace.md) · [密钥用量](docs/key-usage.md) · [查询页预览](brand/rust/usage.png) · [提醒](docs/site-reminders.md) · [站点与公告](docs/site.md) · [注册与身份](docs/identity.md) · [报表凭据](docs/identity-automation.md) |
| 计价与资金 | [集中定价](docs/pricing.md) · [导入公开报价](docs/price-sync.md) · [批量调价](docs/price-bulk.md) · [套餐](docs/subscriptions.md) · [钱包与复核](docs/finance.md) · [用量退款](docs/insights.md) |
| 迁入与恢复 | [旧版 NiceAPI](docs/rust.md) · [New API 配置](docs/migration.md) · [报价迁入预览](brand/rust/migration.png) · [备份、验证和恢复](docs/backup.md) |

- 每个 SQLite 数据目录只运行一个进程。多节点模式需要外部数据库，先按[部署手册](docs/cluster.md)验证容量和接管。插件中心只加载受限的声明式规则。专属接口按各章节列出的范围支持。
- 充值与奖励默认关闭。钱包以 USD 记录内部额度。Stripe、Creem 和易支付 V2 流程用本地模拟事件验证，真实支付、拒付、税费及外部账单需另行核对。此测试版尚未经独立安全审计。
- [本机对照测试](docs/rust.md#性能对照)列出了两个版本的吞吐、尾延迟、内存、失败数和结算差异。它只测网关与本地模拟上游，不能预测真实厂商速度。

## 开发与验证

源码构建使用稳定版 Rust、C/C++ 构建工具和 Node.js 24.14+ 的 24.x。服务端使用 Axum、Tokio 与 rusqlite，控制台使用 TypeScript、React、HeroUI 和 Basecoat。运行发行包无需安装构建工具。

```sh
git clone https://github.com/NiceAPI-Team/niceapi.git
cd niceapi
npm ci --prefix web
npm run check:rust -- --release
./target/release/niceapi --demo
```

`npm run check:rust` 检查生成文件、类型、前端构建、格式、Clippy、Rust 单元测试和启动真实进程的接口测试。Windows 使用 `.\target\release
iceapi.exe --demo`。更多命令见[开发说明](CONTRIBUTING.md)。

旧的 Node 实现保留在 `src/` 和 `public/`，`npm start`、`npm test` 和根目录 `package.json` 的版本仍对应 [v0.1.0-alpha.2](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.1.0-alpha.2)。Rust 发行版本以 [Cargo.toml](Cargo.toml) 为准。

[更新日志](CHANGELOG.md) · [提交反馈](CONTRIBUTING.md) · [私密安全报告](SECURITY.md) · [第三方声明](THIRD_PARTY_NOTICES.md) · [设计与调研](docs/research.md)
