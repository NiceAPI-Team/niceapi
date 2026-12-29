import { useId, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  TriangleAlert,
} from 'lucide-react'
import { useLoad, useSite } from './brain'
import { LoadState } from './common'
import { stamp } from './data'
import { B, Box, Empty, Hint, Label, LinkBtn, Overlay, Pair, Select } from './ui'
import { movementNames, precise } from './finance-tools'

type Point = { date: string; totalNano: string; walletNano: string; today: boolean }
type Forecast = {
  points: Point[]
  observed: number
  activeDays: number
  daysLeft: number
  spentNano: string
  projectionNano?: string
  projectedOver: boolean
  meanNano?: string
  walletDays?: number
  budget?: number
  held: number
}
type Statement = {
  opening: number
  closing: number
  count: number
  incomingNano: string
  outgoingNano: string
  netNano: string
  differenceNano: string
  groups: { kind: string; amountNano: string; n: number }[]
}
type Check = {
  kind: string
  ok: boolean
  expectedNano?: string
  actualNano?: string
  examples?: { ref: string | number }[]
}
type Summary = {
  at: number
  zone: string
  statement: Statement
  forecast: Forecast
  review?: number
  wallet?: { available: number; balance: number; held: number }
  checks?: Check[]
}
const checks: Record<string, string> = {
  sequence: '逐笔结余连续性',
  balance: '余额与流水净额',
  reserved: '预留与在途请求',
  deposits: '充值订单入账',
  purchases: '套餐扣款',
  returns: '未生效套餐退回',
  vouchers: '兑换码入账',
  adjustments: '人工调整',
  unlinked: '流水来源关联',
}
const periods = { today: '今天', '7d': '近 7 天', '30d': '近 30 天', month: '本月', previous: '上月' }

function LedgerCheck({ project, close }: { project: string; close: () => void }) {
  const { data, error, reload } = useLoad<Summary>(
    'finance/summary?audit=1&project=' + encodeURIComponent(project),
  )
  const failed = data?.checks?.filter((c) => !c.ok)
  return (
    <Overlay title="核对项目账目" subtitle="全量历史 · 只读检查" width={570} close={close}>
      {data ? (
        <div className="stack">
          <div className="fin-recon">
            {failed?.length ? <TriangleAlert size={23} /> : <CheckCircle2 size={23} />}
            <div>
              <b>{failed?.length ? failed.length + ' 项需要核对' : data.checks?.length + ' 项检查通过'}</b>
              <small>检查时间 {stamp(data.at, true)}</small>
            </div>
          </div>
          <div className="fin-audit">
            {data.checks?.map((c) => (
              <div key={c.kind}>
                <Pair
                  k={checks[c.kind] || c.kind}
                  v={<Label tone={c.ok ? 'green' : 'orange'}>{c.ok ? '一致' : '有差异'}</Label>}
                />
                {!c.ok && (
                  <p>
                    {c.examples?.length
                      ? '涉及记录（最多 8 条） ' + c.examples.map((x) => x.ref).join('、')
                      : '应为 ' + precise(c.expectedNano) + '，实际 ' + precise(c.actualNano)}
                  </p>
                )}
              </div>
            ))}
          </div>
          <Hint>核对平台内的订单、流水和余额。线上付款仍需与支付服务商的结算单核对。</Hint>
          <B variant="border" onClick={close}>
            完成
          </B>
        </div>
      ) : (
        <LoadState error={error} retry={reload} />
      )}
    </Overlay>
  )
}

