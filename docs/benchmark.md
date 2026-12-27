# 本机对照记录

2026 年 12 月 27 日，对照 [NiceAPI 9c12e39](https://github.com/NiceApi-Team/niceapi/tree/9c12e39c3cd40d215ececd9911f1f57a9cfe0e2a) 与 [New API v1.0.0-rc.53](https://github.com/QuantumNous/new-api/releases/tag/v1.0.0-rc.53) 的 Windows x64 官方发行包。对照版本与[研究记录](research.md)阅读的 main 分支快照不同。结果只适用于本次 Windows 单机、SQLite、短固定答案和本地模拟服务的组合。

## 如何解读

下表每个单元格是三轮各自指标的中位数。时间单位为毫秒，从客户端发起 HTTP 请求到读取完整响应体，流式一栏也包含整个回答。工作集取测试结束时进程的单次快照，单位 MiB，不等于峰值或空闲内存。原始结果包括不经过网关的对照和每轮耗时。

## Alpha 候选版本

本次 [9c12e39](https://github.com/NiceApi-Team/niceapi/tree/9c12e39c3cd40d215ececd9911f1f57a9cfe0e2a) 包含双向流式转换和首次内容等待设置。每款网关各测量 3,750 次，客户端校验错误均为 0。测试路径为原生 Chat 同协议转发，未开启首字等待上限。

| 请求 / 并发 | 网关 | 成功请求/秒 | P50 | P95 | P99 | 结束工作集 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [普通 / 1](bench/9c12e39-serial.json) | NiceAPI | 64.13 | 15.95 | 19.90 | 23.98 | 77.74 |
| 普通 / 1 | New API | 66.42 | 15.32 | 24.88 | 32.91 | 85.75 |
| [普通 / 8](bench/9c12e39-baseline.json) | NiceAPI | 344.92 | 23.13 | 30.24 | 36.10 | 86.02 |
| 普通 / 8 | New API | 77.38 | 15.75 | 497.18 | 1436.15 | 90.55 |
| [流式 / 8](bench/9c12e39-sse.json) | NiceAPI | 196.37 | 38.46 | 57.91 | 63.63 | 103.04 |
| 流式 / 8 | New API | 75.64 | 30.08 | 389.76 | 1233.99 | 88.67 |

三组测试中 New API 的 P50 都更短，普通串行吞吐也略高。并发 8 时 NiceAPI 每秒完成的请求更多，P95 更短。流式结束时 NiceAPI 工作集较大。本机演示上游的响应长度固定，结果不能用来推断生产模型的首字延迟或生成速度。

## 上一版 Windows 免安装包

[12f68f3](https://github.com/NiceApi-Team/niceapi/tree/12f68f3706f3383c69d1234dc1fc4760789bcab9) 的原始记录保留如下。每款各计 3,750 次正式请求，两边的响应校验错误均为 0。

| 请求 / 并发 | 网关 | 成功请求/秒 | P50 | P95 | P99 | 结束工作集 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| [普通 / 1](bench/12f68f37-serial.json) | NiceAPI | 66.34 | 15.93 | 20.03 | 24.03 | 76.94 |
| 普通 / 1 | New API | 66.21 | 15.39 | 24.79 | 31.94 | 84.31 |
| [普通 / 8](bench/12f68f37-baseline.json) | NiceAPI | 362.90 | 21.99 | 28.25 | 30.58 | 85.34 |
| 普通 / 8 | New API | 78.04 | 16.23 | 555.89 | 1327.95 | 91.91 |
| [流式 / 8](bench/12f68f37-sse.json) | NiceAPI | 192.91 | 39.98 | 55.42 | 66.27 | 102.91 |
| 流式 / 8 | New API | 70.46 | 30.19 | 564.41 | 1171.90 | 61.29 |

并发 8 时，NiceAPI 的吞吐和高分位耗时表现更好，New API 的中位耗时更短。串行吞吐相近。流式结束时 NiceAPI 的工作集较大，三轮在 102.63 至 103.23 MiB，New API 在 58.76 至 89.63 MiB。结束快照会受垃圾回收、文件映射和系统内存压力影响。这批数据没有证明所有负载下都更快或更省内存。

## 较早版本的记录

以下数据对应 [NiceAPI 0ee9823](https://github.com/NiceApi-Team/niceapi/tree/0ee9823a35ee37bb724993735495b007ff2cbd30)，对照版本和测量流程相同。不同时间段的直连耗时存在变化，保留结果以便检查波动。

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
- 每轮都启动独立进程和全新临时数据库。NiceAPI 使用 WAL 和 FULL 同步，启用项目、密钥和模型预算。New API 使用发行版内置 SQLite，首次安装使用自用模式，设置有限额度的令牌。两套实现的持久化、后台日志和计费规则都保留项目自身行为，配置细节见[启动脚本](https://github.com/NiceApi-Team/niceapi/blob/main/scripts/compare.js)与 [NiceAPI 工作进程](https://github.com/NiceApi-Team/niceapi/blob/main/scripts/bench-worker.js)。
- 同一[本机模拟上游](../scripts/provider.js)，同一 Chat 请求和模型名 `gpt-4o-mini`，无真实模型推理。每次先直连，然后在奇偶轮交替两款网关的顺序。每项先预热 50 次，固定并发，收到完整响应再发送下一次。校验 HTTP 状态、指定文本片段和流的结束标记。空库、短时间闭环负载，保留 OS 调度和存储抖动。
- 独立执行下面三条命令，避免同时运行压测。未提供发行包时可单独用 `npm run bench -- --n=500 --c=8 --history=20000` 测 NiceAPI 历史库。

```powershell
node scripts/compare.js .\new-api-v1.0.0-rc.53.exe 250 1 3
node scripts/compare.js .\new-api-v1.0.0-rc.53.exe 500 8 3
node scripts/compare.js .\new-api-v1.0.0-rc.53.exe 500 8 3 --stream
```
