import type { Channel, Rate, RawModel } from './data'

type Model = Pick<RawModel, 'name' | 'version' | 'priceId' | 'lanes' | 'rate'>
type Route = Pick<Channel, 'id' | 'name' | 'configured' | 'enabled'>
type Titles = { extras: Record<string, string>; fees: Record<string, string> }
type Difference = { name: string; title: string; before: string; after: string; source?: string }
type Cell = {
  value: bigint
  fee: boolean
  apply: (value: bigint) => void
}
export type BulkPlan = {
  mode: 'purchase' | 'sheet'
  template: string
  errors: string[]
  entries: { name: string; version: number; rate: Rate }[]
  changes: Difference[]
  count: number
  routes: number
  excluded: number
  unchanged: number
}

const base = {
  input: '未命中输入',
  read: '缓存命中',
  write: '短时写入',
  write1h: '1 小时写入',
  output: '输出',
}
const max = 1_000_000_000_000n
const rowHeading = ['模型 ID', '价格版本']
const blank = '—'
const formula = /^\s*[=+\-@＝＋－＠]/
const errorText = (e: unknown) => (e instanceof Error ? e.message : '无法读取价格，请检查当前价表。')
const integer = (v: unknown, limit = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= limit

// Match money.rs exactly. A pasted decimal never passes through Number or exponent notation.
function micros(value: unknown) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,6})(?:\.\d{1,6})?$/.test(value))
    throw new Error('请填写非负十进制金额，最多 6 位小数')
  const [whole, fraction = ''] = value.split('.')
  const n = BigInt(whole + fraction.padEnd(6, '0'))
  if (n > max) throw new Error('单价不能超过 1,000,000 USD')
  return n
}
function amount(n: bigint) {
  const digits = n.toString().padStart(7, '0')
  const decimals = digits.slice(-6).replace(/0+$/, '')
  return digits.slice(0, -6) + (decimals ? '.' + decimals : '')
}
function markup(value: string) {
  if (!/^(0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(value) || micros(value) > 10_000_000_000n)
    throw new Error('加成比例须在 0 至 10000% 之间，最多 2 位小数。')
  return micros(value) / 10_000n
}
function only(value: object, fields: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('价表结构不完整')
  const extra = Object.keys(value).find((k) => !fields.includes(k))
  if (extra !== undefined) throw new Error(`无法识别字段「${extra}」，请先在模型中核对价表`)
}

// Index only existing, explicitly supported price fields. Never infer absent rates or
// use the currently active band as the whole tariff. Setters target an isolated draft.
function inspect(rate: Rate, labels: Titles) {
  if (rate.conditions) throw new Error('含条件计费，请逐项调整分支或选择按比例调价')
  const cells = new Map<string, Cell>()
  const groups: { title: string; row: Rate }[] = []
  function add(
    holder: object,
    key: string,
    title: string,
    unit: string,
    fee = false,
    quantity = 1,
    basis = 1,
  ) {
    const record = holder as Record<string, unknown>
    const header = `${title} (USD/${unit})`
    if (cells.has(header)) throw new Error(`价格列重复 · ${header}`)
    const validate = (n: bigint) => {
      if ((fee || rate.mode !== 'tokens') && !n) throw new Error('该项须大于零')
      if (n > max || n * BigInt(quantity) > max * BigInt(basis)) throw new Error('超过单笔金额上限')
    }
    try {
      const value = micros(record[key])
      validate(value)
      cells.set(header, {
        value,
        fee,
        apply(n) {
          validate(n)
          record[key] = amount(n)
        },
      })
    } catch (error) {
      throw new Error(`${header} · ${errorText(error)}`)
    }
  }
  function tokens(row: Rate, prefix: string) {
    groups.push({ row, title: prefix || '基础价' })
    for (const [key, title] of Object.entries(base)) add(row, key, prefix + title, '百万 tokens')
    if (row.extra !== undefined) {
      only(row.extra, Object.keys(labels.extras))
      for (const key of Object.keys(row.extra).sort())
        add(row.extra, key, prefix + labels.extras[key], '百万 tokens')
    }
  }
  const tokenKeys = [...Object.keys(base), 'extra']
  function band(card: Rate, prefix: string, peak = false) {
    const common = peak ? ['mode'] : ['mode', 'batch', 'schedule']
    if (card.mode === 'request') {
      only(card, [...common, 'each'])
      add(card, 'each', prefix + '按次', '次')
      return []
    }
    only(card, [...common, ...tokenKeys, 'tier', 'extraTiers', ...(peak ? [] : ['fees', 'serviceBps'])])
    tokens(card, prefix)
    if (
      card.extraTiers !== undefined &&
      (!card.tier || !Array.isArray(card.extraTiers) || card.extraTiers.length > 7)
    )
      throw new Error('长上下文阶梯不完整')
    const thresholds: number[] = []
    for (const tier of card.tier ? [card.tier, ...(card.extraTiers || [])] : []) {
      only(tier, ['above', 'mode', ...tokenKeys])
      if (
        (tier.mode !== undefined && tier.mode !== 'tokens') ||
        !integer(tier.above, 10_000_000) ||
        tier.above <= (thresholds.at(-1) || 0)
      )
        throw new Error('长上下文阶梯或阈值无效')
      thresholds.push(tier.above)
      tokens(tier, prefix + `输入超过 ${tier.above} · `)
    }
    return thresholds
  }
  const { schedule, fees, batch, serviceBps, mode, unit, step, minQuantity, maxQuantity, basis } = rate
  if (mode === 'tokens' || mode === 'request') {
    const thresholds = band(rate, schedule ? '低峰 · ' : '')
    if (schedule !== undefined) {
      only(schedule, ['zone', 'days', 'periods', 'offDates', 'peak'])
      if (
        !schedule.zone ||
        !Array.isArray(schedule.days) ||
        !schedule.days.length ||
        !Array.isArray(schedule.periods) ||
        !schedule.periods.length ||
        !Array.isArray(schedule.offDates) ||
        schedule.peak?.mode !== mode
      )
        throw new Error('分时日历或高峰价不完整')
      if (band(schedule.peak, '高峰 · ', true).join() !== thresholds.join())
        throw new Error('高峰和低峰的阶梯阈值不同')
    }
    if (fees !== undefined) {
      only(fees, [...Object.keys(labels.fees), 'toolLimit'])
      for (const key of Object.keys(fees).sort()) {
        if (key !== 'toolLimit') add(fees, key, labels.fees[key], '次', true)
      }
    }
    if (batch !== undefined) only(batch, ['bps', 'cache'])
    if (serviceBps !== undefined) only(serviceBps, ['priority', 'fast', 'flex', 'scale', 'batch'])
  } else if (mode === 'variants') {
    only(rate, ['mode', 'unit', 'values', 'maxQuantity'])
    const values = rate.values
    const image = unit === 'image'
    if (
      (!image && unit !== 'second') ||
      !values ||
      !integer(Object.keys(values).length, 64) ||
      (maxQuantity !== undefined && (!image || !integer(maxQuantity, 10)))
    )
      throw new Error('规格、单位或数量上限无效')
    const pattern = image
      ? /^(?:auto|[1-9]\d{1,4}x[1-9]\d{1,4}):(?:auto|low|medium|high|standard|hd)$/
      : /^(?:480p|720p|1080p|4k|native):(?:silent|audio)$/
    for (const key of Object.keys(values).sort()) {
      if (!pattern.test(key)) throw new Error('规格标识无效')
      add(values, key, '规格 · ' + key, image ? '张' : '秒', false, image ? maxQuantity || 1 : 30)
    }
  } else if (mode === 'metered') {
    only(rate, ['mode', 'unit', 'basis', 'each', 'step', 'minQuantity', 'maxQuantity'])
    if (
      !integer(maxQuantity, unit === 'audioSecond' ? 86400 : unit === 'character' ? 1_000_000 : 10) ||
      !integer(step, unit === 'image' ? 1 : maxQuantity) ||
      !integer(minQuantity, unit === 'image' ? 1 : maxQuantity) ||
      !(
        (unit === 'audioSecond' && basis === 60) ||
        (unit === 'character' && basis === 1_000_000) ||
        (unit === 'image' && basis === 1)
      )
    )
      throw new Error('计量单位、步长或用量范围无效')
    // media::invoice rounds the maximum quantity up to a full billing step before applying the unit price.
    const quantity = Math.ceil(maxQuantity / step) * step
    add(
      rate,
      'each',
      '按量',
      unit === 'audioSecond' ? '分钟' : unit === 'character' ? '百万字符' : '张',
      false,
      quantity,
      basis,
    )
  } else throw new Error('免费或未知计费方式没有可调整的基价')

  const check = () => {
    for (const { row, title } of groups) {
      if (Object.keys(base).every((key) => micros((row as Record<string, unknown>)[key]) === 0n))
        throw new Error(title + '的五项基础单价不能全部为零')
    }
  }
  check()
  const shape = JSON.stringify([mode, unit, basis, step, minQuantity, maxQuantity])
  const calendar =
    schedule && JSON.stringify([schedule.zone, schedule.days, schedule.periods, schedule.offDates])
  const columns = [...cells].filter(([, c]) => !c.fee).map(([title]) => title)
  return { cells, columns, shape, calendar, check }
}

type Index = ReturnType<typeof inspect>
type Draft = Index & { name: string; version: number; tag: string; rate: Rate; lanes: Model['lanes'] }

function wholesale(draft: Draft, channels: Map<string, Route>, labels: Titles, plan: BulkPlan) {
  const highest = new Map<string, { value: bigint; route: string }>()
  for (const lane of draft.lanes || []) {
    const route = channels.get(lane.channel)
    if (lane.weight === 0 || route?.enabled === false || route?.configured === false) {
      plan.excluded++
      continue
    }
    if (route?.configured !== true || route.enabled !== true || !integer(lane.weight))
      throw new Error('线路状态不完整或权重无效，请刷新后核对')
    if (!lane.cost) throw new Error(`${route.name} 未填写采购价`)
    try {
      const cost = inspect(lane.cost, labels)
      if (cost.shape !== draft.shape) throw new Error('计费方式、单位、步长或数量范围不同')
      if (cost.calendar !== draft.calendar) throw new Error('分时日历不同')
      if (cost.columns.length !== draft.columns.length || draft.columns.some((key) => !cost.cells.has(key)))
        throw new Error('阶梯阈值、细分价格或规格与售价不匹配')
      for (const title of draft.columns) {
        const value = cost.cells.get(title)!.value
        if (value > (highest.get(title)?.value ?? -1n)) highest.set(title, { value, route: route.name })
      }
      plan.routes++
    } catch (error) {
      throw new Error(`${route.name} · ${errorText(error)}`)
    }
  }
  if (!highest.size) throw new Error('没有权重大于零且已启用、已配置密钥的线路')
  return highest
}

// Prefix every ID and version so spreadsheets preserve numeric names and never
// interpret exported identifiers as formulas. Dynamic titles come from trusted labels.
function sheetRows(drafts: Draft[], input: string, plan: BulkPlan) {
  const columns = [...new Set(drafts.flatMap((d) => [...d.cells.keys()]))]
  if (columns.length > 4096 || columns.length * drafts.length > 200_000)
    throw new Error('所选价表的规格和阶梯过多，请按计费方式分批调整。')
  const header = [...rowHeading, ...columns]
  const matrix = drafts.map((draft) => [
    'M:' + draft.name,
    draft.tag,
    ...columns.map((title) => {
      const cell = draft.cells.get(title)
      return cell ? amount(cell.value) : blank
    }),
  ])
  plan.template = [header, ...matrix].map((row) => row.join('\t')).join('\n')
  if (!input) return
  if (input.length > 4_000_000) throw new Error('表格过大，请分批粘贴。')
  const [head, ...lines] = input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n$/, '')
    .split('\n', 202)
  const titles = head.split('\t', header.length + 1)
  if (titles.length !== header.length)
    throw new Error(`表头需要 ${header.length} 列，请从表格软件复制整张表，以制表符分隔。`)
  for (const [i, field] of header.entries()) {
    if (titles[i] !== field) throw new Error(`第 ${i + 1} 列应为「${field}」，请保留原表头、单位和列顺序。`)
  }
  const rows = new Map<string, Map<string, string>>()
  const byID = new Map(drafts.map((d) => ['M:' + d.name, d]))
  if (lines.length > 200) throw new Error('一批最多 200 个模型，请检查重复行。')
  for (const [index, line] of lines.entries()) {
    const location = `第 ${index + 2} 行`
    const fields = line.split('\t', header.length + 1)
    if (fields.length !== header.length)
      throw new Error(`${location} 应有 ${header.length} 列，请核对是否缺列或多列。`)
    const expression = fields.findIndex((field) => formula.test(field))
    if (expression >= 0)
      throw new Error(`${location} · ${header[expression]} 不接受公式、符号或负数，请粘贴纯数值。`)
    const [id, tag, ...values] = fields
    const draft = byID.get(id)
    if (!draft) throw new Error(`${location} 的模型未知或未选中，请保留原模型 ID。`)
    if (rows.has(draft.name)) throw new Error(`${location} · 重复模型 ${draft.name}。`)
    if (draft.tag !== tag) throw new Error(`${draft.name} 的价格版本已变更，请重新导出。`)
    const edits = new Map<string, string>()
    for (const [i, title] of columns.entries()) {
      if (draft.cells.has(title)) edits.set(title, values[i])
      else if (values[i] !== blank) throw new Error(`${draft.name} · ${title} 不适用，请保留「${blank}」。`)
    }
    rows.set(draft.name, edits)
  }
  const missing = drafts.find((d) => !rows.has(d.name))
  if (missing) throw new Error(`缺少模型 ${missing.name}，请粘贴全部选中行。`)
  return rows
}

