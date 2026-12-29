import { useState } from 'react'
import { BadgePercent, ChevronRight, History, X, ArrowRight, Pencil, AlertTriangle } from 'lucide-react'
import { api, useSite, useAction, useLoad } from './brain'
import { options, day, stamp } from './data'
import { B, Overlay, Hint, Select, Field, Pair } from './ui'
import { Input, LoadState } from './common'
import { Choices } from './access'
import { ExpiryPicker } from './expiry'
type Rule = { label: string; bps: number; models: string[]; expires: number | null; all: boolean }
type Active = {
  project: string
  version: number
  rule: Rule | null
  previous?: Rule | null
  active: boolean
  updated?: number
}
type Preview = {
  revision: string
  next: Active
  history: {
    matched: number
    skipped: number
    losses: number
    known: number
    limited: boolean
    before: string
    after: string
    delta: string
  }
}
const usd = (s: string) => {
  const n = BigInt(s)
  const abs = n < 0n ? -n : n
  const amount =
    (abs / 1000000000n).toLocaleString('en-US') +
    '.' +
    String(abs % 1000000000n)
      .padStart(9, '0')
      .replace(/0+$/, '')
      .padEnd(2, '0')
  return (n < 0n ? '−' : '') + '$' + amount
}
const pct = (rule?: Rule | null) => (rule ? rule.bps / 100 + '%' : '100%')
function AgreementEditor({ current }: { current: Active }) {
  const { s, dismiss } = useSite()
  const { run, busy, error } = useAction()
  const [enabled, toggle] = useState(true)
  const [label, title] = useState(current.rule?.label || '项目优惠')
  const [percent, change] = useState(String((current.rule?.bps ?? 9000) / 100))
  const [models, limit] = useState(current.rule?.models || [])
  const [date, until] = useState(current.rule?.expires ? day(current.rule.expires) : '')
  const [confirm, setConfirm] = useState(false)
  const [form, check] = useState<{ body: unknown; preview: Preview } | null>(null)
  const [allowLoss, accept] = useState(false)
  const restore = (rule?: Rule | null) => {
    toggle(!!rule)
    if (rule) {
      title(rule.label)
      change(String(rule.bps / 100))
      limit(rule.models)
      until(rule.expires ? day(rule.expires) : '')
    }
  }
  const choice = s.models.filter((m) => m.rate.mode !== 'free' || models.includes(m.id))
  const lost = models.filter((n) => !s.models.some((m) => m.id === n))
  const edit = () => {
    check(null)
    setConfirm(false)
    accept(false)
  }
  const submit = () => {
    if (form) {
      void run(async () => {
        await api('pricing/agreements/publish', {
          ...(form.body as object),
          revision: form.preview.revision,
          confirmed: confirm,
          acceptLoss: allowLoss,
        })
        dismiss()
      }, '协议价已更新')
    } else {
      const body = {
        project: current.project,
        version: current.version,
        rule: enabled
          ? {
              label,
              bps: Math.round(Number(percent) * 100),
              models,
              all: !models.length,
              expires: date ? new Date(date + 'T23:59:59.999').getTime() : null,
            }
          : null,
      }
      void run(
        async () => {
          const preview = await api<Preview>('pricing/agreements/preview', body)
          check({ body, preview })
        },
        '',
        false,
      )
    }
  }
  const next = form?.preview.next.rule
  const h = form?.preview.history
  const text = (rule?: Rule | null) =>
    rule ? (rule.models.length ? rule.models.join('、') : '全部收费模型（含以后发布的模型）') : '按站点原价'
  return (
    <form
      className="stack agreement"
      onSubmit={(e) => {
        e.preventDefault()
        if (e.currentTarget.checkValidity()) submit()
      }}
    >
      <div className="agreement-head">
        <div>
          <span>
            <BadgePercent size={16} />
            {current.active ? current.rule?.label : '站点统一价'} · 版本 {current.version}
          </span>
          <strong>{pct(current.active ? current.rule : null)}</strong>
          <small>
            {current.active ? text(current.rule) : current.rule ? '原协议已到期' : '当前执行站点公开价'}
          </small>
        </div>
        <ChevronRight size={19} />
        <div>
          <span>{enabled ? label || '新协议' : '取消协议'}</span>
          <strong>{enabled && percent ? Number(percent) + '%' : '100%'}</strong>
          <small>
            {enabled
              ? '即减免 ' + (100 - Number(percent)).toFixed(2).replace(/\.?0+$/, '') + '%'
              : '恢复统一价'}
          </small>
        </div>
      </div>
      {!form ? (
        <fieldset disabled={busy} className="stack">
          <div className="agreement-tools">
            {current.version > 1 && (
              <B size="sm" variant="border" icon={History} onClick={() => restore(current.previous)}>
                沿用上一版
              </B>
            )}
            {current.rule && (
              <B size="sm" variant="border" icon={enabled ? X : Pencil} onClick={() => toggle(!enabled)}>
                {enabled ? '结束协议' : '编辑协议'}
              </B>
            )}
          </div>
          {enabled && (
            <>
              <div className="live-fields">
                <Input
                  label="协议名称"
                  hint="会显示在用户的账单上"
                  maxLength={36}
                  required
                  v={label}
                  change={title}
                />
                <Input
                  label="按原价的百分之几收取"
                  type="number"
                  required
                  step="0.01"
                  min="0.01"
                  max="99.99"
                  v={percent}
                  change={change}
                  hint="例如 80 表示八折"
                />
              </div>
              <Field label="有效期" hint="按本机日期当天结束，之后自动恢复站点原价。">
                <ExpiryPicker value={date} onChange={until} />
              </Field>
              <Field label="适用模型" hint="只对已有权限的模型生效，不会扩大项目权限。">
                <Choices
                  options={options(choice)}
                  selected={models}
                  change={limit}
                  label="协议适用模型"
                  all="全部收费模型"
                />
              </Field>
              {!!lost.length && (
                <button
                  type="button"
                  className="route-link"
                  onClick={() => limit(models.filter((m) => !lost.includes(m)))}
                >
                  移除已下架模型 · {lost.length}
                </button>
              )}
            </>
          )}
          <Hint>
            在模型时段价、服务档位与批处理价基础上计算。工具费、每次附加费和最低消费按原标准收取。采购成本保持不变。
          </Hint>
        </fieldset>
      ) : (
        h && (
          <>
            <Pair k="生效范围" v={text(next)} />
            {next && <Pair k="有效至" v={next.expires ? stamp(next.expires, true) : '长期'} />}
            <div className="agreement-impact">
              <b>近 7 天账单回放 · {h.matched} 笔</b>
              <p>
                {usd(h.before)} <ArrowRight size={16} /> <strong>{usd(h.after)}</strong>
              </p>
              <small>
                销售额变化 {usd(h.delta)} · {h.known} 笔有采购价 · {h.skipped} 笔用量不完整已跳过
                {h.limited ? ' · 仅最近 1000 笔' : ''}
              </small>
            </div>
            <small>
              按每笔原始价表重算，不含退款。仅供判断影响，不会追溯扣款。已开始的请求和批次按原协议结算。
            </small>
            {h.losses > 0 && (
              <label className="agreement-ack">
                <input type="checkbox" checked={allowLoss} onChange={(e) => accept(e.target.checked)} />
                <AlertTriangle size={17} />
                其中 {h.losses} 笔低于采购成本，确认仍要应用
              </label>
            )}
            <label className="agreement-ack">
              <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
              我已核对项目、范围和实际收取比例
            </label>
          </>
        )
      )}
      {error && <Hint tone="orange">{error}</Hint>}
      <div className="agreement-buttons">
        {form && (
          <B variant="border" onClick={edit} disabled={busy}>
            返回修改
          </B>
        )}
        <B
          submit
          busy={busy}
          disabled={form ? !confirm || (!!h?.losses && !allowLoss) : enabled && !!lost.length}
        >
          {form ? '确认发布协议价' : '预览影响'}
        </B>
      </div>
    </form>
  )
}
export default function Agreements() {
  const { s, epoch } = useSite()
  const [project, choose] = useState(
    s.projects.find((p) => p.id === s.project)?.id || s.projects[0]?.id || '',
  )
  const { data, error, reload } = useLoad<Active>(
    project ? 'pricing/agreements?project=' + encodeURIComponent(project) : null,
    epoch,
  )
  return (
    <Overlay
      title="项目协议价"
      subtitle="每个项目只使用一份协议。输入收取比例即可预览实际费用。"
      width={636}
      sheet
    >
      <div className="stack">
        <Field label="选择项目">
          <Select label="协议价项目" options={options(s.projects)} value={project} onChange={choose} />
        </Field>
        {data ? (
          <AgreementEditor key={project + ':' + data.version} current={data} />
        ) : (
          <LoadState error={error} retry={reload} />
        )}
      </div>
    </Overlay>
  )
}
