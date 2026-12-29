import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  CircleAlert,
  KeyRound,
  LockKeyhole,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react'
import { useSite } from './brain'
import { B, Box, CopyButton, Hint, Label, Seg } from './ui'
import { Input } from './common'
import { Flow, Ribbon, tilt } from './visual'
import { stamp } from './data'

type Period = 'day' | 'week' | 'month' | 'lifetime'
type Meter = { spent: string; held: string; limit: string | null; remaining: string | null }
type Budget = Meter & { period: Period; since_ms: number; reset_ms: number | null }
type Day = {
  date: string
  spent: string
  held: string
  requests: number
  tokens: number
  reported_requests: number
  truncated: boolean
}
type Usage = Budget & {
  object: 'key_usage'
  currency: 'USD'
  zone: string
  as_of: number
  expires: number | null
  rotated: boolean
  unlimited: boolean
  effective_remaining: string | null
  binding_period: Period | null
  windows: Budget[]
  daily: Day[]
  models: Record<string, Meter>
  available_models: string[]
}

const cycles: Record<Period, string> = { day: '今日', week: '本周', month: '本月', lifetime: '累计' }
const amount = (value: string | null) => (value === null ? '未设上限' : '$' + value)
const total = (m: Meter | Day) => Number(m.spent) + Number(m.held)

function time(ts: number, zone: string, full = false) {
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      timeZone: zone,
      year: full ? 'numeric' : undefined,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  } catch {
    return stamp(ts, full) + '（本机时间）'
  }
}

function MeterLine({
  title,
  m,
  reset,
  binding = false,
}: {
  title: string
  m: Meter
  reset?: string
  binding?: boolean
}) {
  const limit = Number(m.limit)
  return (
    <div className="quota-line">
      <div className="quota-label">
        <b>{title}</b>
        {binding && <Label tone="sky">当前限制</Label>}
        <strong>剩余 {amount(m.remaining)}</strong>
      </div>
      {limit > 0 && (
        <progress aria-label={title + '已用及预留'} max={limit} value={Math.min(total(m), limit)} />
      )}
      <small>
        上限 {amount(m.limit)} · 已用 {amount(m.spent)} · 预留 {amount(m.held)}
      </small>
      {reset && <small>{reset}</small>}
    </div>
  )
}

