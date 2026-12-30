import { useEffect, useState } from 'react'
import { ArrowRight, ArrowLeftRight, Check, Calculator } from 'lucide-react'
import { api, errorText, useSite } from './brain'
import { type Model, money, number, policies, qtyName } from './data'
import { Input } from './common'
import { B, Logo, Overlay, Select, Hint, Field, cx, Toggle } from './ui'
import { type Measure, reliability, timed } from './market'
import { CopyAction } from './connect'
import { duration, estimateDuration } from './model-rank-metrics'

import { serviceTiers } from './rate-options'
import { evidenceName, type Evidence } from './condition-data'
type Cost = {
  agreement?: import('./data').Agreement | null
  serviceBps: number
  name: string
  amount: number
  totalNano: string
  priceId: number
  window?: string
  threshold?: number
  batchBps: number
  lines: (Evidence & { amount: number; quantity: number })[]
}
type Spec = { spec: string; quantity: number }
const labels: Record<string, string> = {
  input: '普通输入',
  output: '输出',
  read: '缓存读取',
  request: '调用',
  image: '图像',
  audioSecond: '音频秒数',
  character: '字符数',
  second: '视频时长',
  base: '基础费',
  free: '免费',
  write: '缓存写入',
  write1h: '一小时写入',
}
const presets = [
  ['短问答', 480, 0, 120],
  ['资料精读', 12000, 8000, 800],
  ['长篇写作', 2400, 0, 4000],
] as const
const usd = (v: string) => {
  const n = BigInt(v)
  const frac = String(n % 1000000000n)
    .padStart(9, '0')
    .replace(/0+$/, '')
    .padEnd(2, '0')
  return '$' + (n / 1000000000n).toLocaleString('en-US') + '.' + frac
}

