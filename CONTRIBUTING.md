# 帮助改进 NiceAPI

首个 Alpha 版本最希望验证的是一次完整操作。请告诉我们你当时想完成什么、实际发生了什么、哪一步让你不确定。

## 提交反馈

先在[已有问题](https://github.com/NiceApi-Team/niceapi/issues)中搜索，再选择[故障或建议模板](https://github.com/NiceApi-Team/niceapi/issues/new/choose)。如果涉及账号、凭据或访问隔离，请走[私密报告](SECURITY.md)。

| 问题 | 便于定位的信息 |
| --- | --- |
| 安装或更新 | 版本号、平台和架构、启动方式、脱敏后的错误代码。发行包可查看 `BUILD.json`。 |
| 兼容性 | 接口路径、SDK 版本、是否流式、使用合成内容的最小示例。 |
| 调度 | 策略、目标延迟和速度、候选数量、模拟和实际行为。请用 A、B 代替供应商或地址。 |
| 价格与用量 | 计价单位、价表版本、模拟输入输出量和期望算式。 |
| 交互 | 页面名称、浏览器、屏幕尺寸、使用键盘还是触屏。截图建议在本机演示中重现。 |

**请勿公开凭据、实际用户内容、客户名称、私有地址、数据库、备份或完整日志。** 演示模式仅供本机使用。

## 本机验证

在仓库根目录，使用 Node.js 24.14 或更新的 24.x。

```sh
node scripts/demo.js
```

在另一个终端中运行以下命令。测试使用独立的本机上游，无需厂商密钥。

```sh
npm test
npm run smoke
```

修改协议或账单逻辑时，覆盖正常返回、中断和重复操作。修改控制台时，请检查移动端、明暗主题、键盘焦点和空状态。可选验证方法见 [README](README.md#开发与验证)。

## English

[Report a bug or request a feature](https://github.com/NiceApi-Team/niceapi/issues/new/choose) with your version, OS, installation method and a small synthetic example. For routing or pricing, describe both the expected choice or calculation and the observed outcome. Remove credentials, internal names, addresses, real prompts and logs. Use [private reporting](SECURITY.md) for security concerns.
