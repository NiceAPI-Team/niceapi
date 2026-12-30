# 共享数据库与多节点部署 · Alpha

单机仍使用 SQLite，默认包不加载数据库驱动。需要多台网关共享密钥、预算和请求时，Linux x64 可下载名称带 `-sql` 的包。其他平台用 `npm ci --prefix web && npm run build --prefix web && cargo build --release --locked --features sql-store`，Docker 用 `docker build --build-arg NICEAPI_FEATURES=sql-store -t niceapi:sql .`。标准包检测到外部数据库参数会拒绝启动。

## 接入

在空的专用数据库中给服务账号建表、建索引及读写权限。支持 PostgreSQL 和 MySQL 8 InnoDB。各节点的版本、部署密钥、对外来源、上游白名单和代理信任范围应一致。在部署平台的 Secret 管理中设置以下变量，避免把真实地址、口令或密钥写进脚本和代码库。

| 环境变量 | 内容 |
| --- | --- |
| `NICEAPI_DATABASE_URL` | `postgres://user:PASSWORD@db.example/niceapi` 或 `mysql://user:PASSWORD@db.example/niceapi`。用户名和密码需进行 URL 编码 |
| `NICEAPI_MASTER_KEY` | 首次部署使用随机 32 字节的无填充 Base64URL，迁入使用原主密钥。单独备份，所有节点一致 |
| `NICEAPI_DATABASE_SCOPE` | 默认 `niceapi`，同一逻辑站点相同。限 1–48 位小写字母、数字、下划线或连字符 |
| `NICEAPI_NODE_ROLE` | `control` 运行用户界面、管理、支付回调、后台任务及转发；`relay` 只转发；`standby` 等待接管控制节点 |

先启动一个 control，再启动 relay。在负载均衡器上只将 `/v1/`、`/v1beta/`、`/mj/` 发往转发池。其余请求发往当前控制节点。各节点用 `/healthz` 探活，检查会访问数据库。待机节点在接管前不监听，部署平台需要允许等待。优雅退出后可及时交接；异常退出后租约约 45 秒到期，待机节点每 4 秒尝试接管。失去租约的旧进程不能恢复写入，需由服务管理器重启。运行诊断中可看到存储引擎、在线转发节点数和数据版本。

默认要求验证数据库 TLS 证书和主机名。内部 CA 使用 PostgreSQL 的 `sslrootcert` 或 MySQL 的 `ssl-ca` 指定本机证书路径。仅回环地址的隔离测试可显式传 `sslmode=disable` 或 `ssl-mode=disabled`。请勿在日志、工单和截图中粘贴连接串。

## 从单机迁入和回退

1. 停止接单、清空在途请求，备份原数据并保存主密钥。停止旧站后使用相同版本的 SQL 包与上述配置运行 `niceapi --sql-import <原数据目录>`。仅接受已停机的 v16 数据库和未初始化的目标空间。备份包应先用 `--restore` 恢复到新目录。
2. 运行 `niceapi --check`，启动控制节点。迁入会注销旧会话并暂停计划和收款等敏感动作，检查钱包、待核对记录、渠道、订单和任务再对外开放。保留原目录，禁止新旧站同时收款。
3. 运行 `niceapi --backup <新备份目录>` 后用 `niceapi --verify <新备份目录>` 核对。备份包为可恢复到 SQLite 的完整敏感数据，单独加密保管。回退前停流并完成对账，按备份文档恢复到新目录。切勿直接启动已落后的旧副本。

## 数据语义与边界

数据库主表 `niceapi_v1_meta` 与 `niceapi_v1_rows` 保存版本和逐行加密的数据。每个节点运行临时 SQLite 工作副本，主库行锁串行化同一空间的读写，按版本只拉取和提交变更行。上游调用在事务外执行。预留提交成功才允许转发；断连时不自动重放未经确认的写入。其他在线节点仍持有的请求不会因为控制节点重启被强行结算，失去归属的在途请求转入人工核对。

这是优先保障一致性的测试版。每个节点需容纳完整工作副本，临时目录需可写并妥善保护。冷启动和备份需要读取全量数据。请求准入、并发、预算、幂等、账单共享，实时网络采样和进程内保护独立。建议节点与数据库同地域，写入吞吐受单空间互斥和数据库往返时间限制，多节点主要用于转发扩容与故障交接。独立数据库仍需自行做高可用和备份。上线前针对真实规模压测。

隔离验证用 `NICEAPI_TEST_SQL` 指向可丢弃数据库，`NICEAPI_BIN` 指向 SQL 包后运行 `node --test scripts/rust/cluster.mjs`。设置 `NICEAPI_TEST_FAILOVER=1` 额外执行强制退出接管测试。验证会在随机测试空间中留存测试数据。
