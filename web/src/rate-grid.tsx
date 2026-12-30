import { lazy, Suspense, useState } from 'react'
import { Clock3, Plus, Sunrise, Moon, X, ExternalLink } from 'lucide-react'
import {
  serviceTiers,
  examples,
  extras,
  fees,
  tiers,
  templateNames,
  sources,
  type Fee,
  type Extra,
} from './rate-options'
import { Toggle, B, Field, IconBtn, Select } from './ui'
import { ConvertTrigger } from './price-convert-trigger'
import { Timeline, days } from './rate-windows'
import type { Schedule, Rate } from './data'

const ConditionEditor = lazy(() => import('./condition-editor'))

// Public-holiday breaks are explicit dates so future calendar changes cannot
// silently alter a published rate. Weekends remain off even on make-up days.
const holidays = [
  ['2026-01-01', 3],
  ['2026-02-15', 9],
  ['2026-04-04', 3],
  ['2026-05-01', 5],
  ['2026-06-19', 3],
  ['2026-09-25', 3],
  ['2026-10-01', 7],
  ['2027-01-01', 3],
  ['2027-02-05', 9],
  ['2027-04-03', 3],
  ['2027-05-01', 5],
  ['2027-06-09', 1],
  ['2027-09-15', 1],
  ['2027-10-01', 7],
] as const
const offDates = holidays.flatMap(([day, count]) =>
  Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(day + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10),
  ),
)
const schedule = (peak: Rate, dates: string[] = []): Schedule => ({
  zone: 'Asia/Shanghai',
  days: [1, 2, 3, 4, 5],
  periods: ['09:00-12:00', '14:00-18:00'],
  offDates: dates,
  peak,
})
function template(pro: boolean): Rate {
  const card = (input: string, read: string, output: string): Rate => ({
    mode: 'tokens',
    input,
    read,
    output,
  })
  const [base, peak] = pro
    ? [card('0.66', '0.022', '1.98'), card('1.32', '0.044', '3.96')]
    : [card('0.15', '0.003', '0.60'), card('0.30', '0.006', '1.20')]
  return { ...base, schedule: schedule(peak, offDates) }
}

export function rateTemplate(id: string) {
  return examples[id]?.rate || template(id === 'pro')
}
type Props = { rate: Rate; set: (v: Rate) => void; label: string; priceOnly: boolean }
type PriceKey = 'input' | 'read' | 'write' | 'write1h' | 'output' | 'each'
const names: Record<PriceKey, string> = {
  input: '输入',
  read: '缓存命中',
  write: '短时写入 · 5m',
  write1h: '1 小时写入',
  output: '输出',
  each: '每次请求',
}
function PriceGrid({
  base,
  peak,
  change,
  label,
  session = false,
}: {
  session?: boolean
  base: Rate
  peak?: Rate
  label: string
  change: (base: Rate, peak?: Rate) => void
}) {
  const itemName = (k: PriceKey) => (session && k === 'each' ? '每个会话' : names[k])
  const cell = (card: Rate, k: PriceKey, high: boolean) => {
    const optional = ['read', 'write', 'write1h'].includes(k)
    const title = (peak ? (high ? '高峰' : '低峰') : '') + label + itemName(k)
    const fallback = (k === 'write1h' && card.write) || card.input || '沿用输入'
    return (
      <input
        className="entry"
        aria-label={title}
        title={title}
        required={!optional}
        inputMode="decimal"
        maxLength={14}
        autoComplete="off"
        placeholder={optional ? fallback : '0.00'}
        value={card[k] ?? ''}
        onChange={(e) => {
          const next = { ...card, [k]: e.currentTarget.value || undefined }
          if (k === 'input') {
            for (const f of ['read', 'write', 'write1h'] as const)
              if (card[f] === card.input && (f !== 'write1h' || card.write === card.input))
                next[f] = undefined
          }
          if (k === 'write' && card.write1h === card.write) next.write1h = undefined
          if (high) change(base, next)
          else change(next, peak)
        }}
      />
    )
  }
  const row = (k: PriceKey) => (
    <div key={k}>
      <span>
        {itemName(k)}
        {k === 'input' && <small>缓存未命中</small>}
      </span>
      {cell(base, k, false)}
      {peak && cell(peak, k, true)}
    </div>
  )
  const token = base.mode === 'tokens' || 'above' in base
  return (
    <section className={'rate-grid' + (peak ? ' timed' : '')} aria-label={label + '价格'}>
      <div className="rate-head">
        <span>{token ? 'USD / 百万 tokens' : session ? 'USD / 会话' : 'USD / 次'}</span>
        {peak ? (
          <>
            <b>
              <Moon size={14} />
              低峰
            </b>
            <b>
              <Sunrise size={15} />
              高峰
            </b>
          </>
        ) : (
          <b>统一单价</b>
        )}
      </div>
      {token ? (
        <>
          {row('input')}
          {row('read')}
          {row('output')}
          <details className="extra-prices">
            <summary>缓存写入价格</summary>
            {row('write')}
            {row('write1h')}
          </details>
          <DetailPrices base={base} peak={peak} change={change} label={label} />
        </>
      ) : (
        row('each')
      )}
    </section>
  )
}

