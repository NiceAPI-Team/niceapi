import { useEffect, useId, useMemo, useState } from 'react'
import {
  Activity,
  ArrowDownUp,
  ArrowUpRight,
  Building2,
  ChevronRight,
  CircleHelp,
  Focus,
  Network,
  RefreshCw,
  Route,
  ScanLine,
  X,
} from 'lucide-react'
import { useLoad, useSite } from './brain'
import { type State, brand, money, number, stamp, statuses, short } from './data'
import { B, Label, IconBtn, Logo, Overlay, Select, Seg, Hint } from './ui'

type Metrics = {
  id: string
  requests: number
  tokens: number
  charged: number
  ok: number
  failed: number
  success: number | null
  pending: number
  excluded: number
  cancelled: number
  review: number
  retries: number
  saved: number
  streamed: number
  decoded: number
  first: number | null
  p95: number | null
  speed: number | null
  latest: string | null
  incident: string | null
}
type Incident = {
  id: string
  at: number
  model: string
  channel: string
  project: string
  status: string
  outcome: string
  tries: number
  http?: number
  error: string | null
}
type Path = [string, string, string, number]
type Overview = {
  from: number
  at: number
  oldest: number
  clipped: boolean
  total: Metrics
  groups: Metrics[][]
  totals: number[]
  paths: Path[]
  pathCount: number
  incidents: Incident[]
}
type Dimension = 0 | 1 | 2
type Selection = { dim: Dimension; id: string }
const dimensions = ['项目', '模型', '渠道']
const fields = ['project', 'model', 'channel']
const periods = {
  '15m': '近 15 分钟',
  '1h': '近 1 小时',
  today: '今天',
  '24h': '近 24 小时',
  '7d': '近 7 天',
}
const columns: Dimension[] = [0, 1, 2]
const label = (s: State, d: number, id: string) =>
  d === 0
    ? s.projects.find((x) => x.id === id)?.name || '已归档项目'
    : d === 2
      ? id
        ? s.channels.find((x) => x.id === id)?.name || '已归档渠道'
        : '未分配渠道'
      : id
const matches = (a: Selection | undefined, d: Dimension, id: string) => a?.dim === d && a.id === id
const when = (v: number | null, unit = ' ms') => (v == null ? '—' : number(v) + unit)
const rate = (m: Metrics) => (m.success == null ? '—' : m.success.toFixed(1).replace(/\.0$/, '') + '%')
const field = (sel?: Selection) =>
  sel?.id ? '&' + new URLSearchParams({ by: fields[sel.dim], id: sel.id }).toString() : ''
