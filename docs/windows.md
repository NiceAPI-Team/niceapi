# NiceAPI · Windows x64 免安装版

将压缩包完整解压到有写入权限的位置。请勿在压缩包预览中启动。无需另装 Node.js、数据库或 npm 依赖。

## 体验演示

双击 NiceAPI-Demo.cmd，在浏览器打开窗口中显示的本机地址，默认是 http://127.0.0.1:4199/ 。如果已有演示在运行，新实例会选择一个空闲端口。演示连接本机模拟上游，允许本机用户体验管理员功能，退出后清空。请勿填入真实密钥或个人信息。

## 首次正式运行

1. 双击 NiceAPI.cmd，保持窗口开启。默认地址为 http://127.0.0.1:4198/ 。
2. 将窗口中的一次性初始化口令填入浏览器，创建管理员账号。不要分享口令或带口令的截图。
3. 跟随接入引导添加有权使用的上游、创建模型和应用密钥。在体验台预检，确认费用后再发送。正式实例调用真实上游可能产生费用。
4. 在窗口中按 Ctrl+C 停止。正式数据在本目录下的 .data 文件夹中。不要把已经运行过的整个文件夹发给其他人。

## 配置与维护

使用自定义端口时，可在当前目录创建 .env 文本文件，将 NICEAPI_PORT=4198 的端口改成其他空闲值。更多设置见 .env.example 和 README.md。默认仅在本机回环地址监听。公开部署前请阅读 docs/operations.md 中的反向代理、访问控制和备份要求。

升级前请先备份，并单独安全保管主密钥。在不同目录解压新版本，确认旧实例已经停止后，将正式配置和完整数据目录迁入新目录。请勿让两个实例共用同一个数据库或用旧版本直接打开升级后的数据库。备份工具可在 PowerShell 中用 .\runtime\node.exe scripts/backup.js 调用，参数见 README.md。

## 核对版本

BUILD.json 列出本包对应的 Git 提交和包内文件的 SHA-256。下载的同名 .sha256 文件列出整个压缩包的校验值。在 PowerShell 中用 Get-FileHash -Algorithm SHA256 加上压缩包路径即可比对。此包包含经官方校验值核对的 Node.js v24.19.0 Windows x64，第三方许可见 runtime/LICENSE.txt 和 THIRD_PARTY_NOTICES.md。应用压缩包本身未进行代码签名。

## 从源码制作压缩包

维护人员可以在已检出的 Git 仓库运行以下命令。需要 Python 3、Git、官方 win-x64/node.exe 和 nodejs/node 仓库 v24.19.0 标签下未经改动的 LICENSE 文件。脚本只读取当前提交中的发行文件，对两个运行时输入校验 SHA-256，并拒绝覆盖已有文件。

```powershell
python scripts/package-windows.py --node D:\Nodejs\node.exe --license D:\Downloads\node-v24.19.0-LICENSE.txt --out artifacts
```
