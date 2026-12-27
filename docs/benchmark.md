# 本机对照记录

2026 年 12 月 27 日，对照 [NiceAPI 0ee9823](https://github.com/NiceApi-Team/niceapi/tree/0ee9823a35ee37bb724993735495b007ff2cbd30) 与 [New API v1.0.0-rc.53](https://github.com/QuantumNous/new-api/releases/tag/v1.0.0-rc.53) 的 Windows x64 官方发行包。对照版本与[研究记录](research.md)阅读的 main 分支快照不同。结果只适用于本次 Windows 单机、SQLite、短固定答案和本地模拟服务的组合。

## 如何解读

下表每个单元格是三轮各自指标的中位数。时间单位为毫秒，从客户端发起 HTTP 请求到读取完整响应体，流式一栏也包含整个回答。工作集取测试结束时进程的单次快照，单位 MiB，不等于峰值或空闲内存。原始结果包括不经过网关的对照和每轮耗时。

| 请求 / 并发 | 网关 | 成功请求/秒 | P50 | P95 | P99 | 结束工作集 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [普通 / 1](bench/serial.json) | NiceAPI | 66.78 | 15.89 | 20.12 | 24.35 | 72.36 |
| 普通 / 1 | New API | 65.63 | 15.37 | 26.41 | 32.54 | 86.71 |
| [普通 / 8](bench/baseline.json) | NiceAPI | 312.41 | 24.59 | 35.46 | 39.67 | 75.38 |
| 普通 / 8 | New API | 77.13 | 16.63 | 532.33 | 1267.41 | 91.26 |
| [流式 / 8](bench/sse.json) | NiceAPI | 253.21 | 30.14 | 41.25 | 53.82 | 90.93 |
| 流式 / 8 | New API | 76.50 | 26.21 | 464.06 | 1258.28 | 89.44 |

每个网关正式测量 3,750 次，客户端校验错误均为 0。串行吞吐相近。并发 8 时 NiceAPI 的尾部等待更短，完成量更高。New API 的 P50 在三项中都更低，流式结束工作集也略低。单次波动明显，尤其留意 NiceAPI 流式第二轮 P99 达 242.83 ms。没有评估真实首字、长输出、厂商限速、跨区域网络或 MySQL / Redis 部署。固定长度的本机回答不能说明生产中哪条线路或产品一定更快。

## 复现

- Windows x64，Intel i7-11800H，Node.js v24.19.0。比较脚本只接受 SHA-256 为 `94da99863312d49a828355bb1ce5406e95f30cf1040210efb974d77346abd9a0` 的官方可执行文件。文件需自行从上述发行页获取，仓库不分发第三方二进制。
- 每轮都启动独立进程和全新临时数据库。NiceAPI 使用 WAL 和 FULL 同步，启用项目、密钥和模型预算。New API 使用发行版内置 SQLite，首次安装使用自用模式，设置有限额度的令牌。两套实现的持久化、后台日志和计费规则都保留项目自身行为，配置细节见[启动脚本](../scripts/compare.js)与 [NiceAPI 工作进程](../scripts/bench-worker.js)。
- 同一[本机模拟上游](../scripts/provider.js)，同一 Chat 请求和模型名 `gpt-4o-mini`，无真实模型推理。每次先直连，然后在奇偶轮交替两款网关的顺序。每项先预热 50 次，固定并发，收到完整响应再发送下一次。校验 HTTP 状态、指定文本片段和流的结束标记。空库、短时间闭环负载，保留 OS 调度和存储抖动。
- 独立执行下面三条命令，避免同时运行压测。未提供发行包时可单独用 `npm run bench -- --n=500 --c=8 --history=20000` 测 NiceAPI 历史库。

```powershell
node scripts/compare.js .\new-api-v1.0.0-rc.53.exe 250 1 3
node scripts/compare.js .\new-api-v1.0.0-rc.53.exe 500 8 3
node scripts/compare.js .\new-api-v1.0.0-rc.53.exe 500 8 3 --stream
```
