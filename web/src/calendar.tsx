import { useMemo, useState } from 'react'
import { ConditionSummary } from './condition-summary'
import type { Evidence } from './condition-data'
import { ArrowRight, CalendarClock, History, TriangleAlert } from 'lucide-react'
import { api, useSite, useAction, useLoad } from './brain'
import { B, Box, Field, Hint, Row, Select, Label, Overlay, Toggle, Pair, Empty } from './ui'
import { Input, Form, LoadState } from './common'
import { Choices } from './access'
import { batchLabel, extras, fees } from './rate-options'
import { planBulk } from './price-bulk'
import { BulkFields } from './price-bulk-fields'
import { scheduleLabel } from './rate-windows'
import { RateEditor, RateValue } from './prices'
import { money, options, stamp, type Rate } from './data'

type Entry = { name: string; version?: number; rate: Rate }
type Change = { label: string; unit: string; before: string | null; after: string | null }
type Item = {
  name: string
  from: Rate
  to: Rate
  changes: Change[]
  example?: { base: number; peak?: number; threshold?: number; batch: boolean; lines?: Evidence[] }
  calendarChanged?: boolean
  batchChanged?: boolean
  limitChanged?: boolean
  losses: string[]
  unknown: number
  liveVersion?: number
  history?: { matched: number; skipped: number; before: string; after: string; more: boolean }
}
type Impact = {
  matched: number
  more: boolean
  before: string
  after: string
  delta: string
  cost: string
  profit: string
  skipped: number
  withCosts: number
}
type Sample = {
  input: number
  read: number
  write: number
  write1h: number
  output: number
  detail: { reasoning: number; webSearch: number }
}
type Draft = {
  sample?: Sample
  batch?: boolean
  entries: Entry[]
  scheduled: number | null
  reason: string
  undo?: string
}
type Preview = { needsReview: boolean; impact: Impact; items: Item[]; revision: string }
type Release = {
  id: string
  status: string
  actor: string
  created: number
  reason: string
  scheduled?: number
  finished?: number
  issue?: string
  acknowledged: boolean
  count: number
}
type Detail = Release & { items: Item[]; canUndo: boolean }
const stages = { scheduled: '待生效', applied: '已生效', cancelled: '已取消', conflict: '需处理' }
const status = (v: string) => stages[v as keyof typeof stages] || v
function dollars(raw: string) {
  const n = BigInt(raw),
    value = n < 0n ? -n : n
  const str = (value % 1000000000n).toString().padStart(9, '0').replace(/0+$/, '').padEnd(2, '0')
  return (n < 0 ? '−' : '') + '$' + (value / 1000000000n).toString() + '.' + str
}
function adjust(rate: Rate, basis: number): Rate {
  if (!Number.isSafeInteger(basis) || basis < -9999 || basis > 1000000) return rate
  const change = (v?: string) => {
    if (!v) return v
    const [a, b = ''] = v.split('.')
    const micro = BigInt(a) * 1000000n + BigInt(b.padEnd(6, '0'))
    const n = (micro * BigInt(10000 + basis) + 5000n) / 10000n
    return (
      (n / 1000000n).toString() +
      ('.' + (n % 1000000n).toString().padStart(6, '0')).replace(/0+$/, '').replace(/\.$/, '')
    )
  }
  if (rate.mode === 'variants')
    return {
      ...rate,
      values: Object.fromEntries(Object.entries(rate.values || {}).map(([key, v]) => [key, change(v)!])),
    }
  const output = { ...rate }
  if (rate.extra)
    output.extra = Object.fromEntries(Object.entries(rate.extra).map(([k, v]) => [k, change(v)]))
  if (rate.fees)
    output.fees = Object.fromEntries(
      Object.entries(rate.fees).map(([k, v]) => [k, typeof v === 'string' ? change(v) : v]),
    )
  if (rate.conditions)
    output.conditions = rate.conditions.map((rule) => ({
      ...rule,
      rates: rule.rates
        ? Object.fromEntries(Object.entries(rule.rates).map(([k, v]) => [k, change(v)]))
        : undefined,
      bands: rule.bands?.map((b) => ({ ...b, unit: change(b.unit)! })),
      fee: change(rule.fee),
    }))
  if (rate.extraTiers)
    output.extraTiers = rate.extraTiers.map((t) => ({ ...adjust(t, basis), above: t.above }))
  if (rate.schedule) output.schedule = { ...rate.schedule, peak: adjust(rate.schedule.peak, basis) }
  if (rate.mode === 'request' || rate.mode === 'metered') return { ...output, each: change(rate.each) }
  for (const key of ['input', 'output', 'read', 'write', 'write1h'] as const) output[key] = change(rate[key])
  if (rate.tier) output.tier = { ...adjust(rate.tier, basis), above: rate.tier.above }
  return output
}
function Summary({ impact: i }: { impact: Impact }) {
  return (
    <div className="live-block">
      <b>
        近 7 天回放 · {i.matched} 笔{i.more ? '（最近样本）' : ''}
      </b>
      <Pair
        k="合计费用"
        v={
          <div className="row gap-2">
            {dollars(i.before)}
            <ArrowRight size={14} />
            {dollars(i.after)}
          </div>
        }
      />
      <Pair k="预计变化" v={dollars(i.delta)} />
      {i.withCosts > 0 && <Pair k={'预估毛利 · 已知采购价 ' + i.withCosts + ' 笔'} v={dollars(i.profit)} />}
      {i.skipped > 0 && <small>{i.skipped} 笔缺少用量或规格，已跳过。</small>}
      {!i.matched && <small>本周期暂无可回放的账单。</small>}
    </div>
  )
}
function Changes({ items }: { items: Item[] }) {
  return (
    <>
      {items.map((row) => (
        <div key={row.name} className="price-review">
          <strong>{row.name}</strong>
          {row.example && (
            <div className="rate-totals">
              <span>
                示例{row.example.batch ? '批处理' : '单笔'}费用
                {row.example.threshold ? ' · 超过 ' + row.example.threshold + ' tokens' : ''}
              </span>
              <strong>
                {row.example.peak != null ? '低峰 ' : ''}
                {money(row.example.base, 9)}
              </strong>
              {row.example.peak != null && <strong>高峰 {money(row.example.peak, 9)}</strong>}
            </div>
          )}
          {row.example && row.to.conditions && (
            <small>
              条件计费 · {row.example.lines?.find((l) => l.kind === 'condition')?.name || '未命中，按原价'}
            </small>
          )}
          {(row.from.conditions || row.to.conditions) &&
            JSON.stringify(row.from.conditions) !== JSON.stringify(row.to.conditions) && (
              <div className="time-change">
                <strong>条件计费变更</strong>
                <ConditionSummary title="原规则" rules={row.from.conditions} />
                <ConditionSummary title="新规则" rules={row.to.conditions} open={items.length === 1} />
              </div>
            )}
          {row.calendarChanged && (
            <div className="time-change">
              <strong>时段规则变更</strong>
              <span>原规则　{scheduleLabel(row.from.schedule)}</span>
              <span>新规则　{scheduleLabel(row.to.schedule)}</span>
              {row.to.schedule && (
                <details>
                  <summary>全天低峰日 · {row.to.schedule.offDates.length} 天</summary>
                  <p>{row.to.schedule.offDates.join('、') || '未设置'}</p>
                </details>
              )}
            </div>
          )}
          {row.batchChanged && (
            <div className="time-change">
              <strong>批处理计价</strong>
              <span>原规则　{batchLabel(row.from)}</span>
              <span>新规则　{batchLabel(row.to)}</span>
            </div>
          )}
          {row.limitChanged && (
            <Pair
              k="工具预留次数"
              v={(row.from.fees?.toolLimit || '—') + ' → ' + (row.to.fees?.toolLimit || '—')}
            />
          )}
          {row.changes.map((c, i) => (
            <Pair
              key={i}
              k={c.unit === '基点' ? c.label : c.label + ' · USD / ' + c.unit}
              v={
                <span className="row gap-2 tariff-delta">
                  {c.unit === '基点' ? Number(c.before) / 100 + '%' : (c.before ?? '未单独设置')}
                  <ArrowRight size={14} />
                  <b>{c.unit === '基点' ? Number(c.after) / 100 + '%' : (c.after ?? '未单独设置')}</b>
                </span>
              }
            />
          ))}
          {row.history && (
            <Pair
              k={'回放 ' + row.history.matched + ' 笔'}
              v={dollars(row.history.before) + ' → ' + dollars(row.history.after)}
            />
          )}
          {!!row.losses?.length && (
            <Hint tone="orange">{row.losses.join('、')} 的售价低于部分线路的采购价。</Hint>
          )}
          {!!row.unknown && (
            <Hint tone="orange">{row.unknown} 条线路无法逐项比较采购价，请核对分支规则和历史回放。</Hint>
          )}
        </div>
      ))}
    </>
  )
}
export function Review({
  input,
  preview,
  back,
  close,
}: {
  input: Draft
  preview: Preview
  back: () => void
  close?: () => void
}) {
  const { dismiss } = useSite(),
    { run, busy } = useAction(),
    [confirmed, confirm] = useState(false)
  const future = !!input.scheduled
  return (
    <Form
      busy={busy}
      submit={future ? '确认定时发布' : input.undo ? '确认整批撤回' : '确认发布'}
      disabled={preview.needsReview && !confirmed}
      secondary={
        <B variant="border" onClick={back}>
          返回修改
        </B>
      }
      onSubmit={() =>
        run(
          async () => {
            await api('pricing/submit', { ...input, revision: preview.revision, confirmed })
            if (close) close()
            else dismiss()
          },
          future ? '已安排调价，到时将再次核对版本' : '新价格已生效，历史账单保持原价',
        )
      }
    >
      <Pair k={input.reason} v={future ? stamp(input.scheduled, true) : '立即生效'} />
      {input.sample && (
        <small>
          样例含 {input.sample.input} 个未命中、{input.sample.read} 个命中、
          {input.sample.write + input.sample.write1h} 个写入和 {input.sample.output} 个输出 tokens。
        </small>
      )}
      <Summary impact={preview.impact} />
      <Changes items={preview.items} />
      {future && <Hint>只要其中一个模型在生效前被编辑，整批计划就会停止，保留当前价格。</Hint>}
      {preview.needsReview && (
        <Row
          name="已核对采购成本风险"
          desc="我已核对调价规则与适用范围，理解部分费用可能低于采购成本或无法直接比较。"
          side={<Toggle label="已核对采购成本风险" on={confirmed} change={confirm} />}
        />
      )}
    </Form>
  )
}
export type Verified = { input: Draft; preview: Preview }
export async function previewPricing(input: Draft): Promise<Verified> {
  return { input, preview: await api<Preview>('pricing/preview', input) }
}
export function PriceForm() {
  const { s, popup, pop } = useSite(),
    { busy, run } = useAction()
  const source = s.models.find((m) => m.name === popup?.id) || s.models.find((m) => m.rate.mode !== 'free')
  const [selected, select] = useState<string[]>(source ? [source.name] : []),
    [mode, choose] = useState(popup?.id ? 'absolute' : 'relative')
  const [rate, set] = useState<Rate>(source?.rate || { mode: 'free' }),
    [percent, scale] = useState('5'),
    [markup, setMarkup] = useState(''),
    [sheet, setSheet] = useState('')
  const [reason, update] = useState('调整销售价格'),
    [time, schedule] = useState(''),
    [review, show] = useState<Verified | null>(null)
  const [future, toggle] = useState(false)
  const [sample, example] = useState({
    input: '2000',
    read: '8000',
    write: '0',
    write1h: '0',
    output: '1000',
    reasoning: '0',
    webSearch: '0',
  })
  const [batch, asBatch] = useState(false)
  const list = useMemo(() => s.models.filter((m) => selected.includes(m.id)), [s.models, selected])
  const [sessionRate, editSession] = useState<Rate | null>(null)
  const session = list.find((m) => m.kind === 'realtime')
  const onlySessions = !!session && list.every((m) => m.kind === 'realtime')
  const mixedSessions = mode === 'absolute' && !!session && !onlySessions
  const draftRate = session ? (sessionRate ?? session.rate) : rate
  const bulkValue = mode === 'sheet' ? sheet : markup
  const bulk = useMemo(
    () =>
      mode === 'sheet' || mode === 'purchase'
        ? planBulk(list, s.channels || [], mode, bulkValue, { extras, fees })
        : null,
    [list, s.channels, mode, bulkValue],
  )
  if (!source)
    return (
      <Overlay title="调整销售价格">
        <Empty title="暂无可调整价格的模型" />
      </Overlay>
    )
  const submit = () =>
    run(
      async () => {
        const entries =
          bulk?.entries ??
          list.map((m) => ({
            name: m.name,
            version: m.version,
            rate: mode === 'relative' ? adjust(m.rate, Math.round(Number(percent) * 100)) : draftRate,
          }))
        const input = {
          entries,
          reason,
          batch: onlySessions ? false : batch,
          sample: onlySessions
            ? undefined
            : {
                input: +sample.input,
                read: +sample.read,
                write: +sample.write,
                write1h: +sample.write1h,
                output: +sample.output,
                detail: { reasoning: +sample.reasoning, webSearch: +sample.webSearch },
              },
          scheduled: future ? new Date(time).getTime() : null,
        }
        show(await previewPricing(input))
      },
      '',
      false,
    )
  return (
    <Overlay
      title={popup?.id ? '调整模型价格' : '批量调整销售价格'}
      subtitle={
        popup?.id
          ? popup.id +
            ' · ' +
            {
              tokens: '按用量',
              request: source.kind === 'realtime' ? '按会话' : '按次',
              variants: '按规格',
              metered: '按实际数量',
              free: '免费',
            }[source.rate.mode]
          : '批量变更将作为同一批次生效，支持整批撤回。'
      }
      sheet
      step={review ? 'review' : 'edit'}
      width={bulk && !review ? 650 : 578}
    >
      {review ? (
        <Review {...review} back={() => show(null)} />
      ) : source.rate.mode === 'free' ? (
        <div className="stack">
          <Hint>
            当前模型免费。试算可以比较厂商模板和自定义单价，无需改变模型配置。正式切换计费方式请编辑模型。
          </Hint>
          <B variant="border" onClick={() => pop('simulator')}>
            价格试算
          </B>
          <B onClick={() => pop('editModel', source.id)}>编辑模型</B>
        </div>
      ) : (
        <Form
          onSubmit={submit}
          busy={busy}
          submit="预览影响"
          disabled={!list.length || mixedSessions || (bulk !== null && !bulk.entries.length)}
        >
          {!popup?.id && (
            <>
              <Field
                label={'选择模型 · 已选 ' + list.length}
                tip={
                  <button
                    type="button"
                    className="route-link"
                    onClick={() =>
                      select(
                        s.models
                          .filter((m) => m.rate.mode !== 'free')
                          .slice(0, 200)
                          .map((m) => m.name),
                      )
                    }
                  >
                    全选可调价模型
                  </button>
                }
              >
                <Choices
                  label="选择模型"
                  all="清空"
                  selected={selected}
                  change={select}
                  options={options(s.models.filter((m) => m.rate.mode !== 'free'))}
                />
              </Field>
              <Field label="调价方式">
                <Select
                  label="调价方式"
                  value={mode}
                  onChange={choose}
                  options={{
                    relative: '按各自原价调整比例',
                    absolute: '统一设置单价',
                    purchase: '按采购价',
                    sheet: '表格调价',
                  }}
                />
              </Field>
            </>
          )}
          {mode === 'relative' ? (
            <>
              <Input
                label="调整比例 · %"
                required
                type="number"
                min={-99.99}
                step={0.01}
                max={10000}
                v={percent}
                change={scale}
                hint="正数涨价，负数降价。同步调整两档分时价，保留计费方式和日历，保留六位小数。"
              />
              {list.slice(0, 4).map((m) => (
                <Pair
                  k={m.name}
                  key={m.name}
                  v={
                    <span className="row gap-2">
                      <RateValue rate={m.rate} />
                      <ArrowRight size={14} />
                      <RateValue rate={adjust(m.rate, Math.round(Number(percent || 0) * 100))} />
                    </span>
                  }
                />
              ))}
            </>
          ) : bulk ? (
            <BulkFields plan={bulk} value={bulkValue} change={mode === 'sheet' ? setSheet : setMarkup} />
          ) : mixedSessions ? (
            <Hint tone="orange">
              统一设置单价时，请将实时会话与其他模型分开选择。按比例、按采购价及表格调价可分别保留原有规则。
            </Hint>
          ) : (
            <>
              <RateEditor
                kind={list[0]?.kind || source.kind}
                value={draftRate}
                change={session ? editSession : set}
                priceOnly
              />
              <small>
                可调整单价和分时规则。
                {popup?.id ? (
                  <button type="button" className="route-link" onClick={() => pop('editModel', source.name)}>
                    更改计费方式或规格
                  </button>
                ) : (
                  '选中模型须具有相同计费方式和规格。'
                )}
              </small>
            </>
          )}
          {!mixedSessions &&
            (mode !== 'absolute'
              ? list.some((m) => m.rate.mode === 'tokens')
              : draftRate.mode === 'tokens') && (
              <details className="live-detail">
                <summary>试算一笔费用</summary>
                <div className="stack">
                  <div className="live-fields">
                    {Object.entries({
                      input: '未命中输入',
                      read: '缓存命中',
                      write: '短时写入',
                      write1h: '1 小时写入',
                      output: '总输出',
                      reasoning: '其中推理',
                      webSearch: '联网搜索次数',
                    }).map(([k, title]) => (
                      <Input
                        key={k}
                        label={title}
                        type="number"
                        min={0}
                        max={k === 'reasoning' ? Number(sample.output) : 100000000}
                        v={sample[k as keyof typeof sample]}
                        change={(v) => example({ ...sample, [k]: v })}
                      />
                    ))}
                  </div>
                  <Row
                    name="按批处理试算"
                    desc="只用于本次预览。"
                    side={<Toggle label="按批处理试算" on={batch} change={asBatch} />}
                  />
                </div>
              </details>
            )}
          <Input label="变更说明" required maxLength={140} v={reason} change={update} />
          <Row
            name="定时生效"
            desc="关闭时，确认发布后立即执行。"
            side={<Toggle label="定时生效" on={future} change={toggle} />}
          />
          {future && (
            <Input
              label="生效时间 · 本地时区"
              required
              type="datetime-local"
              v={time}
              change={schedule}
              hint="可以安排未来 180 天内的调价。"
            />
          )}
        </Form>
      )}
    </Overlay>
  )
}
export function Calendar() {
  const { epoch, pop } = useSite(),
    [page, paginate] = useState(1),
    [state, set] = useState('all')
  const { data, error, reload } = useLoad<{ items: Release[]; page: number; pages: number; total: number }>(
    'pricing?state=' + state + '&page=' + page,
    epoch,
  )
  return (
    <Overlay title="调价记录与计划" subtitle="查看已发布和待生效的调价批次。" sheet width={620}>
      <div className="stack">
        <Select
          label="批次状态"
          options={{ all: '全部状态', ...stages }}
          value={state}
          onChange={(v) => {
            set(v)
            paginate(1)
          }}
        />
        {!data ? (
          <LoadState error={error} retry={reload} />
        ) : !data.items.length ? (
          <Empty icon={History} title="暂无调价批次" />
        ) : (
          <>
            <Box>
              <div className="live-list">
                {data.items.map((r) => (
                  <button key={r.id} className="live-row" onClick={() => pop('release', r.id)}>
                    {r.status === 'conflict' ? <TriangleAlert size={18} /> : <CalendarClock size={18} />}
                    <div>
                      <b>
                        {r.reason} · {r.count} 个模型
                      </b>
                      <small>
                        {r.actor} · {stamp(r.scheduled || r.created, true)}
                      </small>
                    </div>
                    <Label
                      tone={r.status === 'conflict' ? 'orange' : r.status === 'applied' ? 'green' : 'blue'}
                    >
                      {status(r.status)}
                    </Label>
                    <ArrowRight size={15} />
                  </button>
                ))}
              </div>
            </Box>
            {data.pages > 1 && (
              <div className="live-submit">
                <B variant="border" disabled={page <= 1} onClick={() => paginate(page - 1)}>
                  上一页
                </B>
                {page} / {data.pages}
                <B variant="border" disabled={page >= data.pages} onClick={() => paginate(page + 1)}>
                  下一页
                </B>
              </div>
            )}
          </>
        )}
      </div>
    </Overlay>
  )
}
export function ReleaseDetail() {
  const { popup, pop, epoch } = useSite(),
    { busy, run } = useAction()
  const { data: r, error, reload } = useLoad<Detail>('pricing/' + popup?.id, epoch)
  const [review, show] = useState<Verified | null>(null),
    [confirm, ask] = useState(false)
  const back = () => pop('calendar')
  const act = (action: string) =>
    run(
      async () => {
        await api('pricing/' + action, { id: r?.id })
        back()
      },
      action === 'cancel' ? '已取消定时调价' : '已标记处理',
    )
  return (
    <Overlay
      step={review ? 'review' : 'view'}
      title={review ? '整批撤回预览' : '调价明细'}
      back={back}
      sheet
      width={562}
    >
      {!r ? (
        <LoadState error={error} retry={reload} />
      ) : review ? (
        <Review {...review} back={() => show(null)} />
      ) : (
        <div className="stack">
          <Pair k={r.reason} v={status(r.status)} />
          <Pair k="提交人" v={r.actor} />
          <Pair k={r.scheduled ? '计划时间' : '提交时间'} v={stamp(r.scheduled || r.created, true)} />
          {r.issue && <Hint tone="orange">{r.issue}</Hint>}
          <Changes items={r.items} />
          <div className="live-submit">
            {r.status === 'conflict' && !r.acknowledged && (
              <B variant="border" busy={busy} onClick={() => act('ack')}>
                标记已处理
              </B>
            )}
            {r.status === 'scheduled' && (
              <B variant="border" busy={busy} onClick={() => (confirm ? act('cancel') : ask(true))}>
                {confirm ? '确认取消整个计划' : '取消计划'}
              </B>
            )}
            {r.canUndo && (
              <B
                busy={busy}
                onClick={() =>
                  run(
                    async () => {
                      const input = {
                        entries: r.items.map((i) => ({ name: i.name, rate: i.from, version: i.liveVersion })),
                        scheduled: null,
                        reason: '撤回调价 ' + r.id,
                        undo: r.id,
                      }
                      show(await previewPricing(input))
                    },
                    '',
                    false,
                  )
                }
              >
                预览整批撤回
              </B>
            )}
          </div>
        </div>
      )}
    </Overlay>
  )
}
