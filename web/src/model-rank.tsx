import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChartNoAxesCombined,
  Columns2,
  Plus,
  Star,
} from 'lucide-react'
import { useSite } from './brain'
import { number, type Model } from './data'
import { B, Logo } from './ui'
import type { Measure } from './market'
import {
  duration,
  type forecastLengths,
  plotModels,
  rankModels,
  type Metric,
  type Ranking,
  type RankRow,
} from './model-rank-metrics'

const titles: Record<Metric, string> = {
  finish: '预计完成',
  first: '首字',
  speed: '生成速度',
  success: '成功率',
  calls: '调用次数',
}
const fields = Object.keys(titles) as Metric[]
const percent = (fraction: number) =>
  fraction.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 2 })

// The x-axis is elapsed time. Only the width of the ribbon represents duration.
const wave = Array.from({ length: 11 }, (_, i) => {
  const k = i - 5
  return `M0 16 C42 ${16 - 3 * k},59 ${16 - 3 * k},98 16 S162 ${16 + k * 3},202 16 S275 ${16 - 3 * k},320 16`
})
function Track({
  row,
  limit,
  chosen,
  toggle,
}: {
  row: RankRow
  limit: number
  chosen: boolean
  toggle: () => void
}) {
  const ms = row.finish!,
    first = row.first!,
    model = row.model
  const end = limit ? (100 * ms) / limit : 0
  const start = limit ? (100 * first) / limit : 0
  const detail = `首字 ${duration(first)}` + (ms > first ? ` + 生成 ${duration(ms - first)}` : '')
  return (
    <button
      type="button"
      className="rank-track"
      aria-pressed={chosen}
      onClick={toggle}
      aria-label={`${chosen ? '移出' : '加入'}对比 ${model.name}，${detail}，合计 ${duration(ms)}`}
      title={`${model.name} · ${detail} · ${chosen ? '移出对比' : '加入对比'}`}
    >
      <span className="rank-track-head">
        <span className="rank-series">{chosen ? <Check size={13} /> : <Plus size={13} />}</span>
        <b>{model.name}</b>
        {row.estimateSamples < 3 && <small className="rank-weak">样本少</small>}
        <small className="rank-parts">{detail}</small>
        <strong>{duration(ms)}</strong>
      </span>
      <span aria-hidden="true" className="rank-rail">
        <span className="rank-wait" style={{ width: start + '%' }} />
        {ms > first && end - start < 5 && (
          <span className="rank-short" style={{ left: start + '%', width: end - start + '%' }} />
        )}
        {ms > first && end - start >= 5 && (
          <svg
            viewBox="0 0 320 32"
            preserveAspectRatio="none"
            style={{ left: start + '%', width: end - start + '%' }}
          >
            {wave.map((path, i) => (
              <path
                key={i}
                d={path}
                stroke="currentColor"
                opacity={i === 5 ? 0.92 : 0.46}
                strokeWidth={i === 5 ? 1.35 : 0.85}
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
        )}
        <span className="rank-end" style={{ left: end + '%' }}>
          ✦
        </span>
      </span>
    </button>
  )
}

function Forecast({
  rows,
  bounds: { max, presets },
  length,
  value,
  change,
  tray,
  pick,
  pair,
}: {
  rows: RankRow[]
  bounds: ReturnType<typeof forecastLengths>
  length: number | null
  value: string
  change: (value: string) => void
  tray: string[]
  pick: (model: Model) => void
  pair: (models: Model[]) => void
}) {
  const invalid = length === null || length > max
  const chart = plotModels(rows, tray)
  const limit = Math.max(0, ...chart.map((r) => r.finish!))
  const chosen = chart.filter((r) => tray.includes(r.model.id)).length
  const observed = rows.some((r) => r.history)
  const canFit = rows.filter((r) => r.model.available !== false && r.first !== null)
  const hint =
    length === null
      ? '请先填写输出长度。'
      : !observed
        ? '本项目在所选时段内暂无记录。'
        : !canFit.length
          ? '暂无可用模型的首字样本。'
          : canFit.every(
                (r) => r.model.maxOutput < length || (r.model.contextLimit && r.model.contextLimit <= length),
              )
            ? '超过可用模型的输出空间，请缩短长度。'
            : '缺少可用的解码速率，暂时无法估算完整输出。'
  return (
    <div className="rank-forecast">
      <div className="rank-length">
        <div className="rank-title">
          <ChartNoAxesCombined size={18} />
          <strong>预计完成耗时</strong>
        </div>
        <label>
          输出长度
          <input
            type="number"
            inputMode="numeric"
            aria-label="输出长度"
            aria-invalid={max > 0 && invalid}
            disabled={max < 2}
            min={1}
            max={max || 4096}
            step={1}
            value={value}
            onChange={(event) => change(event.currentTarget.value)}
          />
          <span>tokens</span>
        </label>
        <input
          type="range"
          aria-label="调整输出长度"
          min={1}
          max={max || 4096}
          step={1}
          disabled={max < 2}
          value={Math.min(length ?? 1, max || 1)}
          onChange={(event) => change(event.currentTarget.value)}
        />
        {max > 1 && (
          <div className="rank-presets">
            {presets.map((n) => (
              <button key={n} type="button" aria-pressed={n === length} onClick={() => change(String(n))}>
                {number(n)}
              </button>
            ))}
          </div>
        )}
        {max === 1 && <small>仅有首字数据，暂时只计算首字耗时。</small>}
        {max > 1 && invalid && <small role="alert">请填 1 至 {number(max)} 的整数。</small>}
      </div>
      <div className="rank-plot">
        {chart.length ? (
          <>
            <div className="rank-plot-meta">
              <span>
                {chosen ? '已选模型优先' : '按榜单顺序'} · 展示 {chart.length} 款
              </span>
              {chart.length === 2 && (
                <button className="rank-pair" type="button" onClick={() => pair(chart.map((r) => r.model))}>
                  <Columns2 size={14} />
                  {chosen === 2 ? '开始对比' : '加入两款对比'}
                </button>
              )}
            </div>
            <div className="rank-chart">
              {chart.map((row) => (
                <Track
                  key={row.model.id}
                  row={row}
                  limit={limit}
                  chosen={tray.includes(row.model.id)}
                  toggle={() => pick(row.model)}
                />
              ))}
              {limit > 0 && (
                <div className="rank-axis" aria-hidden="true">
                  <span>0</span>
                  <span>{duration(limit / 2)}</span>
                  <span>{duration(limit)}</span>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="rank-no-plot" role="status">
            <strong>{hint}</strong>
            {length !== null && (
              <small>
                {!observed || !canFit.length
                  ? '成功的流式文本请求可提供首字与生成速度样本。'
                  : '也可按实测首字或成功率查看。'}
              </small>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function readout(row: RankRow, key: Metric) {
  switch (key) {
    case 'finish':
      return row.finish === null ? <span className="rank-missing">{row.issue}</span> : duration(row.finish)
    case 'first':
      return row.first === null ? '—' : duration(row.first)
    case 'speed':
      return row.speed === null ? '—' : (row.speed === 0 ? '<1' : number(row.speed)) + ' t/s'
    case 'success':
      return row.success === null ? '—' : percent(row.success)
    case 'calls':
      return row.calls === null ? '—' : number(row.calls)
  }
}
function basis(row: RankRow, key: Metric) {
  const { history: m } = row
  if (!m) return '无项目样本'
  if (key === 'success') return `成功 ${m.success} / ${m.requests} 次`
  if (key === 'first') return `首字样本 ${m.streams} 次`
  if (key === 'speed') return `解码样本 ${m.decoded} 次`
  if (key === 'finish') return `首字样本 ${m.streams} 次 · 解码样本 ${m.decoded} 次`
  return `调用 ${m.requests} 次`
}
type Props = {
  bounds: ReturnType<typeof forecastLengths>
  value: string
  length: number | null
  change: (value: string) => void
  models: Model[]
  scores: Map<string, Measure>
  tray: string[]
  pick: (m: Model) => void
  star: (id: string) => void
  pair: (models: Model[]) => void
  order: Ranking
  sort: (metric: Metric) => void
  count: number
  ready: boolean
  truncated: boolean
  cards: () => void
}

export default function ModelRank({
  bounds,
  value,
  length,
  change,
  models,
  scores,
  tray,
  pick,
  star,
  pair,
  order,
  sort,
  count,
  ready,
  truncated,
  cards,
}: Props) {
  const { profile, pop } = useSite()
  if (!ready)
    return (
      <div className="rank-loading" role="status">
        正在读取项目记录…
      </div>
    )
  const rows = rankModels(models, scores, length, order)
  const ranked = rows.filter((row) => row.rank).length
  if (!rows.some((row) => row.history))
    return (
      <div className="rank-empty" role="status">
        <ChartNoAxesCombined size={26} />
        <strong>当前筛选下暂无项目样本</strong>
        <p>可扩大时间范围或调整筛选。成功的流式文本请求可用于估算完成耗时。</p>
        <B variant="border" size="sm" onClick={cards}>
          查看模型卡片
        </B>
      </div>
    )
  return (
    <>
      <Forecast
        bounds={bounds}
        rows={rows}
        value={value}
        change={change}
        length={length}
        tray={tray}
        pick={pick}
        pair={pair}
      />
      <div className="rank-note">
        <span role="status">
          {titles[order.metric]} · {ranked ? `${ranked} 款参与排序` : '暂无可排名数据'}
        </span>
        <button
          className="rank-direction"
          type="button"
          onClick={() => sort(order.metric)}
          aria-label="切换排序方向"
        >
          {order.ascending ? '升序' : '降序'}
        </button>
        <details>
          <summary>计算方式与样本</summary>
          <p>
            耗时按首字中位数加上剩余 tokens 除以解码速率中位数估算。图中实线为等待首字，波纹为生成时间。输出 1
            个 token 只使用首字耗时。估算不含实际输入长度和排队变化。
          </p>
          <p>
            仅统计本项目。首字、解码来自成功的流式文本请求，样本不足 3
            次会标注。缺少当前指标或暂不可用的模型不参与排名。成功率按成功次数除以有效调用次数计算。
          </p>
        </details>
        {truncated && <small>仅统计最近 10,000 条记录</small>}
      </div>
      <table className="rank-table" aria-label="项目模型榜">
        <thead>
          <tr>
            <th scope="col">模型</th>
            {fields.map((metric) => {
              const active = metric === order.metric
              const Icon = active ? (order.ascending ? ArrowUp : ArrowDown) : ArrowUpDown
              return (
                <th
                  key={metric}
                  data-sort={metric}
                  scope="col"
                  aria-sort={active ? (order.ascending ? 'ascending' : 'descending') : 'none'}
                >
                  <button type="button" onClick={() => sort(metric)}>
                    {titles[metric]}
                    <Icon size={13} />
                  </button>
                </th>
              )
            })}
            <th scope="col">对比</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, count).map((row) => {
            const { model, rank, samples } = row
            const selected = tray.includes(model.id)
            const favorite = profile.favorites.includes(model.id)
            return (
              <tr
                key={model.id}
                className="rank-row"
                data-picked={selected}
                data-offline={model.available === false}
              >
                <th scope="row">
                  <div className="rank-identity">
                    <span className="rank-position">{rank || '—'}</span>
                    <button
                      type="button"
                      className="rank-open"
                      title={model.name}
                      aria-label={'查看模型详情 ' + model.name}
                      onClick={() => pop('model', model.id)}
                    >
                      <Logo name={model.logo} size={25} />
                      <span>
                        <strong>{model.name}</strong>
                        <small>
                          {model.available === false ? (
                            '暂不可用'
                          ) : !row.history ? (
                            '本期无记录'
                          ) : rank && samples < 3 ? (
                            <span className="rank-weak">{samples} 次样本 · 仅供参考</span>
                          ) : (
                            model.vendor
                          )}
                        </small>
                      </span>
                    </button>
                    <button
                      className="rank-favorite"
                      type="button"
                      aria-label={'收藏 ' + model.name}
                      aria-pressed={favorite}
                      title={favorite ? '取消收藏' : '收藏'}
                      onClick={() => star(model.id)}
                    >
                      <Star size={15} fill={favorite ? 'currentColor' : 'none'} />
                    </button>
                  </div>
                </th>
                {fields.map((metric) => (
                  <td
                    key={metric}
                    data-active={order.metric === metric && rank > 0}
                    data-label={titles[metric]}
                    title={basis(row, metric)}
                  >
                    {readout(row, metric)}
                  </td>
                ))}
                <td className="rank-action">
                  <button
                    type="button"
                    className="rank-compare"
                    onClick={() => pick(model)}
                    aria-pressed={selected}
                    aria-label={'对比 ' + model.name}
                    title={selected ? '移出对比' : '加入对比'}
                  >
                    {selected ? <Check size={14} /> : <Plus size={14} />}
                    {selected ? '已选' : '对比'}
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </>
  )
}
