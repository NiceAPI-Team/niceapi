import { lazy, Suspense, useState } from 'react'
import { ArrowDown, ArrowUp, Calculator, ChevronDown, GitBranch, Plus, X } from 'lucide-react'
import { B, IconBtn, Select } from './ui'
import type { Rate } from './data'
import {
  type Branch,
  type Predicate,
  type Metric,
  type Segment,
  type PriceKey,
  criteria,
  describe,
  metrics,
  operators,
  quantityLimit,
} from './condition-data'
import { fieldLabels } from './condition-summary'

const ImportRules = lazy(() => import('./condition-import'))
const Trial = lazy(() => import('./simulator').then((m) => ({ default: m.Simulator })))
type Kind = 'replace' | 'bands' | 'fee'
const emptyTest = (metric: Metric = 'total', value = 128000): Predicate => ({ metric, op: 'gt', value })
const emptyBand = (): Segment => ({ metric: 'total', after: 128000, unit: '' })
function fresh(kind: Kind, existing: Branch[]): Branch {
  const prefix = kind === 'bands' ? '分段累进' : kind === 'fee' ? '单次附加' : '调整单价'
  let name = prefix
  for (let n = 2; existing.some((r) => r.name === name); n++) name = prefix + ' ' + n
  if (kind === 'bands') return { name, when: [], bands: [emptyBand()] }
  return { name, when: [emptyTest()], ...(kind === 'fee' ? { fee: '' } : { rates: { output: '' } }) }
}
function Quantity({
  label,
  max,
  value,
  change,
  optional = false,
}: {
  label: string
  max: number
  value?: number
  change: (n: number) => void
  optional?: boolean
}) {
  return (
    <input
      className="entry"
      type="number"
      aria-label={label}
      min={0}
      max={max}
      step={1}
      inputMode="numeric"
      placeholder={optional ? '不限' : '数量'}
      required={!optional}
      value={value != null && value >= 0 ? value : ''}
      onChange={(e) => change(e.currentTarget.value === '' ? -1 : e.currentTarget.valueAsNumber)}
    />
  )
}
function Price({ value, label, change }: { value: string; label: string; change: (v: string) => void }) {
  return (
    <input
      className="entry"
      aria-label={label}
      required
      inputMode="decimal"
      autoComplete="off"
      maxLength={14}
      placeholder="USD"
      value={value}
      onChange={(e) => change(e.currentTarget.value)}
    />
  )
}
function BranchEditor({ rule, save }: { rule: Branch; save: (next: Branch) => void }) {
  const { when, bands = [], rates = {} } = rule
  const cells = Object.entries(rates) as [PriceKey, string][]
  const set = (patch: Partial<Branch>) => save({ ...rule, ...patch })
  const edit = (index: number, patch: Partial<Predicate>) =>
    set({ when: when.map((t, i) => (i === index ? { ...t, ...patch } : t)) })
  const segment = (index: number, patch: Partial<Segment>) =>
    set({ bands: bands.map((b, i) => (i === index ? { ...b, ...patch } : b)) })
  const price = (index: number, key?: PriceKey, value?: string) => {
    const entries = cells.flatMap(([k, v], i) => (i !== index ? [[k, v]] : key ? [[key, value ?? v]] : []))
    set({ rates: entries.length ? Object.fromEntries(entries) : undefined })
  }
  const free = (Object.keys(fieldLabels) as PriceKey[]).filter((k) => rates[k] == null)
  const addBand = () => {
    const last = bands.at(-1)
    if (!last?.through)
      return set({
        bands: [
          ...bands,
          {
            ...emptyBand(),
            metric:
              (Object.keys(metrics) as Metric[]).find((k) => !bands.some((b) => b.metric === k)) || 'total',
          },
        ],
      })
    set({ bands: [...bands, { metric: last.metric, after: last.through, unit: '' }] })
  }
  const label = (i: number) => '条件 ' + (i + 1)
  const part = (i: number) => '分段 ' + (i + 1)
  return (
    <div className="rule-card">
      <label className="rule-name">
        <b>分支名称</b>
        <input
          className="entry"
          maxLength={28}
          required
          value={rule.name}
          onChange={(e) => set({ name: e.currentTarget.value })}
        />
      </label>
      <div className="rule-title">
        <b>当</b>
        <span>{when.length ? '以下条件同时成立' : '没有命中前面的分支'}</span>
        {when.length < 4 && (
          <button
            type="button"
            className="route-link"
            onClick={() => set({ when: [...when, when.length ? emptyTest('output', 1000) : emptyTest()] })}
          >
            <Plus size={14} />
            添加条件
          </button>
        )}
      </div>
      {when.map((t, i) => (
        <div key={i} className="rule-test">
          <Select
            label={label(i) + '指标'}
            value={t.metric}
            options={metrics}
            onChange={(v) => edit(i, { metric: v as Metric })}
          />
          <Select
            label={label(i) + '比较方式'}
            value={t.op}
            options={operators}
            onChange={(v) => edit(i, { op: v as Predicate['op'] })}
          />
          <Quantity
            label={label(i) + '阈值'}
            value={t.value}
            max={quantityLimit(t.metric)}
            change={(n) => edit(i, { value: n })}
          />
          <IconBtn
            label={'删除' + label(i)}
            icon={X}
            size={16}
            onClick={() => set({ when: when.filter((_, j) => i !== j) })}
          />
        </div>
      ))}
      {!when.length && <small>不加条件会覆盖后面所有分支，请放在最后。</small>}
      <div className="rule-title">
        <b>则</b>
        <span>单价按 USD / 百万 tokens，按次费用另计</span>
      </div>
      {cells.map(([key, v], i) => (
        <div key={i} className="rule-cell">
          <span>替换</span>
          <Select
            label={'替换项 ' + (i + 1)}
            value={key}
            options={Object.fromEntries([key, ...free].map((k) => [k, fieldLabels[k]]))}
            onChange={(k) => price(i, k as PriceKey)}
          />
          <Price label={fieldLabels[key] + '条件价'} value={v} change={(p) => price(i, key, p)} />
          <IconBtn label={'移除' + fieldLabels[key] + '条件价'} icon={X} size={16} onClick={() => price(i)} />
        </div>
      ))}
      {bands.map((b, i) => (
        <div key={i} className="rule-segment">
          <div className="rule-cell">
            <span>加收</span>
            <Select
              label={part(i) + '指标'}
              options={metrics}
              value={b.metric}
              onChange={(key) => segment(i, { metric: key as Metric })}
            />
            <Price label={part(i) + '加收单价'} value={b.unit} change={(unit) => segment(i, { unit })} />
            <IconBtn
              label={'删除' + part(i)}
              icon={X}
              size={16}
              onClick={() => set({ bands: bands.length === 1 ? undefined : bands.filter((_, j) => i !== j) })}
            />
          </div>
          <div className="rule-interval">
            <span>超过</span>
            <Quantity
              label={part(i) + '下限（不含）'}
              max={quantityLimit(b.metric) - 1}
              value={b.after}
              change={(after) => segment(i, { after })}
            />
            <span>至</span>
            <Quantity
              label={part(i) + '上限（包含）'}
              optional
              max={quantityLimit(b.metric)}
              value={b.through}
              change={(n) => segment(i, { through: n < 0 ? undefined : n })}
            />
            <span>含上限</span>
          </div>
        </div>
      ))}
      {!!bands.length && (
        <small>只在原单价上加收区间内的用量。同一指标按区间递增，不可重叠。不同指标可叠加。</small>
      )}
      {rule.fee != null && (
        <div className="rule-cell">
          <span>另收</span>
          <span>每次请求 · USD</span>
          <Price label="分支按次附加费" value={rule.fee} change={(fee) => set({ fee })} />
          <IconBtn label="移除按次附加费" icon={X} size={16} onClick={() => set({ fee: undefined })} />
        </div>
      )}
      <div className="rule-actions">
        {!!free.length && (
          <B
            variant="border"
            size="sm"
            icon={Plus}
            onClick={() => set({ rates: { ...rates, [free[0]]: '' } })}
          >
            替换单价
          </B>
        )}
        {bands.length < 6 && (
          <B variant="border" size="sm" icon={Plus} onClick={addBand}>
            累进加收
          </B>
        )}
        {rule.fee == null && (
          <B variant="border" size="sm" icon={Plus} onClick={() => set({ fee: '' })}>
            按次附加
          </B>
        )}
      </div>
      <div className="rule-formula" aria-live="polite">
        <b>{criteria(when)}</b>
        <span>{describe(rule, fieldLabels)}</span>
      </div>
    </div>
  )
}

