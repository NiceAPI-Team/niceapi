import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Calculator, Check, Download, RefreshCw } from 'lucide-react'
import { useSite, useAction } from './brain'
import { Input } from './common'
import { B, Overlay, Hint, SearchBox, Seg, Pair, Empty, Select } from './ui'
import {
  adjustment,
  percentError,
  methods,
  emptyConversion,
  priceKeys,
  type Method,
} from './price-convert-data'
import { ConvertTrigger } from './price-convert-trigger'
import { previewPricing, Review, type Verified } from './calendar'
import { planBulk } from './price-bulk'
import { extras, fees } from './rate-options'
import { QuoteSource, type Loaded } from './price-sync-source'
import {
  compareQuote,
  canEstimate,
  groupNotices,
  perToken,
  snapshot,
  sources,
  suggestion,
  trial,
  warnings,
  type Catalog,
  type Quote,
} from './price-sync-data'

const pageSize = 12
type Comparison = ReturnType<typeof compareQuote>
const key = (row: Comparison) =>
  JSON.stringify([row.model.name, row.model.version, row.model.priceId, row.quote?.id])
const pair = (a?: string, b?: string) => (a || '—') + ' / ' + (b || '—')
const each = (q: Quote) => pair(q.input && perToken(q.input), q.output && perToken(q.output))
const when = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false })

