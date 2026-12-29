import { useEffect, useState } from 'react'
import { ArrowUpRight, CircleAlert, RefreshCw, Wallet } from 'lucide-react'
import { api, useAction } from './brain'
import { type Channel, stamp } from './data'
import { Input } from './common'
import { B, Hint, Label, Overlay, SearchBox, Select } from './ui'

type Scope = 'account' | 'key'
type Entry = {
  currency: string
  remaining: string | null
  cash?: string
  bonus?: string
  used?: string
  total?: string
  limit?: string | null
  debt?: string
  pending?: string
  reset?: string | null
}
type Rule = { scope: Scope; currency: string; amount: string }
export type Balance = {
  vendor: string
  version: number
  revision: number
  issue: string | null
  checked: number | null
  failures: number | null
  low: boolean | null
  canSchedule: boolean
  paused: 'failed' | 'changed' | null
  automatic: boolean
  schedule: { minutes: number; nextAt: number } | null
  retryAt: number | null
  threshold: Rule | null
  last: { entries: Entry[]; scope: Scope; usable?: boolean; at: number } | null
}
type Props = {
  rows: Channel[]
  values: Record<string, Balance>
  initial: string
  picked: string[]
  close: () => void
  refresh: () => void
  templates: () => void
}
type Report = { id: string; balance?: Balance; error?: string }
type Row = { c: Channel; b: Balance }
const issueText: Record<string, string> = {
  denied: '没有读取额度的权限，请在厂商后台确认。',
  credential: '密钥缺失或已失效，请在渠道配置中核对。',
  limited: '厂商暂时限流，请稍后重试。',
  network: '连接失败或超时，请检查服务端网络。',
  unavailable: '余额服务暂不可用，请稍后重试。',
  format: '厂商未返回可识别的余额数据。',
}
const format = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 9 })
const display = (v: string) => format.format(Number(v))
const cap = (b: Balance) => b.last?.scope === 'key'
const initialEntry = (b: Balance) =>
  b.last?.entries.find((e) => e.currency === b.threshold?.currency) || b.last?.entries[0]
const resetName: Record<string, string> = { daily: '每日', weekly: '每周', monthly: '每月' }
function state(b: Balance) {
  if (b.issue) return '查询失败'
  if (!b.last) return '尚未检查'
  if (b.last.usable === false) return '不可用'
  if (b.low) return '余额提醒'
  if (b.threshold && b.low === null) return '门槛待调整'
  if (b.last.entries.every((e) => e.remaining !== null && Number(e.remaining) <= 0))
    return cap(b) ? '额度已用完' : '余额不足'
  return b.paused ? '定时停止' : ''
}

const filters = {
  all: '全部',
  risk: '余额风险',
  failed: '检查异常',
  scheduled: '定时中',
}
type Filter = keyof typeof filters
function matches(b: Balance, filter: Filter) {
  if (filter === 'scheduled') return !!b.schedule
  if (filter === 'failed') return !!b.issue || !!b.paused || (!!b.threshold && b.low === null)
  if (filter === 'risk')
    return (
      !!b.last &&
      !b.issue &&
      (b.last.usable === false ||
        !!b.low ||
        b.last.entries.every((e) => e.remaining !== null && Number(e.remaining) <= 0))
    )
  return true
}