const metrics = { cost: '费用', requests: '请求', tokens: 'Tokens' }
type Metric = keyof typeof metrics
function count(day: Day, key: 'requests' | 'tokens') {
  return (day.truncated ? '≥ ' : '') + day[key].toLocaleString('zh-CN')
}
function Activity({ days, zone }: { days: Day[]; zone: string }) {
  const [metric, change] = useState<Metric>(() =>
    days.some((d) => total(d) > 0) || !days.some((d) => d.requests > 0) ? 'cost' : 'requests',
  )
  const [selected, select] = useState(days.length - 1)
  const [over, hover] = useState<number | null>(null)
  const focus = over ?? selected
  const day = days[focus]
  const value = (d: Day) => (metric === 'cost' ? total(d) : d[metric])
  const max = Math.max(...days.map(value))
  const empty =
    metric === 'cost'
      ? '近 7 天暂无支出或预留'
      : metric === 'requests'
        ? '近 7 天暂无请求'
        : '近 7 天暂无已上报的 Token 用量'
  const label = (d: Day) =>
    d.date +
    ' ' +
    (metric === 'cost'
      ? '已用 ' + d.spent + ' 美元，预留 ' + d.held + ' 美元'
      : metric === 'requests'
        ? count(d, 'requests') + ' 次请求'
        : count(d, 'tokens') + ' Tokens')
  return (
    <Box
      title="近 7 天用量"
      sub={'按 ' + zone + ' 结算日统计'}
      extra="quota-history"
      action={<Seg options={metrics} name="趋势指标" value={metric} onChange={change} />}
    >
      <div className="quota-detail" aria-live="polite">
        <span>{day.date.slice(5).replace('-', '/')}</span>
        {metric === 'cost' ? (
          <>
            <span className="quota-blue">
              已用 <b>{amount(day.spent)}</b>
            </span>
            <span className="quota-orange">
              预留 <b>{amount(day.held)}</b>
            </span>
          </>
        ) : metric === 'requests' ? (
          <>
            <span className="quota-blue">
              请求 <b>{count(day, 'requests')}</b>次
            </span>
            <span>
              已上报 <b>{count(day, 'tokens')}</b> Tokens
            </span>
          </>
        ) : (
          <>
            <span className="quota-blue">
              <b>{count(day, 'tokens')}</b> Tokens
            </span>
            <span>
              用量已上报 {day.reported_requests.toLocaleString('zh-CN')} /{' '}
              {day.requests.toLocaleString('zh-CN')} 次
            </span>
          </>
        )}
      </div>
      <div
        className="quota-chart"
        role="group"
        aria-label={'按日期查看' + metrics[metric]}
        onPointerLeave={() => hover(null)}
      >
        {!max && <p className="quota-empty-chart">{empty}</p>}
        {days.map((v, i) => {
          const size = (amount: number) => (max && amount ? Math.max(2, (100 * amount) / max) : 0) + '%'
          return (
            <button
              type="button"
              key={v.date}
              className="quota-column"
              data-current={i === focus}
              aria-label={label(v)}
              aria-pressed={i === selected}
              onPointerEnter={(e) => {
                if (e.pointerType === 'mouse') hover(i)
              }}
              onFocus={() => {
                select(i)
                hover(null)
              }}
              onClick={() => select(i)}
            >
              <span aria-hidden="true" className="quota-axis">
                {metric === 'cost' && <i className="quota-held" style={{ height: size(Number(v.held)) }} />}
                <i
                  className="quota-spent"
                  style={{ height: size(metric === 'cost' ? Number(v.spent) : value(v)) }}
                />
              </span>
              <span>{i === days.length - 1 ? '今天' : v.date.slice(5).replace('-', '/')}</span>
            </button>
          )
        })}
      </div>
      {metric !== 'cost' && days.some((d) => d.truncated) && (
        <small className="quota-partial">≥ 表示下限，繁忙日期仅统计最近 2,048 次请求。费用按全日计算。</small>
      )}
    </Box>
  )
}

