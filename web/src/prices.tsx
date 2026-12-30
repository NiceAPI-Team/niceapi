import { lazy, Suspense, useState, useRef, useLayoutEffect, type ReactNode } from 'react'
import {
  ArrowRight,
  Plus,
  Coins,
  Trash2,
  History,
  CheckCircle2,
  Layers3,
  Calculator,
  BadgePercent,
  FileInput,
} from 'lucide-react'
import { useSite, api, useAction, useLoad } from './brain'
import { Input, LoadState } from './common'
import {
  PageTitle,
  B,
  Box,
  Hint,
  Overlay,
  Select,
  Pair,
  Label,
  Empty,
  Field,
  Logo,
  SearchBox,
  IconBtn,
} from './ui'
import { money, fmt, kinds, type Model, type Rate, type RawModel } from './data'
import { Table } from './access'
import { ImageMax, UnitRate, measured, meterStart } from './unit-rate'
import { unitName, qtyName } from './data'
import { PriceMatrix } from './rate-grid'
import { ConvertTrigger } from './price-convert-trigger'
const PriceSync = lazy(() => import('./price-sync'))
export const rateModes: Record<string, string> = {
  tokens: '按用量',
  request: '按次',
  variants: '按规格',
  metered: '按实际数量',
  free: '免费',
}
export const canTokens = (kind: string) => ['chat', 'responses', 'completion', 'embedding'].includes(kind)
export const defaultRate = (kind: string): Rate =>
  canTokens(kind)
    ? { mode: 'tokens', input: '', output: kind === 'embedding' ? '0' : '' }
    : { mode: 'request', each: '' }
