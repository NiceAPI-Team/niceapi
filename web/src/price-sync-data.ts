import type { Model } from './data'
import type { adjustment } from './price-convert-data'

export const sources = { openrouter: 'OpenRouter', litellm: 'LiteLLM' }
export type Source = keyof typeof sources
export const byteLimit = 8 * 1024 * 1024
const unit = 'USD/1M tokens'
const format = 'niceapi-quotes-v1'
const fields = ['input', 'output', 'read', 'write', 'write1h'] as const
type Field = (typeof fields)[number]
type ObjectMap = Record<string, unknown>
type Price = Partial<Record<Field, string>>
const labels = {
  dynamic: '动态定价',
  precision: '单价无效或精度超限',
  special: '有条件价或其他计费项',
  cache: '缓存报价不完整',
  cachePrecision: '缓存单价无效或精度超限，保留原价',
  missingAlias: '别名无有效目标',
  other: '非标准文本计费',
}
type Flag = keyof typeof labels
export type Quote = Price & { id: string; flags: Flag[]; embedding: boolean; aliasOf?: string }
export type Catalog = { source: Source; items: Quote[]; skipped: number }
type Local = Pick<Model, 'name' | 'kind' | 'lanes' | 'rate' | 'version' | 'priceId'>
const object = (v: unknown): v is ObjectMap => !!v && typeof v === 'object' && !Array.isArray(v)
const invalid = '只接受 OpenRouter /models、LiteLLM 价格目录或 NiceAPI 报价快照。'
const sensitive = '文件疑似包含密钥或连接配置。请先删除敏感内容，只导入公开报价。'
const credential =
  /^(?:token|key|auth|bearer|(?:.*[_-])?(?:api[-_]?key|secret|secret[-_]?key|password|passwd|(?:auth|access|refresh|id|bearer|authorization)[-_]?token|(?:private|access)[-_]?key(?:[-_]?id)?|credentials?|authorization|api[-_]?base|base[-_]?url|headers?|cookie|litellm_params|model_list))$/i
const privateValue =
  /(?:\b(?:sk-|ghp_|github_pat_|sk_live_)[\w-]{12,}|\bBearer\s+[\w.-]{10,}|-----BEGIN [\w ]*PRIVATE KEY|(?:api[_-]?key|secret|password)\s*[=:]\s*\S+|https?:\/\/[^\s/]+:[^\s/]+@)/i

// Reject duplicate object keys before JSON.parse can silently discard a unit price.
// No source text or arbitrary metadata survives the projection into Quote.
function parse(text: string): ObjectMap {
  if (text.length > byteLimit || new TextEncoder().encode(text).length > byteLimit)
    throw new Error('报价文件不能超过 8 MiB。')
  try {
    const stack: Set<string>[] = []
    for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"(?:\s*:)?|[{}]/g)) {
      if (token === '{') stack.push(new Set())
      else if (token === '}') stack.pop()
      else if (token.endsWith(':')) {
        const key: string = JSON.parse(token.slice(0, -1))
        if (
          credential.test(key) ||
          privateValue.test(key) ||
          ['__proto__', 'constructor', 'prototype'].includes(key)
        )
          throw new Error(sensitive)
        const parent = stack.at(-1)
        if (parent?.has(key)) throw new Error('JSON 存在重复键，请先去重。')
        parent?.add(key)
      }
      if (stack.length > 32) throw new Error(invalid)
    }
    const raw: unknown = JSON.parse(
      text.replace(/^\uFEFF/, ''),
      (_key: string, v: unknown, context?: { source?: string }) => {
        if (typeof v === 'string' && privateValue.test(v)) throw new Error(sensitive)
        if (typeof v === 'number') return context?.source ?? String(v)
        return v
      },
    )
    if (object(raw)) return raw
    throw new Error(invalid)
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError)
      throw new Error('无法解析 JSON，请检查格式。')
    throw error
  }
}