export function planBulk(
  models: Model[],
  channels: Route[],
  mode: BulkPlan['mode'],
  input: string,
  labels: Titles,
): BulkPlan {
  const plan: BulkPlan = {
    mode,
    template: '',
    errors: [],
    entries: [],
    changes: [],
    count: 0,
    routes: 0,
    excluded: 0,
    unchanged: 0,
  }
  if (!models.length) return plan
  try {
    if (models.length > 200) throw new Error('一批最多调整 200 个模型。')
    if (new Set(models.map((m) => m.name)).size !== models.length) throw new Error('请移除重复的模型。')
    const drafts: Draft[] = []
    for (const { name, version, priceId, rate, lanes } of models) {
      try {
        if (
          !name ||
          /[\u0000-\u001f"\u007f\u2028\u2029]/.test(name) ||
          !integer(version) ||
          !integer(priceId)
        )
          throw new Error('模型标识或价格版本缺失，请刷新后重试')
        const draft = structuredClone(rate)
        drafts.push({
          name,
          version,
          tag: `v${version}/p${priceId}`,
          rate: draft,
          lanes,
          ...inspect(draft, labels),
        })
      } catch (error) {
        plan.errors.push(`${name} · ${errorText(error)}`)
      }
    }
    if (plan.errors.length) return plan
    const rows = mode === 'sheet' ? sheetRows(drafts, input, plan) : undefined
    if (mode === 'sheet' && !rows) return plan
    const routes = new Map(channels.map((c) => [c.id, c]))
    const bps = mode === 'purchase' && input ? markup(input) : undefined
    for (const draft of drafts) {
      try {
        const costs = mode === 'purchase' ? wholesale(draft, routes, labels, plan) : undefined
        if (!rows && bps === undefined) continue
        const previous = plan.count
        for (const [title, cell] of draft.cells) {
          if (costs && cell.fee) continue
          try {
            const cost = costs?.get(title)
            const value =
              cost && bps !== undefined
                ? (cost.value * (10_000n + bps) + 9_999n) / 10_000n
                : micros(rows?.get(draft.name)?.get(title))
            if (value === cell.value) continue
            cell.apply(value)
            plan.count++
            if (plan.changes.length < 8)
              plan.changes.push({
                name: draft.name,
                title,
                before: amount(cell.value),
                after: amount(value),
                source: cost && `${cost.route} · ${amount(cost.value)}`,
              })
          } catch (error) {
            throw new Error(`${title} · ${errorText(error)}`)
          }
        }
        draft.check()
        if (previous === plan.count) plan.unchanged++
        else plan.entries.push({ name: draft.name, version: draft.version, rate: draft.rate })
      } catch (error) {
        plan.errors.push(`${draft.name} · ${errorText(error)}`)
      }
    }
  } catch (error) {
    plan.errors.push(errorText(error))
  }
  // Reject the entire draft on any invalid row; never silently submit a subset.
  if (plan.errors.length) return { ...plan, entries: [], changes: [], count: 0, unchanged: 0 }
  return plan
}
