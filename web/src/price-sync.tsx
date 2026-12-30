import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
import { MigrationSetup } from './price-sync-migration'
import {
  compareQuote,
  canEstimate,
  groupNotices,
  perToken,
  snapshot,
  sources,
  suggestion,
  trial,
  trialRate,
  warnings,
  type Catalog,
  type Quote,
} from './price-sync-data'

const Simulator = lazy(() => import('./simulator').then((m) => ({ default: m.Simulator })))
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
  const [input, setInput] = useState(quote.fixed ? '1' : '1000')
  const [full, expand] = useState(false)
  const [output, setOutput] = useState(quote.embedding ? '0' : '500')
  const [margin, change] = useState(initial)
  const [method, selectMethod] = useState(initialMethod)
  const factor = adjustment(method, margin)
  const after = suggestion(quote, factor)
  const base = trial(quote, input, output)
  const result = after && trial(after, input, output)
  const detail = quote.fixed === undefined ? null : trialRate(quote, factor)
  if (full && detail)
    return (
      <Suspense fallback={<span role="status">正在加载试算…</span>}>
        <Simulator initial={detail} back={() => expand(false)} close={close} />
      </Suspense>
    )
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
        {quote.fixed ? (
          <>
            <Pair k="原报价 · USD / 次" v={quote.each} />
            <Input label="请求次数" v={input} inputMode="numeric" change={setInput} />
          </>
        ) : (
          <>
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
            {quote.write12h && (
              <Pair k="30 分钟 / 12 小时写入 · 每百万" v={pair(quote.write30m, quote.write12h)} />
            )}
          </>
        )}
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
            <small>
              {quote.fixed
                ? '建议单价为 ' + after.each + ' USD / 次。'
                : '建议输入 / 输出单价为 ' + pair(after.input, after.output) + ' USD / 百万 tokens。'}
            </small>
          </div>
        )}
        <small>
          {quote.fixed
            ? '按单次成功请求估算，不含其他附加费。'
            : '仅本地估算未命中输入和输出，不含缓存、阶梯、工具、时段及其他附加费。'}
          不会创建或修改模型。
          {quote.fixed === false && '完整试算含已识别的缓存价，未标价项遵循站内回退规则。'}
          {quote.write12h && '单价换算不含 12 小时写入。'}
          {warnings(quote).join(' · ')}
        </small>
        <div className="quote-trial-actions">
          {!quote.fixed && (
            <ConvertTrigger
              label="按此报价换算"
              initial={{
                ...emptyConversion,
                method,
                percent: margin,
                values: Object.fromEntries(priceKeys.map((k) => [k, quote[k]])),
              }}
            />
          )}
          {detail && (
            <B variant="border" size="sm" onClick={() => expand(true)}>
              带入完整试算
            </B>
          )}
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

