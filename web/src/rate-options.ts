import type { Rate } from './data'
export const serviceTiers: Record<string, string> = {
  priority: '优先 · Priority',
  fast: '快速 · Fast',
  flex: '弹性 · Flex',
  scale: '规模 · Scale',
  batch: '上游批次 · Batch',
}
export const tierText = (code: string) =>
  serviceTiers[code] ||
  ({ unreported: '未回报，采用标准价', standard: '标准' } as Record<string, string>)[code] ||
  code
export const extras = {
  reasoning: '推理输出',
  write30m: '30 分钟写入',
  write12h: '12 小时写入',
  audioInput: '音频输入',
  audioRead: '音频命中',
  audioOutput: '音频输出',
  imageInput: '图片输入',
  imageRead: '图片命中',
  imageOutput: '图片输出',
  videoInput: '视频输入',
  videoRead: '视频命中',
}
export const fees = {
  perRequest: '每次请求附加费',
  minimum: '每次最低消费',
  webSearch: '联网搜索',
  webFetch: '网页抓取',
}
export type Extra = keyof typeof extras
export type Fee = keyof typeof fees
export const tiers = (card: Rate) => (card.tier ? [card.tier, ...(card.extraTiers || [])] : [])
export const batchLabel = (card: Rate) =>
  card.batch
    ? '按原价 ' +
      card.batch.bps / 100 +
      '% 计费 · ' +
      (card.batch.cache === 'input' ? '缓存按普通输入计' : '保留缓存价')
    : '无单独折扣'
export const templateNames = {
  flash: 'DeepSeek Flash',
  pro: 'DeepSeek V4 Pro',
  sonnet: 'Claude Sonnet 4.6',
  opus: 'Claude Opus 4.8',
  sol: 'GPT-6.2 Sol',
  astra: 'GPT-6.3 Astra',
  carbon: 'Gemini 4 Carbon',
  qwen: 'Qwen3.5 Plus · 国际',
}
export const sources = {
  claude: 'https://platform.claude.com/docs/en/about-claude/pricing',
  gpt: 'https://developers.openai.com/api/docs/pricing',
  gemini: 'https://ai.google.dev/gemini-api/docs/pricing',
  qwen: 'https://www.alibabacloud.com/help/en/model-studio/model-pricing',
  deepseek: 'https://api-docs.deepseek.com/quick_start/pricing/',
}
// Editable snapshots of standard USD token rates. Enterprise discounts,
// optional tools, storage and local batch discounts are separate decisions.
const tokens = (input: string, read: string, output: string, write?: string, write1h?: string): Rate => ({
  mode: 'tokens',
  input,
  output,
  read,
  write,
  write1h,
})
const gpt = (astra: boolean): Rate => ({
  ...tokens(astra ? '8' : '2', astra ? '0.4' : '0.1', astra ? '40' : '10'),
  extra: { write30m: astra ? '10' : '2.5', write12h: astra ? '20' : '5' },
  tier: {
    ...tokens(astra ? '16' : '4', astra ? '0.8' : '0.2', astra ? '60' : '15'),
    above: 272000,
    extra: { write30m: astra ? '20' : '5', write12h: astra ? '40' : '10' },
  },
})
export const examples: Record<string, { url: string; note: string; rate: Rate }> = {
  sonnet: {
    url: sources.claude,
    note: '含 5 分钟和 1 小时写入价。',
    rate: tokens('3', '0.30', '15', '3.75', '6'),
  },
  opus: {
    url: sources.claude,
    note: '含 5 分钟和 1 小时写入价。',
    rate: tokens('5', '0.50', '25', '6.25', '10'),
  },
  sol: { url: sources.gpt, note: '标准档，含 272K 阶梯和两种缓存写入时长。', rate: gpt(false) },
  astra: { url: sources.gpt, note: '标准档，含 272K 阶梯和两种缓存写入时长。', rate: gpt(true) },
  carbon: {
    url: sources.gemini,
    note: '标准档，含缓存读取，推理按输出计。请于 2027-01-12 前复核写入政策。',
    rate: tokens('4', '0.20', '20'),
  },
  qwen: {
    url: sources.qwen,
    note: '国际区标准输入与输出价，缓存优惠请按合同设置。',
    rate: {
      mode: 'tokens',
      input: '0.4',
      output: '2.4',
      tier: { mode: 'tokens', above: 256000, input: '0.5', output: '3' },
    },
  },
}
