# 下载与验证测试版

当前测试版为 **v0.4.0-alpha.1**，面向单机试用和团队内测。使用新目录或可恢复的测试库。不要直接覆盖已有站点。

## 选择发行文件

访问 [NiceAPI Releases](https://github.com/NiceAPI-Team/niceapi/releases)，选择与系统和 CPU 匹配的版本。文件名遵循 `NiceAPI-v版本号-操作系统-架构`。下表中的 `*` 表示版本号。

| 系统 | 常见设备 | 文件名 |
| --- | --- | --- |
| Windows x64 | Intel、AMD 电脑 | `NiceAPI-v*-windows-x64.zip` |
| Windows ARM64 | Windows on ARM 设备 | `NiceAPI-v*-windows-arm64.zip` |
| Linux x64 | x86_64 服务器 | `NiceAPI-v*-linux-x64.tar.gz` |
| Linux x64 + SQL | 连接 PostgreSQL 或 MySQL 的多节点测试 | `NiceAPI-v*-linux-x64-sql.tar.gz` |
| Linux ARM64 | aarch64 服务器 | `NiceAPI-v*-linux-arm64.tar.gz` |
| macOS ARM64 | Apple 芯片 | `NiceAPI-v*-macos-arm64.tar.gz` |
| macOS x64 | Intel Mac | `NiceAPI-v*-macos-x64.tar.gz` |

免安装包内含原生网关、网页和 SQLite。Linux 发行包要求 glibc 2.34 或更高版本。其他环境请在目标系统从源码编译。GitHub 自动提供的 Source code 压缩文件只含源码，需按[源码构建说明](../README.md#开发与验证)编译。

## 校验后启动

下载同一个 Release 的 `SHA256SUMS`。PowerShell 用 `Get-FileHash -Algorithm SHA256` 加文件路径，Linux 用 `sha256sum`，macOS 用 `shasum -a 256`，与清单中的同名文件逐字符对比。校验值用于检查文件完整性，本测试版压缩包没有另外签名。解压后的 `BUILD.json` 记录版本号、平台、代码提交、编译器、前端版本和可执行文件的 SHA-256。`START.md` 包含中英文启动说明，`NOTICES.txt` 列出依赖和第三方声明，`openapi.json` 是接口文档。

**Windows** 完整解压，先看[Windows 说明](windows.md)。双击 `NiceAPI-Demo.cmd` 启动演示，双击 `NiceAPI.cmd` 启动正式实例。在解压目录下使用 PowerShell 输入 `.\niceapi.exe --version` 可看到版本和运行引擎。

**Linux 和 macOS** 将所选压缩包解压到可写目录，以下示例使用 Linux x64。不要以 root 账号运行。

```sh
tar -xzf NiceAPI-v0.4.0-alpha.1-linux-x64.tar.gz
cd NiceAPI
./niceapi --version
./niceapi demo
```

演示仅监听本机，默认端口 4198。若已占用，请先设置其他 `NICEAPI_PORT`。演示使用内存数据库与模拟上游，退出即清空，请勿填入实际凭据。按 Ctrl+C 结束。

执行 `./niceapi` 启动独立实例。默认地址为 `http://127.0.0.1:4198/`。首次运行时终端输出一次性初始化口令。创建管理员后在「上游渠道」配置有权使用的服务，在「模型管理」发布别名和价格，再为项目创建访问密钥。真实调用可能产生费用。

## 数据与升级

数据默认在进程工作目录的 `.niceapi`。使用 `./niceapi --backup 新目录` 创建备份，另行保管主密钥。从 [v0.1.0-alpha.2](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.1.0-alpha.2) 迁移，请阅读[升级步骤](rust.md#从旧版升级)。保留原程序和原目录，先验证副本再切流量。不要让新旧实例共用一个数据库。

## 版本和构建

发布标签形如 `v0.4.0-alpha.1`。早期测试、功能验证、候选和稳定版分别使用 `-alpha.N`、`-beta.N`、`-rc.N` 和无后缀版本号。测试版在 Releases 中标为 Pre-release，未发布过的改动留在 main。已发布的同名版本不覆盖。

Rust 版的版本号来自 `Cargo.toml`，前端版本与之同步。GitHub 的 Verify NiceAPI 手动流程开启 `portable` 后按目标架构分别构建验证。也可以在干净的本机检出目录执行下列命令。要求稳定版 Rust、Node.js 24.14+ 的 24.x、C/C++ 构建工具、Git 与 Python 3.10+。

```sh
npm ci --prefix web
npm run check:rust -- --release
python3 -X utf8 scripts/rust/package.py
```

仅构建一个平台时可使用 `--target linux-x64` 核对本机架构，脚本同时检查编译目标与可执行文件的 CPU 架构，并检查 Windows 是否依赖外置 Visual C++ 运行库。输出位于 `artifacts/rust-dist/`。打包脚本将应用解压到临时目录，逐个核对文件内容和版本并运行嵌入式控制台、文档与演示服务检查。收齐六份标准归档及一份 Linux x64 SQL 归档后执行 `python3 -X utf8 scripts/rust/package.py --checksums --out 目录` 创建完整的 `SHA256SUMS`。