function Exceptions({ rule, edit }: { rule: Schedule; edit: (s: Schedule) => void }) {
  const [dates, update] = useState(rule.offDates.join(', '))
  return (
    <details className="extra-prices">
      <summary>全天低峰日 · {rule.offDates.length} 天</summary>
      <Field
        label="节假日与例外日期"
        hint="按计价时区，输入 YYYY-MM-DD，用空格、逗号或换行分隔。请在新日历公布后更新。"
      >
        <textarea
          aria-label="全天低峰日"
          className="entry"
          rows={4}
          maxLength={5200}
          value={dates}
          placeholder="2027-01-01, 2027-01-02"
          onChange={(e) => {
            const v = e.currentTarget.value
            update(v)
            edit({ ...rule, offDates: v.split(/[\s,，;；]+/).filter(Boolean) })
          }}
        />
      </Field>
    </details>
  )
}
function ScheduleEditor({ rule, edit }: { rule: Schedule; edit: (s: Schedule) => void }) {
  return (
    <div className="time-rule">
      <Timeline rule={rule} />
      <div className="time-option">
        <b>高峰日</b>
        <div className="time-days">
          {days.map((d, i) => {
            const on = rule.days.includes(i + 1)
            return (
              <button
                type="button"
                aria-label={'周' + d}
                key={d}
                aria-pressed={on}
                disabled={on && rule.days.length === 1}
                onClick={() =>
                  edit({
                    ...rule,
                    days: on ? rule.days.filter((n) => n !== i + 1) : [...rule.days, i + 1].sort(),
                  })
                }
              >
                {d}
              </button>
            )
          })}
        </div>
      </div>
      <div className="time-option">
        <b>高峰时段</b>
        <div className="time-periods">
          {rule.periods.map((p, i) => {
            const pair = p.split('-')
            const input = (j: number) => (
              <input
                aria-label={'第' + (i + 1) + '段' + (j ? '结束' : '开始')}
                className="entry"
                type="text"
                inputMode="text"
                pattern={j ? '([01][0-9]|2[0-3]):[0-5][0-9]|24:00' : '([01][0-9]|2[0-3]):[0-5][0-9]'}
                required
                title="请使用 24 小时制，如 09:00"
                placeholder="HH:mm"
                maxLength={5}
                value={pair[j] || ''}
                onChange={(e) => {
                  pair[j] = e.currentTarget.value.replace(/[^0-9:]/g, '')
                  edit({ ...rule, periods: rule.periods.map((v, k) => (i === k ? pair.join('-') : v)) })
                }}
              />
            )
            return (
              <div key={i}>
                {input(0)}
                <span>至</span>
                {input(1)}
                {rule.periods.length > 1 && (
                  <IconBtn
                    icon={X}
                    label={'移除第' + (i + 1) + '段'}
                    onClick={() => edit({ ...rule, periods: rule.periods.filter((_, k) => k !== i) })}
                  />
                )}
              </div>
            )
          })}
          {rule.periods.length < 12 && (
            <button
              type="button"
              className="route-link"
              onClick={() => edit({ ...rule, periods: [...rule.periods, '-'] })}
            >
              <Plus size={13} />
              增加时段
            </button>
          )}
        </div>
      </div>
      <label className="time-option">
        <b>计价时区</b>
        <input
          className="entry"
          aria-label="计价时区"
          placeholder="Asia/Shanghai"
          maxLength={80}
          required
          value={rule.zone}
          onChange={(e) => edit({ ...rule, zone: e.currentTarget.value })}
        />
      </label>
      <Exceptions rule={rule} edit={edit} />
    </div>
  )
}

