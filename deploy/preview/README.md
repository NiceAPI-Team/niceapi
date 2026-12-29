# NiceAPI 云端体验部署

这个目录给 [NiceAPI v0.3.0-alpha.1](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.3.0-alpha.1) 配置两条仅监听本机回环地址的推理线路。界面、登录、路由、账单和 SQLite 存储全部由原版 Rust 网关提供。Node.js 负责初始化、请求校验和进程管理。llama.cpp 在云主机内执行通用模型推理。部署目录独立于常规打包流程。

## 在站内试用

登录后在工作台复制根地址、模型名或完整调用地址，先做免费的接入检查。在「模型广场」按协议复制配置，支持 Chat Completions、转换后的 Messages 和 Responses 文本子集。两条线路都不支持工具或图像输入。在「钱包与套餐」分别查看余额和项目可用额度。站点的两个模型均免费，管理员可从「定价中心 → 价格试算」选择[厂商模板](https://github.com/NiceAPI-Team/niceapi/blob/v0.3.0-alpha.1/docs/pricing.md)，直接按总输入、命中及输出试算，点击高低峰查看费用明细。试算时可修改单价与附加规则，关闭后即放弃，不会更改共享体验站的售价。

## 体验范围

- 新库在内网完成初始化后才开放服务。管理员负责发布免费模型并创建受限项目、普通用户及一把体验密钥。密钥原文不会写入日志，外部客户端需要在“访问密钥”里单独创建。
- 初始余额为 5 美元等值的测试额度，签到可得 0.10 测试额度。没有真实支付和邀请注册。免费模型只记录用量，不扣费。请勿输入敏感数据。
- 默认使用临时文件系统。免费实例重新启动、休眠或重新部署后，新建的密钥、个人修改、密码变更和用量记录可能清空，初始账号会按部署环境重新配置。只适合试用。更换初始凭据时请同时更新宿主机的机密配置。
- 通用对话使用 [Liquid AI LFM2.5-350M](https://huggingface.co/LiquidAI/LFM2.5-350M)，模型名 `lfm2.5-350m`。采用官方 [Q4_K_M 权重](https://huggingface.co/LiquidAI/LFM2.5-350M-GGUF/tree/657e078c94084481950a2d555a941481f715536b)，由 [llama.cpp b13758](https://github.com/ggml-org/llama.cpp/releases/tag/b13758) 在 CPU 上执行。通用线路最多同时接入两个请求，推理引擎逐个处理，部署上下文为 2048 tokens，每次最多生成 256 tokens，支持流式和非流式文本对话。适合短问答、改写和提炼信息，重要结论请自行核对。
- 所有模型推理在实例内完成。构建时按指定的 SHA-256 校验运行时和权重。本仓库不再分发这两份文件。模型的使用与分发遵循 [LFM Open License v1.0](https://huggingface.co/LiquidAI/LFM2.5-350M/blob/main/LICENSE)，llama.cpp 使用 [MIT 许可](https://github.com/ggml-org/llama.cpp/blob/b13758/LICENSE)。
- `nice-mini-zh` 是一个专注 NiceAPI 操作问答的小型中文模型。字符特征编码器选择话题，条件神经网络按前两个字符、话题和位置逐字解码。约 20 万参数，权重采用 int8。简单四则运算由独立的受限运算器处理。语料范围有限，模型可能误解复杂请求。输入上限 4096 字符，单次最多输出 256 字符。

## Render 免费 Web Service

选择 Linux x64、Node.js 24 和本目录作为根目录。构建命令为 `node fetch.mjs && node boot.mjs check`，启动命令为 `node boot.mjs`，健康检查路径为 `/healthz`。保留平台的 `PORT` 和 `RENDER_EXTERNAL_HOSTNAME`，只通过生成的 HTTPS 域名访问。

使用平台的环境变量设置 `PREVIEW_ADMIN_PASSWORD`、`PREVIEW_MEMBER_NAME` 和 `PREVIEW_MEMBER_PASSWORD`。两份密码应分别随机生成，建议至少 24 个字符。仓库不包含账号密码。对外开放前，部署脚本会校验压缩包、可执行文件和初始化状态。状态不完整会拒绝启动。

已有项目在免费实例间升级时，可以设置私有的 `PREVIEW_IMPORT_V1` 作为初始化快照。兼容原始单模型记录和版本 2 的双模型记录，含已结束的免费请求、体验奖励、钱包流水、个人和管理员偏好、密钥限制与撤销状态。只在空库恢复。启动前执行 Rust 账务校验，构建时在临时库核对权限、记录、计数与余额。快照不会自动更新，不包含密码、会话、密钥原文、访问密钥摘要或对话内容。新建空库时访问密钥会重新生成，已撤销记录继续禁用。旧客户端需在「访问密钥」轮换并保存新密钥。快照应保存在托管平台的受保护配置中，不能提交到代码库。

## 复核

`node --test restore.test.mjs` 可用合成数据检查密钥范围、撤销记录、兼容性与异常快照拦截。`node model/test.mjs` 检查 NiceMini 量化模型。`python model/train.py` 可以从项目内的中文样本重新训练，需 NumPy。推理过程无需 Python、外部大模型服务或网络。

本机运行 `node boot.mjs check` 时可用 `NICEAPI_BIN` 指向已核验的对应系统发行包。检查过程使用独立的随机测试凭据和回环端口，依次测试普通用户、管理权限隔离、费用预估、标准回复、流式回复及用量记录，结束后关闭进程。