export default function ConditionEditor({
  rate,
  set,
  label,
  trialAllowed,
}: {
  rate: Rate
  set: (r: Rate) => void
  label: string
  trialAllowed: boolean
}) {
  const rules = rate.conditions || []
  const [opened, open] = useState(false),
    [index, pick] = useState(0),
    [trial, showTrial] = useState(false)
  const active = Math.min(index, Math.max(0, rules.length - 1))
  const write = (values: Branch[], selected: number) => {
    set({ ...rate, conditions: values.length ? values : undefined })
    pick(Math.max(0, selected))
  }
  const add = (kind: Kind) => {
    const list = [...rules]
    const insert = rules.at(-1)?.when.length === 0 ? rules.length - 1 : rules.length
    const next = fresh(kind, rules)
    if (insert !== rules.length && !next.when.length) next.when = [emptyTest()]
    list.splice(insert, 0, next)
    write(list, insert)
  }
  const move = (direction: number) => {
    const target = active + direction
    const next = [...rules]
    const [entry] = next.splice(active, 1)
    next.splice(target, 0, entry)
    write(next, target)
  }
  return (
    <section className="rule-workspace">
      <button type="button" className="rule-trigger" aria-expanded={opened} onClick={() => open(!opened)}>
        <GitBranch size={17} />
        <strong>条件计费</strong>
        <small>{rules.length ? rules.length + ' 个分支 · 只用首个命中项' : '按条件替换单价或分段加收'}</small>
        <ChevronDown size={17} />
      </button>
      {opened && (
        <div className="rule-body">
          <small>
            总输入含缓存，总输出含推理。先选时段与阶梯，再依次检查条件。最多 8 个分支，每条最多 4 个条件、6
            段加收。
          </small>
          {!rules.length && !rate.schedule && !rate.tier && !rate.extra && (
            <Suspense fallback={null}>
              <ImportRules rate={rate} set={set} />
            </Suspense>
          )}
          {!rules.length ? (
            <div className="rule-actions">
              <B variant="border" size="sm" icon={Plus} onClick={() => add('replace')}>
                按条件改价
              </B>
              <B variant="border" size="sm" icon={Plus} onClick={() => add('bands')}>
                分段累进
              </B>
              <B variant="border" size="sm" icon={Plus} onClick={() => add('fee')}>
                按次附加
              </B>
            </div>
          ) : (
            <>
              <div className="rule-tabs" role="group" aria-label={label + '分支顺序'}>
                {rules.map((r, i) => (
                  <button
                    type="button"
                    key={i}
                    title={criteria(r.when)}
                    aria-pressed={i === active}
                    onClick={() => pick(i)}
                  >
                    <span>{i + 1}</span>
                    {r.name || '未命名'}
                  </button>
                ))}
              </div>
              <div className="rule-controls">
                <strong>
                  {label} · 分支 {active + 1}
                </strong>
                <IconBtn
                  label="上移分支"
                  icon={ArrowUp}
                  size={16}
                  disabled={active === 0}
                  onClick={() => move(-1)}
                />
                <IconBtn
                  label="下移分支"
                  icon={ArrowDown}
                  size={16}
                  disabled={active === rules.length - 1}
                  onClick={() => move(1)}
                />
                <IconBtn
                  label="移除当前分支"
                  icon={X}
                  size={16}
                  onClick={() =>
                    write(
                      rules.filter((_, j) => j !== active),
                      Math.min(active, rules.length - 2),
                    )
                  }
                />
              </div>
              <BranchEditor
                rule={rules[active]}
                save={(next) =>
                  write(
                    rules.map((r, i) => (i === active ? next : r)),
                    active,
                  )
                }
              />
              <small>
                未设置的单价沿用原价，未命中时使用原价。替换单价和累进加收参与折扣，按次费另加且不打折。预留按可能的最高费用计算。
              </small>
              {rate.batch?.cache === 'input' && (
                <small>站内批次按普通输入价计算缓存，缓存条件和累进仍按原始用量判断。</small>
              )}
              <div className="rule-actions">
                {rules.length < 8 && (
                  <B size="sm" variant="border" icon={Plus} onClick={() => add('replace')}>
                    添加分支
                  </B>
                )}
                {trialAllowed && (
                  <B size="sm" variant="border" icon={Calculator} onClick={() => showTrial(true)}>
                    试算当前草稿
                  </B>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {trial && (
        <Suspense fallback={<small>准备账单试算…</small>}>
          <Trial initial={rate} close={() => showTrial(false)} back={() => showTrial(false)} />
        </Suspense>
      )}
    </section>
  )
}