const max = 1_000_000_000_000n
// Store one millionth of a dollar per million tokens. Decimal exponents are
// common in LiteLLM's map. Never multiply a binary float by a currency scale.
function scaled(raw: string, places: number): bigint {
  const match = /^(0|[1-9]\d{0,18})(?:\.(\d{1,30}))?(?:[eE]([+-]?\d{1,3}))?$/.exec(raw)
  if (!match) throw new Error('金额格式无效')
  const tail = match[2] || ''
  const shift = places + Number(match[3] || 0) - tail.length
  if (Math.abs(shift) > 40) throw new Error('精度超限')
  const digits = BigInt(match[1] + tail)
  const factor = 10n ** BigInt(Math.abs(shift))
  if (shift < 0 && digits % factor) throw new Error('精度超限')
  const result = shift < 0 ? digits / factor : digits * factor
  if (result > max) throw new Error('单价超限')
  return result
}
function decimal(n: bigint, places = 6) {
  const digits = n.toString().padStart(places + 1, '0')
  const fraction = digits.slice(-places).replace(/0+$/, '')
  return digits.slice(0, -places) + (fraction ? '.' + fraction : '')
}
export const perToken = (value: string) => decimal(scaled(value, 6), 12)
export function markupBps(value: string) {
  return /^(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(value) && Number(value) <= 10000 ? scaled(value, 2) : null
}

function normalize(id: string, raw: ObjectMap, source: Source, snapshot: boolean): Quote {
  const router = source === 'openrouter'
  const prices = snapshot || !router ? raw : object(raw.pricing) ? raw.pricing : {}
  const keys: readonly string[] = snapshot
    ? fields
    : router
      ? ['prompt', 'completion', 'input_cache_read', 'input_cache_write', 'input_cache_write_1h']
      : [
          'input_cost_per_token',
          'output_cost_per_token',
          'cache_read_input_token_cost',
          'cache_creation_input_token_cost',
          'cache_creation_input_token_cost_above_1hr',
        ]
  const flags = new Set<Flag>()
  if (
    !snapshot &&
    [raw, prices].some((p) => (p.currency && p.currency !== 'USD') || (p.unit && p.unit !== 'USD/token'))
  )
    flags.add('other')
  const rate: Price = {}
  for (const [index, field] of fields.entries()) {
    const value = prices[keys[index]]
    if (value == null) continue
    if (value === '-1') {
      flags.add(index < 2 ? 'dynamic' : 'cachePrecision')
      continue
    }
    try {
      if (typeof value !== 'string') throw new Error()
      rate[field] = decimal(scaled(value, snapshot ? 6 : 12))
    } catch {
      flags.add(index < 2 ? 'precision' : 'cachePrecision')
    }
  }
  let embedding = false
  if (snapshot) {
    if (!Array.isArray(raw.flags) || typeof raw.embedding !== 'boolean') throw new Error(invalid)
    for (const flag of raw.flags) {
      if (typeof flag !== 'string' || !Object.hasOwn(labels, flag)) throw new Error(invalid)
      flags.add(flag as Flag)
    }
    embedding = raw.embedding
  } else if (router) {
    const outputs = object(raw.architecture) ? raw.architecture.output_modalities : null
    embedding = Array.isArray(outputs) && outputs.includes('embeddings')
    if (Array.isArray(outputs) && !outputs.includes('text') && !embedding) flags.add('other')
    if (
      Array.isArray(raw.endpoints) &&
      raw.endpoints.length &&
      raw.endpoints.every((p) => p === '/api/v1/batches')
    )
      flags.add('other')
    if (
      Object.entries(prices).some(
        ([k, v]) => !keys.includes(k) && v != null && v !== '0' && (!Array.isArray(v) || v.length),
      )
    )
      flags.add('special')
  } else {
    embedding = raw.mode === 'embedding' || raw.mode === 'embeddings'
    if (
      raw.mode &&
      !embedding &&
      !['chat', 'completion', 'text_completion', 'responses'].includes(String(raw.mode))
    )
      flags.add('other')
    if (Object.keys(prices).some((k) => k.includes('cost') && !keys.includes(k))) flags.add('special')
  }
  if ((!rate.read || !rate.write) && !flags.has('cachePrecision')) flags.add('cache')
  const result: Quote = { id, ...rate, embedding, flags: [...flags] }
  if (snapshot && validId(raw.aliasOf)) result.aliasOf = raw.aliasOf
  return result
}

function validId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    !!id &&
    id === id.trim() &&
    id.length <= 256 &&
    !/[\u0000-\u001f\u007f<>]/.test(id)
  )
}

