# 导入报价与比价

管理员进入「定价中心 → 导入报价 / 比价」。即使尚未建模或站内只有免费模型，也可以先在「报价目录」试算成本。默认只在本地处理，打开页面不会主动拉取外部报价。

## 选择报价来源

- 选择脱敏后的 `.json` 文件，或粘贴纯 JSON。支持 [OpenRouter 的模型列表](https://openrouter.ai/api/v1/models)、[LiteLLM 的公开价格目录](https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json)、[New API 公开报价](price-sync-newapi.md) 与本站导出的报价快照。单份最多 8 MiB、20,000 项。请勿导入代理配置、调用日志、账户或密钥。工具会拒绝重复键、重复模型 ID、常见凭据字段和密钥特征，导入前仍应自行脱敏。
- 如需联网，手动点击「获取 OpenRouter」或「获取 LiteLLM」。浏览器只请求本站管理员接口 `GET /api/pricing/catalog?source=openrouter` 或 `litellm`。网关向固定公开地址读取目录，不附带本地模型、线路、项目用量、价格或凭据。上游超时 20 秒，网关缓存 15 分钟。演示模式禁止联网获取。
- 目录顶部显示网关获取时刻，来自 `X-NiceAPI-Quote-Fetched-At` 的 Unix 毫秒时间戳，按本地时区展示。无该响应头时显示浏览器读取时刻，本地文件显示导入时刻。这些时间不能证明供应商报价的发布时间或有效期。
- 迁入 New API 只使用脱敏的 `/api/pricing` 或 `/api/ratio_config` 离线响应。先确认适用分组、每美元额度，再进行按次或按量比价。[迁入说明](price-sync-newapi.md)包含字段对应、试算示例和需人工核对的情况。此来源不提供联网下载和公开快照导出。
- OpenRouter 与 LiteLLM 的「导出报价」生成 `niceapi-quotes-v1` JSON，单位明确固定为 `USD/1M tokens`。只保留导入模型的 ID、基础报价、缓存报价、目录别名和风险标识，不包含本地映射、加价率、线路、账单、密钥或源文件的其他字段。关闭窗口会清除本次导入和勾选。文件来源未经签名验证，发布前须自行核对。

## 核对单位和风险

| 来源                                                                        | 输入和输出                                      | 缓存读取、写入及一小时写入                                                                                    |
| --------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [OpenRouter 模型字段](https://openrouter.ai/docs/guides/overview/models)    | `data[].pricing.prompt`、`completion`           | `input_cache_read`、`input_cache_write`、`input_cache_write_1h`                                               |
| [LiteLLM Model Cost Map](https://docs.litellm.ai/docs/proxy/model_cost_map) | `input_cost_per_token`、`output_cost_per_token` | `cache_read_input_token_cost`、`cache_creation_input_token_cost`、`cache_creation_input_token_cost_above_1hr` |

上表只读取 **USD / token** 的字段。界面按 **USD / 百万 tokens** 比较。例如 `2.5e-6` 对应每百万 2.5 USD。工具按十进制换算，基础价超过每百万 1,000,000 USD 或无法精确表示到小数点后 6 位时停止试算与调价。缓存报价精度超限时单独提示，不参与基础价计算。明确的 `0` 表示该项免费，缺失价格显示「—」，不会补零。OpenRouter 的 `-1` 代表动态价。

不同供应商、地区、时段、长上下文、服务档位及附加费可能改变实际成本。OpenRouter 的 `overrides` 及 LiteLLM 的分档、批次或其他成本字段只提示风险。工具不将这些规则自动转换成站内阶梯，亦不把每张图片、每秒或每次请求的金额当成 token 单价。独立试算只计算未命中输入和输出，不能代替实际账单。

需要换算报价时，在目录勾选「仅可试算」，选择一条报价，点击「试算 → 按此报价换算」。[单价换算](price-convert.md)区分成本加价率与目标毛利率。

## 从比价到发布

1. 站内模型 ID 与非零权重线路的上游 ID 按完整名称匹配。LiteLLM 的 [`alias_of`](https://docs.litellm.ai/docs/proxy/model_cost_map_fields) 仅在同一目录内查找确切目标，不使用通配价。循环、混合定义或目标缺失时不能套用。匹配冲突或缺失时，点击报价名称或「指定报价」，搜索并手选。选择只影响本次比价，不改变线路。
2. 成本加价率允许 0 至 10000%，目标毛利率允许 0 至 99.99%，均最多两位小数。前者按报价乘以一加加价率，后者按报价除以一减毛利率。建议售价向上保留 6 位小数。选择试算时可分别查看源单价、每百万单价和本次费用。试算不发起真实模型请求。
3. 仅勾选需要变更的已收费模型，每批最多 200 款。OpenRouter 和 LiteLLM 目录只写入基础 `input` 和 `output`。New API 离线迁入还可调整同单位的按次价和另选的缓存价。保留服务档位、工具费、分时日历、高峰、阶梯、折扣、项目协议与采购线路。不会自动创建模型、把免费模型改为收费或将基础输入输出同时改成零。
4. 核对映射和待保留规则，按需指定生效时间，点击「预览影响」。仅将选中的站内模型版本、拟定价表和现有预览参数交给本站 `pricing/preview`。检查历史回放和采购亏损风险后，仍须通过原 `pricing/submit` 确认。发布后可在「调价记录」核对、取消排期或按原条件整批撤回。没有自动跟价任务。

在仓库根目录运行 `node --test scripts/rust/price-sync.test.mjs scripts/rust/price-sync-newapi.test.mjs scripts/rust/price-convert.test.mjs`。回归用例使用离线样例，不需要网关或外网。