function DetailPrices({
  base,
  peak,
  change,
  label,
}: {
  base: Rate
  peak?: Rate
  label: string
  change: (base: Rate, peak?: Rate) => void
}) {
  const custom = (r: Rate | undefined) =>
    Object.keys(r?.extra || {}).filter((k) => !!r?.extra?.[k as Extra]).length
  const count = custom(base) + custom(peak)
  const input = (v: Rate, k: Extra, high: boolean) => {
    const hint = k.includes('Read')
      ? '命中价'
      : k.startsWith('write')
        ? '写入价'
        : k.includes('Output') || k === 'reasoning'
          ? '输出价'
          : '输入价'
    return (
      <input
        className="entry"
        maxLength={14}
        autoComplete="off"
        inputMode="decimal"
        aria-label={(peak ? (high ? '高峰' : '低峰') : '') + label + extras[k]}
        value={v.extra?.[k] ?? ''}
        placeholder={'沿用' + hint}
        onChange={(e) => {
          const next = { ...v, extra: { ...v.extra, [k]: e.currentTarget.value || undefined } }
          if (high) change(base, next)
          else change(next, peak)
        }}
      />
    )
  }
  return (
    <details className="extra-prices">
      <summary>推理、音视频与图片单价{count ? ' · ' + count + ' 项' : ''}</summary>
      <small>细分用量从原输入或输出中扣除。留空继承同类价格，阶梯优先继承基础细分价。</small>
      {(Object.keys(extras) as Extra[]).map((k) => (
        <div key={k}>
          <span>{extras[k]}</span>
          {input(base, k, false)}
          {peak && input(peak, k, true)}
        </div>
      ))}
    </details>
  )
}
function ServiceRules({ rate, set }: { rate: Rate; set: (r: Rate) => void }) {
  const settings = rate.serviceBps || {}
  const changed = Object.values(settings).filter((n) => n !== 10000)
  return (
    <details className="extra-prices fee-rules service-rules">
      <summary>上游服务档位{changed.length ? ' · ' + changed.length + ' 项' : ''}</summary>
      <small>
        按上游最终回报的服务档位结算。标准单价为 100%，例如优先档填 150，弹性档填
        50。留空、未识别或未回报时按标准价。
      </small>
      <div className="live-fields">
        {Object.entries(serviceTiers).map(([k, label]) => (
          <Field key={k} label={label + ' · %'}>
            <input
              className="entry"
              type="number"
              min={0.01}
              max={10000}
              step="0.01"
              placeholder="100"
              aria-label={label + ' · %'}
              defaultValue={settings[k] === undefined ? '' : settings[k] / 100}
              onChange={(e) => {
                const next = { ...settings }
                if (e.currentTarget.value === '') delete next[k]
                else next[k] = Math.round(Number(e.currentTarget.value) * 100)
                set({ ...rate, serviceBps: Object.keys(next).length ? next : undefined })
              }}
            />
          </Field>
        ))}
      </div>
      <small>
        预留取最高档位（当前 {Math.max(10000, ...changed) / 100}%），完成后释放差额。档位调整仅用于 Token
        金额，与站内批处理折扣相乘。按次附加费、工具和最低消费保持原价。
      </small>
    </details>
  )
}
function Fees({ rate, set }: { rate: Rate; set: (r: Rate) => void }) {
  const options = rate.fees || {}
  const count = Object.values(options).filter(Boolean).length
  return (
    <details className="extra-prices fee-rules">
      <summary>按次附加费与最低消费{count ? ' · 已设置' : ''}</summary>
      <small>按实际回传的服务端工具次数计费。附加费用不参与批处理折扣，最低消费按整笔费用补差。</small>
      <div className="live-fields">
        {(Object.keys(fees) as Fee[]).map((k) => (
          <Field key={k} label={fees[k] + ' · USD / 次'}>
            <input
              className="entry"
              maxLength={14}
              aria-label={labelFee(k)}
              inputMode="decimal"
              placeholder="不收取"
              value={options[k] ?? ''}
              onChange={(e) =>
                set({ ...rate, fees: { ...options, [k]: e.currentTarget.value || undefined } })
              }
            />
          </Field>
        ))}
      </div>
      {!!(options.webSearch || options.webFetch) && (
        <Field label="每类工具的预留次数" hint="仅对请求中声明的对应工具预留。超出整笔预留的部分由平台承担。">
          <input
            className="entry"
            type="number"
            min={1}
            max={1000}
            required
            aria-label="工具预留次数"
            value={options.toolLimit ?? 1}
            onChange={(e) => set({ ...rate, fees: { ...options, toolLimit: Number(e.currentTarget.value) } })}
          />
        </Field>
      )}
    </details>
  )
}
const labelFee = (k: Fee) => fees[k] + ' · USD / 次'
function BatchRule({ rate, set }: { rate: Rate; set: (r: Rate) => void }) {
  const b = rate.batch
  const [value, update] = useState(String((b?.bps || 5000) / 100))
  return (
    <div className="time-editor">
      <div className="time-toggle">
        <strong>批处理单独计价</strong>
        <small>仅限 NiceAPI 批次</small>
        <Toggle
          label="批处理单独计价"
          on={!!b}
          change={(on) =>
            set({ ...rate, batch: on ? { bps: Math.round(+value * 100), cache: 'normal' } : undefined })
          }
        />
      </div>
      {b && (
        <>
          <div className="live-fields">
            <Field label="按原价的百分比">
              <input
                aria-label="批处理价格百分比"
                className="entry"
                required
                type="number"
                min={0.01}
                step={0.01}
                max={100}
                value={value}
                onChange={(e) => {
                  const v = e.currentTarget.value
                  update(v)
                  set({ ...rate, batch: { ...b, bps: Math.round(+v * 100) } })
                }}
              />
            </Field>
            {rate.mode === 'tokens' && (
              <Field label="缓存优惠">
                <Select
                  label="缓存优惠"
                  options={{ normal: '保留缓存单价', input: '不叠加，按普通输入' }}
                  value={b.cache}
                  onChange={(cache) =>
                    set({ ...rate, batch: { ...b, cache: cache === 'input' ? 'input' : 'normal' } })
                  }
                />
              </Field>
            )}
          </div>
          <small>例如填 50 表示按一半收费。本地队列向上游逐笔发送，采购成本仍按普通价核算。</small>
        </>
      )}
    </div>
  )
}
function tierFrom(r: Rate, above: number): Rate & { above: number } {
  const { input, output, read, write, write1h, extra } = r
  return { mode: 'tokens', above, input, output, read, write, write1h, extra }
}