export function RateValue({ rate: r }: { rate?: Rate | null }) {
  if (!r) return <>未设置</>
  if (r.mode === 'metered')
    return (
      <>
        {fmt(r.each || 0)} / {unitName(r)}
      </>
    )
  return (
    <>
      {r.mode === 'free'
        ? '免费'
        : r.mode === 'request'
          ? fmt(r.each || 0) + ' / 次'
          : r.mode === 'variants'
            ? Object.keys(r.values || {}).length + ' 个规格'
            : fmt(r.input || 0) + '  /  ' + fmt(r.output || 0)}
    </>
  )
}
function Variants({ rate: r, set, priceOnly }: { rate: Rate; set: (v: Rate) => void; priceOnly: boolean }) {
  const rows = Object.entries(r.values || {})
  const [custom, start] = useState(r.unit === 'image' ? '1024x1024:high' : '1080p:audio')
  return (
    <div className="stack">
      {rows.map(([spec, value]) => (
        <div className="row gap-2" key={spec}>
          <div className="grow">
            <Input
              label={spec}
              v={value}
              inputMode="decimal"
              change={(v) => set({ ...r, values: { ...r.values, [spec]: v } })}
            />
          </div>
          {!priceOnly && (
            <IconBtn
              label={'移除 ' + spec}
              icon={Trash2}
              onClick={() => set({ ...r, values: Object.fromEntries(rows.filter(([k]) => k !== spec)) })}
            />
          )}
        </div>
      ))}
      {!priceOnly && (
        <Field
          label="新增规格"
          hint={
            r.unit === 'image'
              ? '尺寸与质量以冒号分隔，例如 1024x1024:high。'
              : '示例 720p:silent。可灵 2.6 使用 native:audio 或 native:silent。'
          }
        >
          <div className="row gap-2">
            <input
              className="entry grow"
              aria-label="新增规格"
              value={custom}
              onChange={(e) => start(e.target.value)}
            />
            <B
              variant="border"
              size="sm"
              disabled={!custom.trim() || rows.some(([k]) => k === custom.trim())}
              onClick={() => {
                set({ ...r, values: { ...r.values, [custom.trim()]: '' } })
                start('')
              }}
            >
              添加
            </B>
          </div>
        </Field>
      )}
    </div>
  )
}
export function RateEditor({
  kind,
  value,
  change,
  wholesale = false,
  priceOnly = false,
}: {
  kind: string
  value: Rate
  change: (v: Rate) => void
  wholesale?: boolean
  priceOnly?: boolean
}) {
  const { popup } = useSite()
  // A bulk absolute edit intentionally replaces an entire shared card.
  // Restrict partial-cell conversion to one model or channel at a time.
  const batch = priceOnly && popup?.kind === 'price' && !popup.id
  const token = canTokens(kind),
    label = wholesale ? '采购' : '销售'
  const unit = kind === 'video' ? 'second' : 'image'
  const allowed = Object.fromEntries(
    Object.entries(rateModes)
      .filter(([k]) =>
        k === 'metered'
          ? measured(kind)
          : k === 'tokens'
            ? token
            : k === 'variants'
              ? ['image', 'imageEdit', 'video'].includes(kind)
              : true,
      )
      .map(([k, v]) => [
        k,
        k === 'request' && kind === 'realtime'
          ? '按会话'
          : k === 'metered'
            ? kind === 'speech'
              ? '按字符'
              : kind.startsWith('image')
                ? '按张'
                : '按音频时长'
            : v,
      ]),
  )
  const next = (mode: string) => {
    if (mode === 'tokens') change(defaultRate(kind))
    else if (mode === 'variants')
      change({ mode, unit, values: { [unit === 'image' ? 'auto:auto' : '720p:silent']: '' } })
    else if (mode === 'metered') change(meterStart(kind))
    else if (mode === 'request') change({ mode, each: '' })
    else change({ mode: 'free' })
  }
  return (
    <div className="stack">
      {['toolsSearch', 'toolsFetch'].includes(kind) && value.mode === 'request' && (
        <Hint>
          {wholesale
            ? '每次有效返回的采购单价。请按渠道合同填写。'
            : '每次有结果的成功请求只收一次费用。空结果和失败请求不收费。'}
        </Hint>
      )}
      {kind === 'realtime' && value.mode === 'request' && (
        <Hint>
          {wholesale
            ? '按单个会话填写折算采购成本。供应商按音频时长或 tokens 计费时，实际成本可能不同。'
            : '只在 session.created 送达后按会话计费一次。同一会话内的后续回复不重复收取，重连另计。'}
        </Hint>
      )}
      {!priceOnly && (
        <Field
          label={label + '计价方式'}
          tip={
            <span className="live-clip">
              {value.mode === 'tokens'
                ? 'USD / 百万 tokens'
                : value.mode === 'metered'
                  ? 'USD / ' + unitName(value)
                  : value.mode === 'variants'
                    ? unit === 'second'
                      ? 'USD / 秒'
                      : 'USD / 张'
                    : 'USD'}
            </span>
          }
        >
          <Select label={label + '计价方式'} value={value.mode} options={allowed} onChange={next} />
        </Field>
      )}
      {value.mode === 'tokens' || value.mode === 'request' ? (
        <PriceMatrix
          rate={value}
          set={change}
          label={label}
          priceOnly={priceOnly}
          canConvert={!batch}
          session={kind === 'realtime'}
          templates={kind === 'chat' || kind === 'responses' || kind === 'completion'}
        />
      ) : value.mode === 'metered' ? (
        <UnitRate rate={value} set={change} label={label} only={priceOnly} />
      ) : value.mode === 'variants' ? (
        <>
          {!priceOnly && value.unit === 'image' && <ImageMax r={value} set={change} />}
          <Variants priceOnly={priceOnly} rate={value} set={change} />
        </>
      ) : (
        <Hint tone="orange">{wholesale ? '采购成本按 0 记录。' : '该模型发布后不向调用者收取费用。'}</Hint>
      )}
    </div>
  )
}
type Change = {
  name: string
  before: number | null
  after: number
  delta: number | null
  windows?: { peak: number; off_peak: number; current: string }
  priceChanged: boolean
  warnings: string[]
  history?: { count: number; skipped: number; before: string; after: string; delta: string }
}
type Preview = { changes: Change[] }
type InputModel = Partial<RawModel> & { name: string; draftAt?: number }
export function Publisher({
  models,
  reason,
  children,
  disabled,
  finish,
}: {
  models: InputModel[]
  reason: string
  children: ReactNode
  disabled?: boolean
  finish?: () => void
}) {
  const { dismiss } = useSite(),
    { busy, run } = useAction(),
    [preview, set] = useState<Preview | null>(null),
    [note, update] = useState(reason),
    [input, edit] = useState('1000'),
    [read, cache] = useState('0'),
    [output, max] = useState('300')
  const meter = models.length === 1 ? models[0].rate : undefined
  const session = models.length === 1 && models[0].kind === 'realtime'
  const physical = meter?.mode === 'metered' || meter?.mode === 'variants'
  const [sampleQty, setQty] = useState('')
  const exampleQty =
    sampleQty ||
    String(
      meter?.unit === 'second'
        ? 5
        : Math.min(
            meter?.maxQuantity || 1,
            meter?.unit === 'audioSecond' ? 30 : meter?.unit === 'character' ? 1000 : 1,
          ),
    )
  const data = {
    models,
    reason: note,
    sample: {
      input: session ? 0 : Number(input),
      read: session ? 0 : Number(read),
      output: session ? 0 : Number(output),
      ...(physical ? { quantity: Number(exampleQty) } : {}),
    },
  }
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => {
    form.current?.closest('.modal-scroll')?.scrollTo({ top: 0 })
  }, [!!preview])
  const [verified, save] = useState<typeof data | null>(null)
  const handle = () =>
    run(
      async () => {
        if (!preview || !verified) {
          set(await api<Preview>('models/preview', data))
          save(data)
          return
        }
        await api('models/publish', verified)
        if (finish) finish()
        else dismiss()
      },
      preview ? '新配置已发布，历史账单保持不变' : '',
      !!preview,
    )
  return (
    <form
      ref={form}
      className="stack live-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (!disabled && !busy) void handle()
      }}
    >
      {!preview ? (
        <>
          {children}
          <details className="live-detail">
            <summary>预演用量与变更说明</summary>
            <div className="stack">
              {session ? (
                <small>按一个成功建立的会话试算。</small>
              ) : physical && meter ? (
                <Input
                  type="number"
                  label={'示例用量 · ' + qtyName(meter)}
                  min={meter.unit === 'second' ? 4 : 1}
                  max={meter.unit === 'second' ? 30 : meter.maxQuantity || 1}
                  v={exampleQty}
                  change={setQty}
                />
              ) : (
                <div className="live-fields">
                  <Input label="示例输入" v={input} change={edit} min={0} max={100000000} type="number" />
                  <Input label="缓存命中" v={read} change={cache} min={0} max={100000000} type="number" />
                  <Input label="示例输出" v={output} change={max} min={0} max={100000000} type="number" />
                </div>
              )}
              <Input label="变更说明" v={note} change={update} maxLength={140} />
            </div>
          </details>
        </>
      ) : (
        <>
          <div className="live-block">
            <b>发布前核对 · {preview.changes.length} 个模型</b>
            <p>
              {note}。
              {session ? (
                '按一个已送达 session.created 的会话试算。'
              ) : physical && meter ? (
                '按 ' +
                exampleQty +
                ' ' +
                qtyName(meter) +
                ' 试算' +
                (meter.values ? ' · ' + Object.keys(meter.values).sort()[0] : '')
              ) : (
                <>
                  示例为 {input} 未命中、{read} 命中、{output} 输出 tokens。按次或按规格的模型按一笔示例计算。
                </>
              )}
            </p>
          </div>
          {preview.changes.map((row) => (
            <div className="price-review" key={row.name}>
              <div className="row justify-between">
                <b>{row.name}</b>
                <Label tone={row.priceChanged ? 'orange' : 'green'}>
                  {row.priceChanged ? '新价表' : '价格不变'}
                </Label>
              </div>
              <Pair
                k="示例费用"
                v={
                  <div className="row gap-2">
                    {row.before == null ? '新增' : money(row.before, 9)}
                    <ArrowRight size={14} />
                    <b>{money(row.after, 9)}</b>
                  </div>
                }
              />
              {row.windows && (
                <Pair
                  k="低峰 / 高峰示例"
                  v={money(row.windows.off_peak, 9) + ' / ' + money(row.windows.peak, 9)}
                />
              )}
              {row.history && (
                <>
                  <Pair
                    k={'近 7 天回放 · ' + row.history.count + ' 笔'}
                    v={'$' + row.history.before + ' → $' + row.history.after}
                  />
                  <Pair
                    k="预计费用变化"
                    v={(Number(row.history.delta) > 0 ? '+' : '') + row.history.delta + ' USD'}
                  />
                  {!!row.history.skipped && <Hint>{row.history.skipped} 笔缺少用量或规格，已跳过。</Hint>}
                </>
              )}
              {row.warnings.map((w) => (
                <Hint key={w} tone="orange">
                  {w}
                </Hint>
              ))}
            </div>
          ))}
          <Hint>仅对之后的新请求生效。历史账单仍能查到当时的价格和计算过程。</Hint>
        </>
      )}
      <div className="live-submit">
        {preview && (
          <B variant="border" onClick={() => set(null)}>
            返回修改
          </B>
        )}
        <B busy={busy} disabled={disabled || !models.length} submit icon={preview ? CheckCircle2 : Coins}>
          {preview ? '确认发布' : '预览影响'}
        </B>
      </div>
    </form>
  )
}
const decode = (v: string) => {
  try {
    return decodeURIComponent(v)
  } catch {
    return ''
  }
}
export function Prices() {
  const { s, pop, target, workspace } = useSite(),
    [sync, openSync] = useState(false),
    [query, set] = useState(decode(target)),
    [mode, filter] = useState('')
  const list = s.models.filter(
    (m) =>
      (m.name + ' ' + m.vendor).toLowerCase().includes(query.toLowerCase()) &&
      (!mode || mode === m.rate.mode),
  )
  return (
    <>
      <PageTitle
        title="定价中心"
        sub="按模型设置统一价或分时价。发布前可回放近 7 天账单，采购价另在上游线路中维护。"
        action={
          <>
            <B icon={History} variant="border" onClick={() => pop('calendar')}>
              调价记录
            </B>
            {s.models.some((m) => m.rate.mode !== 'free') && (
              <B icon={Layers3} variant="border" onClick={() => pop('price')}>
                批量调价
              </B>
            )}
            <B icon={Plus} onClick={() => workspace('models')}>
              管理模型
            </B>
          </>
        }
      />
      <div className="live-filters">
        <SearchBox placeholder="搜索模型或厂商" value={query} onChange={set} />
        <Select
          label="计费类型"
          value={mode}
          onChange={filter}
          options={{ '': '全部计费方式', ...rateModes }}
        />
      </div>
      <Box
        title="模型销售价"
        sub="按用量的价格单位为 USD / 百万 tokens，其他价格按表中所列单位。"
        action={
          <div className="row gap-2 flex-wrap">
            <ConvertTrigger />
            <B size="sm" icon={FileInput} variant="border" onClick={() => openSync(true)}>
              导入报价 / 比价
            </B>
            <B size="sm" icon={BadgePercent} variant="border" onClick={() => pop('agreements')}>
              项目协议价
            </B>
            <B size="sm" icon={Calculator} variant="border" onClick={() => pop('simulator')}>
              价格试算
            </B>
          </div>
        }
      >
        {list.length ? (
          <Table
            layout="price"
            columns={['模型', '计价', '输入 / 输出', '缓存读取', '缓存写入', '价表', '操作']}
          >
            {list.map((m) => (
              <tr key={m.id}>
                <td>
                  <div className="row gap-2">
                    <Logo name={m.logo} size={22} />
                    <div>
                      <strong>{m.name}</strong>
                      <small>
                        {kinds[m.kind]}
                        {m.rate.tier ? ' · 阶梯计费' : ''}
                        {m.rate.conditions ? ' · 条件计费' : ''}
                        {m.priceWindow === 'peak' ? ' · 高峰价' : m.priceWindow ? ' · 低峰价' : ''}
                      </small>
                    </div>
                  </div>
                </td>
                <td>
                  <Label tone={m.rate.mode === 'free' ? 'green' : 'muted'}>{rateModes[m.rate.mode]}</Label>
                </td>
                <td data-hint="输入 / 输出">
                  <RateValue rate={m.applied} />
                  {m.kind === 'realtime' && m.applied.mode === 'request' && ' / 会话'}
                </td>
                <td data-hint="缓存命中">{m.applied.read ? fmt(m.applied.read) : '—'}</td>
                <td data-hint="缓存写入">{m.applied.write ? fmt(m.applied.write) : '—'}</td>
                <td data-hint="价表">#{m.priceId}</td>
                <td>
                  <div className="row gap-2 justify-end">
                    <IconBtn
                      icon={History}
                      label={'版本历史 ' + m.name}
                      onClick={() => pop('versions', m.id)}
                    />
                    <B variant="border" size="sm" onClick={() => pop('price', m.id)}>
                      调整价格
                    </B>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty title="暂无匹配的模型" />
        )}
      </Box>
      {sync && (
        <Suspense fallback={<span role="status">正在载入比价工具…</span>}>
          <PriceSync close={() => openSync(false)} />
        </Suspense>
      )}
    </>
  )
}
type Snapshot = { revision: number; at: number; reason: string; actor: string; spec: Model }
export function Versions() {
  const { s, popup, dismiss } = useSite(),
    model = s.models.find((m) => m.name === popup?.id)
  const { data, error, reload } = useLoad<Snapshot[]>(
    'models/versions?name=' + encodeURIComponent(popup?.id || ''),
  )
  const { run, busy } = useAction(),
    [selected, set] = useState<Snapshot | null>(null)
  if (!model) return null
  return (
    <Overlay title="版本历史" subtitle={model.name} sheet width={520}>
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : (
        <div className="stack">
          <Hint>恢复会创建一个新版本，包含当时的销售价、上游线路和路由设置。历史账单不受影响。</Hint>
          {data.map((snap) => (
            <div key={snap.revision} className="live-block">
              <div className="row justify-between">
                <b>
                  版本 {snap.revision} · {snap.reason}
                </b>
                {snap.revision === model.version ? (
                  <Label tone="green">当前版本</Label>
                ) : (
                  <B size="sm" variant="border" onClick={() => set(snap)}>
                    查看并恢复
                  </B>
                )}
              </div>
              <small>
                {snap.actor} · {new Date(snap.at).toLocaleString('zh-CN')}
              </small>
              <Pair k={rateModes[snap.spec.rate.mode]} v={<RateValue rate={snap.spec.rate} />} />
              {snap.revision === selected?.revision && (
                <>
                  <Pair
                    k="绑定线路"
                    v={snap.spec.lanes
                      ?.map((l) => s.channels.find((c) => c.id === l.channel)?.name || '已归档')
                      .join('、')}
                  />
                  <Pair k="最大输出" v={snap.spec.maxOutput} />
                  <B
                    busy={busy}
                    onClick={() =>
                      run(async () => {
                        await api('models/rollback', {
                          name: model.name,
                          version: model.version,
                          revision: snap.revision,
                        })
                        dismiss()
                      }, '已创建恢复版本')
                    }
                  >
                    确认恢复版本 {snap.revision}
                  </B>
                </>
              )}
            </div>
          ))}
          {!data.length && <Empty title="尚无版本记录" />}
        </div>
      )}
    </Overlay>
  )
}
