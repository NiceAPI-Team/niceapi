import { useState } from 'react'
import { ArrowRight, Plus, Pause, Activity, Play, Settings2, History, PlugZap, RefreshCw } from 'lucide-react'
import { useSite, useLoad, useAction, api } from './brain'
import { type Channel, stamp, decimal, money, options } from './data'
import { Input, LoadState, Form } from './common'
import { B, Box, Field, Select, Toggle, Row, Hint, Overlay, Pair, Label, IconBtn, Empty } from './ui'
import { Choices, Table } from './access'

type PoolView = {
  revision: string
  names: string[]
  exclusions: number
  changes: { name: string; oldWeight: number; weights: number[]; priority: number }[]
}
export function Pool() {
  const { s, popup } = useSite(),
    source = s.channels.find((c) => c.id === popup?.id)
  return source ? <PoolForm source={source} /> : null
}
function PoolForm({ source: c }: { source: Channel }) {
  const { s, dismiss } = useSite(),
    { busy, run } = useAction()
  const related = s.models.filter((m) => m.lanes?.some((l) => l.channel === c.id && l.weight))
  const [mode, pick] = useState(related.length ? 'standby' : 'separate'),
    [models, set] = useState<string[]>([]),
    [enabled, enable] = useState(false)
  const [label, rename] = useState(c.name),
    [amount, count] = useState('1'),
    [plan, show] = useState<PoolView | null>(null)
  const input = {
    mode,
    label,
    version: c.version,
    source: c.id,
    enabled,
    models: mode === 'separate' ? [] : models,
    amount: Number(amount),
  }
  const submit = (d: FormData) =>
    run(
      async () => {
        if (!plan) {
          show(await api<PoolView>('pools/preview', input))
          return
        }
        await api('pools/provision', {
          ...input,
          revision: plan.revision,
          credentials: s.demo ? undefined : d.getAll('secret'),
        })
        dismiss()
      },
      plan ? '上游账号已创建' : '',
      !!plan,
    )
  return (
    <Overlay title="添加同服务商账号" subtitle={c.name + ' · 各账号独立限速、监测与冷却'} sheet width={535}>
      <Form
        onSubmit={submit}
        busy={busy}
        submit={plan ? '确认创建' : '预览影响'}
        disabled={mode !== 'separate' && !models.length}
        secondary={
          plan ? (
            <B variant="border" onClick={() => show(null)}>
              返回修改
            </B>
          ) : null
        }
      >
        {!plan ? (
          <>
            <Hint>
              沿用当前渠道的地址、协议、并发、超时和限速。新账号各自保存凭据，不会放宽已有项目的授权。
            </Hint>
            <Input label="账号名称前缀" required maxLength={80} v={label} change={rename} />
            <div className="live-fields">
              <Input label="新增账号数" type="number" min={1} max={15} required v={amount} change={count} />
              <Field label="使用方式">
                <Select
                  label="使用方式"
                  value={mode}
                  options={{ standby: '备用线路', split: '拆分当前权重', separate: '独立账号' }}
                  onChange={pick}
                />
              </Field>
            </div>
            {mode !== 'separate' && (
              <Field
                label="关联模型"
                hint={
                  mode === 'standby'
                    ? '新账号作为最后一级备用，优先使用现有线路。'
                    : '这些账号共同分摊模板线路的原有权重。'
                }
              >
                <Choices
                  label="关联模型"
                  all="清空"
                  selected={models}
                  options={options(related)}
                  change={set}
                />
              </Field>
            )}
            <Row
              name="创建后立即启用"
              desc="默认先暂停，待管理员确认状态后再启用。"
              side={<Toggle label="创建后立即启用" on={enabled} change={enable} />}
            />
            {mode === 'split' && !enabled && (
              <Hint tone="orange">新账号暂停期间，原线路的权重仍会减少。</Hint>
            )}
          </>
        ) : (
          <>
            <Pair k="上游地址" v={c.url} />
            <Pair k="账号状态" v={enabled ? '启用' : '暂停'} />
            {plan.changes.map((row) => (
              <div key={row.name} className="live-block">
                <b>{row.name}</b>
                <Pair
                  k={mode === 'split' ? '拆分权重' : '新增备用 · 优先级 ' + row.priority}
                  v={
                    <span className="row gap-2">
                      {row.oldWeight}
                      <ArrowRight size={14} />
                      {row.weights.join(' + ')}
                    </span>
                  }
                />
              </div>
            ))}
            {plan.exclusions > 0 && (
              <Hint tone="orange">有 {plan.exclusions} 个项目限定了可用渠道。新账号不会被自动授权。</Hint>
            )}
            {s.demo ? (
              <Hint>演示环境将在本机模拟 {plan.names.join('、')}。</Hint>
            ) : (
              plan.names.map((name) => (
                <Input
                  key={name}
                  label={name + ' · API 密钥'}
                  type="password"
                  name="secret"
                  autoComplete="new-password"
                  required
                  maxLength={8192}
                />
              ))
            )}
          </>
        )}
      </Form>
    </Overlay>
  )
}
type TestOptions = {
  minutes: number
  dailyBudget: number
  dailyRuns: number
  stream: boolean
  participate: boolean
  when: string
  timeout: number
  planned: number
}
type Reading = {
  id: string
  status: string
  started: number
  error: string | null
  ttft: number | null
  elapsed: number
  tps: number | null
  cost: number | null
  accounted: number
}
type Monitor = {
  id: string
  model: string
  channel: string
  name: string
  enabled: boolean
  due: number | null
  version: number
  reason: string
  stats: { runs: number; accounted: number; unknown: number }
  history: Reading[]
  options: TestOptions
}
type List = { plans: Monitor[]; active: string | null }
type Preview = {
  prompt: string
  revision: string
  planned: number
  input: number
  output: number
  remaining: number
  upstream: string
}
const reasons: Record<string, string> = {
  manual: '手动暂停',
  channel_changed: '渠道已变更',
  model_changed: '模型已变更',
  interrupted: '上次实测中断',
  reconfirm: '需要重新确认',
  overrun: '上游费用超出预估',
  occupied: '线路忙碌',
  check_budget: '今日预算已用尽',
  recent: '已有近期样本',
}
const outcomes: Record<string, string> = {
  ok: '成功',
  failed: '失败',
  running: '实测中',
  interrupted: '中断',
  cancelled: '已取消',
}
const timing = (v: Reading) =>
  v.ttft == null
    ? v.elapsed == null
      ? '—'
      : v.elapsed + ' ms'
    : v.ttft + ' ms · ' + (v.tps == null ? '—' : v.tps.toFixed(1) + ' t/s')