export default function Compare({
  models,
  scores,
  outside,
  defaultOutput,
  close,
}: {
  models: Model[]
  scores: Map<string, Measure>
  outside: boolean
  defaultOutput?: number
  close: () => void
}) {
  const { access, readOnly } = useSite()
  const initialOut =
    defaultOutput ??
    Math.min(
      120,
      ...models
        .filter(timed)
        .map((m) => Math.max(1, Math.min(m.maxOutput || 120, (m.contextLimit || 121) - 1))),
    )
  const initialIn = Math.min(
    480,
    ...models.filter(timed).map((m) => (m.contextLimit ? Math.max(1, m.contextLimit - initialOut) : 480)),
  )
  const [input, enter] = useState(String(initialIn)),
    [read, cached] = useState('0'),
    [out, emit] = useState(String(initialOut)),
    [requests, count] = useState('1000')
  const [batch, bulk] = useState(false)
  const [service, setService] = useState('standard')
  const services = models.some((m) => m.rate.serviceBps)
  const [options, configure] = useState<Record<string, Spec>>(() =>
    Object.fromEntries(
      models
        .filter((m) => m.applied.mode === 'variants' || m.applied.mode === 'metered')
        .map((m) => [
          m.id,
          {
            spec: Object.keys(m.applied.values || {})[0] ?? '',
            quantity:
              m.applied.unit === 'second'
                ? 4
                : m.applied.mode === 'metered'
                  ? Math.min(
                      m.applied.maxQuantity || 1,
                      m.applied.unit === 'character' ? 1000 : m.applied.unit === 'audioSecond' ? 60 : 1,
                    )
                  : 1,
          },
        ]),
    ),
  )
  const patch = (id: string, d: Partial<Spec>) => configure({ ...options, [id]: { ...options[id], ...d } })
  const forecast = !outside && models.some((m) => timed(m) && scores.get(m.id)?.streams)
  const sessions = models.every((m) => m.kind === 'realtime')
  const needsTokens = forecast || models.some((m) => m.applied.mode === 'tokens')
  const scenarios = presets.filter(([, a, , c]) =>
    models
      .filter(timed)
      .every((m) => (!m.maxOutput || m.maxOutput >= c) && (!m.contextLimit || m.contextLimit >= a + c)),
  )
  const canBatch =
    models.some((m) => m.rate.batch) &&
    models.every((m) => ['chat', 'responses', 'embedding'].includes(m.kind) && m.applied.mode !== 'variants')
  const warning =
    [input, read, out, requests].some((s) => !/^\d{1,9}$/.test(s) || +s > 100000000) ||
    +requests < 1 ||
    +requests > 1000000
      ? '用量须为非负整数，调用次数为 1 至 100 万。'
      : +read > +input
        ? '缓存命中不能超过总输入。'
        : ''
  const [state, set] = useState<{ key: string; data?: Cost[]; error?: string }>({ key: '' })
  const key = JSON.stringify({
    models: models.map((m) => m.id),
    usage: {
      input: +input - Number(read),
      read: +read,
      output: +out,
      detail: { serviceTier: services ? service : 'standard' },
    },
    requests: +requests,
    options,
    batch,
    versions: models.map((m) => [m.priceId, m.priceWindow, m.applied.agreement?.version]),
  })
  useEffect(() => {
    if (warning) return
    const ctrl = new AbortController()
    const t = window.setTimeout(() => {
      api<{ items: Cost[] }>(outside ? 'site/compare' : 'market/compare', JSON.parse(key), ctrl.signal)
        .then((r) => {
          if (!ctrl.signal.aborted) set({ key, data: r.items })
        })
        .catch((e) => {
          if (!ctrl.signal.aborted) set({ key, error: errorText(e) })
        })
    }, 230)
    return () => {
      window.clearTimeout(t)
      ctrl.abort()
    }
  }, [key, warning, outside])
  const results = state.key === key && !warning ? state.data : undefined
  const stale = results?.some(
    (r, i) =>
      models[i].priceId !== r.priceId ||
      (models[i].priceWindow ?? null) !== (r.window ?? null) ||
      models[i].applied.agreement?.version !== r.agreement?.version,
  )
  const exceeded = (m: Model) =>
    needsTokens && timed(m) && ((m.contextLimit && +input + +out > m.contextLimit) || +out > m.maxOutput)
  const comparable =
    models.length > 1 &&
    models.every(
      (m) =>
        m.kind === models[0].kind &&
        m.available !== false &&
        !exceeded(m) &&
        m.applied.mode !== 'variants' &&
        (options[m.id]?.quantity ?? 1) === (options[models[0].id]?.quantity ?? 1),
    ) &&
    !stale
  const low =
    comparable && results && new Set(results.map((r) => r.amount)).size > 1
      ? Math.min(...results.map((r) => r.amount))
      : -1
  const pair =
    models.length === 2 && models.every((m) => m.kind === 'chat' && m.available !== false) && !readOnly
  const feature = (m: Model) => access((m.kind === 'chat' ? 'play/' : 'lab/') + encodeURIComponent(m.id))
  return (
    <Overlay
      title={models.length === 1 ? '费用试算' : '模型对比'}
      close={close}
      subtitle={
        outside
          ? '按站点公开价试算，不调用上游、不扣费。'
          : '按当前项目售价试算，不调用上游、不扣费。未抵扣套餐额度。'
      }
      className="model-compare"
      width={models.length === 1 ? 570 : models.length === 2 ? 780 : 1080}
      foot={
        <>
          <B variant="ghost" onClick={close}>
            继续选模型
          </B>
          {pair && (
            <B
              icon={ArrowLeftRight}
              onClick={() => {
                close()
                access('play/' + models.map((m) => encodeURIComponent(m.id)).join('~'))
              }}
            >
              用同一问题实测
            </B>
          )}
        </>
      }
    >
      <div className="compare-case">
        <div className="compare-head">
          <strong>
            <Calculator size={16} />
            用量假设
          </strong>
          {needsTokens &&
            scenarios.map(([title, a, b, c]) => (
              <button
                key={title}
                aria-pressed={+input === a && +read === b && +out === c}
                onClick={() => {
                  enter(String(a))
                  cached(String(b))
                  emit(String(c))
                }}
              >
                {title}
              </button>
            ))}
        </div>
        <div className="compare-fields">
          {needsTokens && (
            <>
              <Input label="每次总输入" inputMode="numeric" v={input} change={enter} />
              <Input label="其中缓存命中" inputMode="numeric" v={read} change={cached} />
              <Input label="每次输出" inputMode="numeric" v={out} change={emit} />
            </>
          )}
          <Input label={sessions ? '会话数' : '调用次数'} inputMode="numeric" v={requests} change={count} />
        </div>
        <div className="compare-sub">
          <span>
            {sessions
              ? '每次送达会话建立事件后计一次，最长 120 秒或 8 次回复。'
              : needsTokens
                ? '用量以 tokens 计，缓存命中已包含在输入内。'
                : '每次使用下方指定规格或固定单价。'}
          </span>
          {services && (
            <Select
              label="服务档位"
              options={{ standard: '标准服务', ...serviceTiers }}
              value={service}
              onChange={setService}
            />
          )}
          {canBatch && (
            <span>
              批处理价
              <Toggle label="批处理价" on={batch} change={bulk} />
            </span>
          )}
        </div>
      </div>
      {warning ? (
        <Hint tone="orange">{warning}</Hint>
      ) : state.key === key && state.error ? (
        <Hint tone="orange">{state.error}</Hint>
      ) : stale ? (
        <Hint tone="orange">最新价表或时段已变化，请刷新后重新比较。</Hint>
      ) : null}
      <section aria-live="polite" className="compare-columns" data-columns={models.length}>
        {models.map((m, i) => {
          const ms = scores.get(m.id),
            finish = !warning && !exceeded(m) && !batch ? estimateDuration(m, ms, +out) : null,
            bill = results?.[i],
            op = options[m.id]
          return (
            <article key={m.id} className={cx('compare-model', low === bill?.amount && 'is-best')}>
              <div className="compare-model-title">
                <Logo name={m.logo} size={24} />
                <strong>{m.name}</strong>
                <CopyAction text={m.name} label="复制" tip={'复制模型名 ' + m.name} variant="compact" />
              </div>
              {op && (
                <div className="compare-spec">
                  {m.applied.mode === 'variants' && (
                    <Field label="规格">
                      <Select
                        label={m.name + ' 规格'}
                        options={Object.fromEntries(Object.keys(m.applied.values || {}).map((n) => [n, n]))}
                        value={op.spec}
                        onChange={(spec) => patch(m.id, { spec })}
                      />
                    </Field>
                  )}
                  {(m.applied.unit === 'second' || (m.applied.maxQuantity || 1) > 1) && (
                    <Input
                      label={'每次用量 · ' + qtyName(m.applied)}
                      type="number"
                      min={m.applied.unit === 'second' ? 4 : 1}
                      max={m.applied.unit === 'second' ? 30 : m.applied.maxQuantity}
                      v={op.quantity}
                      change={(q) => patch(m.id, { quantity: Number(q) })}
                    />
                  )}
                </div>
              )}
              <div className="compare-price">
                <span>
                  预计合计
                  {low === bill?.amount && (
                    <em>
                      <Check size={12} />
                      较低
                    </em>
                  )}
                </span>
                <strong>{bill ? usd(bill.totalNano) : warning || state.error ? '—' : '…'}</strong>
                <small>
                  {m.kind === 'realtime' ? '每会话' : '每次'} {bill ? money(bill.amount, 9) : '—'}
                  {bill?.threshold != null ? ' · 阶梯价' : ''}
                  {bill?.agreement ? ' · ' + bill.agreement.label + ' ' + bill.agreement.bps / 100 + '%' : ''}
                  {bill && bill.batchBps < 10000 ? ' · 批量价' : ''}
                  {bill && bill.serviceBps !== 10000 ? ' · 服务档位 ' + bill.serviceBps / 100 + '%' : ''}
                  {bill?.window === 'peak' ? ' · 高峰价' : bill?.window ? ' · 低峰价' : ''}
                </small>
              </div>
              {m.available === false ? (
                <Hint tone="orange">暂无可用线路</Hint>
              ) : exceeded(m) ? (
                <Hint tone="orange">用量超过模型上限，仅展示理论费用。</Hint>
              ) : null}
              <dl>
                <div>
                  <dt>模型类型</dt>
                  <dd>{m.type}</dd>
                </div>
                <div>
                  <dt>上下文上限</dt>
                  <dd>{m.contextLimit ? number(m.contextLimit) : '未标注'}</dd>
                </div>
                <div>
                  <dt>{m.kind === 'realtime' ? '会话上限' : '输出上限'}</dt>
                  <dd>
                    {m.kind === 'realtime' ? '120 秒 / 8 次回复' : timed(m) ? number(m.maxOutput) : '—'}
                  </dd>
                </div>
                {!outside && (
                  <>
                    <div>
                      <dt>成功 / 总次数</dt>
                      <dd>{ms ? ms.success + ' / ' + ms.requests : '暂无样本'}</dd>
                    </div>
                    <div>
                      <dt>成功率</dt>
                      <dd>{ms ? reliability(ms) : '—'}</dd>
                    </div>
                    {forecast && !batch && (
                      <div>
                        <dt>预计完成耗时</dt>
                        <dd>{finish === null ? '—' : duration(finish)}</dd>
                      </div>
                    )}
                    {timed(m) && (
                      <>
                        <div>
                          <dt>首字 P50</dt>
                          <dd>{ms?.first != null ? number(ms.first) + ' ms' : '—'}</dd>
                        </div>
                        <div>
                          <dt>首字 P95</dt>
                          <dd>{ms?.p95 != null ? number(ms.p95) + ' ms' : '—'}</dd>
                        </div>
                        <div>
                          <dt>输出速度 P50</dt>
                          <dd>{ms?.speed != null ? number(ms.speed) + ' t/s' : '—'}</dd>
                        </div>
                      </>
                    )}
                  </>
                )}
                <div>
                  <dt>可选策略</dt>
                  <dd>{m.routingPreferences?.map((p) => policies[p]).join('、') || '站点默认'}</dd>
                </div>
              </dl>
              {bill && (
                <details>
                  <summary>单次费用明细</summary>
                  {bill.lines.map((l, j) => (
                    <div key={j}>
                      <span>
                        {evidenceName(l) || labels[l.kind] || l.kind}
                        {l.kind !== 'condition' ? ' × ' + number(l.quantity) : ''}
                      </span>
                      <b>{l.kind === 'condition' && !l.amount ? '已匹配' : money(l.amount, 9)}</b>
                    </div>
                  ))}
                </details>
              )}
              {!readOnly && m.available !== false && (
                <B
                  variant="soft"
                  end={ArrowRight}
                  onClick={() => {
                    close()
                    feature(m)
                  }}
                >
                  {m.kind === 'chat' ? '试用模型' : m.kind === 'realtime' ? '查看接入示例' : '调试接口'}
                </B>
              )}
            </article>
          )
        })}
      </section>
      {!outside && models.some(timed) && (
        <p className="compare-note">
          速度取自当前项目的成功流式请求。首字 P95 表示约 95%
          的样本能在该时间内收到首段内容，样本较少时仅作参考。
        </p>
      )}
    </Overlay>
  )
}