function ModelAccess({ data }: { data: Usage }) {
  const [filter, setFilter] = useState('')
  const models = data.available_models
  const shown = filter.trim()
    ? models.filter((name) => name.toLowerCase().includes(filter.trim().toLowerCase()))
    : models
  return (
    <Box
      title="可用模型"
      action={<Label tone="sky">{models.length} 个</Label>}
      sub="点击复制按钮即可获取调用名称。"
    >
      <div className="quota-models">
        {models.length > 8 && (
          <Input
            label="搜索模型"
            type="search"
            v={filter}
            change={setFilter}
            placeholder="输入模型名"
            autoComplete="off"
          />
        )}
        {!shown.length ? (
          <p>
            {models.length ? '没有匹配的模型，换个名称试试。' : '暂无可用模型，请联系密钥提供人核对授权。'}
          </p>
        ) : (
          <div className="quota-model-list">
            {shown.map((name) => {
              const meter = Object.hasOwn(data.models, name) ? data.models[name] : undefined
              return (
                <div key={name} className="quota-model">
                  <div className="quota-label">
                    <code>{name}</code>
                    <CopyButton text={name} desc={'复制模型名 ' + name} />
                  </div>
                  {meter && <MeterLine title={cycles[data.period] + '模型预算'} m={meter} />}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Box>
  )
}

function Result({ data }: { data: Usage }) {
  const period = cycles[data.period]
  const binding = data.binding_period && cycles[data.binding_period]
  const expires = data.expires ? time(data.expires, data.zone, true) : '长期有效'
  return (
    <>
      <div className="quota-grid">
        <Ribbon kind="quota-banner">
          <span>
            <KeyRound size={17} /> 密钥预算剩余 · USD
          </span>
          <strong>{amount(data.effective_remaining)}</strong>
          <small>{binding ? '以' + binding + '剩余额度为准' : '未设密钥级总预算'}</small>
          <dl>
            <div>
              <dt>{period}已用</dt>
              <dd>{amount(data.spent)}</dd>
            </div>
            <div>
              <dt>{period}预留</dt>
              <dd>{amount(data.held)}</dd>
            </div>
          </dl>
        </Ribbon>
        <Activity days={data.daily} zone={data.zone} />
      </div>
      <div className="quota-expiry">
        <CalendarClock size={16} />
        <span>{data.expires ? '密钥到期时间 ' + expires : expires}</span>
        {data.rotated && <strong>轮换中，请在到期前改用新密钥。</strong>}
        {data.effective_remaining === '0' && <strong>当前密钥预算已用尽，请核对预留和重置时间。</strong>}
      </div>
      <div className="quota-grid quota-bottom">
        <Box title="预算明细" sub="多个周期同时生效，剩余额度已扣除预留。">
          <div className="quota-windows">
            {data.windows.map((m) => (
              <MeterLine
                key={m.period}
                m={m}
                title={cycles[m.period]}
                binding={m.period === data.binding_period && data.windows.length > 1}
                reset={m.reset_ms ? '重置于 ' + time(m.reset_ms, data.zone) : '不自动重置'}
              />
            ))}
            {data.unlimited && <p>这把密钥未设置周期支出上限。单个模型仍可能设有独立预算。</p>}
            <div className="quota-guidance">
              <CircleAlert size={15} />
              <span>实际调用还受项目预算、套餐、钱包和速率限制。此处仅显示本密钥的数据。</span>
            </div>
          </div>
        </Box>
        <ModelAccess data={data} />
      </div>
    </>
  )
}

export function Quota() {
  const { go, session } = useSite()
  const [data, setData] = useState<Usage | null>(null)
  const [error, fail] = useState('')
  const [busy, lock] = useState(false)
  const [dirty, touch] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const active = useRef<AbortController | null>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const restore = useRef(false)

  function clear() {
    active.current?.abort()
    active.current = null
    form.current?.reset()
    lock(false)
    touch(false)
    fail('')
    setData(null)
  }
  useEffect(() => {
    window.addEventListener('pagehide', clear)
    return () => {
      window.removeEventListener('pagehide', clear)
      active.current?.abort()
      active.current = null
    }
  }, [])
  useEffect(() => {
    if (data) title.current?.focus({ preventScroll: true })
    else if (restore.current) {
      form.current?.querySelector('input')?.focus()
      restore.current = false
    }
  }, [data])

  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (active.current) return
    // Deliberately unnamed and uncontrolled: never serialize the value into
    // navigation, React state, local storage, analytics or a return link.
    const input = event.currentTarget.querySelector('input')
    const key = input?.value.trim() ?? ''
    if (input) input.value = ''
    touch(false)
    if (!window.isSecureContext) {
      fail('请使用 HTTPS 或本机地址查询。')
      return
    }
    if (!/^nk_[A-Za-z0-9_-]{12,250}$/.test(key)) {
      fail('请输入本站签发的 nk_ 访问密钥。')
      input?.focus()
      return
    }
    const controller = new AbortController()
    active.current = controller
    const timeout = setTimeout(() => controller.abort(), 10000)
    lock(true)
    fail('')
    try {
      const r = await fetch('/v1/usage/key', {
        method: 'GET',
        headers: { authorization: 'Bearer ' + key },
        mode: 'same-origin',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      })
      if (active.current !== controller) return
      if (!r.ok) {
        fail(
          r.status === 401
            ? '密钥无效、已停用或已过期。请核对后再试。'
            : r.status === 403
              ? '当前来源、开放时段或项目状态不允许查询。'
              : r.status === 429
                ? '查询过于频繁，请一分钟后再试。'
                : '查询未完成，请稍后重试。',
        )
        return
      }
      const result: Usage = await r.json()
      if (
        result.object !== 'key_usage' ||
        result.currency !== 'USD' ||
        !Array.isArray(result.windows) ||
        !Array.isArray(result.available_models) ||
        !Array.isArray(result.daily) ||
        result.daily.length !== 7 ||
        result.daily.some(
          (d) =>
            !Number.isSafeInteger(d.requests) ||
            !Number.isSafeInteger(d.tokens) ||
            !Number.isSafeInteger(d.reported_requests),
        )
      )
        throw Error()
      if (active.current === controller && !controller.signal.aborted) setData(result)
    } catch {
      if (active.current === controller)
        fail(controller.signal.aborted ? '查询超时，请稍后重试。' : '连接失败，请检查站点地址后重试。')
    } finally {
      clearTimeout(timeout)
      if (active.current === controller) {
        active.current = null
        lock(false)
      }
    }
  }

  return (
    <div className="quota-page">
      {data ? (
        <div className="quota-result">
          <div className="public-intro">
            <div>
              <small>KEY USAGE</small>
              <h1 ref={title} tabIndex={-1}>
                密钥用量
              </h1>
              <p>
                查询于 {time(data.as_of, data.zone, true)} · {data.zone}
              </p>
            </div>
            <B
              variant="border"
              icon={X}
              onClick={() => {
                restore.current = true
                clear()
              }}
            >
              清除结果
            </B>
          </div>
          <Result data={data} />
        </div>
      ) : (
        <div className="quota-gate box">
          <div className="quota-cover" {...tilt()}>
            <div className="public-intro">
              <div>
                <small>KEY USAGE</small>
                <h1>密钥用量查询</h1>
                <p>无需登录，查看剩余预算、近 7 天用量和可用模型。</p>
              </div>
            </div>
            <Flow compact />
          </div>
          <form ref={form} method="post" className="stack quota-form" onSubmit={lookup} autoComplete="off">
            <div className="quota-site">
              <ShieldCheck size={17} />
              <span>当前站点</span>
              <b>{location.host}</b>
            </div>
            {session.demo && (
              <Hint tone="orange">演示站只接受本次启动后创建的演示密钥，请勿输入真实凭据。</Hint>
            )}
            <Input
              label="NiceAPI 访问密钥"
              type="password"
              autoComplete="off"
              placeholder="nk_…"
              maxLength={256}
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              disabled={busy || !window.isSecureContext}
              required
              onInput={(e) => {
                touch(!!e.currentTarget.value)
                if (error) fail('')
              }}
            />
            {!window.isSecureContext && <Hint tone="orange">请通过 HTTPS 或本机地址打开此页。</Hint>}
            {error && (
              <div role="alert">
                <Hint tone="red">{error}</Hint>
              </div>
            )}
            <div className="quota-submit">
              <B submit busy={busy} disabled={!window.isSecureContext} icon={Search} wide>
                查询用量
              </B>
              {(busy || dirty) && (
                <B
                  variant="border"
                  onClick={() => {
                    clear()
                    form.current?.querySelector('input')?.focus()
                  }}
                >
                  {busy ? '取消' : '清空'}
                </B>
              )}
            </div>
            <div className="quota-guidance">
              <LockKeyhole size={15} />
              <span>请先核对域名。密钥仅发送给本站，提交即清空，不写入浏览器存储。查询不产生模型费用。</span>
            </div>
          </form>
        </div>
      )}
      <div className="quota-links">
        <B
          variant="ghost"
          size="sm"
          icon={ArrowLeft}
          onClick={() => {
            clear()
            go('')
          }}
        >
          返回首页
        </B>
        {data && (
          <div className="quota-guidance">
            <ShieldCheck size={15} />
            离开页面会清除本次结果
          </div>
        )}
        <B
          variant="ghost"
          size="sm"
          end={ArrowUpRight}
          onClick={() => {
            clear()
            go('docs')
          }}
        >
          查看接入文档
        </B>
      </div>
    </div>
  )
}