export function MonitorList() {
  const { epoch, pop } = useSite(),
    { data, error, reload } = useLoad<List>('monitor', epoch)
  return (
    <Box
      title="主动实测"
      sub="固定小请求，独立支出上限。默认不会主动调用上游。"
      action={
        <div className="row gap-2">
          <IconBtn label="刷新实测" icon={RefreshCw} onClick={reload} />
          <B size="sm" variant="border" icon={Plus} onClick={() => pop('probe')}>
            新建实测
          </B>
        </div>
      }
    >
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : !data.plans.length ? (
        <div className="settings-list">
          <Hint>使用自然流量就能选线。样本稀少的线路可按需实测，预算和每日次数同时生效。</Hint>
        </div>
      ) : (
        <Table columns={['目标', '状态', '今日用量', '最新结果', '管理']}>
          {data.plans.map((p) => (
            <tr key={p.id}>
              <td>
                <b>{p.model}</b>
                <small>{p.name}</small>
              </td>
              <td>
                <Label tone={p.enabled ? 'green' : 'orange'}>
                  {p.enabled ? (p.options.minutes ? '定时' : '仅手动') : '已暂停'}
                </Label>
                <small>
                  {reasons[p.reason] ||
                    (p.due ? '下次 ' + stamp(p.due) : p.options.participate ? '参与选线' : '只记录')}
                </small>
              </td>
              <td>
                {p.stats.runs} / {p.options.dailyRuns} 次
                <small>
                  {money(p.stats.accounted, 7)} / {money(p.options.dailyBudget)}
                </small>
              </td>
              <td>
                {p.history[0] ? (
                  <>
                    {outcomes[p.history[0].status]}
                    <small>{timing(p.history[0])}</small>
                  </>
                ) : (
                  '未执行'
                )}
              </td>
              <td>
                <div className="row gap-1 justify-end">
                  <IconBtn label="历史与支出" icon={History} onClick={() => pop('probeHistory', p.id)} />
                  <IconBtn label="编辑实测" icon={Settings2} onClick={() => pop('probe', p.id)} />
                  {p.enabled ? (
                    <>
                      <IconBtn label="暂停实测" icon={Pause} onClick={() => pop('probePause', p.id)} />
                      <B icon={Play} size="sm" disabled={!!data.active} onClick={() => pop('probeRun', p.id)}>
                        实测一次
                      </B>
                    </>
                  ) : (
                    <B size="sm" variant="border" onClick={() => pop('probe', p.id)}>
                      重新确认
                    </B>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Box>
  )
}
export function Probe() {
  const { popup, epoch } = useSite(),
    { data, error, reload } = useLoad<List>('monitor' + (popup?.id ? '?id=' + popup.id : ''), epoch)
  if (!data)
    return (
      <Overlay title="主动实测">
        <LoadState error={error} retry={reload} />
      </Overlay>
    )
  const old = popup?.id ? data.plans[0] : undefined
  return popup?.kind === 'probe' ? (
    <Configure list={data} old={old} />
  ) : old ? (
    <Inspect p={old} action={popup?.kind || ''} />
  ) : null
}
function Inspect({ p, action }: { p: Monitor; action: string }) {
  const { dismiss } = useSite(),
    { busy, run } = useAction()
  const pause = action === 'probePause',
    history = action === 'probeHistory'
  const [result, show] = useState<Reading | null>(null)
  return (
    <Overlay
      title={history ? '历史与支出' : pause ? '暂停实测' : '手动实测'}
      subtitle={p.name + ' · ' + p.model}
      sheet={history}
      width={history ? 620 : 470}
    >
      <div className="stack">
        <Pair k="今日已占用预算" v={money(p.stats.accounted, 9) + ' / ' + money(p.options.dailyBudget, 9)} />
        {p.stats.unknown > 0 && (
          <Hint tone="orange">{p.stats.unknown} 笔未获取用量，暂按预估上限占用预算。</Hint>
        )}
        {history ? (
          <Table columns={['开始时间', '结果', '响应与速度', '采购费用']}>
            {p.history.map((r) => (
              <tr key={r.id}>
                <td>{stamp(r.started, true)}</td>
                <td>
                  {outcomes[r.status]}
                  <small>{r.error}</small>
                </td>
                <td>{timing(r)}</td>
                <td>{r.cost == null ? '预估占用 ' + money(r.accounted, 9) : money(r.cost, 9)}</td>
              </tr>
            ))}
          </Table>
        ) : result ? (
          <>
            <Hint tone={result.status === 'ok' ? 'blue' : 'orange'}>
              {outcomes[result.status]} · {result.error || timing(result)}
            </Hint>
            <Pair
              k="本次采购"
              v={result.cost == null ? '预估占用 ' + money(result.accounted, 9) : money(result.cost, 9)}
            />
            <B onClick={dismiss}>完成</B>
          </>
        ) : (
          <>
            <Hint tone="orange">
              {pause
                ? '暂停后停止定时任务，并将这组实测样本从选线依据中移除。'
                : '将立即向该上游发送一笔请求，预计采购费用上限 ' +
                  money(p.options.planned, 9) +
                  '。不会从用户钱包扣费。'}
            </Hint>
            <B
              icon={pause ? Pause : Activity}
              busy={busy}
              onClick={() =>
                run(
                  async () => {
                    const data = await api<Reading>(pause ? 'monitor/pause' : 'monitor/run', {
                      id: p.id,
                      version: p.version,
                      confirmed: true,
                      latest: p.history[0]?.id,
                    })
                    if (pause) dismiss()
                    else show(data)
                  },
                  pause ? '已暂停实测' : '',
                )
              }
            >
              {pause ? '确认暂停' : '确认发送'}
            </B>
          </>
        )}
      </div>
    </Overlay>
  )
}
function Configure({ list, old }: { list: List; old?: Monitor }) {
  const { s, dismiss, workspace } = useSite(),
    { busy, run } = useAction()
  const channels = (name: string) =>
    s.channels.filter(
      (c) =>
        c.enabled &&
        s.models
          .find((m) => m.id === name)
          ?.lanes?.some((l) => l.channel === c.id && l.cost && l.weight > 0) &&
        !list.plans.some((p) => p.id !== old?.id && p.model === name && p.channel === c.id),
    )
  const available = s.models.filter((m) => m.enabled && m.kind === 'chat' && channels(m.id).length)
  const [model, pick] = useState(old?.model || available[0]?.name || ''),
    [channel, choose] = useState(old?.channel || channels(model)[0]?.id || '')
  const o = old?.options
  const [stream, set] = useState(o?.stream ?? true),
    [auto, toggle] = useState(o?.participate ?? false),
    [when, on] = useState(o?.when || 'idle')
  const [runs, limit] = useState(String(o?.dailyRuns ?? 8)),
    [budget, cap] = useState(o ? decimal(o.dailyBudget) : '0.01'),
    [minutes, start] = useState(String(o?.minutes || 0)),
    [timeout, seconds] = useState(String(o?.timeout || 15))
  const [preview, show] = useState<Preview | null>(null)
  const input = {
    version: old?.version || 0,
    model,
    channel,
    stream,
    participate: auto,
    when,
    minutes: Number(minutes),
    timeout: Number(timeout),
    dailyRuns: Number(runs),
    dailyBudget: budget,
  }
  const submit = () =>
    run(
      async () => {
        if (!preview) {
          show(await api<Preview>('monitor/preview', input))
          return
        }
        await api('monitor/configure', { ...input, confirmed: true, revision: preview.revision })
        dismiss()
      },
      preview ? '实测计划已保存' : '',
      !!preview,
    )
  return (
    <Overlay title="配置主动实测" subtitle="实测采购费用单独记录，默认只允许手动执行。" width={550} sheet>
      {!available.length || !channels(model).length ? (
        <Empty
          icon={PlugZap}
          title="没有可新增的实测线路"
          detail="每个模型与渠道只能有一条计划。请先启用对话模型并为线路设置采购价。"
          action={<B onClick={() => workspace('models')}>管理模型</B>}
        />
      ) : (
        <Form
          onSubmit={submit}
          busy={busy}
          submit={preview ? '确认预算与计划' : '核对实测请求'}
          secondary={
            preview ? (
              <B variant="border" onClick={() => show(null)}>
                返回修改
              </B>
            ) : null
          }
        >
          {!preview ? (
            <>
              <div className="live-fields">
                <Field label="实测模型">
                  <Select
                    label="实测模型"
                    value={model}
                    onChange={(v) => {
                      pick(v)
                      choose(channels(v)[0]?.id || '')
                    }}
                    disabled={!!old}
                    options={options(available)}
                  />
                </Field>
                <Field label="实测渠道">
                  <Select
                    label="实测渠道"
                    value={channel}
                    onChange={choose}
                    disabled={!!old}
                    options={options(channels(model))}
                  />
                </Field>
                <Input label="每日预算 · USD" required inputMode="decimal" v={budget} change={cap} />
                <Input
                  label="每日最多执行"
                  type="number"
                  required
                  min={1}
                  max={1440}
                  v={runs}
                  change={limit}
                />
                <Input
                  label="检查间隔 · 分钟"
                  type="number"
                  required
                  min={0}
                  max={1440}
                  v={minutes}
                  change={start}
                  hint="填 0 只允许手动执行。"
                />
                <Input
                  label="超时 · 秒"
                  type="number"
                  required
                  min={2}
                  max={90}
                  v={timeout}
                  change={seconds}
                />
              </div>
              {Number(minutes) > 0 && (
                <Field label="触发条件">
                  <Select
                    label="触发条件"
                    value={when}
                    onChange={on}
                    options={{ idle: '近期没有自然流量样本时', always: '按设置间隔执行' }}
                  />
                </Field>
              )}
              <Row
                name="使用流式请求"
                desc="测量首字延迟与生成速度。"
                side={<Toggle label="使用流式请求" on={stream} change={set} />}
              />
              <Row
                name="实测数据参与选线"
                desc="默认独立记录。暂停后移除实测样本。"
                side={<Toggle label="实测数据参与选线" on={auto} change={toggle} />}
              />
            </>
          ) : (
            <>
              <Pair k={model} v={s.channels.find((c) => c.id === channel)?.name} />
              <div className="live-block">
                <b>固定测试文本</b>
                <p>{preview.prompt}</p>
              </div>
              <Pair k="预估输入 / 输出上限" v={preview.input + ' / ' + preview.output} />
              <Pair k="单次费用预估上限" v={money(preview.planned, 9)} />
              <Pair k="每日预算" v={'$' + budget + ' · 最多 ' + runs + ' 次'} />
              <Pair k="今天还可执行" v={preview.remaining + ' 次'} />
              <Pair k="实测方式" v={Number(minutes) > 0 ? '每 ' + minutes + ' 分钟检查' : '仅手动'} />
              <Hint tone="orange">
                {Number(minutes) > 0
                  ? '启用后会自动向上游发送请求，可能产生采购费用。'
                  : '保存计划不会立即向上游发送请求。'}
                如果上游未返回用量，按预估上限占用预算。
              </Hint>
            </>
          )}
        </Form>
      )}
    </Overlay>
  )
}
