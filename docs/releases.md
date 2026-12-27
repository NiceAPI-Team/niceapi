# 下载与验证测试版

当前版本为 **v0.1.0-alpha.2**，面向单机试用和团队内测。使用新目录或可恢复的测试库。不要直接覆盖已有站点。

## 选择发行文件

访问 [NiceAPI Releases](https://github.com/NiceAPI-Team/niceapi/releases)，选择与系统和 CPU 匹配的版本。文件名遵循 `NiceAPI-v版本号-操作系统-架构`。下表中的 `*` 表示版本号。

| 系统 | 常见设备 | 文件名 |
| --- | --- | --- |
| Windows x64 | Intel、AMD 电脑 | `NiceAPI-v*-windows-x64.zip` |
| Windows ARM64 | Windows on ARM 设备 | `NiceAPI-v*-windows-arm64.zip` |
| Linux x64 | x86_64 服务器 | `NiceAPI-v*-linux-x64.tar.gz` |
| Linux ARM64 | aarch64 服务器 | `NiceAPI-v*-linux-arm64.tar.gz` |
| macOS ARM64 | Apple 芯片 | `NiceAPI-v*-macos-arm64.tar.gz` |
| macOS x64 | Intel Mac | `NiceAPI-v*-macos-x64.tar.gz` |

免安装包附带官方 Node.js 24.19.0 运行时和许可证。Linux 包面向 glibc 发行版。使用其他架构、musl 或自行维护 Node.js 的环境可以选择源码包，按[根目录说明](../README.md)启动。GitHub 自动提供的 Source code 压缩文件没有附带运行时。

## 校验后启动

下载同一个 Release 的 `SHA256SUMS`。PowerShell 用 `Get-FileHash -Algorithm SHA256` 加文件路径，Linux 用 `sha256sum`，macOS 用 `shasum -a 256`，与清单中的同名文件逐字符对比。校验值用于检查文件完整性，本测试版压缩包没有另外签名。解压后的 `BUILD.json` 记录版本号、平台、代码提交、Node.js 发行文件校验值和包内文件的 SHA-256。

**Windows** 完整解压，先看[Windows 说明](windows.md)。双击 `NiceAPI-Demo.cmd` 启动演示，双击 `NiceAPI.cmd` 启动正式实例。使用内置运行时执行自检可在解压目录输入 `.\runtime\node.exe scripts/smoke.js`。

**Linux 和 macOS** 将所选压缩包解压到可写目录，以下示例使用 Linux x64。不要以 root 账号运行。

```sh
tar -xzf NiceAPI-v0.1.0-alpha.2-linux-x64.tar.gz
cd NiceAPI
./niceapi --version
./niceapi check
./niceapi demo
```

演示默认仅监听本机 4199 端口。若已被占用，以终端地址为准。演示实例使用模拟数据与本地上游，重启清空，勿填真实凭据。按 Ctrl+C 结束。

执行 `./niceapi start` 启动正式实例。默认地址为 `http://127.0.0.1:4198/`。首次运行时，终端输出一次性初始化口令。创建管理员后，在「渠道」绑定上游，在「模型与定价」发布对外别名和单价，再为项目创建应用密钥。预检后确认需要实际请求，再调用真实上游。模型供应商可能收费。

## 数据与升级

正式实例默认将数据保存在 `.data`。单独保管主密钥，以后运行同一个版本时使用相同的配置和数据目录。使用 `./niceapi backup create` 创建在线备份，Windows 对应命令为 `.\runtime\node.exe --env-file-if-exists=.env scripts/backup.js create`。备份文件不含主密钥。升级前需先验证备份并试恢复，停止旧实例后再切换到新目录。数据库迁移可能无法降级。详见[运维手册](operations.md)。

从 v0.1.0-alpha.1 升级到 v0.1.0-alpha.2 时，首次启动将数据库版本从 15 升至 16。原有项目、密钥和账单保留。默认不公开模型，不开放好友推荐、签到、充值或成员购买套餐。先按[工作区与钱包指南](workspace.md)确认站点和项目设置。回退时须恢复升级前的完整快照及对应主密钥，在旧版中启动。

## 版本和构建

发布标签形如 `v0.1.0-alpha.2`。早期测试、功能验证、候选和稳定版分别使用 `-alpha.N`、`-beta.N`、`-rc.N` 和无后缀版本号。测试版在 Releases 中标为 Pre-release，未发布过的改动留在 main。已发布的同名版本不覆盖。

维护人员用 Git 和 Python 3.10 以上构建。版本来自提交里的 `package.json`，只打包 Git 的 HEAD 中明确列入发行包的目录和文件。脚本会检查运行时和许可文件的固定 SHA-256，只从上游归档提取 Node.js 可执行文件和 LICENSE，不执行上游归档包含的脚本。

把 [Node.js 官方发行文件](https://nodejs.org/dist/v24.19.0/) 放在 `artifacts/cache`。Linux 和 macOS 使用对应的 `node-v24.19.0-linux-*.tar.xz` 和 `node-v24.19.0-darwin-*.tar.gz` 文件。Windows 将官方 `win-x64/node.exe`、`win-arm64/node.exe` 分别另存为 `win-x64-node.exe`、`win-arm64-node.exe`，并保存 [v24.19.0 原版许可证](https://github.com/nodejs/node/blob/v24.19.0/LICENSE) 为 `LICENSE`。校验依据为 [SHASUMS256.txt](https://nodejs.org/dist/v24.19.0/SHASUMS256.txt)。

```sh
python3 scripts/distribute.py --cache artifacts/cache --out artifacts/dist
```

仅构建一个平台可加 `--target linux-x64` 等参数。为避免误覆盖，输出目录中不能有相同文件。每个发行包写完后重新读取并核对全部打包内容。在目标平台的全新解压目录，用内置 Node.js 运行源码中的 `scripts/verify-portable.cjs`，检查启动器、隔离演示、管理员初始化、在线备份、恢复、重启和登录。测试会写入临时数据库，禁止在存量实例中执行。
