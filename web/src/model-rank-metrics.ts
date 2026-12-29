import type { Model } from './data'
import type { Measure } from './market'

export type Metric = 'finish' | 'first' | 'speed' | 'success' | 'calls'
export type Ranking = { metric: Metric; ascending: boolean }
export type RankRow = ReturnType<typeof measure>

export function outputLength(value: string) {
  if (!/^[1-9]\d{0,3}$/.test(value) || Number(value) > 4096) return null
  return Number(value)
}

const observed = (value: number | null | undefined): value is number =>
  value != null && Number.isFinite(value) && value >= 0

function measure(model: Model, sample: Measure | undefined, length: number | null, metric: Metric) {
  const offline = model.available === false
  const text = ['chat', 'completion', 'responses'].includes(model.kind)
  const history = sample?.name === model.id && sample.requests > 0 ? sample : undefined
  const calls = history?.requests ?? null
  const success =
    history && history.success >= 0 && history.success <= history.requests
      ? history.success / history.requests
      : null
  const first = text && history && history.streams > 0 && observed(history.first) ? history.first : null
  // The gateway records integer tokens/s. A rounded zero cannot be used as a divisor.
  const speed = text && history && history.decoded > 0 && observed(history.speed) ? history.speed : null
  let issue = ''
  let finish: number | null = null
  if (offline) issue = '暂不可用'
  else if (!text) issue = '非文本生成'
  else if (length === null) issue = '待填写长度'
  else if (!(model.maxOutput > 0)) issue = '输出上限未知'
  else if (length > model.maxOutput) issue = '上限 ' + model.maxOutput
  else if (model.contextLimit && length >= model.contextLimit) issue = '输入空间不足'
  else if (!history) issue = '暂无记录'
  else if (first === null) issue = '缺首字样本'
  else if (length === 1) finish = first
  else if (speed === null) issue = '缺解码样本'
  else if (speed === 0) issue = '速率不足'
  else finish = first + ((length - 1) * 1000) / speed

  const streams = history?.streams ?? 0
  const decoded = history?.decoded ?? 0
  const estimateSamples = length === 1 ? streams : Math.min(streams, decoded)
  const samples =
    { finish: estimateSamples, first: streams, speed: decoded, success: calls, calls }[metric] ?? 0
  const score = offline ? null : { finish, first, speed, success, calls }[metric]
  return {
    model,
    history,
    first,
    speed,
    success,
    calls,
    finish,
    issue,
    score,
    samples,
    estimateSamples,
    rank: 0,
  }
}

export function forecastLengths(models: Model[], scores: Map<string, Measure>) {
  let top = 0,
    second = 0,
    hasFirst = false
  for (const model of models) {
    const row = measure(model, scores.get(model.id), 1, 'finish')
    if (row.finish === null) continue
    hasFirst = true
    if (!row.speed) continue
    const limit = Math.min(4096, model.maxOutput, model.contextLimit ? model.contextLimit - 1 : 4096)
    second = Math.max(second, Math.min(limit, top))
    top = Math.max(top, limit)
  }
  const max = top || (hasFirst ? 1 : 0)
  const initial = String(Math.min(512, second || max || 512))
  const presets =
    max === 4096
      ? [128, 512, 1024, 4096]
      : [...new Set([8, 4, 2, 1].map((n) => Math.ceil(max / n)))].filter((n) => n > 0)
  return { initial, max, presets }
}

export function initialLength(models: Model[], scores: Map<string, Measure>) {
  return forecastLengths(models, scores).initial
}

export function estimateDuration(model: Model, sample: Measure | undefined, length: number) {
  return length >= 1 ? measure(model, sample, length, 'finish').finish : null
}

export const duration = (ms: number) =>
  ms < 1000
    ? Number(ms.toFixed(1)) + ' ms'
    : ms < 60_000
      ? Number((ms / 1000).toFixed(2)) + ' s'
      : Number((ms / 60_000).toFixed(2)) + ' 分'

export function rankModels(
  models: Model[],
  scores: Map<string, Measure>,
  length: number | null,
  order: Ranking,
) {
  const rows = models.map((model) => measure(model, scores.get(model.id), length, order.metric))
  rows.sort((a, b) => {
    const missing = Number(a.score === null) - Number(b.score === null)
    if (missing) return missing
    const difference = (a.score ?? 0) - (b.score ?? 0)
    return (
      (order.ascending ? difference : -difference) ||
      Number(a.model.available === false) - Number(b.model.available === false) ||
      b.samples - a.samples ||
      (b.calls || 0) - (a.calls || 0) ||
      a.model.name.localeCompare(b.model.name, 'zh-CN')
    )
  })
  rows.forEach((row, i) => {
    if (row.score !== null) row.rank = row.score === rows[i - 1]?.score ? rows[i - 1].rank : i + 1
  })
  return rows
}

// Look up tray entries in the filtered set only. No hidden model can appear in a chart.
export function plotModels(rows: RankRow[], tray: string[]) {
  const eligible = rows.filter((row) => row.finish !== null)
  const picked = tray.flatMap((id) => eligible.filter((row) => row.model.id === id))
  return [...picked, ...eligible.filter((row) => !tray.includes(row.model.id))].slice(0, 2)
}