export function PriceMatrix({
  rate,
  set,
  label,
  templates,
  session = false,
  canConvert = true,
}: { templates: boolean; session?: boolean; canConvert?: boolean } & Props) {
  const [previous, save] = useState<Rate | null>(null)
  const [preset, pick] = useState('')
  const [revision, bump] = useState(0)
  const rule = rate.schedule,
    peak = rule?.peak
  const apply = (id: string) => {
    if (!id) return
    if (!previous) save(rate)
    pick(id)
    const draft = rateTemplate(id)
    set({
      ...draft,
      fees: rate.fees,
      batch: rate.batch,
      serviceBps: rate.serviceBps,
      conditions: rate.conditions,
    })
    bump((n) => n + 1)
  }
  const update = (base: Rate, high?: Rate) =>
    set({ ...base, schedule: rule && high ? { ...rule, peak: high } : undefined })
  const cards = tiers(rate),
    peaks = peak ? tiers(peak) : []
  const writeBands = (prices: Rate[], high: Rate[], thresholds: number[]) => {
    const replace = (r: Rate, values: Rate[]) => {
      const next = values.map((v, i) => tierFrom(v, thresholds[i]))
      return { ...r, tier: next[0], extraTiers: next.length > 1 ? next.slice(1) : undefined }
    }
    update(replace(rate, prices), peak && replace(peak, high))
  }
  const limits = cards.map((c) => c.above)
  const add = () =>
    writeBands([...cards, cards.at(-1) || rate], peak ? [...peaks, peaks.at(-1) || peak] : [], [
      ...limits,
      Math.min(10000000, Math.max(128000, (limits.at(-1) || 0) * 2)),
    ])
  const remove = (index: number) =>
    writeBands(
      cards.filter((_, i) => i !== index),
      peaks.filter((_, i) => i !== index),
      limits.filter((_, i) => i !== index),
    )
  return (
    <div className="time-editor">
      {templates && rate.mode === 'tokens' && (
        <div className="time-templates">
          <div className="price-presets">
            <strong>价格模板</strong>
            <Select
              label="选择价格模板"
              details={{
                flash: '分时',
                pro: '分时',
                sonnet: '缓存时长',
                opus: '缓存时长',
                sol: '272K 阶梯',
                astra: '272K 阶梯',
                carbon: '含推理',
                qwen: '256K 阶梯',
              }}
              value={preset}
              onChange={apply}
              options={{ '': '选择厂商与模型', ...templateNames }}
            />
            {previous && (
              <button
                type="button"
                className="route-link"
                onClick={() => {
                  set(previous)
                  pick('')
                  save(null)
                  bump((n) => n + 1)
                }}
              >
                撤销
              </button>
            )}
          </div>
          {previous ? (
            <small>
              参考{' '}
              <a target="_blank" rel="noreferrer" href={examples[preset]?.url || sources.deepseek}>
                官方美元价 <ExternalLink size={11} />
              </a>{' '}
              · 2026-12-28。{examples[preset]?.note || '含 2026–27 年假日。'}请复核后发布。
            </small>
          ) : (
            <small>可套用 DeepSeek、Claude、GPT、Gemini 和通义千问的美元单价。只更新当前草稿。</small>
          )}
        </div>
      )}
      <div className="time-toggle">
        <Clock3 size={17} />
        <strong>分时计价</strong>
        <small>{rule ? '高峰与低峰分别定价' : '全天使用同一价格'}</small>
        <Toggle
          label={label + '分时计价'}
          on={!!rule}
          change={(on) => {
            const { schedule: _, ...base } = rate
            const {
              fees: fee,
              batch: batchRule,
              serviceBps: serviceRule,
              conditions: conditionsRule,
              ...high
            } = base
            set(on ? { ...base, schedule: schedule(high) } : base)
          }}
        />
        {canConvert && rate.mode === 'tokens' && (
          <ConvertTrigger target={{ rate, set, use: label === '采购' ? 'purchase' : 'draft' }} />
        )}
      </div>
      <PriceGrid session={session} label={label} base={rate} peak={peak} change={update} />
      {rate.mode === 'tokens' && <small>缓存价留空时沿用输入价，1 小时写入默认沿用短时写入价。</small>}
      {rule && <ScheduleEditor key={revision} rule={rule} edit={(v) => set({ ...rate, schedule: v })} />}
      {rate.mode === 'tokens' && (
        <>
          <div className="time-toggle">
            <strong>长上下文阶梯价</strong>
            <small>{cards.length ? cards.length + ' 个阈值 · 整笔适用' : '按含缓存的总输入选档'}</small>
            <Toggle
              label="长上下文阶梯价"
              on={!!cards.length}
              change={(on) => (on ? add() : writeBands([], [], []))}
            />
          </div>
          {cards.map((tier, i) => (
            <div className="time-editor" key={i}>
              <div className="time-option">
                <b>输入超过</b>
                <input
                  className="entry"
                  type="number"
                  required
                  aria-label={'第' + (i + 1) + '档输入阈值'}
                  min={i > 0 ? cards[i - 1].above + 1 : 1}
                  max={10000000}
                  value={tier.above || ''}
                  onChange={(e) =>
                    writeBands(
                      cards,
                      peaks,
                      limits.map((n, j) => (j === i ? Number(e.currentTarget.value) : n)),
                    )
                  }
                />
                <span>tokens</span>
                <IconBtn icon={X} label={'删除第' + (i + 1) + '档'} onClick={() => remove(i)} />
              </div>
              <PriceGrid
                label={label + '阶梯' + (i + 1)}
                base={tier}
                peak={peaks[i]}
                change={(v, p) =>
                  writeBands(
                    cards.map((c, j) => (j === i ? tierFrom(v, tier.above) : c)),
                    peaks.map((c, j) => (j === i && p ? tierFrom(p, tier.above) : c)),
                    limits,
                  )
                }
              />
            </div>
          ))}
          {!!cards.length && cards.length < 8 && limits.at(-1)! < 10000000 && (
            <B size="sm" variant="border" icon={Plus} onClick={add}>
              增加阶梯
            </B>
          )}
          <Suspense fallback={null}>
            <ConditionEditor rate={rate} set={set} label={label} trialAllowed={canConvert} />
          </Suspense>
          {templates && <ServiceRules key={revision} rate={rate} set={set} />}
          <Fees rate={rate} set={set} />
        </>
      )}
      {!session && label === '销售' && <BatchRule key={revision} rate={rate} set={set} />}
    </div>
  )
}
