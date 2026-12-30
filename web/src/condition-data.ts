import type { Extra } from './rate-options'

// Billing is always calculated by the gateway. These helpers only describe
// the rule or prepare a usage sample for the simulator.
export const metrics = {
  total: '总输入',
  output: '总输出',
  tokens: '输入与输出之和',
  input: '未命中输入',
  read: '缓存命中',
  write: '普通写入',
  write1h: '1 小时写入',
  reasoning: '推理输出',
}
export const operators = { gt: '>', gte: '≥', lt: '<', lte: '≤', eq: '=' }
export const coreRates = {
  input: '输入',
  read: '缓存命中',
  write: '普通写入',
  write1h: '1 小时写入',
  output: '输出',
}
export type Metric = keyof typeof metrics
export type PriceKey = keyof typeof coreRates | Extra
export type Predicate = { metric: Metric; op: keyof typeof operators; value: number }
export type Segment = { metric: Metric; after: number; through?: number; unit: string }
export type Branch = {
  name: string
  when: Predicate[]
  rates?: Partial<Record<PriceKey, string>>
  fee?: string
  bands?: Segment[]
}
export type Evidence = {
  kind: string
  name?: string
  checks?: (Predicate & { actual: number })[]
  metric?: Metric
  after?: number
  through?: number
}
const num = (v?: number) => (v != null && Number.isFinite(v) && v >= 0 ? v.toLocaleString('zh-CN') : '…')
export function criteria(when: Predicate[]) {
  return (
    when.map((t) => metrics[t.metric] + ' ' + operators[t.op] + ' ' + num(t.value)).join(' 且 ') ||
    '其余全部请求'
  )
}
export function interval(v: Pick<Evidence, 'metric' | 'after' | 'through'>) {
  return (
    (v.metric ? metrics[v.metric] : '用量') +
    ' ' +
    (v.through != null
      ? '第 ' + num((v.after ?? 0) + 1) + ' 至 ' + num(v.through) + ' 个'
      : '超过 ' + num(v.after) + ' 的部分')
  )
}
export function evidenceName(v: Evidence) {
  if (v.kind === 'condition') return '命中 · ' + v.name
  if (v.kind === 'progressive') return '累进加收 · ' + interval(v)
  return ''
}
export function evidenceDetail(v: Evidence & { unit: string }) {
  if (v.kind !== 'condition') return ''
  const tests =
    v.checks
      ?.map((t) => metrics[t.metric] + ' ' + num(t.actual) + ' ' + operators[t.op] + ' ' + num(t.value))
      .join(' 且 ') || '其余全部请求'
  return tests + (v.unit !== '0' ? ' · 附加 $' + v.unit + ' / 次' : '')
}
export function describe(rule: Branch, fields: Record<string, string>) {
  const cells = Object.entries(rule.rates || {}).map(([k, v]) => fields[k] + ' $' + (v || '…'))
  return (
    [
      ...(cells.length ? ['改用 ' + cells.join('、') + ' / 百万'] : []),
      ...(rule.bands || []).map((b) => interval(b) + '，加收 $' + (b.unit || '…') + ' / 百万'),
      ...(rule.fee != null ? ['每次另收 $' + (rule.fee || '…')] : []),
    ].join('。') || '请选择一项计费方式'
  )
}
export const quantityLimit = (metric: Metric) =>
  metric === 'tokens' ? 500000000 : metric === 'total' ? 400000000 : 100000000

// Choose integer usage that satisfies this rule in isolation. The gateway
// still decides which branch wins, including any earlier, overlapping one.
export function probe(rule: Branch, boundary?: { index: number; n: number }) {
  const floor: Record<string, number> = {},
    cap: Record<string, number> = {}
  for (const k of Object.keys(metrics)) {
    floor[k] = 0
    cap[k] = k === 'tokens' ? 200000000 : 100000000
  }
  const tests = rule.when.length
    ? rule.when
    : rule.bands?.length
      ? [{ metric: rule.bands[0].metric, op: 'gt', value: rule.bands[0].after }]
      : []
  for (const [i, t] of tests.entries()) {
    const { metric: k } = t
    const op = boundary?.index === i ? 'eq' : t.op
    const n = boundary?.index === i ? boundary.n : t.value
    if (!Number.isSafeInteger(n) || n < 0) return null
    if (op === 'gt' || op === 'gte' || op === 'eq') floor[k] = Math.max(floor[k], n + (op === 'gt' ? 1 : 0))
    if (op === 'lt' || op === 'lte' || op === 'eq') cap[k] = Math.min(cap[k], n - (op === 'lt' ? 1 : 0))
  }
  const parts = ['input', 'read', 'write', 'write1h']
  floor.total = Math.max(
    floor.total,
    parts.reduce((n, k) => n + floor[k], 0),
  )
  cap.total = Math.min(
    cap.total,
    parts.reduce((n, k) => n + cap[k], 0),
  )
  floor.output = Math.max(floor.output, floor.reasoning)
  floor.tokens = Math.max(floor.tokens, floor.total + floor.output)
  cap.tokens = Math.min(cap.tokens, cap.total + cap.output)
  if (Object.keys(metrics).some((k) => floor[k] > cap[k])) return null
  const choose = (a: number, n: number, b: number) => Math.min(b, Math.max(a, n))
  const total = choose(
    Math.max(floor.total, floor.tokens - cap.output),
    10000,
    Math.min(cap.total, cap.tokens - floor.output),
  )
  const output = choose(
    Math.max(floor.output, floor.tokens - total),
    1000,
    Math.min(cap.output, cap.tokens - total),
  )
  let remaining = total - parts.reduce((n, k) => n + floor[k], 0)
  for (const k of parts) {
    const add = Math.min(remaining, cap[k] - floor[k])
    floor[k] += add
    remaining -= add
  }
  return {
    total: String(total),
    output: String(output),
    read: String(floor.read),
    write: String(floor.write),
    write1h: String(floor.write1h),
    reasoning: String(floor.reasoning),
  }
}