function download(catalog: Catalog) {
  const url = URL.createObjectURL(new Blob([snapshot(catalog)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `niceapi-${catalog.source}-quotes.json`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Margin({
  value,
  method,
  change,
}: {
  value: string
  method: Method
  change: (v: string, mode: Method) => void
}) {
  return (
    <div className="quote-margin">
      <Select
        label="售价算法"
        value={method}
        options={{ markup: '加价率', margin: '毛利率' }}
        onChange={(m) => change(value, m as Method)}
      />
      <input
        className="entry"
        aria-label={method === 'markup' ? '加价率' : '目标毛利率'}
        inputMode="decimal"
        value={value}
        aria-invalid={!adjustment(method, value)}
        onChange={(e) => change(e.currentTarget.value, method)}
      />
      %
    </div>
  )
}
function QuoteTrial({
  quote,
  initial,
  initialMethod,
  back,
  close,
}: {
  quote: Quote
  initial: string
  initialMethod: Method
  back: () => void
  close: () => void
}) {
  const [input, setInput] = useState('1000')
  const [output, setOutput] = useState(quote.embedding ? '0' : '500')
  const [margin, change] = useState(initial)
  const [method, selectMethod] = useState(initialMethod)
  const factor = adjustment(method, margin)
  const after = suggestion(quote, factor)
  const base = trial(quote, input, output)
  const result = after && trial(after, input, output)
  return (
    <Overlay
      title="报价试算"
      subtitle={quote.id}
      back={back}
      close={close}
      width={580}
      className="quote-dialog"
    >
      <div className="stack">
        <Pair k="输入 / 输出 · USD / token" v={each(quote)} />
        <Pair k="输入 / 输出 · USD / 百万 tokens" v={pair(quote.input, quote.output)} />
        <Pair
          k="缓存读 / 写 / 1 小时写入 · 每百万"
          v={[quote.read, quote.write, quote.write1h].map((v) => v || '—').join(' / ')}
        />
        <div className="quote-quantities">
          <Input label="未命中输入 tokens" v={input} inputMode="numeric" change={setInput} />
          <Input
            label="输出 tokens"
            v={output}
            inputMode="numeric"
            change={setOutput}
            disabled={quote.embedding}
          />
        </div>
        <div className="quote-trial-factor">
          <Margin
            value={margin}
            method={method}
            change={(v, mode) => {
              change(v)
              selectMethod(mode)
            }}
          />
          {factor && (
            <small>
              折合{method === 'markup' ? '毛利率' : '加价率'} {factor.equivalent}
            </small>
          )}
        </div>
        {base === null ? (
          <Hint tone="orange">用量须为 0 至 100,000,000 的整数。</Hint>
        ) : !after ? (
          <Hint tone="orange">{factor ? '建议售价超过单价上限。' : percentError(method)}</Hint>
        ) : (
          <div className="quote-cost">
            <Pair k="源报价估算" v={'$' + base} />
            <Pair k="按建议售价估算" v={'$' + result} />
            <small>建议输入 / 输出单价为 {pair(after.input, after.output)} USD / 百万 tokens。</small>
          </div>
        )}
        <small>
          仅本地估算未命中输入和输出，不含缓存、阶梯、工具、时段及其他附加费。不会创建或修改模型。
          {warnings(quote).join(' · ')}
        </small>
        <div className="quote-trial-actions">
          <ConvertTrigger
            label="按此报价换算"
            initial={{
              ...emptyConversion,
              method,
              percent: margin,
              values: Object.fromEntries(priceKeys.map((k) => [k, quote[k]])),
            }}
          />
          <B size="sm" variant="border" onClick={back}>
            返回比价
          </B>
        </div>
      </div>
    </Overlay>
  )
}

function Delta({ before, after }: { before?: string; after?: string }) {
  return (
    <span className="quote-delta">
      {before || '—'}
      <ArrowRight size={12} />
      <b data-changed={!!after && before !== after}>{after || '—'}</b>
    </span>
  )
}

function Compare({ loaded, replace, close }: { loaded: Loaded; replace: () => void; close: () => void }) {
  const { s, note } = useSite()
  const { run, busy, error } = useAction()
  const { catalog, origin, at } = loaded
  const [view, flip] = useState<'site' | 'all'>(s.models.length ? 'site' : 'all')
  const [margin, mark] = useState('0')
  const [method, selectMethod] = useState<Method>('markup')
  const [usable, onlyUsable] = useState(false)
  const [aliases, map] = useState(new Map<string, string>())
  const [target, setTarget] = useState('')
  const [query, find] = useState('')
  const [page, move] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  const toPage = (page: number) => {
    move(page)
    panel.current?.closest('.modal-scroll')?.scrollTo({ top: 0 })
  }
  const [active, inspect] = useState<Quote | null>(null)
  const [checked, check] = useState<string[]>([])
  const [ack, confirm] = useState(false)
  const [scheduled, plan] = useState('')
  const [review, show] = useState<Verified | null>(null)
  const prices = useMemo(() => new Map(catalog.items.map((q) => [q.id, q])), [catalog])
  const bps = useMemo(() => adjustment(method, margin), [method, margin])
  const previous = useRef<{ top: number; id: string } | null>(null)
  useLayoutEffect(() => {
    const view = panel.current?.closest('.modal-scroll')
    if (!view || !previous.current) return
    const { top, id } = previous.current
    previous.current = null
    view.scrollTop = top
    Array.from(panel.current!.querySelectorAll<HTMLElement>('[data-quote]'))
      .find((el) => el.dataset.quote === id)
      ?.querySelector('button')
      ?.focus({ preventScroll: true })
  }, [active])
  const rows = useMemo(
    () => s.models.map((m) => compareQuote(m, prices, bps, aliases.get(m.name))),
    [s.models, prices, bps, aliases],
  )
  const selected = rows.filter((r) => checked.includes(key(r)))
  const valid = selected.length === checked.length && selected.every((r) => !!r.entry)
  const term = query.trim().toLowerCase()
  const local = view === 'site'
  const list = local
    ? rows.filter((r) =>
        (r.model.name + ' ' + (r.quote?.id || '') + ' ' + r.via).toLowerCase().includes(term),
      )
    : []
  const quotes = useMemo(
    () =>
      local
        ? []
        : catalog.items.filter((q) => (!usable || canEstimate(q)) && q.id.toLowerCase().includes(term)),
    [local, term, usable, catalog],
  )
  const total = local ? list.length : quotes.length
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const offset = Math.min(page, pages - 1) * pageSize
  const shown = list.slice(offset, offset + pageSize)
  const directory = quotes.slice(offset, offset + pageSize)
  const notices = groupNotices(local ? shown.map((row) => row.notes) : directory.map(warnings), !local)
  const eligible = shown.filter((r) => r.entry).map(key)
  const marked = eligible.length > 0 && eligible.every((k) => checked.includes(k))
  const switchView = (v: 'site' | 'all', name = '') => {
    flip(v)
    setTarget(name)
    onlyUsable(false)
    find('')
    move(0)
  }
  const select = (keys: string[], on: boolean) => {
    const next = on ? [...new Set([...checked, ...keys])] : checked.filter((k) => !keys.includes(k))
    if (next.length > 200) return note('每批最多调整 200 个模型，请分批操作。', true)
    check(next)
    confirm(false)
  }
  const bind = (id: string) => {
    const next = new Map(aliases)
    if (id) next.set(target, id)
    else next.delete(target)
    map(next)
    select(rows.filter((r) => r.model.name === target).map(key), false)
    switchView('site')
  }
  const preview = () =>
    run(
      async () => {
        if (!valid || !ack || !checked.length || checked.length > 200) throw new Error('请重新核对所选模型。')
        // Existing bulk-price validation refuses unknown fields before server normalization.
        const guard = planBulk(
          selected.map((r) => r.model),
          [],
          'sheet',
          '',
          { extras, fees },
        )
        if (guard.errors.length) throw new Error(guard.errors[0])
        const date = scheduled ? new Date(scheduled).getTime() : null
        if (date !== null && !Number.isFinite(date)) throw new Error('请检查生效时间。')
        show(
          await previewPricing({
            entries: selected.map((r) => r.entry!),
            scheduled: date,
            reason: `按 ${sources[catalog.source]} 格式报价调整基础价 · ${methods[method]} ${margin.trim()}%`,
            sample: {
              input: 1000,
              read: 0,
              write: 0,
              write1h: 0,
              output: 500,
              detail: { reasoning: 0, webSearch: 0 },
            },
          }),
        )
      },
      '',
      false,
    )
  if (review)
    return (
      <Overlay title="确认调价影响" close={close} width={630}>
        <Review {...review} back={() => show(null)} close={close} />
      </Overlay>
    )
  if (active)
    return (
      <QuoteTrial
        quote={active}
        initial={margin}
        initialMethod={method}
        close={close}
        back={() => inspect(null)}
      />
    )
  const trialButton = (q: Quote, actionId = q.id) =>
    canEstimate(q) ? (
      <span data-quote={actionId}>
        <B
          size="sm"
          icon={Calculator}
          variant="border"
          onClick={() => {
            previous.current = { top: panel.current?.closest('.modal-scroll')?.scrollTop || 0, id: actionId }
            inspect(q)
          }}
        >
          试算
        </B>
      </span>
    ) : (
      <span className="quote-reference" title={warnings(q).join(' · ')}>
        仅参考
      </span>
    )
  const foot =
    local && checked.length > 0 ? (
      <div className="quote-submit">
        <div>
          <b>已选 {checked.length} 款</b>
          <button type="button" className="route-link" onClick={() => select(checked, false)}>
            清空
          </button>
          <label>
            <input
              type="checkbox"
              checked={ack}
              disabled={!valid}
              onChange={(e) => confirm(e.currentTarget.checked)}
            />
            已核对报价和映射，仅改基础输入与输出价
          </label>
        </div>
        <B busy={busy} disabled={!ack || !valid} onClick={preview}>
          预览影响
        </B>
      </div>
    ) : undefined
  return (
    <Overlay
      title={target ? '为 ' + target + ' 指定报价' : '导入报价 / 比价'}
      subtitle={`${sources[catalog.source]} · ${origin} ${when(at)} · ${prices.size} 条报价`}
      back={target ? () => switchView('site') : undefined}
      width={1060}
      close={close}
      className="quote-dialog"
      foot={foot}
      step={view + target}
    >
      <div className="quote-panel" ref={panel}>
        <div className="quote-toolbar">
          <div className="quote-head">
            <span>
              <span>USD / token × 1,000,000 → </span>
              <strong>USD / 百万 tokens</strong>
            </span>
            <div>
              <B size="sm" variant="border" icon={Download} onClick={() => download(catalog)}>
                导出报价
              </B>
              <B size="sm" variant="ghost" icon={RefreshCw} onClick={replace}>
                更换来源
              </B>
            </div>
          </div>
          <div className="quote-bar">
            {target ? (
              <B variant="border" size="sm" onClick={() => bind('')}>
                恢复自动匹配
              </B>
            ) : (
              <Seg
                name="比价视图"
                value={view}
                onChange={(v) => switchView(v)}
                options={{ site: '站内比价 ' + rows.length, all: '报价目录 ' + prices.size }}
              />
            )}
            <SearchBox
              placeholder={local ? '搜索模型或映射' : '搜索报价模型 ID'}
              value={query}
              onChange={(v) => {
                find(v)
                toPage(0)
              }}
            />
            {!local && (
              <label className="quote-usable">
                <input
                  type="checkbox"
                  checked={usable}
                  onChange={(e) => {
                    onlyUsable(e.currentTarget.checked)
                    toPage(0)
                  }}
                />
                仅可试算
              </label>
            )}
            <Margin
              value={margin}
              method={method}
              change={(v, m) => {
                mark(v)
                selectMethod(m)
                confirm(false)
              }}
            />
          </div>
          <div className="quote-meter">
            <span aria-live="polite">
              {total ? '第 ' + (offset + 1) + '–' + Math.min(offset + pageSize, total) + ' 条 · ' : ''}共{' '}
              {total} 条
            </span>
            {bps ? (
              <span>
                折合{method === 'markup' ? '毛利率' : '加价率'} {bps.equivalent} · 售价向上保留 6 位小数
              </span>
            ) : (
              <span className="quote-error" role="status">
                {percentError(method)}
              </span>
            )}
          </div>
        </div>
        <small>
          {local
            ? `可调整 ${rows.filter((r) => r.entry).length} 款 · 未匹配或有冲突 ${rows.filter((r) => !r.quote).length} 款。只调基础价，保留缓存、服务档位、协议和特殊规则。`
            : target
              ? '选择准确的上游报价。映射仅用于本次比价，不会修改上游线路。'
              : '免费及未建模型可在这里独立试算。快照只含公开报价字段，不含本地模型、别名或凭据。'}
          {catalog.skipped > 0 && ` 已略过 ${catalog.skipped} 条说明或非报价记录。`}
        </small>
        {!!notices.summary.length && (
          <div className="quote-notices">
            <b>本页提示</b>
            {notices.summary.map((text) => (
              <span key={text}>{text}</span>
            ))}
          </div>
        )}
        {!valid && <Hint tone="orange">所选模型的版本、可调状态或价格已变化，请清空后重选。</Hint>}
        {error && <Hint tone="orange">{error}</Hint>}
        {!total ? (
          <Empty
            title={local && !rows.length ? '暂无站内模型' : '未找到匹配项'}
            action={
              local ? (
                <B variant="border" onClick={() => switchView('all')}>
                  查看报价目录
                </B>
              ) : (
                <B
                  size="sm"
                  variant="border"
                  onClick={() => {
                    find('')
                    onlyUsable(false)
                    toPage(0)
                  }}
                >
                  清除筛选
                </B>
              )
            }
          />
        ) : local ? (
          <table className="quote-table quote-site">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="选择本页可调模型"
                    disabled={!eligible.length}
                    checked={marked}
                    onChange={(e) => select(eligible, e.currentTarget.checked)}
                  />{' '}
                  站内模型
                </th>
                <th>映射报价 · 输入 / 输出</th>
                <th>输入 · 当前 → 建议</th>
                <th>输出 · 当前 → 建议</th>
                <th>需核对</th>
                <th>试算</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, index) => {
                const rate = r.model.rate,
                  selected = checked.includes(key(r))
                return (
                  <tr key={r.model.name} data-selected={selected}>
                    <td data-name="站内模型">
                      <label className="quote-model">
                        <input
                          type="checkbox"
                          checked={selected}
                          disabled={!selected && !r.entry}
                          aria-label={'选择 ' + r.model.name}
                          onChange={(e) => select([key(r)], e.currentTarget.checked)}
                        />
                        <span>
                          <b>{r.model.name}</b>
                          <small>{r.blocked || r.via}</small>
                        </span>
                      </label>
                    </td>
                    <td data-name="映射报价">
                      <button
                        type="button"
                        className="quote-map"
                        title="选择其他上游报价"
                        aria-label={'映射报价 ' + r.model.name}
                        onClick={() => switchView('all', r.model.name)}
                      >
                        {r.quote?.id || '指定报价'} <span>↗</span>
                      </button>
                      {r.quote && <small>{pair(r.quote.input, r.quote.output)}</small>}
                    </td>
                    <td data-name="输入">
                      <Delta before={rate.input} after={r.next?.input} />
                    </td>
                    <td data-name="输出">
                      <Delta before={rate.output} after={r.next?.output} />
                    </td>
                    <td data-name="需核对" className="quote-warning">
                      {notices.details[index].join(' · ') || '—'}
                    </td>
                    <td>{r.quote && trialButton(r.quote, r.model.name)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          <table className="quote-table quote-directory">
            <thead>
              <tr>
                <th>报价模型</th>
                <th>输入 / 输出</th>
                <th>缓存读 / 写</th>
                <th>建议售价 · 输入 / 输出</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {directory.map((q, index) => {
                const after = suggestion(q, bps)
                return (
                  <tr key={q.id}>
                    <td data-name="报价模型">
                      <b>{q.id}</b>
                      {!!notices.details[index].length && (
                        <small className={canEstimate(q) ? 'quote-detail' : 'quote-warning'}>
                          {notices.details[index].join(' · ')}
                        </small>
                      )}
                    </td>
                    <td data-name="输入 / 输出" title={each(q) + ' USD / token'}>
                      {pair(q.input, q.output)}
                    </td>
                    <td
                      data-name="缓存读 / 写"
                      title={!q.read || !q.write ? '缓存报价不完整，缺失项不代表零价' : undefined}
                    >
                      {pair(q.read, q.write)}
                    </td>
                    <td data-name="建议售价">
                      {after ? (
                        pair(after.input, after.output)
                      ) : canEstimate(q) && bps ? (
                        <small className="quote-warning">售价超限</small>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <div>
                        {trialButton(q)}
                        {target && (
                          <B icon={Check} size="sm" onClick={() => bind(q.id)}>
                            选用
                          </B>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
        {total > 0 && (
          <div className="quote-pager">
            <small>「—」表示未提供或不适用。单价为 USD / 百万 tokens。</small>
            {pages > 1 && (
              <div>
                <B
                  size="sm"
                  variant="border"
                  disabled={!offset}
                  onClick={() => toPage(offset / pageSize - 1)}
                >
                  上一页
                </B>
                <span>
                  {offset / pageSize + 1} / {pages}
                </span>
                <B
                  size="sm"
                  variant="border"
                  disabled={offset + pageSize >= total}
                  onClick={() => toPage(offset / pageSize + 1)}
                >
                  下一页
                </B>
              </div>
            )}
          </div>
        )}
        {local && checked.length > 0 && (
          <details className="quote-schedule">
            <summary>
              {scheduled
                ? '拟定生效时间 · ' + scheduled.replace('T', ' ')
                : '设置生效时间 · 默认确认后立即发布'}
            </summary>
            <Input
              label="生效时间 · 本地时区"
              type="datetime-local"
              v={scheduled}
              change={plan}
              hint="留空立即发布。最多提前 180 天安排。"
            />
          </details>
        )}
      </div>
    </Overlay>
  )
}

export default function PriceSync({ close }: { close: () => void }) {
  const [loaded, set] = useState<Loaded | null>(null)
  return loaded ? (
    <Compare loaded={loaded} replace={() => set(null)} close={close} />
  ) : (
    <QuoteSource loaded={set} close={close} />
  )
}
