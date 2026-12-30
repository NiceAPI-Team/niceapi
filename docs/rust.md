# NiceAPI Rust 测试版

`v0.4.0-alpha.1` 把请求处理、路由、计费、后台任务和静态网页放进同一个原生进程。直接运行[免安装包](releases.md)即可。首页、工作台和后台共用域名，服务端按身份和项目核验权限。

## 启动与目录

| 目的 | Linux / macOS | Windows PowerShell |
| --- | --- | --- |
| 临时演示 | `./niceapi --demo` | `.\niceapi.exe --demo` |
| 独立实例 | `./niceapi` | `.\niceapi.exe` |
| 检查已启动的服务 | `./niceapi --health` | `.\niceapi.exe --health` |
| 检查持久库和账务 | `./niceapi --check` | `.\niceapi.exe --check` |
| 列出命令 | `./niceapi --help` | `.\niceapi.exe --help` |

默认监听 `127.0.0.1:4198`。演示进程只用内存与本机模拟服务。独立实例在当前目录下创建 `.niceapi`。首次启动的一次性口令显示在终端，创建管理员后失效。请将数据放在固定的本地可写目录，并限制终端日志的访问。

Rust 进程直接读取环境变量。`.env.example` 是变量清单，原生程序不会自动读取 `.env`。以下两段分别演示如何在当前终端改用 4280 端口和独立数据目录。执行后续维护命令时沿用相同设置。

```sh
export NICEAPI_PORT=4280
export NICEAPI_DATA="$HOME/niceapi-test"
./niceapi
```

```powershell
$env:NICEAPI_PORT = '4280'
$env:NICEAPI_DATA = Join-Path $HOME 'niceapi-test'
.\niceapi.exe
```

演示只接受回环地址，运行前请清除该终端中的 `NICEAPI_ORIGIN`。对外服务请配置 HTTPS 来源、反向代理、访问控制和备份。变量与具体步骤见[运维手册](operations.md)。容器默认发布到宿主机回环地址，使用专属的 `niceapi-rust-data` 卷，与原来的 Node 卷隔离。

## 从旧版升级

从旧 Rust 测试版或 Node v0.1.0-alpha.2 迁入时，建议先按[备份与恢复手册](backup.md)做一份可验证的备份，再停机复制。`--clone` 用于迁移当前实例。`--restore` 用于灾备，默认会暂停历史授权与部分自动处理。新版本会扩充数据库和计价字段，回退时请恢复原目录和对应的旧程序。

`--clone` 用于已升级到 SQLite v16 的 NiceAPI 数据目录，例如 [v0.1.0-alpha.2](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.1.0-alpha.2)。更早版本请先在独立副本中按旧版说明升至 v16。其他产品的数据库请用[离线迁入工具](migration.md)。

1. 备份旧实例并单独保管对应主密钥。在新目录解压 Rust 版，暂不启动。确保目标目录尚不存在。停流量，等待在途任务结束，记录待复核账单和余额，停止旧进程。
2. 在新程序目录运行以下命令，将示例路径换成旧数据目录。文件密钥模式会读取原 `master.key` 并写入新目录。若原来使用环境密钥，执行命令以及后续启动时均需提供同一个 `NICEAPI_MASTER_KEY`。不要把密钥本身写在命令参数里。
3. 用 `--check` 检查副本，启动后重新登录。抽查项目余额、订阅、密钥权限、历史请求和费用。先在隔离环境用测试密钥验证一条调用，确认无误后再切换流量。

```sh
./niceapi --clone /srv/old-niceapi/.data .niceapi
NICEAPI_DATA=.niceapi ./niceapi --check
NICEAPI_DATA=.niceapi ./niceapi
```

```powershell
.\niceapi.exe --clone 'D:\OldNiceAPI\.data' '.niceapi'
$env:NICEAPI_DATA = (Resolve-Path '.niceapi').Path
.\niceapi.exe --check
.\niceapi.exe
```

**副本做了什么。** 程序校验数据库、主密钥及账务，清除旧控制台会话与待绑定验证器，将未结调用转为待核对，停止原批次、定时发现和主动实测，搁置待生效调价与视频轮询，跳过等待中的通知，关闭项目在线支付。复核后按需重新开启。现有访问密钥、余额与授权会随数据复制，原实例应保持停止。

