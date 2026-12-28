import { useId, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowDownRight,
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { useSite, useAction, useLoad, headers } from './brain'
import { B, Box, Empty, Label, Row, Select, Pair } from './ui'
import { Table } from './access'
import { LoadState } from './common'
import { money, number, stamp } from './data'

export const periods: Record<string, string> = {
  today: '今天',
  '24h': '最近 24 小时',
  '7d': '最近 7 天',
  month: '本月',
  '30d': '最近 30 天',
  previous: '上月',
  custom: '指定日期',
  all: '全部时间',
}
type Totals = {
  requests: number
  success: number
  failed: number
  successRate: number | null
  streams: number
  input: number
  output: number
  cached: number
  tokens: number
  charged: number
  held: number
  refunded: number
  gross: number
  cacheRatio: number | null
  ttft: number | null
  tps: number | null
  cost?: number
  margin?: number | null
  switched: number
  rescued: number
  review: number
  costSamples: number
  uncovered: number
}
type Metrics = { n: number; p50: number | null; p90: number | null; p95: number | null; p99: number | null }
type Period = {
  from: number
  to: number
  bucket: number
  points: Totals[]
  summary: Totals
  quality: { ttft: Metrics; elapsed: Metrics; tps: Metrics }
}
type Stats = Period & {
  zone: string
  previous?: Period | null
  group: string
  groups: (Totals & { name: string; id: string; growth: number | null })[]
  errors: { code: string; n: number; last: number; held: number }[]
  errorCount: number
  traffic: number[]
  page: number
  count: number
  size: number
  posted: { amount: number; n: number }
}
type Refund = {
  id: string
  amount: number
  at: number
  request: string
  started: number
  model: string
  projectName: string
  keyName: string
}
type Refunds = { rows: Refund[]; n: number; requests: number; amount: number; page: number; more: boolean }
type Metric = 'charged' | 'requests' | 'tokens' | 'failed'
const targets: Record<Metric, string> = {
  charged: '实付金额',
  requests: '调用次数',
  tokens: 'Token 总量',
  failed: '失败或中断',
}
const rate = (v: number | null) => (v == null ? '—' : (v * 100).toFixed(1) + '%')
const value = (metric: Metric, n: number) => (metric === 'charged' ? money(n, 6) : number(n))
const duration = (v: number | null, unit = ' ms') =>
  v == null ? '—' : number(Math.round(v * 10) / 10) + unit
const delta = (v: number | null) => (v == null ? '—' : (v > 0 ? '+' : '') + money(v, 6))
export function DownloadCSV({
  path,
  filter,
  title = '导出 CSV',
}: {
  path: string
  filter: string
  title?: string
}) {
  const { s } = useSite(),
    { busy, run } = useAction()
  return (
    <B
      icon={ArrowDownToLine}
      variant="border"
      busy={busy}
      onClick={() =>
        void run(
          async () => {
            const res = await fetch('/api/' + path + '.csv?' + filter, {
              headers: headers(),
              cache: 'no-store',
            })
            if (!res.ok) throw Error((await res.json()).message || '导出失败')
            const url = URL.createObjectURL(await res.blob())
            const a = document.createElement('a')
            a.href = url
            a.download = 'NiceAPI-' + path + '-' + s.date + '.csv'
            a.click()
            setTimeout(() => URL.revokeObjectURL(url), 30000)
          },
          '',
          false,
        )
      }
    >
      {title}
    </B>
  )
}
function ActivityPlot({ data: d, metric }: { data: Stats; metric: Metric }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const [hover, point] = useState<number | null>(null)
  const list = d.points.map((p) => p[metric]),
    prior = d.previous?.points.map((p) => p[metric])
  const max = Math.max(1, ...list, ...(prior || []))
  const scale = (v: number) => 174 - (v / max) * 154
  const x = (i: number) => 12 + (736 * i) / 23
  const curve = (v: number[]) =>
    v
      .map((n, i) => {
        const prev = (x(i - 1) + x(i)) / 2
        return i
          ? 'C' + prev + ',' + scale(v[i - 1]) + ' ' + prev + ',' + scale(n) + ' ' + x(i) + ',' + scale(n)
          : 'M' + x(i) + ',' + scale(n)
      })
      .join(' ')
  const active = hover ?? list.indexOf(Math.max(...list))
  const time = new Intl.DateTimeFormat('zh-CN', {
    timeZone: d.zone,
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const timeAt = (i: number) => time.format(Math.min(d.to - 1, d.from + i * d.bucket))
  const cursor = (i: number) => point(Math.max(0, Math.min(23, i)))
  const format = (v: number) => value(metric, v)
  return (
    <div className="usage-plot">
      <div className="usage-caption">
        <span>
          {hover == null ? '高峰 · ' : ''}
          {timeAt(active)}
        </span>
        <span className="current">
          本期 <b>{format(list[active])}</b>
        </span>
        {prior && (
          <span className="last">
            上期 <b>{format(prior[active])}</b>
          </span>
        )}
      </div>
      <div
        className="usage-area"
        role="slider"
        tabIndex={0}
        aria-label={targets[metric] + '趋势对比'}
        aria-valuemin={1}
        aria-valuemax={24}
        aria-valuenow={active + 1}
        aria-valuetext={timeAt(active) + ' · ' + format(list[active])}
        onKeyDown={(e) => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
            e.preventDefault()
            cursor(e.key === 'Home' ? 0 : e.key === 'End' ? 23 : active + (e.key === 'ArrowLeft' ? -1 : 1))
          }
        }}
        onPointerMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect()
          cursor(Math.round(((((e.clientX - b.left) / b.width) * 760 - 12) / 736) * 23))
        }}
        onPointerDown={(e) => {
          const b = e.currentTarget.getBoundingClientRect()
          cursor(Math.round(((((e.clientX - b.left) / b.width) * 760 - 12) / 736) * 23))
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') point(null)
        }}
      >
        <svg viewBox="0 0 760 190" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#6276fd" stopOpacity=".25" />
              <stop offset="100%" stopColor="#6e91fa" stopOpacity=".01" />
            </linearGradient>
          </defs>
          {[20, 71, 123, 174].map((y) => (
            <path d={'M12 ' + y + 'H748'} key={y} stroke="var(--line)" strokeDasharray="4 6" />
          ))}
          <path fill={'url(#' + id + ')'} d={curve(list) + ' L748,176H12Z'} />
          {prior && (
            <path
              d={curve(prior)}
              fill="none"
              stroke="#fc9845"
              strokeDasharray="5 4"
              strokeWidth={1.7}
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <path
            d={curve(list)}
            fill="none"
            stroke="#576ffe"
            strokeWidth={2.8}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={'M' + x(active) + ' 8V176'}
            stroke="#7181ee88"
            strokeDasharray="3 4"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <i style={{ left: x(active) / 7.6 + '%', top: scale(list[active]) / 1.9 + '%' }} />
      </div>
      <div className="usage-axis">
        <span>{timeAt(0)}</span>
        <span>{d.zone}</span>
        <span>{time.format(d.to - 1)}</span>
      </div>
    </div>
  )
}
function Traffic({ v, zone }: { v: number[]; zone: string }) {
  const [index, select] = useState<number | null>(null),
    max = Math.max(...v)
  const current = index ?? v.indexOf(max)
  const label = (i: number) =>
    '周' +
    '一二三四五六日'[Math.floor(i / 24)] +
    ' ' +
    String(i % 24).padStart(2, '0') +
    ':00 · ' +
    number(v[i]) +
    ' 笔'
  return (
    <Box title="调用时段" sub={zone + ' · ' + (index == null ? '最繁忙 ' : '') + label(current)}>
      <div className="heat-grid" role="group" aria-label="每周分时调用次数">
        {v.map((n, i) => (
          <button
            key={i}
            title={label(i)}
            aria-label={label(i)}
            tabIndex={i === current ? 0 : -1}
            style={
              { '--heat': n ? 0.16 + 0.8 * Math.sqrt(n / Math.max(1, max)) : 0.055 } as React.CSSProperties
            }
            onClick={() => select(i)}
            onFocus={() => select(i)}
            onMouseEnter={() => select(i)}
            onKeyDown={(e) => {
              const shift: Record<string, number> = {
                ArrowLeft: -1,
                ArrowRight: 1,
                ArrowUp: -24,
                ArrowDown: 24,
              }
              if (shift[e.key]) {
                e.preventDefault()
                const next = Math.min(167, Math.max(0, i + shift[e.key]))
                ;(e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus()
              }
            }}
            className={current === i ? 'lit' : ''}
          />
        ))}
      </div>
      <div className="usage-axis live-pad pt-0">
        <span>00:00</span>
        <span>06:00</span>
        <span>12:00</span>
        <span>18:00</span>
        <span>23:00</span>
      </div>
    </Box>
  )
}
function Pager({ page, more, set }: { page: number; more: boolean; set: (n: number) => void }) {
  return page > 1 || more ? (
    <div className="row justify-end gap-2 live-pad">
      <B size="sm" icon={ChevronLeft} variant="border" disabled={page <= 1} onClick={() => set(page - 1)}>
        上一页
      </B>
      <small>第 {page} 页</small>
      <B size="sm" end={ChevronRight} variant="border" disabled={!more} onClick={() => set(page + 1)}>
        下一页
      </B>
    </div>
  ) : null
}
export function Insights({ query, version }: { query: string; version: number }) {
  const { inAdmin } = useSite()
  const [group, groupBy] = useState('model'),
    [sort, order] = useState('charged'),
    [page, set] = useState(1),
    [metric, select] = useState<Metric>('charged')
  const {
    data: d,
    error,
    reload,
  } = useLoad<Stats>('insights?' + query + '&group=' + group + '&sort=' + sort + '&page=' + page, version)
  if (!d) return <LoadState error={error} retry={reload} />
  if (!d.summary.requests && !d.previous?.summary.requests)
    return (
      <Box>
        <Empty title="这段时间没有调用" detail="可扩大时间范围或清除筛选条件。" icon={ChartNoAxesCombined} />
      </Box>
    )
  const summary = d.summary
  const bands = [
    ['ttft', '首字耗时'],
    ['elapsed', '总耗时'],
    ['tps', '生成速度'],
  ] as const
  const types: Record<string, string> = {
    model: '模型',
    key: '密钥',
    endpoint: '接口',
    ...(inAdmin ? { project: '项目', channel: '渠道' } : {}),
  }
  return (
    <div className="content-stack">
      <div className="usage-cards">
        {(Object.keys(targets) as Metric[]).map((k) => {
          const now = summary[k],
            old = d.previous?.summary[k],
            arrow = old != null ? (now > old ? 1 : now < old ? -1 : 0) : 0
          return (
            <button
              key={k}
              className={metric === k ? 'chosen' : ''}
              aria-pressed={metric === k}
              onClick={() => select(k)}
            >
              <span>{targets[k]}</span>
              <b>{value(k, now)}</b>
              {old == null ? (
                <small>所选时间段</small>
              ) : (
                <small>
                  {arrow > 0 ? <ArrowUpRight size={14} /> : arrow < 0 ? <ArrowDownRight size={14} /> : null}
                  <span>
                    上期 {k === 'charged' ? money(old, 3) : value(k, old)}
                    {old > 0 ? ' · ' + (arrow > 0 ? '+' : '') + ((now / old - 1) * 100).toFixed(1) + '%' : ''}
                  </span>
                </small>
              )}
            </button>
          )
        })}
      </div>
      <div className="usage-split">
        <Box
          title={targets[metric] + '趋势'}
          sub="按所选周期等分 24 段，拖动曲线对比同一时间段。"
          action={<Label tone="blue">成功率 {rate(summary.successRate)}</Label>}
        >
          <ActivityPlot data={d} metric={metric} />
        </Box>
        <Box title={inAdmin ? '收入与成本' : '费用构成'} sub={'按调用时间统计 · ' + d.zone}>
          <div className="usage-money">
            <Pair k="结算原额" v={money(summary.gross, 6)} />
            <Pair k="累计退款" v={money(summary.refunded, 6)} />
            <Pair k="在途预留" v={money(summary.held, 6)} />
            {inAdmin ? (
              <>
                <Pair k="已知采购成本" v={summary.costSamples ? money(summary.cost, 6) : '—'} />
                <Pair k={'已知毛利 · ' + number(summary.costSamples) + ' 笔'} v={money(summary.margin, 6)} />
                <Pair k="切换后成功" v={number(summary.rescued) + ' / ' + number(summary.switched)} />
              </>
            ) : (
              <>
                <Pair k="实付金额" v={money(summary.charged, 6)} />
                <Pair k="待核对" v={number(summary.review) + ' 笔'} />
                <Pair k="缓存读取占比" v={rate(summary.cacheRatio)} />
              </>
            )}
          </div>
        </Box>
      </div>
      <Box
        title={'按' + types[group] + '查看'}
        sub={'共 ' + number(d.count) + ' 项 · 本期实付与上一周期对比'}
        action={
          <div className="row gap-2">
            <Select
              label="分组方式"
              value={group}
              options={types}
              onChange={(v) => {
                groupBy(v)
                set(1)
              }}
            />
            <Select
              label="统计排序"
              value={sort}
              options={{
                charged: '实付最多',
                growth: '增幅金额',
                requests: '调用最多',
                tokens: '用量最大',
                refunded: '退款最多',
                failed: '失败最多',
                ttft: '首字最慢',
              }}
              onChange={(v) => {
                order(v)
                set(1)
              }}
            />
          </div>
        }
      >
        <Table
          columns={[
            types[group],
            '调用',
            '成功率',
            '输入 / 输出',
            '缓存读取占比',
            '平均首字',
            '实付',
            '较上期',
          ]}
        >
          {d.groups.map((g) => (
            <tr key={g.id}>
              <td>
                <strong>{g.name}</strong>
              </td>
              <td>{number(g.requests)}</td>
              <td>{rate(g.successRate)}</td>
              <td>
                {number(g.input)} / {number(g.output)}
              </td>
              <td>{rate(g.cacheRatio)}</td>
              <td>{duration(g.ttft)}</td>
              <td>{money(g.charged, 6)}</td>
              <td>{delta(g.growth)}</td>
            </tr>
          ))}
        </Table>
        <Pager page={page} more={d.count > page * d.size} set={set} />
      </Box>
      <div className="usage-pair">
        <Box title="服务表现" sub="成功请求的分位数，缺失的计量值不参与统计。">
          <Table columns={['指标', '样本', 'P50', 'P90', 'P95', 'P99']}>
            {bands.map(([k, t]) => (
              <tr key={k}>
                <td>
                  {t}
                  <small>{k === 'tps' ? 'tokens/s' : '毫秒'}</small>
                </td>
                <td>{number(d.quality[k].n)}</td>
                {(['p50', 'p90', 'p95', 'p99'] as const).map((f) => (
                  <td key={f}>{duration(d.quality[k][f], '')}</td>
                ))}
              </tr>
            ))}
          </Table>
        </Box>
        <Traffic v={d.traffic} zone={d.zone} />
      </div>
      {d.errorCount > 0 && (
        <Box title="异常分布" sub="按发生次数排序，最多显示 12 类。">
          <div className="live-pad pt-0">
            {d.errors.map((e) => (
              <Row
                key={e.code}
                name={e.code}
                desc={'最近 ' + stamp(e.last) + ' · 预留 ' + money(e.held)}
                side={<Label tone="orange">{e.n} 笔</Label>}
              />
            ))}
          </div>
        </Box>
      )}
    </div>
  )
}
export function Refunds({ query, version }: { query: string; version: number }) {
  const { inAdmin, pop } = useSite()
  const [basis, switchTo] = useState('posted'),
    [page, set] = useState(1)
  const filter = query + '&basis=' + basis
  const { data, error, reload } = useLoad<Refunds>('refunds?' + filter + '&page=' + page, version)
  return (
    <Box
      title="退款记录"
      sub={
        data
          ? number(data.n) +
            ' 笔退款 · 涉及 ' +
            number(data.requests) +
            ' 次调用 · 合计 ' +
            money(data.amount, 6)
          : ''
      }
      action={
        <div className="row gap-2">
          <Select
            label="退款统计口径"
            value={basis}
            onChange={(v) => {
              switchTo(v)
              set(1)
            }}
            options={{ posted: '按退款时间', original: '按调用时间' }}
          />
          <DownloadCSV path="refunds" filter={filter} />
        </div>
      }
    >
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : !data.n ? (
        <Empty title="这段时间没有退款" />
      ) : (
        <>
          <Table
            columns={[
              '退款时间',
              '调用时间',
              ...(inAdmin ? ['项目'] : []),
              '模型',
              '访问密钥',
              '退款金额',
              '操作',
            ]}
          >
            {data.rows.map((r) => (
              <tr key={r.id}>
                <td>{stamp(r.at, true)}</td>
                <td>{stamp(r.started, true)}</td>
                {inAdmin && <td>{r.projectName}</td>}
                <td>{r.model}</td>
                <td>{r.keyName}</td>
                <td>{money(r.amount, 9)}</td>
                <td>
                  <B size="sm" variant="ghost" onClick={() => pop('receipt', r.request)}>
                    查看原单
                  </B>
                </td>
              </tr>
            ))}
          </Table>
          <Pager page={page} more={data.more} set={set} />
        </>
      )}
    </Box>
  )
}
