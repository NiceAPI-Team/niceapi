import { lazy, Suspense, useState } from 'react'
import {
  ArrowRight,
  Check,
  Columns2,
  ChartNoAxesCombined,
  ChevronDown,
  Filter,
  Star,
  X,
  Plus,
  Zap,
  Clock3,
  SlidersHorizontal,
  Timer,
  BookOpen,
} from 'lucide-react'
import { useSite, useAction, api, useLoad } from './brain'
import { agreementAmount, fmt, number, type Model, unitName } from './data'
import { B, Logo, cx, Select, SearchBox, Empty, IconBtn, Hint } from './ui'
import { Signal, CopyAction, baseURL, ModelActions } from './connect'
import { tilt } from './visual'
import { forecastLengths, outputLength, type Metric, type Ranking } from './model-rank-metrics'
const Compare = lazy(() => import('./model-compare'))
const ModelRank = lazy(() => import('./model-rank'))
const rankOptions: Record<Metric, string> = {
  finish: '预计完成耗时',
  first: '按首字耗时',
  speed: '按生成速度',
  success: '按成功率',
  calls: '项目常用',
}

export type Measure = {
  name: string
  requests: number
  success: number
  first: number | null
  p95: number | null
  speed: number | null
  streams: number
  decoded: number
  trend: number[]
}
type Report = { days: number; items: Measure[]; truncated: boolean }
export const timed = (m: Model) => ['chat', 'responses', 'completion'].includes(m.kind)
export const reliability = (v: Measure) =>
  ((v.success / v.requests) * 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + '%'
export function Trend({ series }: { series: number[] }) {
  if (series.length < 3) return null
  const lo = Math.min(...series),
    span = Math.max(1, Math.max(...series) - lo)
  const path = series
    .map(
      (n, i) =>
        (i ? 'L' : 'M') +
        ((i * 94) / (series.length - 1)).toFixed(1) +
        ' ' +
        (21 - (17 * (n - lo)) / span).toFixed(1),
    )
    .join(' ')
  return (
    <svg aria-hidden="true" className="market-trend" viewBox="-2 0 100 25">
      <path d={path + ' L94 25 H0 Z'} fill="currentColor" opacity=".08" />
      <path d={path} stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" fill="none" />
      <circle fill="#ff8840" cx="94" cy={21 - (17 * (series.at(-1)! - lo)) / span} r="2.3" />
    </svg>
  )
}

function Rate({ m }: { m: Model }) {
  const r = m.applied
  if (r.mode === 'free')
    return (
      <span className="catalog-rates">
        <span className="free-rate">
          <Check size={14} />
          免费
        </span>
        <small>{m.type}</small>
      </span>
    )
  if (r.mode === 'tokens')
    return (
      <span className="catalog-rates">
        <span>
          输入 <b>{fmt(agreementAmount(r, r.input))}</b>
        </span>
        <span>
          输出 <b>{fmt(agreementAmount(r, r.output))}</b>
        </span>
        <small>/ 百万 tokens</small>
      </span>
    )
  return (
    <span className="catalog-rates">
      <span>
        {m.kind === 'realtime' ? '每会话' : r.mode === 'request' ? '每次' : '每' + unitName(r)}{' '}
        <b>{fmt(m.input)}</b>
        {r.mode === 'variants' ? ' 起' : ''}
      </span>
    </span>
  )
}
function Card({
  model: m,
  ms,
  picked,
  pick,
  favorite,
  star,
}: {
  model: Model
  ms?: Measure
  picked: boolean
  pick: () => void
  favorite: boolean
  star?: () => void
}) {
  const { pop } = useSite()
  const rate = m.applied
  const labels = [...(m.card?.tags || [])]
  if (m.kind === 'realtime') labels.unshift('WebSocket', '120 秒内 · 最多 8 次回复')
  if (!labels.length && timed(m))
    labels.push(m.contextLimit ? number(m.contextLimit) + ' 上下文' : '输出上限 ' + number(m.maxOutput))
  if (m.priceWindow) labels.unshift(m.priceWindow === 'peak' ? '高峰价' : '低峰价')
  else if (rate.tier) labels.push('阶梯价')
  if (rate.batch) labels.push('批量优惠')
  if (rate.agreement) labels.unshift('协议价 · ' + rate.agreement.bps / 100 + '%')
  const offline = m.available === false
  return (
    <article className={cx('catalog-card', 'market-card', picked && 'is-picked', offline && 'is-offline')}>
      <button
        className="catalog-open"
        type="button"
        onClick={() => pop('model', m.id)}
        aria-label={'查看模型详情 ' + m.name}
      >
        <span className="catalog-id">
          <Logo name={m.logo} size={34} />
          <span>
            <strong title={m.id}>{m.name}</strong>
            <small>
              {m.vendor}
              <i />
              {m.type}
              {offline && ' · 暂不可用'}
            </small>
          </span>
        </span>
        {m.card?.description && <span className="market-description">{m.card.description}</span>}
        <span className="model-tags">
          {m.card?.featured && <span className="suggested">推荐</span>}
          {labels.slice(0, 3).map((tag, i) => (
            <span key={i}>{tag}</span>
          ))}
        </span>
        {ms && (
          <span
            className="market-speed"
            title={`项目近期 ${ms.requests} 次调用 · 成功率 ${reliability(ms)} · 曲线为最近最多 24 次成功流式请求的首字耗时`}
          >
            {ms.first != null ? (
              <>
                <span>
                  <Clock3 size={14} />
                  <b>{number(ms.first)}</b> ms
                </span>
                {ms.speed != null && (
                  <span>
                    <Zap size={14} />
                    <b>{number(ms.speed)}</b> t/s
                  </span>
                )}
                <Trend series={ms.trend} />
              </>
            ) : (
              <span>
                {ms.requests} 次调用 · {reliability(ms)} 成功
              </span>
            )}
          </span>
        )}
        <Rate m={m} />
      </button>
      <div className="market-tools">
        {star && (
          <button
            className="market-star"
            title={favorite ? '取消收藏' : '收藏'}
            aria-label={'收藏 ' + m.name}
            aria-pressed={favorite}
            onClick={star}
          >
            <Star size={16} />
          </button>
        )}
        <button
          className="market-check"
          title={picked ? '移出对比' : '加入对比'}
          aria-label={'对比 ' + m.name}
          aria-pressed={picked}
          onClick={pick}
        >
          {picked ? <Check size={15} /> : <Plus size={15} />}对比
        </button>
      </div>
      <ModelActions model={m} />
    </article>
  )
}

export function Market({ outside = false }: { outside?: boolean }) {
  const { s, profile, note, go, epoch } = useSite()
  const { busy, run } = useAction()
  const [q, query] = useState(''),
    [kind, type] = useState(''),
    [sort, order] = useState(''),
    [fav, favorites] = useState(false)
  const [advanced, expand] = useState(false),
    [rate, mode] = useState(''),
    [vendor, brand] = useState(''),
    [available, usable] = useState(false),
    [size, limit] = useState(''),
    [range, time] = useState('7d')
  const [tray, select] = useState<string[]>([]),
    [open, show] = useState(false)
  const [board, toggleBoard] = useState(false)
  const [ranking, setRanking] = useState<Ranking>({ metric: 'finish', ascending: true })
  const showRank = board && !outside
  const rankBy = (metric: Metric, toggle = true) =>
    setRanking({
      metric,
      ascending:
        toggle && ranking.metric === metric ? !ranking.ascending : metric === 'first' || metric === 'finish',
    })
  const stats = useLoad<Report>(
    outside ? null : 'market?project=' + encodeURIComponent(s.project) + '&range=' + range,
    epoch,
  )
  const scores = new Map(stats.data?.items.map((v) => [v.name, v]))
  const picked = tray.flatMap((id) => s.models.filter((m) => m.id === id))
  const add = (m: Model) => {
    if (tray.includes(m.id)) select(tray.filter((id) => id !== m.id))
    else if (picked.length >= 4) note('最多同时比较 4 个模型，请先移出一个。')
    else select([...picked.map((m) => m.id), m.id])
  }
  const addPair = (models: Model[]) => {
    const ids = new Set(picked.map((m) => m.id))
    for (const m of models) ids.add(m.id)
    if (ids.size > 4) return note('最多同时比较 4 个模型，请先移出一款。')
    if (ids.size === picked.length) show(true)
    else select([...ids])
  }
  const save = (id: string) => {
    if (!busy)
      void run(async () => {
        await api('profile', {
          version: profile.version,
          favorites: profile.favorites.includes(id)
            ? profile.favorites.filter((v) => v !== id)
            : [...profile.favorites, id],
        })
      })
  }
  const types = Object.fromEntries(s.models.map((m) => [m.kind, m.type]))
  const vendors = Object.fromEntries(s.models.map((m) => [m.vendor, m.vendor]))
  const words = q.trim().toLowerCase().split(/\s+/)
  const filterCount = [vendor, rate, available, size].filter(Boolean).length
  const reset = () => {
    query('')
    type('')
    brand('')
    mode('')
    usable(false)
    limit('')
    favorites(false)
    order('')
    rankBy('finish', false)
  }
  const score = (m: Model) => {
    const v = scores.get(m.id)
    if (m.available === false) return 1e18
    switch (sort) {
      case 'price':
        return m.applied.mode === 'free' ? -1 : m.applied.mode === 'tokens' ? m.input : 1e12
      case 'window':
        return -(m.contextLimit || 0)
      case 'first':
        return v?.first ?? 1e12
      case 'speed':
        return -(v?.speed ?? -1)
      case 'calls':
        return -(v?.requests || 0)
      default:
        return m.card?.featured ? -1 : 0
    }
  }
  const list = s.models
    .filter(
      (m) =>
        m.enabled &&
        (!kind || kind === m.kind) &&
        (!fav || profile.favorites.includes(m.id)) &&
        (!available || m.available !== false) &&
        (!rate || m.applied.mode === rate) &&
        (!vendor || m.vendor === vendor) &&
        (!size || (m.contextLimit || 0) >= Number(size)) &&
        words.every((w) =>
          [m.name, m.vendor, m.type, m.card?.description, ...(m.card?.tags || [])]
            .join(' ')
            .toLowerCase()
            .includes(w),
        ),
    )
    .sort((a, b) => score(a) - score(b))
  const [page, setPage] = useState({ key: '', n: 24 })
  const key = JSON.stringify([q, kind, fav, available, rate, vendor, size, showRank ? ranking : sort, range])
  const [custom, changeOutput] = useState<{ max: number; value: string }>()
  const bounds = forecastLengths(showRank ? list : [], scores)
  const rawLength = custom?.max === bounds.max ? custom.value : bounds.initial
  const length = outputLength(rawLength)
  const count = page.key === key ? page.n : 24
  const all = s.models.filter((m) => m.enabled)
  const metrics: Record<string, string> = outside
    ? {}
    : { first: '首字更快', speed: '生成更快', calls: '项目常用' }
  const caption = outside ? '复制地址接入应用，或勾选模型比较费用。' : '按项目表现选模型，最多对比 4 款。'
  return (
    <section className={cx('market', outside && 'market-guest', picked.length > 0 && 'with-tray')}>
      <header className="market-banner" {...tilt()}>
        <div>
          <h1>模型广场</h1>
          <p>{caption}</p>
        </div>
        <div className="market-art">
          <Signal />
          <i>✦</i>
        </div>
        <div className="market-base">
          <div>
            <span>接口根地址 · Base URL</span>
            <code title={baseURL()}>{baseURL()}</code>
          </div>
          <CopyAction label="复制根地址" text={baseURL()} variant="compact" />
        </div>
      </header>
      <div className="market-filters">
        <SearchBox placeholder="搜索模型、厂商或标签" value={q} onChange={query} />
        <Select label="模型能力" value={kind} options={{ '': '全部能力', ...types }} onChange={type} />
        <Select
          label="排序"
          value={showRank ? ranking.metric : sort}
          options={
            showRank
              ? rankOptions
              : { '': '推荐排序', ...metrics, price: '输入单价更低', window: '上下文更长' }
          }
          onChange={showRank ? (value) => rankBy(value as Metric, false) : order}
        />
        <div>
          {!outside && (
            <button
              className="market-chip"
              aria-pressed={fav}
              title="我的收藏"
              aria-label="我的收藏"
              onClick={() => favorites(!fav)}
            >
              <Star size={16} />
              <span>收藏</span>
            </button>
          )}
          <button
            className="market-chip"
            aria-expanded={advanced}
            aria-label="更多筛选"
            onClick={() => expand(!advanced)}
          >
            <SlidersHorizontal size={16} />
            <span>筛选</span>
            {filterCount > 0 && <small>{filterCount}</small>}
          </button>
        </div>
      </div>
      {advanced && (
        <div className="market-more">
          <Select label="厂商" value={vendor} options={{ '': '所有厂商', ...vendors }} onChange={brand} />
          <Select
            label="计费方式"
            value={rate}
            options={{
              '': '全部价格',
              free: '免费',
              tokens: '按量',
              request: '按次',
              variants: '按规格',
              metered: '按实际数量',
            }}
            onChange={mode}
          />
          <Select
            label="上下文"
            value={size}
            options={{ '': '上下文不限', '8192': '至少 8K', '32768': '至少 32K', '131072': '至少 128K' }}
            onChange={limit}
          />
          <button aria-pressed={available} className="market-chip" onClick={() => usable(!available)}>
            <Filter size={14} />
            仅可用
          </button>
          <B variant="ghost" onClick={reset}>
            重置
          </B>
        </div>
      )}
      <div className="market-meta">
        <strong>{list.length} 款模型</strong>
        <span>
          {list.length === all.length ? new Set(all.map((m) => m.vendor)).size + ' 家厂商' : '已筛选'}
        </span>
        {!outside && (
          <button
            type="button"
            className="market-rank-toggle"
            aria-label="项目模型榜"
            aria-expanded={showRank}
            aria-controls={showRank && list.length ? 'market-project-rank' : undefined}
            title={showRank ? '收起榜单，查看卡片' : '按项目表现挑选模型'}
            onClick={() => toggleBoard(!board)}
          >
            <ChartNoAxesCombined size={15} />
            项目模型榜
            <ChevronDown size={13} />
          </button>
        )}
        {!outside ? (
          <details className="market-info">
            <summary>
              <Timer size={14} />
              {s.demo ? '模拟数据' : '项目实测'} ·{' '}
              {range === '7d' ? '近 7 天' : range === '30d' ? '近 30 天' : '近 24 小时'}
            </summary>
            <div>
              <Select
                label="数据范围"
                value={range}
                options={{ '24h': '近 24 小时', '7d': '近 7 天', '30d': '近 30 天' }}
                onChange={time}
              />
              <p>
                时钟为成功流式请求的首字中位数，闪电为生成速度中位数，曲线展示最近 24
                次首字耗时。仅统计本项目，缺少样本时不显示。
              </p>
              {stats.data?.truncated && <p>仅统计最近 10,000 条记录</p>}
            </div>
          </details>
        ) : (
          <button onClick={() => go('docs')}>
            <BookOpen size={14} />
            接入指南
          </button>
        )}
      </div>
      {stats.error && (
        <Hint tone="orange">
          暂时无法获取项目表现。<button onClick={stats.reload}>重新加载</button>
        </Hint>
      )}
      {!list.length ? (
        <Empty
          title={all.length ? '未找到匹配的模型' : '当前没有开放模型'}
          action={
            all.length ? (
              <B variant="border" onClick={reset}>
                清除筛选
              </B>
            ) : null
          }
        />
      ) : showRank ? (
        <section
          id="market-project-rank"
          className="market-rank"
          aria-label="项目模型榜"
          aria-busy={!stats.data && !stats.error}
        >
          {!stats.error && (
            <Suspense
              fallback={
                <div className="rank-loading" role="status">
                  正在载入模型榜…
                </div>
              }
            >
              <ModelRank
                value={rawLength}
                bounds={bounds}
                length={length}
                change={(value) => changeOutput({ max: bounds.max, value })}
                models={list}
                scores={scores}
                tray={tray}
                pick={add}
                pair={addPair}
                star={save}
                order={ranking}
                sort={rankBy}
                count={count}
                ready={Boolean(stats.data)}
                truncated={Boolean(stats.data?.truncated)}
                cards={() => toggleBoard(false)}
              />
            </Suspense>
          )}
        </section>
      ) : (
        <div className="live-grid model-gallery" data-count={list.length}>
          {list.slice(0, count).map((m) => (
            <Card
              key={m.name}
              model={m}
              ms={scores.get(m.id)}
              picked={tray.includes(m.id)}
              pick={() => add(m)}
              favorite={profile.favorites.includes(m.id)}
              star={outside ? undefined : () => save(m.id)}
            />
          ))}
        </div>
      )}
      {list.length > count && (!showRank || list.some((model) => scores.has(model.id))) && (
        <B wide variant="border" onClick={() => setPage({ key, n: count + 24 })}>
          加载更多 · 还有 {list.length - count} 款
        </B>
      )}
      {picked.length > 0 && (
        <aside className="market-tray" aria-label="对比栏">
          <Columns2 size={19} />
          <b>已选 {picked.length} / 4</b>
          <div>
            {picked.map((m) => (
              <button
                type="button"
                key={m.id}
                onClick={() => add(m)}
                title={'移出 ' + m.id}
                aria-label={'移出 ' + m.id}
              >
                <Logo name={m.logo} size={19} />
                <span>{m.id}</span>
                <X size={12} />
              </button>
            ))}
          </div>
          <B end={ArrowRight} onClick={() => show(true)}>
            {picked.length === 1 ? '试算费用' : '开始对比'}
          </B>
          <IconBtn size={16} icon={X} label="清空对比" onClick={() => select([])} />
        </aside>
      )}
      {open && picked.length > 0 && (
        <Suspense fallback={<span role="status">载入中…</span>}>
          <Compare
            defaultOutput={showRank && length && length <= bounds.max ? length : undefined}
            scores={scores}
            models={picked}
            outside={outside}
            close={() => show(false)}
          />
        </Suspense>
      )}
    </section>
  )
}