function Compare({
  loaded,
  replace,
  close,
  changeBasis,
}: {
  loaded: Loaded
  replace: () => void
  close: () => void
  changeBasis: () => void
}) {
  const { s, note } = useSite()
  const { run, busy, error } = useAction()
  const { catalog, origin, at } = loaded
  const basis = catalog.basis
  const [cache, syncCache] = useState(false)
  const cacheable = useMemo(
    () =>
      !!basis &&
      catalog.items.some(
        (q) => canEstimate(q) && !q.fixed && (q.read || q.write) && !q.flags.includes('cachePrecision'),
      ),
    [catalog, basis],
  )
  const [view, flip] = useState<'site' | 'all'>(s.models.length && !basis ? 'site' : 'all')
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
    () => s.models.map((m) => compareQuote(m, prices, bps, aliases.get(m.name), cache)),
    [s.models, prices, bps, aliases, cache],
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
        : catalog.items.filter(
            (q) => (!usable || canEstimate(q) || q.formula) && q.id.toLowerCase().includes(term),
          ),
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
            reason:
              `按 ${sources[catalog.source]} 报价调整${cache ? '基础及缓存价' : '基础价'} · ${methods[method]} ${margin.trim()}%` +
              (basis ? ' · 组倍率 ' + basis.ratio + ' / 每美元 ' + basis.quota : ''),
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
  if (active?.formula)
    return (
      <Suspense fallback={<span role="status">正在加载条件试算…</span>}>
        <Simulator initial={active.formula} close={close} back={() => inspect(null)} />
      </Suspense>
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
    canEstimate(q) || q.formula ? (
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
            {basis
              ? '已核对分组、单位、映射与' + (cache ? '基础及缓存价' : '基础价')
              : '已核对报价和映射，仅改基础输入与输出价'}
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
      subtitle={`${sources[catalog.source]}${basis ? ' · /api/' + basis.kind : ''} · ${origin} ${when(at)} · ${prices.size} 条报价`}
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
              {basis ? (
                <>
                  <strong>USD / 百万 tokens 或 USD / 次</strong>
                  <small className="quote-basis">
                    {basis.name} × {basis.ratio} · 每美元 {basis.quota} 额度
                  </small>
                </>
              ) : (
                <>
                  <span>USD / token × 1,000,000 → </span>
                  <strong>USD / 百万 tokens</strong>
                </>
              )}
            </span>
            <div>
              {basis ? (
                <B size="sm" variant="border" onClick={changeBasis}>
                  重选口径
                </B>
              ) : (
                <B size="sm" variant="border" icon={Download} onClick={() => download(catalog)}>
                  导出报价
                </B>
              )}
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
            {cacheable && local && (
              <label className="quote-usable">
                <input
                  type="checkbox"
                  checked={cache}
                  onChange={(e) => {
                    syncCache(e.currentTarget.checked)
                    check([])
                    confirm(false)
                  }}
                />
                同步缓存价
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
          {basis && !target
            ? local
              ? '仅更新同单位的基础价' +
                (cache
                  ? '和明确标价的缓存。未提供项保留，GPT 与 Claude 按源站时长系数换算。'
                  : '，保留全部缓存价。') +
                ' 不改变高峰、阶梯、协议和其他规则。重选口径会清除本次选择。'
              : '按次价已单独标注。未定价、表达式、插件及不适用分组请人工核对。'
            : local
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
                <th>{basis ? '映射报价 · USD' : '映射报价 · 输入 / 输出'}</th>
                <th>{basis ? '输入或按次 · 当前 → 建议' : '输入 · 当前 → 建议'}</th>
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
                      {r.quote && (
                        <small>
                          {r.quote.formula
                            ? '条件计费'
                            : r.quote.fixed
                              ? (r.quote.each || '—') + ' / 次'
                              : pair(r.quote.input, r.quote.output)}
                        </small>
                      )}
                    </td>
                    <td data-name="输入">
                      <Delta
                        before={r.quote?.fixed ? rate.each : rate.input}
                        after={r.quote?.fixed ? r.next?.each : r.next?.input}
                      />
                    </td>
                    <td data-name="输出">
                      {r.quote?.fixed ? '按次' : <Delta before={rate.output} after={r.next?.output} />}
                    </td>
                    <td data-name="需核对" className="quote-warning">
                      {notices.details[index].join(' · ') || (!r.cacheChanges.length ? '—' : '')}
                      {!!r.cacheChanges.length && (
                        <details className="quote-cache">
                          <summary>缓存差异</summary>
                          {r.cacheChanges.map((text) => (
                            <small key={text}>{text}</small>
                          ))}
                        </details>
                      )}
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
                <th>{basis ? '输入 / 输出或按次' : '输入 / 输出'}</th>
                <th>缓存读 / 写</th>
                <th>{basis ? '建议售价 · 同单位' : '建议售价 · 输入 / 输出'}</th>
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
                    <td
                      data-name={q.fixed ? '按次' : '输入 / 输出'}
                      title={q.fixed ? 'USD / 次' : each(q) + ' USD / token'}
                    >
                      {q.formula
                        ? q.formula.conditions?.length + ' 个条件'
                        : q.fixed
                          ? (q.each || '—') + ' / 次'
                          : pair(q.input, q.output)}
                    </td>
                    <td
                      data-name="缓存读 / 写"
                      title={
                        !q.fixed && (!q.read || !q.write) ? '缓存报价不完整，缺失项不代表零价' : undefined
                      }
                    >
                      {q.fixed ? '—' : pair(q.read, q.write)}
                    </td>
                    <td data-name="建议售价">
                      {after ? (
                        q.fixed ? (
                          after.each + ' / 次'
                        ) : (
                          pair(after.input, after.output)
                        )
                      ) : canEstimate(q) && bps ? (
                        <small className="quote-warning">售价超限</small>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <div>
                        {trialButton(q)}
                        {target && (!basis || canEstimate(q)) && (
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
            <small>
              「—」表示未提供或不适用。
              {basis ? '按次单价为 USD / 次，其他为 USD / 百万 tokens。' : '单价为 USD / 百万 tokens。'}
            </small>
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
  const [chosen, select] = useState<Catalog | null>(null)
  const reset = () => {
    set(null)
    select(null)
  }
  if (!loaded) return <QuoteSource loaded={set} close={close} />
  if (loaded.catalog.migration && !chosen)
    return <MigrationSetup source={loaded.catalog} back={reset} close={close} done={select} />
  return (
    <Compare
      loaded={chosen ? { ...loaded, catalog: chosen } : loaded}
      replace={reset}
      close={close}
      changeBasis={() => select(null)}
    />
  )
}