export function parseCatalog(text: string, expected?: Source): Catalog {
  const raw = parse(text)
  const snapshot = raw.format === format
  const source = snapshot ? raw.source : Array.isArray(raw.data) ? 'openrouter' : 'litellm'
  if ((source !== 'litellm' && source !== 'openrouter') || (expected && (expected !== source || snapshot)))
    throw new Error(invalid)
  if (!snapshot && ((raw.currency && raw.currency !== 'USD') || (raw.unit && raw.unit !== 'USD/token')))
    throw new Error('源报价须使用 USD/token。')
  const rows = snapshot ? raw.items : raw.data
  if (snapshot && raw.unit !== unit) throw new Error('快照必须注明 USD/1M tokens。')
  const items: Quote[] = []
  let skipped = 0
  const seen = new Set<string>()
  function add(key: unknown, value: unknown) {
    if (!validId(key) || !object(value)) {
      skipped++
      return
    }
    if (seen.has(key)) throw new Error('报价中有重复模型 ID，请先去重。')
    seen.add(key)
    let record: ObjectMap = value
    let target = key
    const chain = new Set([key])
    // LiteLLM alias_of entries provide no rates themselves. Resolve only exact
    // targets from this file, never fallback patterns or another provider.
    while (!snapshot && source === 'litellm' && Object.hasOwn(record, 'alias_of')) {
      const id = record.alias_of
      if (
        !validId(id) ||
        Object.keys(record).length !== 1 ||
        chain.has(id) ||
        chain.size > 16 ||
        !Object.hasOwn(raw, id) ||
        !object(raw[id])
      ) {
        items.push({ id: key, embedding: false, flags: ['missingAlias', 'cache'] })
        return
      }
      target = id
      chain.add(id)
      record = raw[id]
    }
    const result = normalize(key, record, source as Source, snapshot)
    if (target !== key) result.aliasOf = target
    items.push(result)
  }
  if (snapshot || source === 'openrouter') {
    if (!Array.isArray(rows) || (!snapshot && !rows.some((r) => object(r) && object(r.pricing))))
      throw new Error(invalid)
    for (const row of rows) add(object(row) ? row.id : null, row)
  } else {
    for (const [id, data] of Object.entries(raw)) {
      if (
        id === 'sample_spec' ||
        !object(data) ||
        !Object.keys(data).some(
          (k) => k === 'litellm_provider' || k === 'alias_of' || k.includes('_cost_per_'),
        )
      ) {
        skipped++
        continue
      }
      add(id, data)
    }
  }
  if (!items.length || items.length > 20000) throw new Error(invalid)
  return { source, items, skipped }
}
export function snapshot(catalog: Catalog) {
  return JSON.stringify({ format, source: catalog.source, unit, items: catalog.items }, null, 2)
}
export function warnings(q: Quote) {
  return [
    ...(q.aliasOf ? ['别名 → ' + q.aliasOf] : []),
    ...q.flags.map((f) => labels[f]),
    ...(!q.input || !q.output ? ['缺少输入或输出价'] : []),
  ]
}
export function canEstimate(q: Quote): q is Quote & { input: string; output: string } {
  return (
    !!q.input && !!q.output && !q.flags.some((f) => f === 'precision' || f === 'dynamic' || f === 'other')
  )
}
// Keep the exact adjustment ratio. A rounded markup cannot represent many target margins.
type Factor = bigint | ReturnType<typeof adjustment>
export function suggestion(q: Quote, factor: Factor) {
  if (!canEstimate(q) || factor === null) return null
  const { n, d } = typeof factor === 'bigint' ? { n: 10000n + factor, d: 10000n } : factor
  if (n < 10000n || n > 1_010_000n || d < 1n || d > 10000n || (d !== 10000n && n !== 10000n)) return null
  const apply = (s: string) => (scaled(s, 6) * n + d - 1n) / d
  const input = apply(q.input),
    output = apply(q.output)
  if (input > max || output > max) return null
  return { input: decimal(input), output: decimal(output) }
}