const y = (i: number, n: number) => ((i + 0.5) / n) * 100
const gradient = ['#4b61ff', '#8367ed', '#ff8a40']
function Connections({
  groups,
  rows,
  highlight,
}: {
  groups: Metrics[][]
  rows: Path[]
  highlight?: Selection
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const lines = useMemo(() => {
    const map = new Map<string, { left: number; right: number; side: number; n: number; marked: number }>()
    for (const row of rows) {
      for (const side of [0, 1] as const) {
        const left = groups[side].findIndex((v) => v.id === row[side])
        const right = groups[side + 1].findIndex((v) => v.id === row[side + 1])
        if (left < 0 || right < 0) continue
        const key = side + '.' + left + '.' + right
        const item = map.get(key) ?? { left, right, side, n: 0, marked: 0 }
        item.n += row[3]
        if (highlight && row[highlight.dim] === highlight.id) item.marked += row[3]
        map.set(key, item)
      }
    }
    const max = Math.max(1, ...[...map.values()].map((p) => p.n))
    return [...map.values()]
      .sort((a, b) => a.marked - b.marked)
      .map((p) => {
        const x1 = p.side ? 622 : 216,
          x2 = p.side ? 784 : 378
        const y1 = y(p.left, groups[p.side].length) * 3,
          y2 = y(p.right, groups[p.side + 1].length) * 3
        return {
          ...p,
          d: `M ${x1} ${y1} C ${x1 + 76} ${y1} ${x2 - 76} ${y2} ${x2} ${y2}`,
          width: Math.max(2, Math.sqrt((p.marked || p.n) / max) * 11),
        }
      })
  }, [groups, rows, highlight])
  return (
    <svg viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true" className="pulse-wires">
      <defs>
        {[0, 1].map((side) => (
          <linearGradient
            key={side}
            id={id + side}
            gradientUnits="userSpaceOnUse"
            x1={side ? 622 : 216}
            x2={side ? 784 : 378}
            y1="0"
            y2="0"
          >
            <stop stopColor={gradient[side]} />
            <stop offset="100%" stopColor={gradient[side + 1]} />
          </linearGradient>
        ))}
      </defs>
      {lines.map((l, i) => (
        <g key={i} fill="none" stroke={`url(#${id}${l.side})`} opacity={highlight && !l.marked ? 0.09 : 1}>
          <path d={l.d} strokeWidth={l.width} opacity={l.marked ? 0.37 : 0.16} />
          <path d={l.d} strokeWidth={l.marked ? 1.9 : 1.2} opacity={l.marked ? 0.96 : 0.58} />
          <path
            d={l.d}
            strokeWidth={l.marked ? 3 : 2.4}
            strokeLinecap="round"
            className="pulse-run"
            style={{ animationDelay: -0.61 * i + 's' }}
          />
        </g>
      ))}
    </svg>
  )
}
function Nodes({
  s,
  data,
  hover,
  pick,
  selected,
}: {
  s: State
  data: Overview
  hover: (v?: Selection) => void
  pick: (v: Selection) => void
  selected?: Selection
}) {
  const groups = useMemo(() => data.groups.map((v, i) => v.slice(0, i === 1 ? 5 : 4)), [data])
  const expanded = useMemo(() => {
    const active = new Set<string>()
    if (selected)
      for (const row of data.paths)
        if (row[selected.dim] === selected.id) for (const d of columns) active.add(d + ':' + row[d])
    return active
  }, [data, selected])
  return (
    <div className="pulse-graph">
      <div className="pulse-headings">
        {columns.map((d) => (
          <span key={d}>
            {dimensions[d]} <b>{data.totals[d]}</b>
          </span>
        ))}
      </div>
      <div
        className="pulse-paths"
        onMouseLeave={() => hover()}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) hover()
        }}
      >
        <Connections groups={groups} rows={data.paths} highlight={selected} />
        {columns.map((d) => (
          <div key={d} className={'pulse-col pulse-col-' + d}>
            {groups[d].map((v, i) => {
              const title = label(s, d, v.id),
                chosen = matches(selected, d, v.id)
              const on = () => hover({ dim: d, id: v.id })
              return (
                <button
                  key={v.id}
                  aria-pressed={chosen}
                  title={title + ' · ' + v.requests + ' 次'}
                  type="button"
                  style={{ top: y(i, groups[d].length) + '%' }}
                  className={selected && !chosen && !expanded.has(d + ':' + v.id) ? 'quiet-node' : ''}
                  onMouseEnter={on}
                  onFocus={on}
                  onClick={() => pick({ dim: d, id: v.id })}
                >
                  <i>
                    {d === 0 ? (
                      <Building2 size={16} />
                    ) : d === 1 ? (
                      <Logo name={brand(v.id)} size={18} />
                    ) : (
                      <Network size={16} />
                    )}
                  </i>
                  <span>{title}</span>
                  <b>{short(v.requests)}</b>
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
function Inspector({
  s,
  sel,
  m,
  reset,
  inspect,
}: {
  s: State
  sel?: Selection
  m: Metrics
  reset: () => void
  inspect: () => void
}) {
  const { pop } = useSite()
  const title = sel ? label(s, sel.dim, sel.id) : '全部请求'
  const fields = [
    ['成功率', rate(m), m.ok + ' 次成功 · ' + m.failed + ' 次异常'],
    ['首字 P95', when(m.p95), '中位 ' + when(m.first)],
    ['生成速度', when(m.speed, ' t/s'), number(m.decoded) + ' 次流式采样'],
    ['切换挽回', m.saved + ' 次', '共重试 ' + m.retries + ' 次'],
  ]
  return (
    <aside className="pulse-inspect">
      <div className="pulse-inspect-title">
        <span className="pulse-glyph">
          <Activity size={17} />
        </span>
        <strong title={title}>{title}</strong>
        <span>{number(m.requests)} 次</span>
        {sel && <IconBtn size={15} label="恢复全部请求" icon={X} onClick={reset} />}
      </div>
      <div className="pulse-values">
        {fields.map(([k, v, hint]) => (
          <div key={k}>
            <span>{k}</span>
            <strong>{v}</strong>
            <small>{hint}</small>
          </div>
        ))}
      </div>
      <div className="pulse-actions">
        <B variant="border" size="sm" icon={ArrowDownUp} onClick={inspect}>
          对比明细
        </B>
        {m.incident ? (
          <B size="sm" variant="soft" end={ArrowUpRight} onClick={() => pop('receipt', m.incident!)}>
            查看异常
          </B>
        ) : m.latest ? (
          <B size="sm" variant="soft" end={ArrowUpRight} onClick={() => pop('receipt', m.latest!)}>
            最近一笔
          </B>
        ) : null}
      </div>
    </aside>
  )
}

const sortNames: Record<string, string> = {
  requests: '请求量最多',
  charged: '结算费用最高',
  failed: '异常最多',
  slow: '首字最慢',
  speed: '生成最快',
  saved: '挽回最多',
}
const order = (m: Metrics, k: string) =>
  k === 'slow'
    ? (m.p95 ?? -1)
    : k === 'speed'
      ? (m.speed ?? -1)
      : k === 'failed'
        ? m.failed
        : k === 'charged'
          ? m.charged
          : k === 'saved'
            ? m.saved
            : m.requests
function Breakdown({
  data,
  initial,
  close,
  apply,
}: {
  data: Overview
  initial: Dimension
  close: () => void
  apply: (sel: Selection) => void
}) {
  const { s, pop } = useSite()
  const [group, choose] = useState(String(initial)),
    [sort, rank] = useState('requests')
  const index = Number(group) as Dimension
  const incidents = group === 'events'
  const rows = incidents ? [] : [...data.groups[index]].sort((a, b) => order(b, sort) - order(a, sort))
  const receipt = (id: string) => {
    close()
    pop('receipt', id)
  }
  return (
    <Overlay
      width={1030}
      title="流量明细"
      subtitle={
        stamp(data.clipped ? data.oldest : data.from, true) +
        ' 至 ' +
        stamp(data.at, true) +
        ' · ' +
        (data.clipped ? '最近 ' : '') +
        number(data.total.requests) +
        ' 次请求'
      }
      close={close}
    >
      <div className="stack">
        <div className="pulse-tools">
          <Seg
            name="流量分组"
            value={group}
            options={{ '0': '项目', '1': '模型', '2': '渠道', events: '异常与切换' }}
            onChange={choose}
          />
          {!incidents && <Select label="排列依据" value={sort} options={sortNames} onChange={rank} />}
        </div>
        {incidents ? (
          <div className="pulse-events">
            {!data.incidents.length && <p>这段时间未观察到异常或切换。</p>}
            {data.incidents.map((v) => (
              <button key={v.id} onClick={() => receipt(v.id)}>
                <span>{stamp(v.at, true)}</span>
                <b>{v.model}</b>
                <span>{label(s, 2, v.channel)}</span>
                <Label tone={v.status === 'review' ? 'orange' : v.outcome === 'ok' ? 'green' : 'red'}>
                  {v.status === 'review'
                    ? '费用待核对'
                    : v.outcome === 'ok'
                      ? '切换成功'
                      : statuses[v.outcome] || '异常'}
                </Label>
                <code>{v.error || v.tries + ' 次尝试'}</code>
                <ChevronRight size={16} />
              </button>
            ))}
            <small>按时间列出最近 16 条异常、待核对与多次尝试的请求。点击查看逐次尝试。</small>
          </div>
        ) : (
          <div className="pulse-detail">
            <table>
              <thead>
                <tr>
                  {[
                    dimensions[index],
                    '请求',
                    '成功率',
                    '失败或中断',
                    '挽回',
                    '首字 P95',
                    '中位速度',
                    '用量',
                    '已结算',
                    '明细',
                  ].map((v) => (
                    <th key={v}>{v}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <button
                        title="聚焦流量图"
                        onClick={() => apply({ dim: index, id: v.id })}
                        disabled={!v.id}
                      >
                        {index === 1 ? <Logo name={brand(v.id)} size={16} /> : <Focus size={14} />}
                        <span>{label(s, index, v.id)}</span>
                      </button>
                    </td>
                    <td>{number(v.requests)}</td>
                    <td>{rate(v)}</td>
                    <td>{v.failed}</td>
                    <td>{v.saved}</td>
                    <td>{when(v.p95)}</td>
                    <td>{when(v.speed, ' t/s')}</td>
                    <td>{short(v.tokens)}</td>
                    <td>{money(v.charged, 6)}</td>
                    <td>
                      <button onClick={() => receipt((v.incident || v.latest)!)}>
                        {v.incident ? '异常' : '最近'}
                        <ArrowUpRight size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.totals[index] > rows.length && (
              <small>当前仅列出请求量最高的 {rows.length} 项，排序限已列出的记录。</small>
            )}
          </div>
        )}
        <Hint>
          每次请求按最终渠道归属，切换成功只记一次。成功率取成功数除以成功、失败和中断的总数，排除用户取消、进行中和结果未知的请求。统计首字和速度时只采纳成功流式请求，速度剔除首字等待。费用按当前已结算净额汇总。
        </Hint>
      </div>
    </Overlay>
  )
}
export function Pulse() {
  const { s, epoch, workspace } = useSite()
  const [range, change] = useState('24h'),
    [scope, filter] = useState<Selection>(),
    [live, toggle] = useState(false)
  const [pick, pin] = useState<Selection>(),
    [hover, preview] = useState<Selection>()
  const [tick, reload] = useState(0),
    [open, inspect] = useState<Dimension>()
  const { data, error } = useLoad<Overview>('pulse?range=' + range + field(scope), tick + epoch)
  const refresh = () => reload((t) => t + 1)
  useEffect(() => {
    if (!live || open !== undefined) return
    const pull = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    const timer = setInterval(pull, 30000)
    document.addEventListener('visibilitychange', pull)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', pull)
    }
  }, [live, open])
  const reset = () => {
    pin(undefined)
    preview(undefined)
  }
  const apply = (v?: Selection) => {
    filter(v)
    reset()
    inspect(undefined)
  }
  const selected = pick || hover
  const m = selected && data?.groups[selected.dim].find((v) => v.id === selected.id)
  const title = scope ? label(s, scope.dim, scope.id) : ''
  return (
    <section className="box traffic-panel">
      <header className="pulse-title">
        <strong>
          <Route size={17} />
          调用流向
        </strong>
        {scope && (
          <button className="pulse-focus" onClick={() => apply()} title={title}>
            {title}
            <X size={14} />
          </button>
        )}
        <div className="pulse-tools">
          <button
            type="button"
            className="pulse-live"
            aria-pressed={live}
            title="仅在页面可见时每 30 秒更新"
            onClick={() => toggle(!live)}
          >
            <i />
            {live ? '30 秒刷新' : '自动刷新'}
          </button>
          <Select
            label="统计时段"
            value={range}
            options={periods}
            onChange={(v) => {
              reset()
              change(v)
            }}
          />
          <IconBtn label="刷新流量" icon={RefreshCw} size={16} onClick={refresh} />
        </div>
      </header>
      {!data ? (
        <div className="pulse-empty">
          {error ? (
            <>
              <span>{error}</span>
              <B size="sm" onClick={refresh}>
                重试
              </B>
            </>
          ) : (
            <span>正在汇总调用记录…</span>
          )}
        </div>
      ) : !data.total.requests ? (
        <div className="pulse-empty">
          <ScanLine size={25} />
          <strong>这段时间还没有调用</strong>
          <span>模型收到请求后，这里会显示项目、模型和上游之间的实际流向。</span>
          <div>
            <B
              size="sm"
              variant="soft"
              onClick={() => {
                apply()
                change('7d')
              }}
            >
              查看近 7 天
            </B>
            <B size="sm" variant="border" onClick={() => workspace('routing')}>
              检查路由
            </B>
          </div>
        </div>
      ) : (
        <>
          <div className="pulse-main">
            <Nodes
              s={s}
              data={data}
              selected={m ? selected : undefined}
              hover={preview}
              pick={(v) => {
                pin(matches(pick, v.dim, v.id) ? undefined : v)
                preview(undefined)
              }}
            />
            <Inspector
              s={s}
              m={m || data.total}
              sel={m ? selected : undefined}
              reset={reset}
              inspect={() => inspect(selected?.dim ?? 1)}
            />
          </div>
          <div className="pulse-note">
            {pick && pick.id && m ? (
              <B size="sm" icon={Focus} variant="ghost" onClick={() => apply(pick)}>
                只看此{dimensions[pick.dim]}
              </B>
            ) : (
              <span>
                <CircleHelp size={14} />
                点击节点固定数据，线宽表示请求量
              </span>
            )}
            <span>
              {data.clipped ? '最近 ' + number(data.total.requests) + ' 次 · ' : ''}
              {data.paths.length < data.pathCount || data.totals.some((v, i) => v > (i === 1 ? 5 : 4))
                ? '图示主要流向 · '
                : ''}
              {stamp(data.at, true)} 更新
            </span>
          </div>
          {open !== undefined && (
            <Breakdown data={data} close={() => inspect(undefined)} initial={open} apply={apply} />
          )}
        </>
      )}
    </section>
  )
}
