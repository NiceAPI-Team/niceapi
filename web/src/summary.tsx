import { useId, useState } from 'react'
import {
  ArrowUpRight,
  Activity,
  Layers,
  Timer,
  Eye,
  EyeOff,
  Plus,
  Route,
  Code2,
  MessagesSquare,
  CircleDollarSign,
  ChevronRight,
  Gift,
  KeyRound,
  ShieldCheck,
  Check,
  AlertTriangle,
  type LucideIcon,
} from 'lucide-react'
import { useSite } from './brain'
import { money, stamp, short, number, brand, statuses, type Desk, type Brief, type Log } from './data'
import { B, Box, Empty, IconBtn, Label, Logo, LinkBtn, PageTitle, Seg, vars, Hint } from './ui'
import { Ribbon } from './visual'
const measures = { requests: '请求', tokens: 'Tokens', time: '首字耗时', cost: '费用' }
type Metric = keyof typeof measures
type Points = Desk['series']
const metric = (data: Points, m: Metric) => {
  const vals = data
    .map((p) => (m === 'cost' ? p.charged : m === 'time' ? p.latency : p[m]))
    .filter((v): v is number => v != null)
  const t = vals.reduce((a, b) => a + b, 0)
  return m === 'time' ? Math.round(t / Math.max(1, vals.length)) : t
}
const series = (rows: Points, m: Metric) => rows.map((d) => ({ date: d.date, value: metric([d], m) }))
const print = (n: number, k: Metric) =>
  k === 'cost' ? money(n, 3) : k === 'time' ? (n ? n + ' ms' : '—') : k === 'tokens' ? short(n) : number(n)