function Trend({ points }: { points: Point[] }) {
  const [active, focus] = useState(points.length - 1)
  const selected = points[active]
  const id = useId()
  const ceiling = Math.max(...points.map((p) => Number(p.totalNano)), 1)
  const dx = 600 / points.length
  const x = (i: number) => Number((dx * (i + 0.5)).toFixed(1))
  const y = (n: string) => Number((124 - (108 * Number(n)) / ceiling).toFixed(1))
  const line = (key: 'totalNano' | 'walletNano') =>
    points
      .map((p, i) => {
        if (!i) return 'M' + x(i) + ' ' + y(p[key])
        const middle = (x(i - 1) + x(i)) / 2
        return (
          'C' +
          middle +
          ' ' +
          y(points[i - 1][key]) +
          ' ' +
          middle +
          ' ' +
          y(p[key]) +
          ' ' +
          x(i) +
          ' ' +
          y(p[key])
        )
      })
      .join(' ')
  const separate = points.some((p) => p.totalNano !== p.walletNano)
  const show = points.some((p) => p.totalNano !== '0')
  const total = line('totalNano')
  return (
    <div className="fin-trend">
      <div className="fin-legend" aria-live="polite">
        <b>{selected.today ? '今天' : selected.date.slice(5)}</b>
        <span>
          调用费用 <strong>{precise(selected.totalNano)}</strong>
        </span>
        {separate ? (
          <span>
            余额实付 <strong>{precise(selected.walletNano)}</strong>
          </span>
        ) : (
          <span className="fin-match">与余额实付一致</span>
        )}
      </div>
      <div className="fin-chart" onPointerLeave={() => focus(points.length - 1)}>
        <svg viewBox="0 0 600 145" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={id} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="var(--blue)" stopOpacity=".21" />
              <stop offset="100%" stopColor="var(--blue)" stopOpacity=".01" />
            </linearGradient>
          </defs>
          {[16, 52, 88, 124].map((v) => (
            <path key={v} d={'M0 ' + v + ' H600'} stroke="var(--line)" strokeDasharray="4 5" />
          ))}
          {show && (
            <>
              <path
                d={total + ' L' + x(points.length - 1) + ' 124 L' + x(0) + ' 124 Z'}
                fill={'url(#' + id + ')'}
              />
              <path d={total} className="fin-line" stroke="var(--blue)" />
              {separate && (
                <path d={line('walletNano')} className="fin-line fin-line-paid" stroke="#f38743" />
              )}
              <path
                d={'M' + x(active) + ' 10 V128'}
                stroke="var(--blue)"
                opacity=".38"
                strokeDasharray="3 4"
              />
              <circle
                cx={x(active)}
                cy={y(selected.totalNano)}
                r="5.8"
                stroke="var(--paper)"
                fill="var(--blue)"
                strokeWidth={2}
              />
              {separate && (
                <circle
                  cx={x(active)}
                  cy={y(selected.walletNano)}
                  r="4"
                  stroke="var(--paper)"
                  fill="#f38743"
                  strokeWidth={1.5}
                />
              )}
            </>
          )}
        </svg>
        {!show && <span className="fin-no-spend">近 15 天没有产生调用费用</span>}
        <div className="fin-days" role="group" aria-label="查看每日调用费用和余额实付">
          {points.map((p, i) => (
            <button
              key={p.date}
              type="button"
              aria-label={p.date + ' 调用 ' + precise(p.totalNano) + ' 余额实付 ' + precise(p.walletNano)}
              onPointerEnter={() => focus(i)}
              onFocus={() => focus(i)}
              onClick={() => focus(i)}
              aria-pressed={active === i}
            >
              <span>{p.today ? '今天' : p.date.slice(5).replace('-', '/')}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

function ForecastCard({ data, wallet }: { data: Forecast; wallet: boolean }) {
  const projected = data.projectionNano != null
  const days = data.walletDays
  return (
    <Box
      title="调用趋势"
      sub="近 14 个完整计费日和今天"
      extra="fin-forecast"
      action={
        data.projectedOver ? (
          <Label tone="orange">预计超出月预算</Label>
        ) : (
          <Label>{projected ? '按 ' + data.observed + ' 天估算' : '积累用量中'}</Label>
        )
      }
    >
      <div className="fin-panel">
        <div className="fin-kpis">
          <div>
            <small>本月调用</small>
            <b>{precise(data.spentNano)}</b>
          </div>
          <div>
            <small>预计全月</small>
            <b className={data.projectedOver ? 'fin-out' : ''}>{precise(data.projectionNano)}</b>
          </div>
          <div>
            <small>{wallet ? '余额预计可用' : '每日均值'}</small>
            <b>
              {!wallet
                ? precise(data.meanNano)
                : days == null
                  ? '—'
                  : days === 0
                    ? '不足 1 天'
                    : days >= 10000
                      ? '超过 1 万天'
                      : days + ' 天'}
            </b>
          </div>
        </div>
        <Trend points={data.points} />
        <details className="fin-explain">
          <summary>
            {projected
              ? '预测依据与计费口径'
              : '有 3 个完整付费日后显示预测 · 已有 ' + data.activeDays + ' 天'}
          </summary>
          <p>调用费用包含套餐抵扣。余额实付只统计钱包承担的调用费，不含套餐购买、兑换和充值。</p>
          <p>
            从近 14
            天首次产生费用的日期开始，按完整计费日求平均，空闲日也计入。预计全月等于当月已发生费用加日均费用乘剩余整天数，不含未结算的预留。
          </p>
          {wallet && (
            <p>余额预计可用天数按当前可用余额和日均实付估计，未计入未来套餐变化。没有实付时不估算。</p>
          )}
          <Pair k="本月预算" v={data.budget == null ? '不限' : precise(data.budget)} />
          <Pair k="在途预留" v={precise(data.held)} />
          <Pair k="日均调用" v={precise(data.meanNano)} />
        </details>
      </div>
    </Box>
  )
}
function Amount({ positive, total }: { positive: boolean; total: string }) {
  const Icon = positive ? ArrowDownLeft : ArrowUpRight
  return (
    <div className={positive ? 'fin-deposit' : 'fin-withdraw'}>
      <span>
        <Icon size={15} />
        {positive ? '收入' : '支出'}
      </span>
      <b>{precise(total)}</b>
    </div>
  )
}

export function FinanceOverview({
  history,
  review,
}: {
  history: (range: string, kind: string) => void
  review: () => void
}) {
  const { s, epoch, inAdmin } = useSite()
  const [range, select] = useState('month')
  const [audit, check] = useState(false)
  const { data, error, reload } = useLoad<Summary>(
    'finance/summary?' + new URLSearchParams({ project: s.project, range }),
    epoch,
  )
  if (!data) return <LoadState error={error} retry={reload} />
  const st = data.statement
  const wallet = !!data.wallet
  const noWallet = !wallet && !st.count
  return (
    <>
      {inAdmin && !!data.review && (
        <button className="fin-pending" type="button" onClick={review}>
          <ClipboardCheck size={18} />
          <b>全站有 {data.review} 笔余额调整待复核</b>
          <span>
            查看队列 <ChevronRight size={15} />
          </span>
        </button>
      )}
      <div className="fin-overview">
        <ForecastCard data={data.forecast} wallet={wallet} />
        <Box
          title={noWallet ? '项目预算' : '余额账单'}
          sub={noWallet ? data.zone : st.count + ' 笔 · ' + data.zone}
          action={!noWallet && <Select label="账单周期" value={range} onChange={select} options={periods} />}
        >
          <div className="fin-panel">
            {noWallet ? (
              <div className="stack">
                <Pair k="本月已用" v={precise(data.forecast.spentNano)} />
                <Pair k="请求预留" v={precise(data.forecast.held)} />
                <Pair k="月预算" v={data.forecast.budget == null ? '不限' : precise(data.forecast.budget)} />
                <Hint>当前项目通过预算控制调用，未启用预付费钱包。</Hint>
              </div>
            ) : (
              <>
                <div className="fin-totals">
                  <Amount positive total={st.incomingNano} />
                  <Amount positive={false} total={st.outgoingNano} />
                </div>
                <div className="fin-recap">
                  <span>
                    期初 <b>{precise(st.opening)}</b>
                  </span>
                  <span>
                    期末 <b>{precise(st.closing)}</b>
                  </span>
                </div>
                {st.differenceNano !== '0' && (
                  <Hint tone="orange">
                    期末结余与流水相差 {precise(st.differenceNano)}，请联系管理员核对。
                  </Hint>
                )}
                {st.groups.length ? (
                  <div className="fin-breakdown">
                    {st.groups.map((g) => (
                      <button
                        type="button"
                        key={g.kind + String(g.amountNano.startsWith('-'))}
                        onClick={() => history(range, g.kind)}
                      >
                        <span>
                          {movementNames[g.kind] || g.kind} <small>{g.n} 笔</small>
                        </span>
                        <b className={g.amountNano.startsWith('-') ? '' : 'fin-in'}>
                          {g.amountNano.startsWith('-') ? '' : '+'}
                          {precise(g.amountNano)}
                        </b>
                        <ChevronRight size={15} />
                      </button>
                    ))}
                  </div>
                ) : (
                  <Empty title="此期间没有余额变动" />
                )}
              </>
            )}
            <div className="fin-panel-foot">
              <LinkBtn onClick={() => history(range, '')}>{noWallet ? '预算明细' : '查看流水'}</LinkBtn>
              {inAdmin && (
                <B icon={ClipboardCheck} size="sm" variant="border" onClick={() => check(true)}>
                  核对账目
                </B>
              )}
            </div>
          </div>
        </Box>
      </div>
      {audit && <LedgerCheck project={s.project} close={() => check(false)} />}
    </>
  )
}