function Summary({ b }: { b: Balance }) {
  const last = b.last
  if (!last) return null
  const key = cap(b)
  return (
    <>
      {key && <Hint>当前密钥无权查看账户总余额。这里只显示这把密钥的限额和累计用量。</Hint>}
      <div className="vb-snapshot">
        <div className="vb-scope">
          <span>
            {b.issue ? '上次成功 · ' : b.automatic ? '定时检查 · ' : ''}
            {key ? '密钥剩余额度' : '账户可用余额'}
          </span>
          <time>{stamp(last.at, true)}</time>
        </div>
        {last.entries.map((e) => {
          const pairs = [
            ['现金余额', e.cash],
            [b.vendor.startsWith('Kimi') ? '代金券' : '赠金', e.bonus],
            ['累计额度', e.total],
            ['累计用量', e.used],
            [key ? '密钥限额' : '信用额度', e.limit],
            ['待扣款', e.pending],
            ['欠款', e.debt],
          ] as const
          return (
            <article key={e.currency}>
              <strong>
                {e.remaining === null ? '未设限额' : display(e.remaining)} <small>{e.currency}</small>
              </strong>
              {e.reset && resetName[e.reset] && <small>{resetName[e.reset]}重置限额</small>}
              <dl>
                {pairs.map(
                  ([label, n]) =>
                    n != null && (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{display(n)}</dd>
                      </div>
                    ),
                )}
              </dl>
            </article>
          )
        })}
      </div>
    </>
  )
}

function Threshold({ b, busy, save }: { b: Balance; busy: boolean; save: (rule: Rule | null) => void }) {
  const entries = b.last?.entries.filter((e) => e.remaining !== null) || []
  const [currency, choose] = useState(() => initialEntry(b)?.currency || '')
  const [amount, set] = useState(b.threshold?.amount || '')
  const valid = /^(0|[1-9]\d{0,6})(\.\d{1,9})?$/.test(amount) && Number(amount) <= 1000000
  if (!entries.length && !b.threshold) return null
  const same =
    b.threshold?.amount === amount && b.threshold.currency === currency && b.threshold.scope === b.last?.scope
  return (
    <section className="vb-threshold">
      <div>
        <b>低余额提醒</b>
        {b.threshold && (
          <span>
            {b.threshold.scope === 'key' ? '密钥' : '账户'} ≤ {b.threshold.amount} {b.threshold.currency}
          </span>
        )}
      </div>
      {b.threshold && b.low === null && (
        <Hint tone="orange">本次返回的币种或额度类型有变，原门槛已暂停比较。</Hint>
      )}
      {entries.length > 0 && (
        <div className="vb-rule">
          <Input
            label={cap(b) ? '密钥额度门槛' : '账户余额门槛'}
            inputMode="decimal"
            v={amount}
            change={set}
            placeholder="如 10.00"
            disabled={busy}
          />
          {entries.length > 1 ? (
            <Select
              value={currency}
              onChange={choose}
              label="提醒币种"
              options={Object.fromEntries(entries.map((e) => [e.currency, e.currency]))}
            />
          ) : (
            <span>{currency}</span>
          )}
          <B
            variant="border"
            disabled={busy || !valid || same}
            onClick={() => save({ currency, amount, scope: b.last!.scope })}
          >
            保存
          </B>
        </div>
      )}
      <div>
        <small>
          {amount && !valid
            ? '金额范围 0 至 100 万，最多 9 位小数。'
            : '每次检查后在渠道列表提示，不自动停用。'}
        </small>
        {b.threshold && (
          <B variant="ghost" size="sm" disabled={busy} onClick={() => save(null)}>
            关闭提醒
          </B>
        )}
      </div>
    </section>
  )
}

