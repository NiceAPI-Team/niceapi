import type { Model, Rate } from './data'
import type { adjustment } from './price-convert-data'

export const sources = { openrouter: 'OpenRouter', litellm: 'LiteLLM', newapi: 'New API' }
export type Source = keyof typeof sources
export const byteLimit = 8 * 1024 * 1024
const unit = 'USD/1M tokens'
const format = 'niceapi-quotes-v1'
const fields = ['input', 'output', 'read', 'write', 'write1h'] as const
type Field = (typeof fields)[number]
type ObjectMap = Record<string, unknown>
type Price = Partial<Record<Field | 'each' | 'write30m' | 'write12h', string>>
const labels = {
  dynamic: '动态定价',
  precision: '单价无效或精度超限',
  special: '有条件价或其他计费项',
  cache: '缓存报价不完整',
  cachePrecision: '缓存单价无效或精度超限，保留原价',
  missingAlias: '别名无有效目标',
  other: '非标准文本计费',
  unavailable: '未定价或缺少必要单价',
  unknownMode: '计费单位或模式待核对',
  fallback: '疑似缺省倍率 37.5，请核对真实报价',
  groupMismatch: '所选组不可用或启用范围缺失',
  expression: '含计费表达式，需人工迁入',
  plugin: '插件计费，需核对任务单位',
  media: '含音频或图片倍率，需单独核对',
  fixedFirst: '同时有按量字段，按次价优先',
}
type Flag = keyof typeof labels
export type Quote = Price & {
  formula?: Rate
  id: string
  flags: Flag[]
  embedding: boolean
  aliasOf?: string
  fixed?: boolean
  purpose?: 'text' | 'embedding' | 'rerank'
}
export type Catalog = {
  source: Source
  items: Quote[]
  skipped: number
  migration?: Migration
  basis?: { name: string; ratio: string; quota: string; kind: Migration['kind'] }
}
type Local = Pick<Model, 'name' | 'kind' | 'lanes' | 'rate' | 'version' | 'priceId'>
const object = (v: unknown): v is ObjectMap => !!v && typeof v === 'object' && !Array.isArray(v)
const invalid = '只接受 OpenRouter、LiteLLM、New API 公开报价或 NiceAPI 报价快照。'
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
    const source = text.replace(/^\uFEFF/, '')
    let legacy = false
    let raw: unknown = JSON.parse(source, (_key: string, v: unknown, context?: { source?: string }) => {
      if (typeof v === 'string' && privateValue.test(v)) throw new Error(sensitive)
      if (typeof v === 'number') {
        if (!context?.source) legacy = true
        return context?.source
      }
      return v
    })
    // Legacy revivers cannot expose the source token. The payload is already
    // valid JSON, so quote number literals outside strings without converting
    // them to binary floats, including underflow and long decimal fractions.
    if (legacy)
      raw = JSON.parse(
        source.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g, (t) =>
          t.startsWith('"') ? t : '"' + t + '"',
        ),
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

