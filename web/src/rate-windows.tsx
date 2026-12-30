import { useState } from 'react'
import { ConditionSummary } from './condition-summary'
import { Clock3, Sunrise, Moon } from 'lucide-react'
import { batchLabel, extras, fees, tiers, tierText, type Extra, type Fee } from './rate-options'
import { fmt, type Rate, type Schedule, type PriceWindow } from './data'

export const days = ['一', '二', '三', '四', '五', '六', '日']
export function scheduleLabel(s?: Schedule) {
  if (!s) return '全天统一价'
  const selected = [...s.days].sort().join('')
  const label =
    selected === '12345'
      ? '周一至周五'
      : selected === '1234567'
        ? '每天'
        : '周' + [...selected].map((c) => days[+c - 1]).join('、')
  return label + ' ' + s.periods.join('、') + ' · ' + s.zone
}
const pct = (time: string) => {
  const [h, m] = time.split(':').map(Number)
  return 100 * Math.max(0, Math.min(1, (h * 60 + m) / 1440)) || 0
}
export function Timeline({ rule }: { rule: Schedule }) {
  return (
    <div className="time-visual" role="img" aria-label={scheduleLabel(rule) + ' 为高峰时段'}>
      <div className="time-line">
        {rule.periods.map((p, i) => {
          const [a, b = ''] = p.split('-')
          return <i key={i} style={{ left: pct(a) + '%', width: Math.max(0, pct(b) - pct(a)) + '%' }} />
        })}
      </div>
      <div className="time-scale">
        {['00:00', '06:00', '12:00', '18:00', '24:00'].map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>
    </div>
  )
}
export function RateDetails({ rate, band }: { rate: Rate; band?: PriceWindow }) {
  const rule = rate.schedule!
  const [show, toggle] = useState(false)
  const pair = (base: Rate, peak: Rate) => {
    const token = base.mode === 'tokens'
    const rows = token
      ? [
          ['输入 · 未命中', base.input, peak.input],
          ['缓存命中', base.read, peak.read],
          ...(base.write !== base.input || peak.write !== peak.input
            ? [['写入 · 短时', base.write, peak.write]]
            : []),
          ...(base.write1h !== base.write || peak.write1h !== peak.write
            ? [['写入 · 1 小时', base.write1h, peak.write1h]]
            : []),
          ['输出', base.output, peak.output],
        ]
      : [['单次请求', base.each, peak.each]]
    for (const k of Object.keys(extras) as Extra[]) {
      const a = base.extra?.[k] ?? rate.extra?.[k],
        b = peak.extra?.[k] ?? rule.peak.extra?.[k]
      if (a || b) rows.push([extras[k], a, b])
    }
    return (
      <div className="time-compare">
        <div>
          <strong>{token ? 'USD / 百万 tokens' : 'USD / 次'}</strong>
          <b>
            <Moon size={13} />
            低峰
          </b>
          <b>
            <Sunrise size={14} />
            高峰
          </b>
        </div>
        {rows.map(([label, a, b]) => (
          <div key={label}>
            <span>{label}</span>
            <span>{a == null ? '随基础价' : fmt(a)}</span>
            <span>{b == null ? '随基础价' : fmt(b)}</span>
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="time-summary">
      <div className="time-title">
        <Clock3 size={16} />
        <strong>{band === 'peak' ? '当前高峰价' : band === 'off_peak' ? '当前低峰价' : '按时段计价'}</strong>
        <small>按请求开始时刻锁价</small>
      </div>
      <Timeline rule={rule} />
      <p>高峰为{scheduleLabel(rule)}。其余时间按低峰价结算。</p>
      {rule.offDates.length > 0 && (
        <>
          <button type="button" className="route-link" aria-expanded={show} onClick={() => toggle(!show)}>
            {show ? '收起' : '查看'} {rule.offDates.length} 个全天低峰日
          </button>
          {show && <p className="time-exceptions">{rule.offDates.join(' · ')}</p>}
        </>
      )}
      {pair(rate, rule.peak)}
      {tiers(rate).map((tier, i) => (
        <section key={tier.above}>
          <b>输入超过 {tier.above.toLocaleString()} tokens 后整笔适用</b>
          {pair(tier, tiers(rule.peak)[i])}
        </section>
      ))}
    </div>
  )
}

export function OtherRates({ rate: r }: { rate: Rate }) {
  const details = (v: Rate) =>
    (Object.keys(extras) as Extra[])
      .filter((k) => v.extra?.[k] != null)
      .map((k) => (
        <p key={k}>
          <span>{extras[k]}</span>
          <b>{fmt(v.extra![k] || 0)}</b>
        </p>
      ))
  if (
    !r.conditions &&
    !r.fees &&
    !r.batch &&
    !r.serviceBps &&
    (!r.extra || r.schedule) &&
    (!r.tier || r.schedule)
  )
    return null
  return (
    <div className="rate-details">
      {r.conditions && <ConditionSummary rules={r.conditions} />}
      {!r.schedule && details(r)}
      {!r.schedule &&
        tiers(r).map((t) => (
          <details key={t.above}>
            <summary>输入超过 {t.above.toLocaleString()} tokens 后整笔适用</summary>
            <p>
              <span>输入 / 命中 / 输出</span>
              <b>
                {fmt(t.input || 0)} / {fmt(t.read || 0)} / {fmt(t.output || 0)}
              </b>
            </p>
            <p>
              <span>短时 / 1 小时写入</span>
              <b>
                {fmt(t.write || 0)} / {fmt(t.write1h || 0)}
              </b>
            </p>
            {details(t)}
          </details>
        ))}
      {(Object.keys(fees) as Fee[])
        .filter((k) => r.fees?.[k] != null)
        .map((k) => (
          <p key={k}>
            <span>{fees[k]}</span>
            <b>{fmt(r.fees![k] || 0)} / 次</b>
          </p>
        ))}
      {r.serviceBps && (
        <>
          {Object.entries(r.serviceBps).map(([tier, value]) => (
            <p key={tier}>
              <span>{tierText(tier)}</span>
              <b>标准 Token 价格的 {value / 100}%</b>
            </p>
          ))}
          <small>按上游实际服务档位结算，未回报时使用标准价。预留按最高倍率计算，结算后释放差额。</small>
        </>
      )}
      {r.batch && (
        <p>
          <span>批处理</span>
          <b>{batchLabel(r)}</b>
        </p>
      )}
      {r.batch && r.fees && <small>按次附加费和最低消费不参与批处理折扣。</small>}
    </div>
  )
}
