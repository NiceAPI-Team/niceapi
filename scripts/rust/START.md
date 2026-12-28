# NiceAPI · Rust Alpha

此测试包已包含控制台和 SQLite，无需安装 Node.js 或 Rust。建议先用演示模式确认界面和使用方式，再接入真实上游。

| 用途 | Windows | Linux / macOS |
| --- | --- | --- |
| 本机演示 | 双击 `NiceAPI-Demo.cmd` | `./niceapi --demo` |
| 启动独立实例 | 双击 `NiceAPI.cmd` | `./niceapi` |
| 查看帮助 | `.\niceapi.exe --help` | `./niceapi --help` |

启动后打开 http://127.0.0.1:4198/ 。演示在内存中运行，供应商和余额均为模拟数据。按 Ctrl+C 可停止服务。

**首次使用自己的数据**

1. 在固定的可写目录启动正式模式。首次启动口令显示在终端，请在本机设置管理员账号。
2. 打开管理后台，添加上游账号，设置模型别名、价格和候选线路。切换到工作台，创建访问密钥并在调试台验证调用。
3. 客户端使用服务器的 `/v1` 作为 Base URL。密钥只放在服务端。接口说明见同目录 `openapi.json`。
4. 默认数据目录为当前目录下的 `.niceapi`，可通过环境变量 `NICEAPI_DATA` 指向固定路径。请将主密钥和备份分开妥善保存。

**更新与恢复**

- 从 v0.1.0-alpha.2 迁移时，停止旧服务，在新目录执行 `niceapi --clone 旧数据目录 .niceapi`。请先备份并保留原目录。复制后需重新确认调价、监控、支付及在途账单。
- `niceapi --backup 新备份目录` 支持在线备份，不含主密钥。用 `niceapi --verify 备份目录` 检查快照。
- `niceapi --restore 备份目录 新目录 原master.key文件` 恢复到新目录。若使用外置主密钥，设置原 `NICEAPI_MASTER_KEY`，省略文件参数。
- 以上命令在 macOS 和 Linux 下加 `./`，在 Windows PowerShell 中使用 `.\niceapi.exe`。
- 程序读取进程环境变量。公网部署需要 TLS 反向代理与正确的 `NICEAPI_ORIGIN`。多实例共享数据目录不受支持。

[配置与迁移指南](https://github.com/NiceAPI-Team/niceapi/blob/v0.2.0-alpha.2/docs/rust.md) · [Releases](https://github.com/NiceAPI-Team/niceapi/releases)

## Quick start

Run `./niceapi --demo` or open `NiceAPI-Demo.cmd` for an in-memory tour with local fixtures. Start `./niceapi` or `NiceAPI.cmd` in a writable directory for a separate instance. Open http://127.0.0.1:4198/ and use the setup token printed in the terminal. Back up the data and the original master key separately before upgrading.

This is an early test build. Review payment settings, upstream behavior and accounting with isolated credentials before using real traffic. The archive includes build information, notices and a machine-readable API contract.