// New API's public responses contain ratios and per-request prices. Resolve
// those only after the operator has selected a price basis. Do not retain
// arbitrary metadata, billing expressions or executable provider rules.
type Ratio = { n: bigint; d: bigint }
type MigratingRow = {
  formula?: Leaf[]
  id: string
  flags: Flag[]
  fixed: boolean
  groups?: string[]
  purpose?: Quote['purpose']
  embedding: boolean
  base?: Ratio
  output?: Ratio
  read?: Ratio
  write?: Ratio
}
type Migration = {
  kind: 'pricing' | 'ratio_config'
  groups: { name: string; ratio: string }[]
  rows: MigratingRow[]
}
export type Basis = { quota: string; group: string; custom?: string }
const rateKeys = [
  'model_ratio',
  'completion_ratio',
  'cache_ratio',
  'create_cache_ratio',
  'model_price',
  'billing_mode',
  'billing_expr',
  'image_ratio',
  'audio_ratio',
  'audio_completion_ratio',
]
const knownPricing = new Set([
  ...rateKeys,
  'quota_type',
  'price_unavailable',
  'pricing_version',
  'ordinary_pricing',
  'ordinary_pricing_groups',
  'billing_plugin_usage_schemas',
  'billing_plugin_variants',
  'billing_usage_schema',
  'billing_usage_examples',
  'plugin_billing_expr',
])
const supported = new Set([
  'openai',
  'openai-response',
  'openai-response-compact',
  'anthropic',
  'gemini',
  'embeddings',
  'jina-rerank',
])
const factorOne = { n: 1n, d: 1n }
function ratio(raw: unknown): Ratio | undefined {
  if (typeof raw !== 'string' || raw.length > 56) return
  const match = /^(0|[1-9]\d{0,17})(?:\.(\d{1,30}))?(?:[eE]([+-]?\d{1,2}))?$/.exec(raw)
  if (!match) return
  const tail = match[2] || ''
  const shift = Number(match[3] || 0) - tail.length
  if (Math.abs(shift) > 42) return
  const digits = BigInt(match[1] + tail)
  return shift < 0 ? { n: digits, d: 10n ** BigInt(-shift) } : { n: digits * 10n ** BigInt(shift), d: 1n }
}
// Read a small, non-executable v1 price language. Keep only typed thresholds
// and decimal coefficients. Never send source expressions or labels to the API.
type Leaf = { test?: import('./condition-data').Predicate; amounts: Record<string, Ratio> }
function tierLeaves(raw: unknown): Leaf[] | undefined {
  if (typeof raw !== 'string' || raw.length > 4096 || privateValue.test(raw)) return
  let source = raw.trim().replace(/^v1:\s*/, '')
  const leaves: Leaf[] = []
  let signature = '',
    last = 0,
    axis = '',
    increasing = false
  while (source && leaves.length <= 8) {
    const prefix = /^(len|c)\s*(<=|>=|<|>)\s*([1-9]\d{0,7})\s*\?\s*/.exec(source)
    let test: Leaf['test']
    if (prefix) {
      const [, metric, op, value] = prefix
      const up = op[0] === '<'
      const edge = Number(value) + (op === '<' || op === '>=' ? -1 : 0)
      if (axis && (axis !== metric || up !== increasing || (up ? edge <= last : edge >= last))) return
      axis = metric
      last = edge
      increasing = up
      test = { metric: metric === 'len' ? 'total' : 'output', op: up ? 'lte' : 'gt', value: edge }
      source = source.slice(prefix[0].length)
    }
    const tier = /^tier\s*\(\s*"[a-zA-Z0-9 \u4e00-\u9fff_./-]{1,48}"\s*,\s*([^()]{1,640})\)/.exec(source)
    if (!tier) return
    const amounts: Record<string, Ratio> = {}
    for (const term of tier[1].split('+')) {
      const m = /^(p|c|cr|cc|cc1h|cc12h)\s*\*\s*((?:0|[1-9]\d{0,6})(?:\.\d{1,12})?)$/.exec(term.trim())
      if (!m || Object.hasOwn(amounts, m[1])) return
      const price = ratio(m[2])
      if (!price) return
      amounts[m[1]] = price
    }
    if (!amounts.p || !amounts.c || (!amounts.cc && (amounts.cc1h || amounts.cc12h))) return
    const fields = Object.keys(amounts).sort().join(',')
    if (signature && signature !== fields) return
    signature = fields
    leaves.push({ test, amounts })
    source = source.slice(tier[0].length).trim()
    if (!test) return source || leaves.length < 2 ? undefined : leaves
    if (!source.startsWith(':')) return
    source = source.slice(1).trim()
  }
}
function formulaRate(leaves: Leaf[], group: Ratio): Rate | undefined {
  if (group.n <= 0n) return
  const conditions: NonNullable<Rate['conditions']> = []
  for (const { test, amounts: a } of leaves) {
    function amount(v: Ratio, factor = 1n, basis = 1n) {
      const n = v.n * group.n * factor * 1_000_000n,
        d = v.d * group.d * basis
      return n % d === 0n && n / d <= max ? decimal(n / d) : undefined
    }
    const write = a.cc || a.p
    const rates = {
      input: amount(a.p),
      output: amount(a.c),
      read: amount(a.cr || a.p),
      write: amount(write),
      write1h: a.cc1h ? amount(a.cc1h) : amount(write, 8n, 5n),
      write12h: a.cc12h ? amount(a.cc12h) : amount(write, 2n),
    }
    if (Object.values(rates).includes(undefined) || (rates.input === '0' && rates.output === '0')) return
    if (!test) {
      const { write12h, ...base } = rates
      return { mode: 'tokens', ...base, extra: { write12h }, conditions }
    }
    conditions.push({ name: '迁入分支 ' + (conditions.length + 1), when: [test], rates })
  }
}
export function migrateExpression(raw: string, group: string) {
  const multiplier = ratio(group.trim())
  if (!multiplier?.n) throw new Error('请填写源站实际组倍率。按原价迁入时填 1。')
  const leaves = tierLeaves(raw)
  if (!leaves)
    throw new Error('仅支持按 len 或 c 单向分档的 v1 文本公式，各档需含相同计价项。其他规则请手动核对。')
  const rate = formulaRate(leaves, multiplier)
  if (!rate) throw new Error('组倍率换算后有零价、超限或超出六位小数的金额，请手动复核。')
  return rate
}