function Schedule({
  b,
  enabled,
  busy,
  save,
}: {
  b: Balance
  enabled: boolean
  busy: boolean
  save: (minutes: number | null) => void
}) {
  const schedule = b.schedule
  const [period, set] = useState(String(schedule?.minutes || 360))
  const options: Record<string, string> = {
    30: '每 30 分钟',
    60: '每小时',
    180: '每 3 小时',
    360: '每 6 小时',
    720: '每 12 小时',
    1440: '每天',
  }
  options[period] ??= '每 ' + period + ' 分钟'
  const info = !enabled
    ? '渠道已停用。启用后请手动检查一次。'
    : b.paused === 'failed'
      ? '授权异常或连续失败，定时检查已停止。请手动检查成功后重新开启。'
      : b.paused === 'changed'
        ? '渠道配置已变更，请手动检查成功后重新开启。'
        : schedule
          ? (b.issue ? '已延长重试间隔，预计 ' : '下次检查约在 ') + stamp(schedule.nextAt) + '。'
          : b.canSchedule
            ? '默认关闭。开启后网关会按间隔查询官方余额接口。'
            : '请手动检查成功后再开启。'
  return (
    <section className="vb-schedule">
      <div>
        <b>定时检查</b>
        {schedule && (
          <B variant="ghost" size="sm" disabled={busy} onClick={() => save(null)}>
            关闭定时
          </B>
        )}
      </div>
      <small>{info}</small>
      {b.canSchedule && (
        <div className="vb-schedule-actions">
          <Select label="定时检查间隔" value={period} options={options} onChange={set} />
          <B
            variant="border"
            disabled={busy || schedule?.minutes === Number(period)}
            onClick={() => save(Number(period))}
          >
            {schedule ? '更新间隔' : '开启定时'}
          </B>
        </div>
      )}
    </section>
  )
}

const siliconLinks: Record<string, string> = {
  'https://api.siliconflow.cn/v1': 'https://cloud.siliconflow.cn/',
  'https://api.siliconflow.com/v1': 'https://cloud.siliconflow.com/',
}
function Notice({ rows }: { rows: Channel[] }) {
  const sites = [...new Set(rows.map((c) => siliconLinks[c.url]).filter(Boolean))]
  if (!sites.length) return null
  return (
    <aside className="vb-manual">
      <span>硅基流动已停用原余额接口，请前往官方控制台查询。</span>
      {sites.map((link) => (
        <a key={link} href={link} rel="noreferrer" target="_blank">
          {link.endsWith('.cn/') ? '中国站' : '国际站'}
          <ArrowUpRight size={14} />
        </a>
      ))}
    </aside>
  )
}

