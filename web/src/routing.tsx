import { useState, useEffect, useId } from 'react'
import {
  Check,
  Gauge,
  RotateCcw,
  Sparkles,
  Timer,
  Waypoints,
  Wifi,
  WifiOff,
  Coins,
  type LucideIcon,
  RefreshCw,
  Route,
} from 'lucide-react'
import { useSite, api, errorText } from './brain'
import { policies, options, money, number, type Model, type Tuning, type Metric } from './data'
import {
  art,
  cx,
  vars,
  B,
  Box,
  PageTitle,
  Row,
  Label,
  Select,
  IconBtn,
  Hint,
  Field,
  Toggle,
  Empty,
  Overlay,
  Pair,
} from './ui'
import { Crystal, tilt } from './visual'
import { Input, LoadState } from './common'
import { Publisher } from './prices'
import { duration } from './model-rank-metrics'
type Ranked = {
  channel: string
  name: string
  upstream: string
  priority: number
  weight: number
  metrics: Metric
  score: number
  finishMs: number | null
  horizon: { tokens: number; samples: number; p75: number | null } | null
  flags: string[]
  cold: boolean
  reason: string | null
  estimate: number | null
  inFlight: number
  rpm: number
  tpm: number
}
type Result = {
  selected: string | null
  policy: string
  rows: Ranked[]
  continuity?: { state: string; message: string } | null
}
const choices: [string, string, string, LucideIcon][] = [
  ['adaptive', '智能优选', '综合生成耗时与负载', Sparkles],
  ['latency', '低延迟', '更快收到首字', Timer],
  ['throughput', '高速度', '优先长文生成速度', Gauge],
  ['economy', '低成本', '按预估采购价选择', Coins],
]
const summary = (row: Ranked, stream: boolean) => {
  const { ttft, response, tps } = row.metrics
  if (stream && row.finishMs != null && row.horizon)
    return `预计 ${duration(row.finishMs)}` + (tps != null ? ` · ${Math.round(tps)} t/s` : '')
  const ms = stream ? ttft : response
  return (
    (ms != null ? Math.round(ms) + ' ms' : '待采样') +
    (stream && tps != null ? ' · ' + Math.round(tps) + ' t/s' : '')
  )
}
function Limit({
  label,
  value,
  unit,
  min,
  max,
  step,
  set,
}: {
  label: string
  value: number
  unit: string
  min: number
  max: number
  step: number
  set: (n: number) => void
}) {
  return (
    <div className="range-limit">
      <div>
        <span>{label}</span>
        <b>
          {number(value)} {unit}
        </b>
      </div>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={number(value) + unit}
        onChange={(e) => set(Number(e.target.value))}
        disabled={max <= min}
        style={vars({ '--pct': ((value - min) / Math.max(1, max - min)) * 100 + '%' })}
      />
    </div>
  )
}