function nonempty(value: unknown) {
  if (value == null || value === '') return false
  if (Array.isArray(value)) return !!value.length
  return !object(value) || !!Object.keys(value).length
}
function migrationInput(raw: ObjectMap): Catalog | null {
  const list =
    Array.isArray(raw.data) && raw.data.some((r) => object(r) && Object.hasOwn(r, 'model_name'))
      ? raw.data
      : null
  const maps = object(raw.data) ? raw.data : raw
  if (!list && !['model_ratio', 'model_price', 'billing_mode', 'billing_expr'].some((k) => object(maps[k])))
    return null
  if (raw.success !== undefined && raw.success !== true) throw new Error('源站未返回成功的公开报价。')
  if ((raw.currency && raw.currency !== 'USD') || raw.unit || raw.format || raw.quota_per_unit != null)
    throw new Error('此文件声明了非标准单位或额度，请核实源站计价口径。')
  const groups: Migration['groups'] = []
  if (raw.group_ratio != null) {
    if (!object(raw.group_ratio)) throw new Error('分组倍率格式无效。')
    for (const [name, r] of Object.entries(raw.group_ratio)) {
      if (!validId(name) || name.length > 80 || groups.length >= 500)
        throw new Error('请检查报价中的分组名称或数量。')
      if (!ratio(r) || typeof r !== 'string') throw new Error('发现缺少或无效的分组倍率，请核对源站文件。')
      if (name !== 'auto' && (!object(raw.usable_group) || Object.hasOwn(raw.usable_group, name)))
        groups.push({ name, ratio: r })
    }
  }
  const rows: MigratingRow[] = []
  const names = new Set<string>()
  const add = (id: unknown, row: ObjectMap) => {
    if (!validId(id) || rows.length >= 20000) throw new Error('请检查 New API 的模型名称与数量。')
    if (names.has(id)) throw new Error('报价中有重复模型 ID，请先去重。')
    names.add(id)
    const flags = new Set<Flag>()
    const fixed = list ? row.quota_type === '1' : Object.hasOwn(row, 'model_price')
    if (
      (row.price_unavailable !== undefined && row.price_unavailable !== false) ||
      row.ordinary_pricing === false
    )
      flags.add('unavailable')
    if (list && row.quota_type !== '0' && row.quota_type !== '1') flags.add('unknownMode')
    if (
      (row.billing_mode != null && row.billing_mode !== '' && row.billing_mode !== 'ratio') ||
      nonempty(row.billing_expr)
    )
      flags.add('expression')
    if (
      Object.entries(row).some(
        ([k, v]) =>
          (k.startsWith('billing_plugin') || k.startsWith('billing_usage') || k === 'plugin_billing_expr') &&
          nonempty(v),
      )
    )
      flags.add('plugin')
    if (
      (row.currency && row.currency !== 'USD') ||
      row.unit ||
      row.quota_per_unit != null ||
      Object.keys(row).some(
        (k) =>
          !knownPricing.has(k) &&
          /(?:^|_)(?:ratio|price|pricing|cost|quota|fee|multiplier|surcharge|billing|expr|cache|discount|tier|tiers)(?:_|$)/i.test(
            k,
          ),
      )
    )
      flags.add('unknownMode')
    // Media model names can carry per-image, duration or task multipliers
    // even on an otherwise ordinary compatibility endpoint.
    if (
      /(?:^|[-_/.])(?:dall-e|imagen|flux|(?:gpt|qwen|z)-image|wanx?\d[\d.]*-(?:image|t2i)|sora|midjourney|tts|whisper)(?:[-_/.]|$)/i.test(
        id,
      )
    )
      flags.add('other')
    const endpoints = row.supported_endpoint_types
    if (endpoints != null && (!Array.isArray(endpoints) || endpoints.some((e) => !supported.has(e))))
      flags.add('other')
    if (['image_ratio', 'audio_ratio', 'audio_completion_ratio'].some((k) => row[k] != null))
      flags.add('media')
    const purposes = new Set(
      Array.isArray(endpoints)
        ? endpoints.map((e) =>
            e === 'embeddings'
              ? ('embedding' as const)
              : e === 'jina-rerank'
                ? ('rerank' as const)
                : ('text' as const),
          )
        : [],
    )
    if (purposes.size > 1) flags.add('other')
    const [purpose] = purposes
    const embedding = purpose === 'embedding'
    const enabled = row.enable_groups
    let access = Array.isArray(enabled) && enabled.every(validId) ? enabled : undefined
    if (enabled !== undefined && !access?.length) flags.add('groupMismatch')
    const ordinary = row.ordinary_pricing_groups
    if (ordinary !== undefined) {
      if (!Array.isArray(ordinary) || !ordinary.every(validId) || !ordinary.length) flags.add('groupMismatch')
      else if (!ordinary.includes('all')) {
        access = access?.includes('all') ? ordinary : access?.filter((name) => ordinary.includes(name))
        if (!access?.length) flags.add('groupMismatch')
      }
    }
    const base = ratio(fixed ? row.model_price : row.model_ratio)
    const output = ratio(row.completion_ratio)
    if ((!base || (!fixed && !output)) && !flags.has('expression') && !flags.has('plugin'))
      flags.add('unavailable')
    if (list && !fixed && base && base.n * 2n === base.d * 75n) flags.add('fallback')
    if (!fixed && row.model_price != null && ratio(row.model_price)?.n !== 0n) flags.add('unknownMode')
    if (fixed && !list && row.model_ratio != null) flags.add('fixedFirst')
    const read = ratio(row.cache_ratio),
      write = ratio(row.create_cache_ratio)
    if (!fixed && !flags.size) {
      if ((row.cache_ratio != null && !read) || (row.create_cache_ratio != null && !write))
        flags.add('cachePrecision')
      if (!read || !write) flags.add('cache')
    }
    const formula =
      flags.size === 1 &&
      flags.has('expression') &&
      !fixed &&
      row.billing_mode === 'tiered_expr' &&
      (!purpose || purpose === 'text')
        ? tierLeaves(row.billing_expr)
        : undefined
    rows.push({
      id,
      ...(formula ? { formula } : {}),
      flags: [...flags],
      fixed,
      groups: access,
      purpose,
      embedding,
      base,
      output,
      read,
      write,
    })
  }
  if (list) {
    for (const item of list) {
      if (!object(item) || item.pricing != null) throw new Error('报价来源混用，请分开导入。')
      add(item.model_name, item)
    }
  } else {
    const dict = new Map<string, ObjectMap>()
    if (
      Object.keys(maps).some(
        (k) => !rateKeys.includes(k) && /(ratio|billing|price|cost|expr|quota|group)/i.test(k),
      )
    )
      throw new Error('倍率目录包含未知计费字段，请改用公开 pricing 响应。')
    for (const key of rateKeys) {
      const map = maps[key]
      if (map == null) continue
      if (!object(map)) throw new Error('倍率目录应按模型名称列出各项倍率。')
      for (const [id, value] of Object.entries(map)) {
        const row = dict.get(id) || {}
        row[key] = value
        dict.set(id, row)
        if (dict.size > 20000) throw new Error('模型数量超过 20,000。')
      }
    }
    for (const [id, row] of dict) add(id, row)
  }
  if (!rows.length) throw new Error('未找到可核对的模型报价。')
  return {
    source: 'newapi',
    items: [],
    skipped: 0,
    migration: { kind: list ? 'pricing' : 'ratio_config', rows, groups },
  }
}

