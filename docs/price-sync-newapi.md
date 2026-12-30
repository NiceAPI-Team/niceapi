# 从 New API 迁入报价

在「管理后台 → 定价中心 → 导入报价 / 比价」中选择脱敏 JSON 文件，或粘贴公开响应并点「解析并比价」。单份至多 8 MiB、20,000 个模型。迁入仅在浏览器内解析，不接受自定义下载网址，也不要求源站访问密钥。不要导入管理后台配置、日志或含账户凭据的文件。

## 哪份文件可用

已核对 [New API 提交 06d1b71](https://github.com/QuantumNous/new-api/tree/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab) 的[路由](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/router/api-router.go)和实际计费。站点可能限制对外访问。请仅使用有权获取的报价。

| 入口                                                                                                                                       | 识别方式                                                          | 适用情形                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [`GET /api/pricing`](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/controller/pricing.go#L85-L113)  | `data` 为模型数组，以 `model_name` 标识模型。`group_ratio` 在外层 | 优先使用。可核对单个分组，原始响应已按导出者的权限和专属倍率处理       |
| [`GET /api/ratio_config`](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/controller/ratio_config.go) | `data` 内各倍率表分别按模型名称索引，也可导入这些表组成的脱敏对象 | 源站需主动开放。缺少分组可用范围，可按原始倍率或已核实的手填组倍率比价 |
| `/api/ratio_sync`                                                                                                                          | 源站管理功能，包含查渠道及获取差异等操作                          | 不接受管理请求、渠道记录或差异响应                                     |

公开字段参见[模型报价结构](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/model/pricing.go)、[公开倍率表](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/setting/ratio_setting/exposed_cache.go#L34-L54)与[计费模式及表达式](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/setting/billing_setting/tiered_billing.go#L186-L195)。倍率表里的输出倍率可能受源站[内置规则](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/setting/ratio_setting/model_ratio.go#L436-L466)覆盖。若两份文件不同，应先查清实际生效的报价。

## 用一次试算检查倍率

1. 在「迁入报价」选「计价分组」。选原始报价表示组倍率取 1。选择公开分组时，模型的 `enable_groups` 应包含该组或 `all`，普通报价分组另有限制时同时核对。自动选组不代表一个固定价格。使用导出账号的优惠价时，要考虑 NiceAPI 项目协议价是否还会再次打折。
2. 核实「每美元额度」。[源软件默认值](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/common/constants.go#L22)为 `500000`，实际站点可以修改。公开响应未声明这个值。按次单价无需除以该值。确认无误再点「换算并比价」。
3. 在「报价目录」检查金额和风险，点「试算」输入未命中输入、输出或请求次数。按量报价还可以进入[单价换算](price-convert.md)，用另一种币种或报价单位重新录入成本。换算面板的五个基础字段不包含 GPT 的 12 小时写入。
4. 「带入完整试算」把建议价送到本站试算接口，可试算缓存读写等用量。未标价项按本站试算规则回退。不会调用真实模型，不修改销售价。按次模型在完整试算中核对单笔请求。
5. 转到「站内比价」，检查模型名或手动映射。只调整已收费且同计费单位的模型。默认保留站内缓存价，需要时勾选「同步缓存价」并展开「缓存差异」。变更这个选择会清空已选模型。重选分组或额度会清空本次映射与选择。
6. 逐项勾选、核对后点击「预览影响」。仅将所选站内模型的版本、建议价表和变更说明等提交到本站。原始响应、源站组名及计费表达式不随请求上传。发布仍走原有的[调价确认与排期](price-sync.md#从比价到发布)流程。

下面为合成示例。选择 `club` 并按每美元 500,000 额度换算，输入为 1.6、输出为 4.8、缓存读取为 0.16、短写为 2、1 小时写入为 3.2，单位均为 USD / 百万 tokens。第二个模型为 0.02 USD / 次。

```json
{
  "success": true,
  "group_ratio": { "club": 0.8 },
  "data": [
    {
      "model_name": "claude-demo",
      "quota_type": 0,
      "model_ratio": 1,
      "completion_ratio": 3,
      "cache_ratio": 0.1,
      "create_cache_ratio": 1.25,
      "enable_groups": ["club"]
    },
    {
      "model_name": "fixed-demo",
      "quota_type": 1,
      "model_price": 0.025,
      "enable_groups": ["all"]
    }
  ]
}
```

## 换算与写入边界

以 `G` 表示确认的组倍率，`Q` 表示每美元额度，`I` 表示标准输入单价。口径依据[源站价格转换](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/model/model_pricing_conversion.go#L37-L44)、[请求倍率选择](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/relay/helper/price.go#L36-L124)及[实际文本结算](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/service/text_quota.go#L303-L385)。

| 源字段                            | 换算                                | 可调整的站内字段                        |
| --------------------------------- | ----------------------------------- | --------------------------------------- |
| `quota_type = 0` 的 `model_ratio` | `I = model_ratio × 1000000 × G ÷ Q` | `input`                                 |
| `completion_ratio`                | `I × completion_ratio`              | `output`                                |
| `cache_ratio`                     | `I × cache_ratio`                   | 另选 `read`                             |
| `create_cache_ratio`              | `I × create_cache_ratio`            | 另选 `write`                            |
| Claude 明确标价的短写             | 短写 × 1.6                          | 另选 `write1h`                          |
| GPT 明确标价的短写                | 30 分钟同短写，12 小时为短写 × 2    | 另选 `extra.write30m`、`extra.write12h` |
| `quota_type = 1` 的 `model_price` | `model_price × G`                   | `each`，单位 USD / 次                   |

- 时长分支遵循源站的[模型名判断](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/model/model_pricing_conversion.go#L133-L148)和[时长系数](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/types/price_data.go#L10-L16)。未提供缓存报价时不推测源站默认价。别名不一定体现实际时长规则，启用缓存同步前请核实。扩展写入可能影响站内已有上下文阶梯时，需要单独调整。
- 倍率字典缺少 `quota_type`。若同一模型同时列出按次价和模型倍率，与[源站同步逻辑](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/controller/ratio_sync.go#L142-L198)一致，优先使用明确的按次价并提示。存在表达式或插件规则时停止自动套用。部分规则可在[条件计费](conditional-pricing.md#从-new-api-迁入)中离线识别为 v1 文本阶梯价，供独立试算或手动生成草稿，不保存或执行源脚本。
- 源价格使用十进制精确计算，必须能无损表示为最多 6 位小数且不超过 1,000,000 USD。缓存单价无法精确转换时，仍可只比较及调整基础价。选择加价或目标毛利时，仅建议售价按选定比例向上保留 6 位。
- `price_unavailable`、必要字段缺失、计费单位或分组不符的行只能参考。`/api/pricing` 中的 `37.5` 可能为[未配置价格的回退值](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/setting/ratio_setting/model_ratio.go#L385-L391)，也可能是正常报价，因此要求人工核对。固定 0 元及输入输出均为 0 元的报价只可试算。
- 图片、语音、视频和任务等可能另有数量或时长计费。对出现音频、图片倍率、特殊协议、典型媒体模型名称或插件规则的记录，不按普通文本模型套价。实时会话不能套用普通按次价。
- 对已有分时价只调整低峰基础档，保留高峰、长上下文阶梯、服务档、附加费、批次规则及项目协议。源站的[额度取整](https://github.com/QuantumNous/new-api/blob/06d1b71dee9c73b632ad6082d982b5d2cea1b4ab/common/quota_math.go#L157-L163)、最低扣费、路由和附加费不会照搬，迁入的单价相同也不保证逐笔账单一致。
- 原始分组上下文不适合公开分享，New API 迁入不生成公开报价快照。关闭弹窗清除本次数据。

可在仓库根目录执行 `node --test scripts/rust/price-sync-newapi.test.mjs`。测试只使用合成 JSON，无需源站或真实账号。