function Diagram({
  result,
  model,
  stream,
  down,
  setDown,
}: {
  result: Result
  model: Model
  stream: boolean
  down: string[]
  setDown: (id: string) => void
}) {
  const [focus, inspect] = useState('')
  const pool = result.rows
    .map((r) => ({ ...r, id: r.channel }))
    .sort(
      (a, b) =>
        model.lanes!.findIndex((l) => l.channel === a.id) - model.lanes!.findIndex((l) => l.channel === b.id),
    )
  const actual = pool.find((l) => l.id === result.selected),
    selected = pool.find((l) => l.id === focus) || actual || pool[0]
  const id = useId().replaceAll(':', '')
  const count = pool.length || 1
  return (
    <div className="route-lab">
      <div className="network-board" style={vars({ '--size': Math.max(298, 75 * count) + 'px' })}>
        <div className="network-source" {...tilt()}>
          <img src={art.weave} aria-hidden="true" alt="" />
          <Crystal />
          <b>NiceAPI</b>
          <small>{policies[result.policy]}</small>
        </div>
        <svg className="network-links" viewBox="0 0 280 300" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={'c' + id}>
              <stop stopColor="#7176fc" />
              <stop offset="1" stopColor="#355bff" />
            </linearGradient>
          </defs>
          {pool.map((line, i) => {
            const active = line.id === actual?.id,
              broken = down.includes(line.id),
              chosen = line.id === selected?.id
            const y = (300 * (i + 0.5)) / count
            const path = `M1 150 C120 150 143 ${y} 279 ${y}`
            return (
              <g key={line.id}>
                {active &&
                  [-9, -6, 6, 9].map((offset) => (
                    <path
                      key={offset}
                      d={`M1 150 C119 ${150 + offset * 3} 149 ${y + offset * 2} 279 ${y}`}
                      fill="none"
                      stroke={'url(#c' + id + ')'}
                      opacity=".2"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                <path
                  d={path}
                  stroke={
                    broken
                      ? '#fb8b51'
                      : active
                        ? 'url(#c' + id + ')'
                        : chosen
                          ? 'var(--blue)'
                          : 'var(--ghost)'
                  }
                  strokeDasharray={broken ? '4 4' : ''}
                  opacity={active || broken ? 1 : 0.54}
                  strokeWidth={active ? 2.6 : 1.1}
                  vectorEffect="non-scaling-stroke"
                  fill="none"
                />
                {active && (
                  <path
                    d={path}
                    stroke="#ff904f"
                    strokeDasharray="1.65 105"
                    pathLength="100"
                    strokeWidth="6"
                    strokeLinecap="round"
                    fill="none"
                    className="route-dash"
                  />
                )}
              </g>
            )
          })}
        </svg>
        <div className="network-nodes">
          {pool.map((l) => {
            const active = l.id === actual?.id,
              t = l,
              failed = down.includes(l.id)
            return (
              <div
                key={l.id}
                className={cx(
                  'network-node',
                  active && 'chosen-line',
                  failed && 'broken-line',
                  !!t.reason && !failed && 'offline',
                  selected?.id === l.id && 'investigate',
                )}
              >
                <button onClick={() => inspect(l.id)} title={'查看 ' + l.name + ' 的选线依据'}>
                  <i />
                  <div>
                    <b>{l.name}</b>
                    <span>{failed ? '模拟断开' : t.reason || summary(t, stream)}</span>
                  </div>
                  {active && <Check size={15} />}
                </button>
                <IconBtn
                  label={(failed ? '恢复 ' : '模拟断开 ') + l.name}
                  icon={failed ? WifiOff : Wifi}
                  size={15}
                  onClick={() => setDown(l.id)}
                />
              </div>
            )
          })}
        </div>
      </div>

      <div className="route-result" aria-live="polite">
        {actual ? (
          <div className="meta">
            <span className="tile tile-blue">
              <Waypoints size={18} />
            </span>
            <div className="flex-1 min-w-0">
              <b>预计选择 {actual.name}</b>
              <small className="live-clip">
                {actual.flags.join('、') ||
                  (actual.cold ? '样本不足，正按冷启动规则选线' : summary(actual, stream))}
              </small>
            </div>
            <Label tone={down.length ? 'orange' : 'green'}>{down.length ? '故障演练' : '预演结果'}</Label>
          </div>
        ) : (
          <Hint tone="orange">当前没有可用线路，请检查阈值、并发和渠道设置。</Hint>
        )}
      </div>
      {selected && (
        <div className="node-notes">
          <h3>
            {selected.name} · {selected.upstream}
          </h3>
          <p>
            {down.includes(selected.id)
              ? '已在预演中断开'
              : selected.reason ||
                selected.flags.join('，') ||
                (selected.cold ? '最近样本不足，暂不以服务阈值淘汰' : '可参与本次选线')}
            。优先级 {selected.priority}，权重 {selected.weight}。
          </p>
          <div className="route-kpis">
            <Pair k="采样量" v={selected.metrics.samples + ' 笔'} />
            <Pair
              k="失败率"
              v={selected.metrics.samples ? Math.round(selected.metrics.errorRate * 100) / 100 + '%' : '—'}
            />
            <Pair k="进行中" v={selected.inFlight + ' 笔'} />
            <Pair k="预计采购" v={money(selected.estimate, 8)} />
            {selected.horizon && (
              <>
                <Pair
                  k="首字 P90"
                  v={selected.metrics.ttft == null ? '—' : duration(selected.metrics.ttft)}
                />
                <Pair k="预计完成" v={selected.finishMs == null ? '—' : duration(selected.finishMs)} />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
const adaptive = (id: string) => choices.some((c) => c[0] === id)
function Lab({ model: m }: { model: Model }) {
  const { s, workspace, pop } = useSite(),
    [policy, choose] = useState(m.policy || 'adaptive'),
    [tuning, tune] = useState<Tuning>(m.tuning || {})
  const realtime = m.kind === 'realtime'
  const timed = ['chat', 'responses', 'completion'].includes(m.kind)
  const policyList = Object.fromEntries(
    Object.entries(policies).filter(([key]) => key !== 'throughput' || timed),
  )
  const maxLength = Math.max(1, m.maxOutput || 4096)
  const [down, exclude] = useState<string[]>([]),
    [stream, mode] = useState(realtime || timed),
    [attempts, tries] = useState(m.attempts || 2)
  const [input, tokens] = useState(realtime ? '0' : '1000'),
    [output, limit] = useState(timed ? String(Math.min(300, maxLength)) : '0'),
    [seed, setSeed] = useState('studio-1'),
    [previous, setPrevious] = useState('')
  const [result, show] = useState<Result | null>(null),
    [error, fail] = useState(''),
    [tick, bump] = useState(0),
    [loading, pending] = useState(false),
    [submit, open] = useState(false)
  const adaptiveText = timed && policy === 'adaptive'
  const memory = adaptiveText && (tuning.sessionMinutes || 0) > 0
  const laneOptions = Object.fromEntries(
    (m.lanes || []).map((l) => [l.channel, s.channels.find((c) => c.id === l.channel)?.name || l.upstream]),
  )
  const several = Object.keys(laneOptions).length > 1
  const selected = result?.rows.find((row) => row.channel === result.selected)
  const horizon = selected?.horizon
  const change = (v: Tuning) => tune({ ...tuning, ...v })
  const pick = (id: string) => workspace('routing/' + encodeURIComponent(id))
  const flip = (id: string) => exclude(down.includes(id) ? down.filter((x) => x !== id) : [...down, id])
  const changed =
    policy !== m.policy ||
    attempts !== m.attempts ||
    JSON.stringify(tuning) !== JSON.stringify(m.tuning || {})
  useEffect(() => {
    const ctl = new AbortController()
    if (timed && (!/^[1-9]\d*$/.test(output) || Number(output) > maxLength)) {
      fail(`预演输出需在 1 至 ${number(maxLength)} 之间`)
      pending(false)
      return
    }
    pending(true)
    const timer = window.setTimeout(() => {
      api<Result>(
        'models/simulate',
        {
          model: m.id,
          policy,
          tuning,
          stream,
          sample: { input: Number(input), output: Number(output) },
          exclude: down,
          session: seed,
          previousLane: (memory && previous) || undefined,
        },
        ctl.signal,
      )
        .then((data) => {
          if (!ctl.signal.aborted) {
            show(data)
            fail('')
          }
        })
        .catch((e) => {
          if (!ctl.signal.aborted) fail(errorText(e))
        })
        .finally(() => {
          if (!ctl.signal.aborted) pending(false)
        })
    }, 165)
    return () => {
      clearTimeout(timer)
      ctl.abort()
    }
  }, [m.id, policy, tuning, stream, input, output, down, seed, previous, memory, tick, timed, maxLength])
  return (
    <>
      <PageTitle
        title="智能路由"
        sub="按模型选择路由策略，用最新样本预演上游选择。模拟断开仅对当前预演有效。"
        action={
          <>
            <B icon={Route} variant="border" onClick={() => pop('editModel', m.name)}>
              管理线路
            </B>
            <B disabled={loading || !changed || !!error} onClick={() => open(true)}>
              检查并发布
            </B>
          </>
        }
      />
      <div className="routing-layout">
        <div className="stack">
          <Box title="选线策略" action={<Label>版本 {m.version}</Label>}>
            <div className="live-pad stack pt-0">
              <Field label="当前模型">
                <Select label="当前模型" options={options(s.models)} value={m.id} onChange={pick} />
              </Field>
              <div className="route-modes">
                {choices
                  .filter(([k]) => k in policyList)
                  .map(([k, title, sub, Icon]) => (
                    <button key={k} aria-pressed={k === policy} onClick={() => choose(k)}>
                      <Icon size={17} />
                      <div>
                        <b>{title}</b>
                        <small>
                          {k === 'latency' && !timed
                            ? realtime
                              ? '更快建立会话'
                              : '更快完成请求'
                            : k === 'adaptive' && !timed
                              ? '综合延迟、负载与失败率'
                              : sub}
                        </small>
                      </div>
                    </button>
                  ))}
              </div>
              <Select label="全部路由策略" value={policy} options={policyList} onChange={choose} />
              {timed && policy === 'adaptive' && (
                <Row
                  name="学习常用输出长度"
                  desc="按最近约四分之三的流式回答都能满足的长度估算耗时。仅用于选路，输出上限和预扣不变。"
                  side={
                    <Toggle
                      label="学习常用输出长度"
                      on={!!tuning.learnOutput}
                      change={(learnOutput) => change({ learnOutput })}
                    />
                  }
                />
              )}
              {adaptiveText && (
                <div className="route-keep">
                  <Row
                    name="同一会话优先沿用线路"
                    desc={
                      several
                        ? '线路健康且表现接近时尽量复用，增加缓存命中机会。'
                        : '只有一条线路，接入更多线路后才有切换空间。'
                    }
                    side={
                      <Toggle
                        label="同一会话优先沿用线路"
                        on={memory}
                        change={(yes) => change({ sessionMinutes: yes ? 15 : 0 })}
                      />
                    }
                  />
                  {memory && (
                    <div className="route-memory">
                      <Limit
                        label="成功后记住线路"
                        unit="分钟"
                        min={1}
                        max={120}
                        step={1}
                        value={tuning.sessionMinutes || 15}
                        set={(sessionMinutes) => change({ sessionMinutes })}
                      />
                      <Limit
                        label="允许评分差距"
                        unit="%"
                        min={0}
                        max={50}
                        step={1}
                        value={tuning.sessionSlack ?? 12}
                        set={(sessionSlack) => change({ sessionSlack })}
                      />
                      <p>
                        只在同优先级内生效。外部客户端用 <code>X-NiceAPI-Session</code>{' '}
                        标识会话。模型体验自动设置。
                      </p>
                    </div>
                  )}
                </div>
              )}
              {adaptive(policy) ? (
                <Row
                  name="允许调用者选择偏好"
                  desc="仍受当前阈值和项目授权约束。"
                  side={
                    <Toggle
                      label="允许路由偏好"
                      on={!!tuning.allowPreference}
                      change={(allowPreference) => change({ allowPreference })}
                    />
                  }
                />
              ) : (
                <Hint>预演按固定样本计算。实际请求会按权重或会话标识分流。</Hint>
              )}
            </div>
          </Box>
          <Box title="服务目标" sub="按近期样本判断。优先满足目标，再比较优先级与评分。">
            <div className="live-pad stack pt-0">
              <Limit
                label={realtime ? '建连耗时 P90' : stream ? '首字延迟 P90' : '响应耗时 P90'}
                min={0}
                max={Math.max(tuning.maxLatency || 0, 5000)}
                step={10}
                unit="ms"
                value={tuning.maxLatency ?? 1800}
                set={(maxLatency) => change({ maxLatency })}
              />
              {timed && (
                <Limit
                  label="生成速率中位数"
                  min={0}
                  max={Math.max(tuning.minSpeed || 0, 160)}
                  step={1}
                  unit="tokens/s"
                  value={tuning.minSpeed ?? 20}
                  set={(minSpeed) => change({ minSpeed })}
                />
              )}
              <Limit
                label="最高失败率"
                min={0}
                max={100}
                step={1}
                unit="%"
                value={tuning.maxError ?? 15}
                set={(maxError) => change({ maxError })}
              />
              <Field label="不满足目标时">
                <Select
                  label="降级策略"
                  value={tuning.fallback || 'best'}
                  onChange={(fallback) => change({ fallback })}
                  options={{ best: '仍提供服务，选择表现最好的线路', strict: '严格限制，排除不达标的线路' }}
                />
              </Field>
            </div>
          </Box>
        </div>
        <div className="stack min-w-0">
          <Box
            title="选线预演"
            extra="map-box"
            sub="点击线路查看原因，点击信号图标模拟故障。"
            action={<IconBtn label="更新样本" icon={RefreshCw} onClick={() => bump(tick + 1)} />}
          >
            <div className="test-top">
              <span>{loading ? '正在计算…' : '不发送上游请求 · 不产生费用'}</span>
              {down.length ? (
                <B variant="soft" icon={RotateCcw} size="sm" onClick={() => exclude([])}>
                  全部恢复
                </B>
              ) : (
                <Label>{policies[policy]}</Label>
              )}
            </div>
            {timed && stream && policy === 'adaptive' && (
              <div className="route-modeling">
                <div className="route-range">
                  <Limit
                    label="预演输出上限"
                    unit="tokens"
                    value={Math.min(maxLength, Math.max(1, Number(output) || 1))}
                    min={1}
                    max={maxLength}
                    step={1}
                    set={(n) => limit(String(n))}
                  />
                  <div className="route-picks">
                    {[...new Set([32, 256, 1024, 4096, maxLength].filter((n) => n <= maxLength))].map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={n === Number(output)}
                        onClick={() => limit(String(n))}
                      >
                        {number(n)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="route-forecast" aria-live="polite">
                  <b>
                    {loading
                      ? '正在计算…'
                      : selected?.finishMs != null
                        ? '预计完成 ' + duration(selected.finishMs)
                        : '缺少完整样本'}
                  </b>
                  <span>
                    {tuning.learnOutput
                      ? horizon?.p75 != null
                        ? `近期 ${horizon.samples} 笔 · P75 为 ${number(horizon.p75)}`
                        : `样本 ${horizon?.samples ?? 0} / ${Math.max(3, tuning.minSamples ?? 3)}，暂按上限`
                      : '首字 P90 + 后续生成时间'}
                  </span>
                  {horizon && <span>本次按 {number(horizon.tokens)} tokens 选路</span>}
                </div>
              </div>
            )}
            {memory && several && (
              <div className="route-last">
                <span>上次线路</span>
                <Select
                  label="模拟上次线路"
                  value={previous || 'none'}
                  onChange={(id) => setPrevious(id === 'none' ? '' : id)}
                  options={{ none: '新会话', ...laneOptions }}
                />
                <small aria-live="polite">
                  {loading
                    ? '正在计算…'
                    : previous
                      ? result?.continuity?.message || '请选择有效线路'
                      : '选择上次线路，查看是否沿用'}
                </small>
              </div>
            )}
            {realtime && (
              <div className="route-realtime">
                <Hint>按建连速度选择实时线路。只在会话建立前切换，连接后不重发语音。</Hint>
              </div>
            )}
            {error ? (
              <LoadState error={error} retry={() => bump(tick + 1)} />
            ) : result ? (
              <Diagram result={result} model={m} stream={stream} down={down} setDown={flip} />
            ) : (
              <LoadState />
            )}
            {(!realtime || policy === 'sticky') && (
              <details className="live-detail route-options">
                <summary>预演请求参数</summary>
                <div className="stack">
                  {!realtime && (
                    <div className="live-fields">
                      <Input
                        label="示例输入"
                        type="number"
                        v={input}
                        min={0}
                        max={10000000}
                        change={tokens}
                      />
                      {timed && (
                        <Input
                          label="示例输出"
                          type="number"
                          v={output}
                          min={1}
                          max={maxLength}
                          change={limit}
                        />
                      )}
                    </div>
                  )}
                  {timed && (
                    <Row name="流式响应" side={<Toggle label="流式响应" on={stream} change={mode} />} />
                  )}
                  {policy === 'sticky' && <Input label="会话标识" v={seed} change={setSeed} />}
                </div>
              </details>
            )}
          </Box>
          <Box title="故障切换" sub="仅在安全条件下切换。已输出正文时不会自动重发。">
            <div className="live-pad stack pt-0">
              <div className="live-fields">
                <Input
                  label="最多尝试次数"
                  type="number"
                  min={1}
                  max={8}
                  v={attempts}
                  change={(v) => tries(Number(v))}
                />
                {m.kind === 'chat' && (
                  <Input
                    label="首字等待 · ms"
                    type="number"
                    min={0}
                    max={120000}
                    v={tuning.firstContentMs ?? 0}
                    change={(v) => change({ firstContentMs: Number(v) })}
                  />
                )}
              </div>
              {['chat', 'responses', 'completion'].includes(m.kind) && (
                <Field
                  label="上游返回空结果"
                  hint="空结果不向用户扣费。已发送内容、工具请求、续接或明确拦截时不重试。"
                >
                  <Select
                    label="空结果处理"
                    value={tuning.emptyReply || 'stop'}
                    options={{ stop: '停止并提示用户', retry: '在尝试次数内切换到备用线路' }}
                    onChange={(v) => change({ emptyReply: v === 'retry' ? 'retry' : 'stop' })}
                  />
                </Field>
              )}
              <details className="live-detail">
                <summary>高级采样设置</summary>
                <div className="live-fields">
                  {(
                    [
                      ['minSamples', '最少样本数', 1, 40, 3],
                      ['window', '时间窗口 · 秒', 60, 86400, 900],
                      ['explore', '冷启动探索 · %', 0, 25, 3],
                    ] as const
                  ).map(([key, label, min, max, value]) => (
                    <Input
                      key={key}
                      label={label}
                      type="number"
                      min={min}
                      max={max}
                      v={tuning[key] ?? value}
                      change={(v) => change({ [key]: Number(v) })}
                    />
                  ))}
                </div>
              </details>
            </div>
          </Box>
        </div>
      </div>
      {submit && (
        <Overlay close={() => open(false)} title="发布路由设置" subtitle={m.name} width={520}>
          <Publisher
            models={[{ ...m, policy, tuning, attempts }]}
            reason="调整路由策略"
            finish={() => open(false)}
          >
            <Pair k="路由策略" v={policies[policy]} />
            <Pair k="最多尝试" v={attempts + ' 次'} />
            <Pair
              k={timed ? '延迟与生成速率' : realtime ? '建连延迟' : '响应耗时'}
              v={
                (tuning.maxLatency ?? 1800) + ' ms' + (timed ? ' · ' + (tuning.minSpeed ?? 20) + ' t/s' : '')
              }
            />
            {timed && policy === 'adaptive' && (
              <Pair
                k="预计输出长度"
                v={tuning.learnOutput ? '跟随近期流式输出 P75' : '按请求上限，最多 2,048 tokens'}
              />
            )}
            {adaptiveText && (
              <Pair
                k="沿用上次线路"
                v={
                  memory
                    ? (tuning.sessionMinutes || 15) + ' 分钟 · 评分容差 ' + (tuning.sessionSlack ?? 12) + '%'
                    : '关闭'
                }
              />
            )}
            <Hint>模拟故障和上次线路只用于预演。配置生效后，仅影响新请求。</Hint>
          </Publisher>
        </Overlay>
      )}
    </>
  )
}
export function Routing() {
  const { s, target, workspace } = useSite()
  const m = s.models.find((m) => encodeURIComponent(m.name) === target) || s.models[0]
  return m ? (
    <Lab model={m} key={m.name + ':' + m.version} />
  ) : (
    <Empty
      title="接入第一个模型后即可设置路由"
      action={<B onClick={() => workspace('models')}>模型管理</B>}
    />
  )
}