export default function BalancePanel({ rows, values, initial, picked, close, refresh, templates }: Props) {
  const { run, busy, error } = useAction()
  const [q, search] = useState('')
  const [filter, narrow] = useState<Filter>('all')
  const [focus, select] = useState(initial)
  const [message, report] = useState('')
  const [overrides, patch] = useState<Record<string, Balance>>({})
  const [time, clock] = useState(Date.now)
  const supported = rows.flatMap((c) => {
    const v = values[c.id]
    const updated = overrides[c.id]
    const b = updated?.version === c.version && (!v || updated.revision >= v.revision) ? updated : v
    return b && b.version === c.version ? [{ c, b }] : []
  })
  const [checks, mark] = useState(() =>
    supported
      .filter(({ c }) => picked.includes(c.id))
      .map(({ c }) => c.id)
      .slice(0, 12),
  )
  const match = q.trim().toLowerCase()
  const groups = (Object.keys(filters) as Filter[]).map((id) => ({
    id,
    count: supported.filter(({ b }) => matches(b, id)).length,
  }))
  const show = supported.filter(
    ({ c, b }) => matches(b, filter) && [c.name, b.vendor].some((s) => s.toLowerCase().includes(match)),
  )
  const row = show.find(({ c }) => c.id === focus) || show[0]
  const active = show.filter(({ c }) => checks.includes(c.id))
  const ready = ({ b }: Row) => !b.retryAt || b.retryAt <= time
  const pending = supported.map(({ b }) => b.retryAt || 0).filter((t) => t > time)
  const next = Math.min(...pending)
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(() => clock(Date.now()), Math.max(50, next - Date.now() + 50))
    return () => window.clearTimeout(timer)
  }, [next])
  const check = (items: Row[]) =>
    run(
      async () => {
        report('')
        const res = await api<{ rows: Report[] }>('extensions/balances/check', {
          items: items.map(({ c }) => ({ id: c.id, version: c.version })),
        })
        const changes: Record<string, Balance> = {}
        let errors = 0,
          missing = 0
        for (const r of res.rows) {
          if (r.balance) {
            changes[r.id] = r.balance
            if (r.balance.issue) errors++
          } else missing++
        }
        patch((old) => ({ ...old, ...changes }))
        report(
          '检查成功 ' +
            (items.length - errors - missing) +
            ' 条' +
            (errors ? ' · 失败 ' + errors + ' 条' : '') +
            (missing ? ' · ' + missing + ' 条状态已变，请刷新渠道' : ''),
        )
        clock(Date.now())
        refresh()
      },
      '',
      false,
    )
  const save = (change: { threshold: Rule | null } | { minutes: number | null }) =>
    run(
      async () => {
        const { c, b } = row
        report('')
        const result = await api<Balance>('extensions/balances/configure', {
          id: c.id,
          version: c.version,
          revision: b.revision,
          ...change,
        })
        patch((old) => ({ ...old, [c.id]: result }))
        refresh()
      },
      'minutes' in change
        ? change.minutes
          ? '定时检查已开启'
          : '定时检查已关闭'
        : change.threshold
          ? '余额提醒已更新'
          : '已关闭余额提醒',
      false,
    )
  const eligible = show.filter(ready)
  const unready = active.length - active.filter(ready).length
  return (
    <Overlay
      title="上游余额"
      subtitle="默认手动检查，可为单条渠道开启定时。金额保留原币种，与项目钱包分开。"
      width={supported.length ? 960 : 610}
      close={close}
      className="vb-dialog"
      foot={
        <>
          {supported.length > 0 && (
            <span className="vb-caption" role="status">
              {message ||
                (unready ? '所选包含刚检查的渠道，请稍后重试' : '已选 ' + active.length + ' / 12 条')}
            </span>
          )}
          <B variant="ghost" onClick={close}>
            关闭
          </B>
          {supported.length > 0 ? (
            <B
              icon={RefreshCw}
              busy={busy}
              disabled={!active.length || !!unready}
              onClick={() => void check(active)}
            >
              检查所选{active.length ? ' · ' + active.length : ''}
            </B>
          ) : (
            <B onClick={templates}>查看接入模板</B>
          )}
        </>
      }
    >
      <div className="vb-layout">
        {error && <Hint tone="orange">{error}</Hint>}
        {!supported.length ? (
          <div className="vb-none">
            <Wallet size={27} />
            <b>暂无可自动识别的余额接口</b>
            <p>
              支持已配置凭据的 DeepSeek、Kimi、OpenRouter 和 Novita AI
              官方渠道。自定义代理地址请在上游后台核对余额。
            </p>
          </div>
        ) : (
          <div className="vb-split">
            <div className="vb-list">
              <div className="vb-filters" role="group" aria-label="全站余额概况">
                {groups.map(({ id, count }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={filter === id}
                    data-alert={count > 0 && (id === 'risk' || id === 'failed')}
                    onClick={() => {
                      narrow(id)
                      search('')
                      mark([])
                      report('')
                    }}
                  >
                    <span>{filters[id]}</span>
                    <strong>{count}</strong>
                  </button>
                ))}
              </div>
              <SearchBox
                value={q}
                onChange={(v) => {
                  search(v)
                  mark([])
                  report('')
                }}
                placeholder="搜索渠道或厂商"
              />
              <div className="vb-pick">
                <span>
                  {match || filter !== 'all'
                    ? '匹配 · ' + show.length
                    : '支持查询 · ' + supported.length + ' / ' + rows.length}
                </span>
                <button
                  type="button"
                  disabled={busy || (!checks.length && !eligible.length)}
                  onClick={() => mark(checks.length ? [] : eligible.slice(0, 12).map(({ c }) => c.id))}
                >
                  {checks.length ? '清空选择' : eligible.length > 12 ? '选择前 12 条' : '选择可查项'}
                </button>
              </div>
              <div className="vb-options">
                {show.map(({ c, b }) => {
                  const selected = checks.includes(c.id),
                    info = state(b),
                    e = initialEntry(b)
                  return (
                    <div className="vb-option" key={c.id} data-current={row?.c.id === c.id}>
                      <input
                        type="checkbox"
                        checked={selected}
                        aria-label={'选择余额检查 ' + c.name}
                        disabled={busy || (!selected && (checks.length >= 12 || !ready({ c, b })))}
                        onChange={() => mark(selected ? checks.filter((k) => k !== c.id) : [...checks, c.id])}
                      />
                      <button type="button" aria-pressed={row?.c.id === c.id} onClick={() => select(c.id)}>
                        <span>
                          <b title={c.name}>{c.name}</b>
                          <small>
                            {b.vendor}
                            {!c.enabled ? ' · 暂停中' : b.schedule ? ' · 定时' : ''}
                          </small>
                        </span>
                        <span data-warn={!!info && !!b.checked}>
                          {info ||
                            (e?.remaining != null ? display(e.remaining) + ' ' + e.currency : '未设限额')}
                          <small>{b.checked ? stamp(b.checked) : '—'}</small>
                        </span>
                      </button>
                    </div>
                  )
                })}
                {!show.length && <p>暂无匹配渠道</p>}
              </div>
            </div>
            {!row ? (
              <div className="vb-none">
                <Wallet size={24} />
                <b>
                  {match
                    ? '未找到匹配的渠道'
                    : filter === 'scheduled'
                      ? '尚未开启定时检查'
                      : '当前没有需要处理的渠道'}
                </b>
                <B
                  variant="border"
                  onClick={() => {
                    search('')
                    narrow('all')
                  }}
                >
                  查看全部
                </B>
              </div>
            ) : (
              <div className="vb-detail" key={row.c.id}>
                <div className="vb-heading">
                  <div>
                    <strong>{row.c.name}</strong>
                    <small>{row.b.vendor}</small>
                  </div>
                  <B
                    size="sm"
                    variant="border"
                    icon={RefreshCw}
                    disabled={busy || !ready(row)}
                    onClick={() => void check([row])}
                  >
                    {ready(row) ? '检查此渠道' : '稍后可刷新'}
                  </B>
                </div>
                {row.b.issue && (
                  <div className="vb-warning" role="alert">
                    <CircleAlert size={16} />
                    <span>
                      {row.b.automatic && '定时检查失败。'}
                      {issueText[row.b.issue] || '暂时无法查询余额。'}
                      {row.b.last ? ' 已保留上一次成功记录。' : ''}
                    </span>
                  </div>
                )}
                {row.b.last ? (
                  <>
                    {!row.b.issue && (
                      <div className="row">
                        {row.b.last.usable !== undefined && (
                          <Label tone={row.b.last.usable ? 'green' : 'orange'} dot>
                            {row.b.last.usable ? '厂商报告可用' : '厂商报告不可用'}
                          </Label>
                        )}
                        {row.b.low && <Label tone="orange">已达到提醒门槛</Label>}
                      </div>
                    )}
                    <Summary b={row.b} />
                    <Threshold
                      key={
                        'alert-' +
                        row.c.id +
                        '-' +
                        row.b.checked +
                        '-' +
                        row.b.threshold?.amount +
                        '-' +
                        row.b.threshold?.currency
                      }
                      b={row.b}
                      busy={busy}
                      save={(threshold) => save({ threshold })}
                    />
                    <Schedule
                      key={'schedule-' + row.c.id + '-' + row.b.schedule?.minutes}
                      enabled={row.c.enabled}
                      b={row.b}
                      busy={busy}
                      save={(minutes) => save({ minutes })}
                    />
                  </>
                ) : (
                  <div className="vb-none">
                    <Wallet size={26} />
                    <b>尚无余额记录</b>
                    <p>手动检查成功后，可查看余额明细、设置提醒或开启定时检查。检查不会发起模型调用。</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        <Notice rows={rows} />
      </div>
    </Overlay>
  )
}