export function migrateCatalog(catalog: Catalog, basis: Basis): Catalog {
  const m = catalog.migration
  if (!m) throw new Error('请选择 New API 公开报价。')
  const quota = ratio(basis.quota)
  if (!quota?.n || quota.n > 1_000_000_000_000n * quota.d)
    throw new Error('每美元额度须大于 0，且不超过 1 万亿。')
  const selected = m.groups.find((g) => 'g:' + g.name === basis.group)
  const manual = basis.group === 'custom' && m.kind === 'ratio_config'
  const value = selected?.ratio ?? (manual ? basis.custom : basis.group === 'base' ? '1' : undefined)
  if ((value?.length || 0) + basis.quota.length > 72)
    throw new Error('请简化每美元额度或组倍率的十进制表示。')
  const multiplier = ratio(value)
  if (!multiplier) throw new Error('请明确选择计价口径，并核对分组倍率。')
  const items = m.rows.map((r): Quote => {
    const flags = [...r.flags]
    if (
      selected &&
      m.kind === 'pricing' &&
      !r.groups?.some((g) => g === 'all' || g === selected.name) &&
      !flags.includes('groupMismatch')
    )
      flags.push('groupMismatch')
    const q: Quote = { id: r.id, embedding: r.embedding, flags, fixed: r.fixed, purpose: r.purpose }
    if (r.formula && flags.length === 1 && flags[0] === 'expression') {
      const rate = formulaRate(r.formula, multiplier)
      if (rate) q.formula = rate
    }
    if (!r.base || flags.some((flag) => !['cache', 'cachePrecision', 'fixedFirst'].includes(flag))) return q
    const n = r.base.n * multiplier.n * (r.fixed ? 1n : 1_000_000n * quota.d)
    const d = r.base.d * multiplier.d * (r.fixed ? 1n : quota.n)
    function exact(rate: Ratio, cache = false, ttl = factorOne) {
      const num = n * rate.n * ttl.n * 1_000_000n,
        den = d * rate.d * ttl.d
      if (num % den || num > max * den) {
        const flag = cache ? 'cachePrecision' : 'precision'
        if (!flags.includes(flag)) flags.push(flag)
        return undefined
      }
      return decimal(num / den)
    }
    if (r.fixed) q.each = exact(factorOne)
    else {
      q.input = exact(factorOne)
      if (r.output) q.output = exact(r.output)
      if (r.read) q.read = exact(r.read, true)
      if (r.write) {
        q.write = exact(r.write, true)
        if (/claude/i.test(r.id)) q.write1h = exact(r.write, true, { n: 8n, d: 5n })
        else if (/gpt/i.test(r.id)) {
          q.write30m = q.write
          q.write12h = exact(r.write, true, { n: 2n, d: 1n })
        }
      }
    }
    return q
  })
  const name = selected?.name || (manual ? '手填' : '原始价')
  return {
    source: 'newapi',
    items,
    skipped: 0,
    basis: { name, ratio: value!, quota: basis.quota, kind: m.kind },
  }
}