export function matchQuote(model: Local, prices: Map<string, Quote>, manual?: string) {
  if (manual) return { quote: prices.get(manual), via: '手动指定' }
  const ids = [model.name, ...(model.lanes || []).filter((l) => l.weight > 0).map((l) => l.upstream)]
  const found = [...new Set(ids.filter((id) => prices.has(id)))]
  if (found.length !== 1) return { quote: undefined, via: found.length ? '匹配到多条报价' : '未匹配报价' }
  return { quote: prices.get(found[0]), via: found[0] === model.name ? '模型同名' : '上游同名' }
}
export function compareQuote(model: Local, prices: Map<string, Quote>, bps: Factor, manual?: string) {
  const { quote, via } = matchQuote(model, prices, manual)
  const next = quote && suggestion(quote, bps)
  const rate = model.rate
  const notes = quote ? warnings(quote) : []
  let blocked = ''
  if (!quote) blocked = via
  else if (rate.mode !== 'tokens') blocked = rate.mode === 'free' ? '免费，仅试算' : '非 token 计费'
  else if (!model.version || !model.priceId || !rate.input || !rate.output) blocked = '站内价表不完整'
  else if (
    (quote.embedding && model.kind !== 'embedding') ||
    (model.kind === 'embedding' && quote.output !== '0')
  )
    blocked = '模型用途不匹配'
  else if (!next) blocked = bps === null ? '请检查定价比例' : notes.length ? '需核对报价' : '单价超限'
  else if (next.input === '0' && next.output === '0') blocked = '零价，仅试算'
  else if (rate.input === next.input && rate.output === next.output) blocked = '售价不变'
  if (rate.mode === 'tokens') {
    if (rate.schedule || rate.tier || rate.extra || rate.fees || rate.serviceBps || rate.batch)
      notes.push('保留原特殊规则')
    if (
      quote &&
      (['read', 'write', 'write1h'] as const).some(
        (field) => quote[field] !== undefined && quote[field] !== rate[field],
      )
    )
      notes.push('缓存价不同')
  }
  const entry =
    !blocked && next ? { name: model.name, version: model.version, rate: { ...rate, ...next } } : undefined
  return { model, quote, via, blocked, notes, next, entry }
}

export function groupNotices(rows: string[][], cacheVisible = false) {
  const collapsed = new Set<string>()
  const summary: string[] = []
  if (rows.length > 1) {
    const counts = new Map<string, number>()
    for (const notes of rows) for (const text of new Set(notes)) counts.set(text, (counts.get(text) || 0) + 1)
    for (const [text, count] of counts) {
      if (count <= 1 || text.startsWith('别名 → ')) continue
      // A missing cache field remains visible in the cell itself. Other risks
      // stay on their individual rows unless they apply to this entire page.
      if (count === rows.length || (cacheVisible && text === labels.cache)) {
        collapsed.add(text)
        summary.push(count + ' 款 · ' + text)
      }
    }
  }
  return { summary, details: rows.map((notes) => notes.filter((text) => !collapsed.has(text))) }
}
export function trial(price: Price, input: string, output: string) {
  if (
    !price.input ||
    !price.output ||
    ![input, output].every((v) => /^(0|[1-9]\d{0,8})$/.test(v) && Number(v) <= 100_000_000)
  )
    return null
  return decimal(scaled(price.input, 6) * BigInt(input) + scaled(price.output, 6) * BigInt(output), 12)
}