**回退。** 若尚未切流量，停止 Rust 实例，用原程序与原目录启动即可。已切流量的实例先隔离写入、备份新状态，并核对切换后的订单、扣款、访问密钥与权限。直接切回旧库会丢失这段时间的记录。请勿让两套服务共享数据库。

## 日常备份

```sh
./niceapi --backup ./snapshot-01
./niceapi --verify ./snapshot-01
./niceapi --restore ./snapshot-01 ./restored-01 /secure/original/master.key
NICEAPI_DATA=./restored-01 ./niceapi --check
```

备份目录不含主密钥。使用外置环境密钥时省略 `--restore` 的最后一个参数。`--restore` 只接受带清单的备份，目标必须为新目录。相比离线升级，恢复还会撤销未用邀请和好友推荐链接，暂停奖励与公开展示，详见[恢复注意事项](operations.md#在线备份与恢复)。

## 多节点部署

默认安装包使用本地 SQLite。开发和小型团队可沿用单机，多个进程不得共享同一 SQLite 目录。需要跨节点预算、限流与控制节点接管时，使用[独立的 SQL 包及迁入步骤](cluster.md)。多节点模式仍有每节点完整工作副本和单空间写入串行化的限制。

## 运行机制

- **请求与计费**。Axum 和 Tokio 处理 HTTP、流式响应和任务。SQLite 写入在线程内排队。最多 24 项或约 3 毫秒的短窗口共享一次事务，每项有独立保存点，提交成功后才回复。报表使用独立的只读连接。主库采用 WAL 和 `synchronous=FULL`。
- **线路选择**。先检查模型、协议、授权、可用性和容量，再按策略和近期观测值排序。输出开始前才允许安全切换。缺少结算用量或无法判断上游是否已受理时保留收据供人工复核。
- **网页**。`web/` 使用严格类型的 TypeScript、React、HeroUI、Basecoat 与 Tailwind CSS。构建后打包进可执行文件。二维码在本地生成，控制台和计费接口同源。入口脚本和按需加载的页面模块均打包在程序内。角色菜单只是入口，服务端独立校验操作权限。
- **兼容边界**。旧版 Node 的 `src/`、`public/`、`Dockerfile.node` 和 `compose.node.yaml` 供回归和旧版维护使用。管理员接口随网页升级。应用优先使用[对外合同](../gateway/openapi.json)。

## 性能对照

下表是 v0.2.0-alpha.1 的历史基线，不能据此推断 v0.3 当前版本的吞吐。

Windows x64，Intel Core i7-11800H，Node.js 24.19.0 与 Rust release 构建。两个进程从同一个 v16 测试库各自复制，连接同一个本机模拟上游。并发 8，JSON 和 SSE 每种模式分别预热 40 次，再各测三轮，每轮 500 次，轮换两个进程的测量顺序。吞吐取总成功请求数除以总时间，延迟使用三轮合并样本。

| 指标 | Node v0.1.0-alpha.2 | Rust v0.2.0-alpha.1 |
| --- | ---: | ---: |
| JSON 请求 / 秒 | 394.55 | 498.96 |
| JSON 完成 P50 / P95 / P99，毫秒 | 19.88 / 27.06 / 30.16 | 15.66 / 23.90 / 35.08 |
| SSE 请求 / 秒 | 300.38 | 466.39 |
| SSE 首个内容 P50 / P95，毫秒 | 22.51 / 29.31 | 10.70 / 15.45 |
| SSE 完成 P50 / P95 / P99，毫秒 | 25.98 / 33.94 / 40.13 | 16.83 / 24.03 / 28.31 |
| 测试开始时工作集，MiB | 71.19 | 7.81 |
| 测试结束时工作集，MiB | 126.33 | 15.09 |
| 含预热的请求数 / 失败数 | 3,080 / 0 | 3,080 / 0 |
| 结算合计 / 剩余预留，USD | 0.140448 / 0 | 0.140448 / 0 |

本次 Rust 的 JSON P99 慢 4.92 毫秒。两种模式的吞吐和流式首内容均有改善。工作集是单次进程快照，峰值未知。测试未包含真实厂商、跨网延迟、磁盘竞争和长期负载，不能将结果外推为生产容量或与其他网关的排名。

[原始 JSON](bench/rust-0.2.0-alpha.1-win32-x64.json) · [旧版历史记录](benchmark.md)

在源码目录运行以下命令复测。测试会创建临时数据库和本机上游。

```sh
npm ci --prefix web
npm run build:rust
npm run bench:rust -- --n=500 --c=8 --rounds=3
```