export function parseCatalog(text: string, expected?: Exclude<Source, 'newapi'>): Catalog {
  const raw = parse(text)
  const snapshot = raw.format === format
  if (!snapshot && !expected) {
    const migration = migrationInput(raw)
    if (migration) return migration
  }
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
  if (catalog.source === 'newapi') throw new Error('离线迁入的报价不生成公开快照。')
  return JSON.stringify({ format, source: catalog.source, unit, items: catalog.items }, null, 2)
}
export function warnings(q: Quote) {
  return [
    ...(q.aliasOf ? ['别名 → ' + q.aliasOf] : []),
    ...q.flags.map((f) => (q.formula && f === 'expression' ? '已识别条件价 · 仅试算' : labels[f])),
    ...(q.fixed === undefined && (!q.input || !q.output) ? ['缺少输入或输出价'] : []),
    ...(q.each === '0' || (q.input === '0' && q.output === '0') ? ['零价，仅试算'] : []),
  ]
}
export function canEstimate(q: Quote) {
  if (q.fixed) return !!q.each && q.flags.every((f) => f === 'fixedFirst')
  return !!q.input && !!q.output && q.flags.every((f) => ['cache', 'cachePrecision', 'special'].includes(f))
}
// Keep the exact adjustment ratio. A rounded markup cannot represent many target margins.
type Factor = bigint | ReturnType<typeof adjustment>
const cacheNames = {
  read: '读取',
  write: '短写',
  write1h: '1 小时',
  write30m: '30 分钟',
  write12h: '12 小时',
}
const cacheKeys = Object.keys(cacheNames) as (keyof typeof cacheNames)[]
export function suggestion(q: Quote, factor: Factor, cache = false): Price | null {
  if (!canEstimate(q) || factor === null) return null
  const { n, d } = typeof factor === 'bigint' ? { n: 10000n + factor, d: 10000n } : factor
  if (n < 10000n || n > 1_010_000n || d < 1n || d > 10000n || (d !== 10000n && n !== 10000n)) return null
  const next: Price = {}
  const keys: (keyof Price)[] = q.fixed ? ['each'] : ['input', 'output']
  if (cache && q.fixed === false) {
    if (q.flags.includes('cachePrecision')) return null
    keys.push(...cacheKeys)
  }
  for (const key of keys) {
    const value = q[key]
    if (!value) continue
    const rated = (scaled(value, 6) * n + d - 1n) / d
    if (rated > max) return null
    next[key] = decimal(rated)
  }
  return next
}
function mergePrice(rate: Rate, prices: Price): Rate {
  const { write30m, write12h, ...base } = prices
  if (!write30m && !write12h) return { ...rate, ...base }
  return {
    ...rate,
    ...base,
    extra: { ...rate.extra, ...(write30m ? { write30m } : {}), ...(write12h ? { write12h } : {}) },
  }
}
export function trialRate(q: Quote, factor: Factor) {
  const next = suggestion(q, factor, true)
  if (!next || next.each === '0' || (next.input === '0' && next.output === '0')) return null
  return mergePrice({ mode: q.fixed ? 'request' : 'tokens' }, next)
}
export function matchQuote(model: Local, prices: Map<string, Quote>, manual?: string) {
  if (manual) return { quote: prices.get(manual), via: '手动指定' }
  const ids = [model.name, ...(model.lanes || []).filter((l) => l.weight > 0).map((l) => l.upstream)]
  const found = [...new Set(ids.filter((id) => prices.has(id)))]
  if (found.length !== 1) return { quote: undefined, via: found.length ? '匹配到多条报价' : '未匹配报价' }
  return { quote: prices.get(found[0]), via: found[0] === model.name ? '模型同名' : '上游同名' }
}
export function compareQuote(
  model: Local,
  prices: Map<string, Quote>,
  bps: Factor,
  manual?: string,
  cache = false,
) {
  const { quote, via } = matchQuote(model, prices, manual)
  const next = quote && suggestion(quote, bps, cache)
  const rate = model.rate
  const notes = quote ? warnings(quote) : []
  const cacheChanges: string[] = []
  let cacheDiff = false
  if (quote && !quote.fixed && rate.mode === 'tokens')
    for (const key of cacheKeys) {
      const before = key === 'write12h' || key === 'write30m' ? rate.extra?.[key] : rate[key]
      if (next?.[key] && next[key] !== before)
        cacheChanges.push(cacheNames[key] + ' ' + (before || '未填') + ' → ' + next[key])
      if (quote[key] && quote[key] !== before) cacheDiff = true
    }
  if (cacheChanges.length) notes.push('更新 ' + cacheChanges.length + ' 项缓存价')
  else if (cacheDiff) notes.push('保留站内缓存价')
  if (rate.conditions) notes.push('保留条件计费，可能覆盖基础价')
  if (rate.schedule || rate.tier || rate.extra || rate.fees || rate.serviceBps || rate.batch)
    notes.push(rate.schedule ? '仅调低峰基础价' : '保留原特殊规则')
  let blocked = ''
  if (!quote) blocked = via
  else if (quote.formula) blocked = '条件价仅试算'
  else if (rate.mode === 'free') blocked = '免费，仅试算'
  else if (rate.mode !== (quote.fixed ? 'request' : 'tokens')) blocked = '计费单位不同'
  else if (!model.version || !model.priceId || (quote.fixed ? !rate.each : !rate.input || !rate.output))
    blocked = '站内价表不完整'
  else if (
    (quote.fixed && !['chat', 'responses', 'completion', 'embedding', 'rerank'].includes(model.kind)) ||
    (quote.purpose === 'rerank' && model.kind !== 'rerank') ||
    (quote.purpose === 'text' && ['embedding', 'rerank'].includes(model.kind)) ||
    (quote.embedding && model.kind !== 'embedding') ||
    (model.kind === 'embedding' && (quote.fixed ? !quote.embedding : quote.output !== '0'))
  )
    blocked = '模型用途不匹配'
  else if (!next)
    blocked =
      bps === null
        ? '请检查定价比例'
        : !canEstimate(quote)
          ? '需人工核对'
          : cache && quote.flags.includes('cachePrecision')
            ? '缓存须单独核对'
            : '单价超限'
  else if (next.each === '0' || (next.input === '0' && next.output === '0')) blocked = '零价，仅试算'
  else if (rate.tier && (next.write30m || next.write12h)) blocked = '扩展写入会影响阶梯，请手动调整'
  else if (
    quote.fixed
      ? rate.each === next.each
      : rate.input === next.input && rate.output === next.output && !cacheChanges.length
  )
    blocked = '售价不变'
  const entry =
    !blocked && next ? { name: model.name, version: model.version, rate: mergePrice(rate, next) } : undefined
  return { model, quote, via, blocked, notes, next, entry, cacheChanges }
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
  if (price.each !== undefined)
    return /^(0|[1-9]\d{0,8})$/.test(input) && Number(input) <= 100_000_000
      ? decimal(scaled(price.each, 6) * BigInt(input))
      : null
  if (
    !price.input ||
    !price.output ||
    ![input, output].every((v) => /^(0|[1-9]\d{0,8})$/.test(v) && Number(v) <= 100_000_000)
  )
    return null
  return decimal(scaled(price.input, 6) * BigInt(input) + scaled(price.output, 6) * BigInt(output), 12)
}
