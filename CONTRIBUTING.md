# 帮助改进 NiceAPI

Rust Alpha 版本最希望验证的是一次完整操作。请告诉我们你当时想完成什么、实际发生了什么、哪一步让你不确定。

## 提交反馈

先在[已有问题](https://github.com/NiceAPI-Team/niceapi/issues)中搜索，再选择[故障或建议模板](https://github.com/NiceAPI-Team/niceapi/issues/new/choose)。如果涉及账号、凭据或访问隔离，请走[私密报告](SECURITY.md)。

| 问题 | 便于定位的信息 |
| --- | --- |
| 安装或更新 | 版本号、平台和架构、启动方式、脱敏后的错误代码。发行包可查看 `BUILD.json`。 |
| 兼容性 | 接口路径、SDK 版本、是否流式、使用合成内容的最小示例。 |
| 调度 | 策略、目标延迟和速度、候选数量、模拟和实际行为。请用 A、B 代替供应商或地址。 |
| 价格与用量 | 计价单位、价表版本、模拟输入输出量和期望算式。 |
| 交互 | 页面名称、浏览器、屏幕尺寸、使用键盘还是触屏。截图建议在本机演示中重现。 |

**请勿公开凭据、实际用户内容、客户名称、私有地址、数据库、备份或完整日志。** 演示模式仅供本机使用。

## 本机验证

安装带 rustfmt 和 Clippy 的稳定版 Rust、原生 C/C++ 构建工具及 Node.js 24.14+ 的 24.x。在仓库根目录执行以下命令。脚本使用临时数据与模拟上游，无需供应商密钥。

```sh
npm ci --prefix web
npm run check:rust
./target/debug/niceapi --demo
```

`npm run check:rust -- --release` 测试优化构建。修改共用的 SQLite 或 OpenAPI 定义后，运行 `node scripts/rust-schema.mjs` 或 `node scripts/rust-openapi.mjs` 更新对应生成文件并检查差异。`npm test` 与 `npm run smoke` 验证保留的 Node 基线。性能对照见[复测说明](docs/rust.md#性能对照)。

可选的 `npm run test:ui:rust` 使用已安装的 Playwright 和 Chromium，自动创建临时演示实例，检查选择器、移动端、接口预估、上传时机、批处理和身份隔离。默认使用 debug 产物。设置 `NICEAPI_BIN` 可指定 release 可执行文件，设置 `NICEAPI_CHROMIUM` 可选择浏览器。可选工具请安装在独立的测试环境中。

修改协议或账单逻辑时，覆盖正常返回、中断和重复操作。修改控制台时，请检查移动端、明暗主题、键盘焦点和空状态。可选验证方法见 [README](README.md#开发与验证)。

## English

[Report a bug or request a feature](https://github.com/NiceAPI-Team/niceapi/issues/new/choose) with your version, OS, installation method and a small synthetic example. For routing or pricing, describe both the expected choice or calculation and the observed outcome. Remove credentials, internal names, addresses, real prompts and logs. Use [private reporting](SECURITY.md) for security concerns.
