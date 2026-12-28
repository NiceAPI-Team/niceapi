# NiceAPI · Windows 免安装版

在 [Releases](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.2.0-alpha.2) 下载与你的处理器匹配的压缩包，以及同一版的 `SHA256SUMS`。Intel 和 AMD 电脑通常选 x64，Windows on ARM 设备选 ARM64。此测试包尚未代码签名，运行前请核对来源和 SHA-256。

```powershell
Get-FileHash -Algorithm SHA256 .\NiceAPI-v0.2.0-alpha.2-windows-x64.zip
Get-Content .\SHA256SUMS
```

核对同名文件后，完整解压到当前用户有写入权限的目录。在解压后的 NiceAPI 文件夹中操作。`BUILD.json` 含版本、代码提交、平台与可执行文件摘要。原生包已包含网页与 SQLite。Windows MSVC 目标使用[静态 C 运行库](https://doc.rust-lang.org/reference/linkage.html#static-and-dynamic-c-runtimes)。运行无需另装 Rust、Node.js 或 Visual C++ Redistributable。

## 体验演示

双击 `NiceAPI-Demo.cmd`，在浏览器打开 [127.0.0.1:4198](http://127.0.0.1:4198/)。点「登录」可以选择不同身份。本机用户均能试用管理员功能。演示使用本地模拟上游，退出后清空，请勿输入真实密钥或个人信息。

## 首次独立运行

1. 双击 `NiceAPI.cmd`，保持窗口开启。若有旧版数据，先看[升级步骤](rust.md#从旧版升级)。
2. 用窗口中的一次性口令创建管理员，切勿分享口令或相关截图。
3. 在「上游渠道」添加服务，「模型管理」设置别名、价格和线路，再为项目创建访问密钥。测试前先预估，真实请求可能产生费用。
4. 在窗口中按 Ctrl+C 停止。数据默认写入 `.niceapi`，不要把已经运行过的目录发给他人。

## 端口和维护

例如默认端口被占用时，在解压目录打开 PowerShell，将以下命令中的端口改成其他空闲值。环境变量只在当前窗口及其子进程中生效。Rust 程序不会自行加载 `.env`。

```powershell
$env:NICEAPI_PORT = '4280'
.\niceapi.exe --demo
```

独立实例请单独备份 `master.key` 或原始的环境密钥。以下命令适用于文件密钥，请将示例中的路径换成自己的实际目录。

```powershell
.\niceapi.exe --check
.\niceapi.exe --backup .\backup-01
.\niceapi.exe --verify .\backup-01
.\niceapi.exe --restore .\backup-01 .\restored-01 .\.niceapi\master.key
```

还原只写入新目录。复核后再切换 `NICEAPI_DATA`。详细说明见[运维手册](operations.md)和[发布构建](releases.md#版本和构建)。
