import type { Rate } from './data'

export const priceFields = {
  input: '输入 · 未命中',
  output: '输出',
  read: '缓存读取',
  write: '写入 · 5 分钟',
  write1h: '写入 · 1 小时',
} as const
type Field = keyof typeof priceFields
export type UnitPrices = Partial<Record<Field, string>>
export const priceKeys = Object.keys(priceFields) as Field[]
export const quoteUnits = {
  single: '每 token',
  thousand: '每千 tokens',
  tenThousand: '每万 tokens',
  million: '每百万 tokens',
}
const scale = { single: 1_000_000n, thousand: 1_000n, tenThousand: 100n, million: 1n }
export const methods = { markup: '成本加价率', margin: '目标毛利率' }
export type Method = keyof typeof methods
export type Conversion = {
  currency: 'USD' | 'CNY'
  unit: keyof typeof quoteUnits
  exchange: string
  method: Method
  percent: string
  values: UnitPrices
}
export const emptyConversion: Conversion = {
  currency: 'USD',
  unit: 'million',
  exchange: '',
  method: 'markup',
  percent: '0',
  values: {},
}
const million = 1_000_000n
const max = million * million
type Ratio = { n: bigint; d: bigint }
const one = { n: 1n, d: 1n }

// No Number, parseFloat, or preliminary rounding of the converted cost.
function decimal(raw: string, digits: number): Ratio | null {
  if (typeof raw !== 'string' || raw.length > 40) return null
  const match = /^(\d{1,18})(?:\.(\d{1,18}))?$/.exec(raw.trim())
  if (!match || (match[2]?.length || 0) > digits) return null
  const tail = match[2] || ''
  return { n: BigInt(match[1] + tail), d: 10n ** BigInt(tail.length) }
}
function display(value: bigint, digits = 6) {
  const number = value.toString().padStart(digits + 1, '0')
  const tail = number.slice(-digits).replace(/0+$/, '')
  return number.slice(0, -digits) + (tail ? '.' + tail : '')
}
export function adjustment(method: Method, value: string) {
  const raw = decimal(value, 2)
  if (!raw) return null
  const bps = (raw.n * 100n) / raw.d
  if (method === 'markup' ? bps > 1_000_000n : bps >= 10000n) return null
  const n = method === 'markup' ? 10000n + bps : 10000n
  const d = method === 'markup' ? 10000n : 10000n - bps
  const divisor = method === 'markup' ? n : d
  const paired = (n - d) * 1_000_000n
  return {
    n,
    d,
    bps,
    equivalent: (paired % divisor ? '≈ ' : '') + display((paired + divisor / 2n) / divisor, 4) + '%',
  }
}
export const percentError = (method: Method) =>
  method === 'markup' ? '加价率须为 0 至 10000%，最多两位小数。' : '毛利率须为 0 至 99.99%，最多两位小数。'
type Result = { value?: string; rounded?: boolean; error?: string }
function quantize(n: bigint, d: bigint): Result {
  if (n > max * d) return { error: '超过 1,000,000 USD / 百万上限' }
  if (n > 0n && n < d) return { error: '低于最小单价 0.000001 USD / 百万' }
  return { value: display((n + d - 1n) / d), rounded: n % d !== 0n }
}
type Row = { key: Field; cost?: string; sale?: string; error?: string; rounded?: boolean }
export function convertPrices(input: Conversion) {
  const fx = input.currency === 'USD' ? one : decimal(input.exchange, 12)
  const factor = adjustment(input.method, input.percent)
  const exchangeError = !fx?.n ? '请填写 1 USD 可兑换的人民币金额，大于 0 且最多 12 位小数。' : ''
  const profitError = factor ? '' : percentError(input.method)
  const cost: UnitPrices = {},
    sale: UnitPrices = {}
  const rows = priceKeys.map((key): Row => {
    const value = input.values[key]
    if (value === undefined || !value.trim()) return { key }
    const raw = decimal(value, 18)
    if (!raw) return { key, error: '请填非负十进制数，整数和小数各不超过 18 位' }
    if (!fx?.n) return { key }
    const n = raw.n * scale[input.unit] * million * fx.d
    const d = raw.d * fx.n
    const base = quantize(n, d)
    if (!base.value) return { key, error: base.error }
    cost[key] = base.value
    const price = factor ? quantize(n * factor.n, d * factor.d) : undefined
    if (price?.value) sale[key] = price.value
    return {
      key,
      cost: base.value,
      sale: price?.value,
      rounded: base.rounded || price?.rounded,
      error: price?.error ? '售价' + price.error : undefined,
    }
  })
  const count = Object.keys(cost).length
  const valid = count > 0 && !exchangeError && !profitError && !rows.some((row) => row.error)
  return {
    rows,
    cost,
    sale,
    valid,
    count,
    exchangeError,
    profitError,
    factor,
    rounded: rows.some((r) => r.rounded),
  }
}

// Normalized Rust tier cards have an 'above' threshold but no mode. Never copy a
// whole base price over a tier or vice versa. Only replace explicitly filled cells.
export function destinations(rate: Rate) {
  if (rate.mode !== 'tokens') return []
  function options(card: Rate, high: boolean) {
    const prefix = rate.schedule ? (high ? '高峰 · ' : '低峰 · ') : ''
    const id = high ? 'peak' : 'base'
    const bands = card.tier ? [card.tier, ...(card.extraTiers || [])] : []
    return [
      { id, label: prefix + (bands.length ? '基础价' : '统一单价'), card, high, index: -1 },
      ...bands.map((item, index) => ({
        id: id + '-' + index,
        label: prefix + '超过 ' + item.above.toLocaleString('zh-CN') + ' tokens',
        card: item,
        high,
        index,
      })),
    ]
  }
  return [...options(rate, false), ...(rate.schedule ? options(rate.schedule.peak, true) : [])]
}
export function convertedRate(rate: Rate, target: string, values: UnitPrices): Rate | null {
  const dest = destinations(rate).find((t) => t.id === target)
  if (!dest) return null
  const patch: UnitPrices = {}
  for (const key of priceKeys) {
    const raw = values[key]
    if (raw === undefined) continue
    const exact = decimal(raw, 6)
    if (!exact || exact.n > million * exact.d) return null
    patch[key] = display((exact.n * million) / exact.d)
  }
  if (!Object.keys(patch).length) return null
  const next = { ...dest.card, ...patch }
  if (next.input && next.output && priceKeys.every((k) => /^0(?:\.0+)?$/.test(next[k] || '0'))) return null
  const base = dest.high ? rate.schedule!.peak : rate
  let updated: Rate
  if (dest.index === -1) updated = next
  else if (dest.index === 0) updated = { ...base, tier: { ...base.tier!, ...patch } }
  else
    updated = {
      ...base,
      extraTiers: base.extraTiers!.map((t, i) => (i + 1 === dest.index ? { ...t, ...patch } : t)),
    }
  return dest.high ? { ...rate, schedule: { ...rate.schedule!, peak: updated } } : updated
}