export function Status({ value }: { value: string }) {
  return (
    <Label
      dot
      tone={
        ['ok', 'healthy', 'succeeded', 'approved', 'resolved', 'confirmed'].includes(value)
          ? 'green'
          : ['failed', 'rejected', 'cooling'].includes(value)
            ? 'red'
            : ['pending', 'review', 'degraded', 'partial'].includes(value)
              ? 'orange'
              : 'muted'
      }
    >
      {statuses[value] || value}
    </Label>
  )
}
export function Ledger({ rows }: { rows: (Brief & Partial<Log>)[] }) {
  const { s, pop, inAdmin } = useSite()
  if (!rows.length) return <Empty title="暂无请求记录" detail="完成调用后，在这里查看用量和费用。" />
  return (
    <div className="ledger" role="table" aria-label="请求明细">
      <div className="ledger-head" role="row">
        <span>时间</span>
        <span>模型</span>
        <span>{inAdmin ? '项目' : '输入'}</span>
        <span>{inAdmin ? '用量' : '输出'}</span>
        <span>首字耗时</span>
        <span>费用</span>
        <span>状态</span>
        <span />
      </div>
      {rows.map((e) => (
        <button
          className="ledger-row"
          key={e.id}
          aria-label={'查看 ' + e.id + ' 明细'}
          onClick={() => pop('receipt', e.id)}
        >
          <span>{stamp(e.started)}</span>
          <div className="row gap-2">
            <Logo name={brand(e.model)} size={19} />
            <strong className="ellipsis">{e.model}</strong>
          </div>
          <span className="ellipsis">
            {inAdmin ? s.projects.find((p) => p.id === e.project)?.name || '已归档' : number(e.input)}
          </span>
          <span>{inAdmin ? short(e.input + e.output) : number(e.output)}</span>
          <span>{e.ttft == null ? '—' : e.ttft + ' ms'}</span>
          <b>{money(e.charged, 6)}</b>
          <Status value={e.status} />
          <ChevronRight size={15} />
        </button>
      ))}
    </div>
  )
}
function Recent() {
  const { s, workspace } = useSite()
  return (
    <Box title="最近请求" action={<LinkBtn onClick={() => workspace('logs')}>查看全部</LinkBtn>}>
      <Ledger rows={s.desk!.recent.slice(0, 5)} />
    </Box>
  )
}
function curve(points: number[], w: number, h: number, peak = Math.max(...points, 1e-9)) {
  const pos = points.map((n, i) => [(i * w) / (points.length - 1), h - (n / peak) * h * 0.91])
  const [f, ...tail] = pos
  return (
    'M' +
    f.join(' ') +
    tail
      .map(([x, y], i) => {
        const [prev, py] = pos[i],
          mid = (prev + x) / 2
        return `C${mid} ${py} ${mid} ${y} ${x} ${y}`
      })
      .join('')
  )
}
export function Trend({ kind, change }: { kind?: Metric; change?: (v: Metric) => void }) {
  const { s, inAdmin, workspace } = useSite(),
    id = useId()
  const [local, swap] = useState<Metric>('requests'),
    [mark, setMark] = useState(-1)
  const which = kind || local,
    select = change || swap
  const rows = s.desk!.series
  const data = series(rows, which),
    vals = data.map((d) => d.value)
  const max = Math.max(...vals, 1e-9),
    path = curve(vals, 600, 100, max)
  const point = data[mark] || data.at(-1)!,
    x = mark < 0 ? 100 : (100 * mark) / (data.length - 1),
    y = 100 - (point.value / max) * 91
  return (
    <Box
      extra="trend"
      title={inAdmin ? '流量趋势' : '近 7 天用量'}
      action={
        <Seg
          name="趋势指标"
          value={which}
          onChange={select}
          options={
            inAdmin ? measures : ({ requests: '请求', cost: '费用', tokens: 'Tokens' } as typeof measures)
          }
        />
      }
    >
      <div className="trend-stat">
        <strong>{print(metric(rows, which), which)}</strong>
        <span>{inAdmin ? '近 7 天' : '累计' + measures[which]}</span>
        <button onClick={() => workspace('logs')} aria-label="查看用量">
          <ArrowUpRight size={17} />
        </button>
      </div>
      <div
        className="trend-plot"
        tabIndex={0}
        role="slider"
        aria-label="近七天，每天一个数据点"
        aria-valuemin={1}
        aria-valuemax={data.length}
        aria-valuenow={mark < 0 ? data.length : mark + 1}
        aria-valuetext={point.date + ' ' + print(point.value, which)}
        onFocus={() => setMark(data.length - 1)}
        onBlur={() => setMark(-1)}
        onPointerLeave={() => setMark(-1)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            setMark(
              Math.min(
                data.length - 1,
                Math.max(0, (mark < 0 ? data.length - 1 : mark) + (e.key === 'ArrowRight' ? 1 : -1)),
              ),
            )
          }
        }}
        onPointerMove={(e) => {
          const c = e.currentTarget.getBoundingClientRect()
          setMark(
            Math.max(
              0,
              Math.min(data.length - 1, Math.round(((e.clientX - c.left) / c.width) * (data.length - 1))),
            ),
          )
        }}
      >
        <svg key={which} viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity=".23" />
              <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
            </linearGradient>
          </defs>
          {[8, 38, 68, 98].map((z) => (
            <path
              d={'M0 ' + z + 'h600'}
              key={z}
              stroke="var(--stroke)"
              strokeDasharray="3 4"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path d={path + 'L600 100H0Z'} fill={'url(#' + id + ')'} />
          <path
            className="draw-path"
            pathLength={1}
            d={path}
            fill="none"
            strokeWidth="2.4"
            stroke="currentColor"
            vectorEffect="non-scaling-stroke"
            strokeLinecap="round"
          />
        </svg>
        <i className="trend-tip-dot" style={{ left: x + '%', top: y + '%' }} />
        {mark !== -1 && (
          <>
            <i className="trend-rule" style={{ left: x + '%' }} />
            <div
              className="trend-value"
              style={{ left: 'clamp(62px, ' + x + '%, 100% - 62px)', top: y + '%' }}
            >
              <small>{point.date}</small>
              <b>{print(point.value, which)}</b>
            </div>
          </>
        )}
      </div>
      <div className="trend-days">
        {data.map((d, i) => (
          <span key={i}>{i === 6 ? '今天' : d.date.slice(5).replace('-', '/')}</span>
        ))}
      </div>
    </Box>
  )
}

function StatSeries({ rows, metric: m }: { rows: Points; metric: Metric }) {
  const path = curve(
    series(rows, m).map((d) => d.value),
    100,
    28,
  )
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <path d={path + 'L100 30H0Z'} fill="currentColor" opacity=".07" />
      <path d={path} fill="none" strokeWidth="1.6" stroke="currentColor" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
export function StatGrid({ value, set }: { value: Metric; set: (v: Metric) => void }) {
  const { s } = useSite(),
    data = s.desk!.series
  const last = data.slice(-1),
    prev = data.slice(-2, -1)
  const items: [Metric, string, LucideIcon, string][] = [
    ['requests', '请求数', Activity, 'var(--blue)'],
    ['tokens', '总 Tokens', Layers, 'var(--plum)'],
    ['time', '平均首字耗时', Timer, 'var(--good)'],
    ['cost', '已结算费用', CircleDollarSign, 'var(--warm)'],
  ]
  return (
    <div className="ops-stats">
      {items.map(([id, title, I, color]) => {
        const cur = metric(last, id),
          old = metric(prev, id),
          up = cur >= old
        return (
          <button
            key={id}
            className="box"
            aria-pressed={id === value}
            onClick={() => set(id)}
            style={vars({ '--stat': color })}
          >
            <div className="row gap-2">
              <I size={16} />
              {title}
            </div>
            <strong>{print(cur, id)}</strong>
            <small className={(id === 'time' ? !up : up) ? 'good' : 'warm'}>
              {old ? (up ? '↗ ' : '↘ ') + (Math.abs(cur / old - 1) * 100).toFixed(1) + '%' : '—'}
              <span> 较昨日</span>
            </small>
            <StatSeries rows={data} metric={id} />
          </button>
        )
      })}
    </div>
  )
}

export function WalletCard() {
  const { role, current, readOnly, pop, workspace } = useSite(),
    team = role === 'team'
  const [hide, setHide] = useState(false)
  const cash =
    current?.wallet?.available ??
    (current?.budget == null ? null : Math.max(0, current.budget - current.usage.spent - current.usage.held))
  return (
    <Ribbon onStar={() => pop('balance')}>
      <div className="wallet-caption">
        {current?.wallet ? (team ? '团队余额' : '可用余额') : '剩余预算'}{' '}
        <IconBtn
          label={hide ? '显示余额' : '隐藏余额'}
          icon={hide ? EyeOff : Eye}
          size={16}
          onClick={() => setHide(!hide)}
        />
      </div>
      <button className="cash-total" onClick={() => pop('balance')}>
        {hide ? '••••••' : cash == null ? '未设上限' : money(cash, 2)}
        <small>USD</small>
      </button>
      <p>{hide ? '本月消费已隐藏' : '本月已用 ' + money(current?.usage.spent)}</p>
      <div className="wallet-actions">
        {current?.wallet && !readOnly && (
          <button onClick={() => pop('fund')}>
            <Plus size={16} />
            充值
          </button>
        )}
        <button onClick={() => workspace('wallet')}>
          {team ? '团队账单' : '钱包明细'} <ArrowUpRight size={15} />
        </button>
      </div>
    </Ribbon>
  )
}
function Pinned() {
  const { s, readOnly, pop, workspace } = useSite()
  const ok = s.models.filter((m) => m.enabled),
    pinned = ok.filter((m) => s.profile.favorites.includes(m.id))
  const list = [...pinned, ...ok.filter((m) => !pinned.includes(m))].slice(0, 4)
  return (
    <div>
      <div className="subline">
        <h2>常用模型</h2>
        <LinkBtn onClick={() => workspace('models')}>模型广场</LinkBtn>
      </div>
      {list.length ? (
        <div className="quick-models">
          {list.map((m) => (
            <div className="box quick-model" key={m.id}>
              <button
                onClick={() =>
                  readOnly || m.kind !== 'chat'
                    ? pop('model', m.id)
                    : workspace('play/' + encodeURIComponent(m.id))
                }
              >
                <Logo name={m.logo} size={31} />
                <div>
                  <b>{m.name}</b>
                  <small>
                    {m.vendor} · {m.type}
                  </small>
                </div>
              </button>
              <IconBtn
                icon={ArrowUpRight}
                size={16}
                label={m.name + ' 详情'}
                onClick={() => pop('model', m.id)}
              />
            </div>
          ))}
        </div>
      ) : (
        <Box>
          <Empty title="暂无可用模型" />
        </Box>
      )}
    </div>
  )
}

export function WorkHome() {
  const { s, user, profile, current, role, readOnly, workspace, go, pop } = useSite()
  const hr = new Date().getHours(),
    hello = hr < 6 ? '夜深了' : hr < 12 ? '上午好' : hr < 14 ? '中午好' : hr < 18 ? '下午好' : '晚上好'
  const today = s.desk?.today.requests || 0,
    checked = s.rewards?.signed
  return (
    <>
      <PageTitle
        title={
          <>
            {role === 'team' ? current?.name : hello + '，' + (profile.displayName || user?.name)}
            <i className="end-dot" />
          </>
        }
        sub={
          readOnly
            ? '你可以查看项目用量和账单。'
            : today
              ? '今天已发出 ' + number(today) + ' 次请求，继续上次的探索吧。'
              : '从一次对话开始，试试今天的新想法。'
        }
        action={
          !readOnly && (
            <>
              <B icon={Code2} variant="border" onClick={() => workspace('start')}>
                接入应用
              </B>
              <B icon={MessagesSquare} onClick={() => workspace('play')}>
                开始对话
              </B>
            </>
          )
        }
      />
      <div className="content-stack">
        {s.settings.notice && <Hint>{s.settings.notice}</Hint>}
        <div className="home-top">
          <WalletCard />
          <Trend />
        </div>
        <Pinned />
        <div className="quick-jumps">
          {!readOnly && (
            <button onClick={() => pop('key')}>
              <KeyRound size={17} />
              新建密钥
            </button>
          )}
          <button onClick={() => pop('tour')}>
            <Route size={17} />
            了解智能选路
          </button>
          <button onClick={() => go('docs')}>
            <Code2 size={17} />
            接入指南
          </button>
          {!readOnly && !!s.rewards?.daily && (
            <button className="bonus" onClick={() => workspace('rewards')}>
              {checked ? <Check size={16} /> : <Gift size={17} />}
              {checked ? '今日已签到' : '签到领奖励'}
            </button>
          )}
        </div>
        <Recent />
      </div>
    </>
  )
}
export function OpsHome() {
  const { s, pop, workspace } = useSite(),
    [m, set] = useState<Metric>('requests')
  const pending: [string, string, number][] = [
    [
      'channels',
      '渠道暂不可用',
      s.channels.filter((c) => c.enabled && ['cooling', 'probe'].includes(s.health[c.id]?.state)).length,
    ],
    [
      'models',
      '缺少备用线路',
      s.models.filter(
        (m) =>
          m.enabled &&
          (m.lanes?.filter((l) => l.weight && s.channels.some((c) => c.id === l.channel && c.enabled))
            .length || 0) < 2,
      ).length,
    ],
    ['finance', '充值申请待审批', s.depositQueue],
    ['logs', '费用待核对', s.hasReview ? 1 : 0],
  ]
  const todo = pending.filter((x) => x[2])
  return (
    <>
      <PageTitle
        title={
          <div className="row gap-3">
            运营总览 <Label>今日</Label>
          </div>
        }
        action={
          <>
            <B variant="border" icon={Route} onClick={() => workspace('routing')}>
              路由策略
            </B>
            <B icon={Plus} onClick={() => pop('channel')}>
              新增渠道
            </B>
          </>
        }
      />
      <div className="content-stack">
        {!s.channels.length && <Hint>先连接上游渠道，发布模型并设置价格，然后在项目里创建第一枚密钥。</Hint>}
        <StatGrid value={m} set={set} />
        <div className="ops-pair">
          <Trend kind={m} change={set} />
          <Box
            title="待处理"
            action={
              <LinkBtn onClick={() => pop('alerts')}>
                告警中心{s.openAlerts ? ' · ' + s.openAlerts : ''}
              </LinkBtn>
            }
          >
            {todo.length ? (
              todo.map(([view, name, count]) => (
                <button className="live-row" key={view} onClick={() => workspace(view)}>
                  <AlertTriangle size={16} />
                  <b>{name}</b>
                  {view !== 'logs' && <Label tone="orange">{count}</Label>}
                  <ChevronRight size={15} />
                </button>
              ))
            ) : (
              <Empty icon={ShieldCheck} title="暂无待办" detail="线路、预算和账单异常会在这里提醒。" />
            )}
          </Box>
        </div>
        {s.channels.length > 0 && (
          <Box title="上游渠道" action={<LinkBtn onClick={() => workspace('health')}>服务监控</LinkBtn>}>
            <div className="channel-brief">
              {s.channels.slice(0, 6).map((c) => {
                const health = s.health[c.id],
                  stats = Object.values(health?.models || {}).filter((x) => x.ttft != null)
                return (
                  <button key={c.id} className="box" onClick={() => pop('channel', c.id)}>
                    <div className="row justify-between">
                      <b>{c.name}</b>
                      <Status value={c.enabled ? health?.state || 'unknown' : 'disabled'} />
                    </div>
                    <small>
                      首字{' '}
                      {stats.length
                        ? Math.round(stats.reduce((a, b) => a + (b.ttft || 0), 0) / stats.length) + ' ms'
                        : '—'}{' '}
                      · 并发 {health?.inFlight || 0}/{c.parallel}
                    </small>
                  </button>
                )
              })}
            </div>
          </Box>
        )}
        <Recent />
      </div>
    </>
  )
}
