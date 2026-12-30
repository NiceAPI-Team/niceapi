import { useEffect, useState } from 'react'
import { Moon, Sunrise, RotateCcw, Calculator, Settings2, ExternalLink } from 'lucide-react'
import { api, errorText, useSite } from './brain'
import { money, type Rate, qtyName } from './data'
import { Overlay, Select, Hint, Row, Toggle } from './ui'
import { Input } from './common'
import { Signal } from './connect'
import { evidenceName, evidenceDetail, type Evidence } from './condition-data'
import { ConditionTrial } from './condition-trial'
import { meterStart, UnitRate } from './unit-rate'
import { PriceMatrix, rateTemplate } from './rate-grid'
import { ConvertTrigger } from './price-convert-trigger'
import { templateNames, extras, fees, batchLabel, examples, sources, serviceTiers } from './rate-options'

type Line = Evidence & { quantity: number; amount: number; unit: string; factorBps?: number }
type Result = {
  base: number
  peak?: number
  reserve?: number | null
  peakReserve?: number | null
  threshold: number | null
  lines: Line[]
  peakLines?: Line[]
}
const primary = {
  total: '总输入（含缓存）',
  read: '其中缓存命中',
  output: '总输出（含推理）',
  reasoning: '其中推理',
}
const expanded = {
  write: '写入合计（不含 1 小时）',
  write1h: '1 小时写入',
  write30m: '其中 30 分钟写入',
  write12h: '其中 12 小时写入',
  webSearch: '联网搜索次数',
  webFetch: '网页抓取次数',
}
const media = {
  audioInput: '音频未命中',
  audioRead: '音频命中',
  audioOutput: '音频输出',
  imageInput: '图片未命中',
  imageRead: '图片命中',
  imageOutput: '图片输出',
  videoInput: '视频未命中',
  videoRead: '视频命中',
}
const labels: Record<string, string> = {
  input: '普通输入',
  read: '缓存命中',
  write: '普通写入',
  write1h: '1 小时写入',
  output: '普通输出',
  request: '请求',
  image: '有效图片',
  second: '视频秒数',
  audioSecond: '音频秒数',
  character: '输入字符',
  ...extras,
  ...fees,
  minimum: '最低消费补差',
}
const sample: Record<string, string> = { total: '10000', read: '8000', output: '1000', reasoning: '0' }
function makeUsage(values: Record<string, string>) {
  const count = (k: string) => Number(values[k] || 0)
  const total = count('total'),
    read = count('read'),
    write = count('write'),
    write1h = count('write1h'),
    output = count('output')
  const input = total - read - write - write1h
  const sum = (...fields: string[]) => fields.reduce((n, k) => n + count(k), 0)
  if (Object.values(values).some((s) => !Number.isSafeInteger(+s) || +s < 0 || +s > 1e8))
    return '请填写 0 到 1 亿之间的整数。'
  if (input < 0) return '缓存命中和写入合计不能超过总输入。'
  if (sum('write30m', 'write12h') > write) return '30 分钟和 12 小时写入合计不能超过写入合计。'
  if (
    sum('audioInput', 'imageInput', 'videoInput') > input ||
    sum('audioRead', 'imageRead', 'videoRead') > read
  )
    return '媒体用量不能超过对应的未命中输入或缓存命中量。'
  if (sum('reasoning', 'audioOutput', 'imageOutput') > output)
    return '推理、音频和图片输出之和不能超过总输出。'
  const detail = Object.fromEntries(
    [...Object.keys(extras), 'webSearch', 'webFetch'].map((k) => [k, count(k)]),
  )
  return { input, read, write, write1h, output, detail }
}
function Breakdown({ lines, session = false }: { lines: Line[]; session?: boolean }) {
  return (
    <div className="sim-lines">
      {lines.map((l, i) => (
        <div key={i}>
          <span>
            {session && l.kind === 'request' ? '实时会话' : evidenceName(l) || labels[l.kind] || l.kind}
            <small>
              {l.kind === 'condition'
                ? evidenceDetail(l)
                : l.kind === 'minimum'
                  ? '按整笔费用计算'
                  : l.quantity.toLocaleString() +
                    ' × $' +
                    l.unit +
                    (l.kind === 'audioSecond'
                      ? ' / 60'
                      : l.kind === 'character'
                        ? ' / 百万字符'
                        : ['image', 'second'].includes(l.kind)
                          ? ''
                          : l.kind in fees || l.kind === 'request'
                            ? session && l.kind === 'request'
                              ? ' / 会话'
                              : ' / 次'
                            : ' / 百万') +
                    (l.factorBps ? ' × ' + l.factorBps / 100 + '%' : '')}
            </small>
          </span>
          <b>{l.kind === 'condition' && l.unit === '0' ? '已匹配' : money(l.amount, 9)}</b>
        </div>
      ))}
      {!lines.length && <small>输入用量后显示各项小计。</small>}
    </div>
  )
}
export function Simulator({
  initial,
  close,
  back,
}: { initial?: Rate; close?: () => void; back?: () => void } = {}) {
  const { s } = useSite()
  const units: Record<string, Rate> = {
    duration: meterStart('transcription', '0.006'),
    speech: meterStart('speech', '15'),
    picture: { ...meterStart('image', '0.02'), maxQuantity: 4 },
  }
  const available = s.models.filter((m) => m.rate.mode !== 'free')
  const cards: Record<string, Rate> = Object.fromEntries(available.map((m) => ['model:' + m.id, m.rate]))
  if (initial) cards.converted = initial
  const [id, choose] = useState(initial ? 'converted' : 'flash'),
    [rate, setRate] = useState<Rate>(() => initial || rateTemplate('flash'))
  const [quantity, amount] = useState('1'),
    [spec, specify] = useState('')
  const [fields, set] = useState(sample),
    [bulk, asBulk] = useState(false),
    [tier, setTier] = useState('standard'),
    [high, peak] = useState(false),
    [modified, mark] = useState(false)
  const [generation, refresh] = useState(0)
  const [answer, receive] = useState<{ key: string; data?: Result; error?: string }>()
  const reset = (key: string) => {
    choose(key)
    const next = cards[key] || units[key] || rateTemplate(key)
    setRate(next)
    specify(Object.keys(next.values || {})[0] || '')
    amount(
      String(
        next.unit === 'second'
          ? 5
          : Math.min(
              next.maxQuantity || 1,
              next.unit === 'audioSecond' ? 18 : next.unit === 'character' ? 1000 : 1,
            ),
      ),
    )
    mark(false)
    asBulk(false)
    setTier('standard')
    peak(false)
    refresh((n) => n + 1)
  }
  const session = available.some((m) => m.kind === 'realtime' && 'model:' + m.id === id)
  const physical = rate.mode === 'variants' || rate.mode === 'metered'
  const sampleUsage = makeUsage(fields)
  const usage =
    rate.mode !== 'tokens'
      ? {}
      : typeof sampleUsage === 'string'
        ? sampleUsage
        : {
            ...sampleUsage,
            detail: { ...sampleUsage.detail, serviceTier: rate.serviceBps ? tier : 'standard' },
          }
  const body =
    typeof usage === 'string'
      ? ''
      : JSON.stringify({
          rate,
          sample: usage,
          batch: bulk && !!rate.batch,
          ...(physical ? { spec, quantity: Number(quantity) } : {}),
        })
  useEffect(() => {
    if (!body) return
    const controller = new AbortController()
    const id = window.setTimeout(() => {
      void api<Result>('pricing/simulate', JSON.parse(body), controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) receive({ key: body, data })
        })
        .catch((e) => {
          if (!controller.signal.aborted) receive({ key: body, error: errorText(e) })
        })
    }, 200)
    return () => {
      window.clearTimeout(id)
      controller.abort()
    }
  }, [body])
  const current = answer?.key === body ? answer : undefined
  const result = current?.data
  const failure = typeof usage === 'string' ? usage : current?.error
  const showPeak = high && !!rate.schedule
  const input = (table: Record<string, string>) => (
    <div className="sim-fields">
      {Object.entries(table).map(([k, label]) => (
        <Input
          key={k}
          type="number"
          min={0}
          max={100000000}
          step={1}
          inputMode="numeric"
          label={label}
          v={fields[k] ?? '0'}
          change={(v) => set((prev) => ({ ...prev, [k]: v }))}
        />
      ))}
    </div>
  )
  return (
    <Overlay
      close={close}
      back={back}
      title="价格试算"
      subtitle="只试算费用，不调用上游，也不改价。"
      sheet
      width={578}
    >
      <div className="stack simulator">
        <div className="sim-source">
          <Select
            label="试算价表"
            value={id}
            onChange={reset}
            options={{
              ...(initial
                ? { converted: initial.conditions ? '条件计费 · 当前草稿' : '本次换算 · 建议售价' }
                : {}),
              ...templateNames,
              duration: '语音识别 · 时长示例',
              speech: '语音合成 · 字符示例',
              picture: '图像生成 · 按张示例',
              ...Object.fromEntries(available.map((m) => ['model:' + m.id, '当前售价 · ' + m.name])),
            }}
          />
          {rate.mode === 'tokens' && (
            <ConvertTrigger
              target={{
                rate,
                set: (v, selectedPeak) => {
                  mark(true)
                  setRate(v)
                  peak(!!selectedPeak)
                },
                use: 'trial',
                high: showPeak,
              }}
            />
          )}
          <button
            type="button"
            className="route-link"
            onClick={() => {
              reset(id)
              set(sample)
            }}
          >
            <RotateCcw size={14} />
            重置
          </button>
        </div>
        <div
          className="sim-results"
          role="group"
          aria-label="试算结果"
          aria-live="polite"
          aria-busy={!result && !failure}
        >
          <button type="button" onClick={() => peak(false)} aria-pressed={!showPeak}>
            <Signal />
            <span>
              {rate.schedule ? <Moon size={15} /> : <Calculator size={15} />}
              {rate.schedule ? '低峰' : '单次'}费用
            </span>
            <strong>{money(result?.base, 9)}</strong>
          </button>
          {rate.schedule && (
            <button type="button" onClick={() => peak(true)} aria-pressed={showPeak}>
              <Signal />
              <span>
                <Sunrise size={15} />
                高峰费用
              </span>
              <strong>{money(result?.peak, 9)}</strong>
            </button>
          )}
        </div>
        {failure ? (
          <Hint tone="orange">{failure}</Hint>
        ) : (
          <div className="sim-note">
            <span>
              {modified ? (
                '已调整单价'
              ) : units[id] ? (
                '示例价，可在下方修改'
              ) : id === 'converted' ? (
                initial?.conditions ? (
                  '当前草稿 · 不发布'
                ) : (
                  '本次换算的建议售价'
                )
              ) : cards[id] ? (
                '当前模型售价'
              ) : (
                <a href={examples[id]?.url || sources.deepseek} rel="noreferrer" target="_blank">
                  美元参考价 <ExternalLink size={12} />
                </a>
              )}
            </span>
            <span>
              {result?.threshold
                ? '输入超过 ' + result.threshold.toLocaleString() + '，整笔切档'
                : rate.schedule
                  ? '点击时段查看明细'
                  : rate.mode === 'tokens'
                    ? '按本次 Token 用量'
                    : physical
                      ? '按' + qtyName(rate) + '计费'
                      : session
                        ? '按成功建立的单个会话计费'
                        : '按单次请求计费'}
            </span>
          </div>
        )}
        {rate.conditions && (
          <ConditionTrial
            rules={rate.conditions}
            lines={showPeak ? result?.peakLines : result?.lines}
            reserve={showPeak ? result?.peakReserve : result?.reserve}
            change={set}
          />
        )}
        {physical && (
          <div className="sim-fields">
            {rate.values && (
              <Select
                label="计费规格"
                options={Object.fromEntries(Object.keys(rate.values).map((k) => [k, k]))}
                value={spec}
                onChange={specify}
              />
            )}
            <Input
              type="number"
              step={1}
              min={rate.unit === 'second' ? 4 : 1}
              max={rate.unit === 'second' ? 30 : rate.maxQuantity}
              label={'实际用量 · ' + qtyName(rate)}
              v={quantity}
              change={amount}
            />
          </div>
        )}
        {rate.mode === 'tokens' && (
          <>
            {input(primary)}
            <details className="live-detail">
              <summary>缓存写入、工具和多模态用量</summary>
              <div className="stack">
                <small>命中、写入和未命中共同组成总输入。30 分钟和 12 小时写入已计入写入合计。</small>
                {input(expanded)}
                <small>以下是输入、命中与输出中的媒体部分，单位为 tokens。</small>
                {input(media)}
              </div>
            </details>
          </>
        )}
        {rate.serviceBps && (
          <Row
            name="上游实际档位"
            desc="按回报值模拟，客户端的请求偏好不作为结算依据。"
            side={
              <Select
                label="上游实际档位"
                value={tier}
                options={{
                  standard: '标准 · 100%',
                  ...Object.fromEntries(
                    Object.entries(serviceTiers).map(([k, n]) => [
                      k,
                      n + ' · ' + (rate.serviceBps?.[k] ?? 10000) / 100 + '%',
                    ]),
                  ),
                }}
                onChange={setTier}
              />
            }
          />
        )}
        {rate.batch && (
          <Row
            name="按站内批次试算"
            desc={batchLabel(rate)}
            side={<Toggle label="按站内批次试算" on={bulk} change={asBulk} />}
          />
        )}
        <section className="sim-breakdown">
          <strong>{rate.schedule ? (showPeak ? '高峰' : '低峰') : ''}费用明细</strong>
          {result ? (
            <Breakdown
              session={session}
              lines={showPeak && result.peakLines ? result.peakLines : result.lines}
            />
          ) : (
            <small>{failure ? '请先修正上面的数值。' : '正在计算…'}</small>
          )}
        </section>
        {rate.mode !== 'variants' && (
          <details className="live-detail" key={generation}>
            <summary>
              <Settings2 size={15} />
              自定义计费规则
            </summary>
            {rate.mode === 'metered' ? (
              <UnitRate
                label="销售"
                rate={rate}
                set={(v) => {
                  mark(true)
                  setRate(v)
                }}
              />
            ) : (
              <PriceMatrix
                rate={rate}
                set={(v) => {
                  mark(true)
                  setRate(v)
                }}
                session={session}
                templates={false}
                canConvert={false}
                priceOnly
                label="销售"
              />
            )}
          </details>
        )}
      </div>
    </Overlay>
  )
}
