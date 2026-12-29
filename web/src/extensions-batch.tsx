import { useState } from 'react'
import { ArrowRight, CloudDownload } from 'lucide-react'
import { api, useSite, useAction } from './brain'
import { number, type Channel } from './data'
import { ImpactHints, type Impact } from './extensions-impact'
import { Input } from './common'
import { failureText } from './extensions-providers'
import { B, Empty, Hint, Label, Overlay, Row, Toggle } from './ui'
const actions = { label: '设置分组', limits: '调整限额', pause: '暂停渠道', resume: '启用渠道' }
export type Action = keyof typeof actions
const names = {
  label: '分组',
  enabled: '状态',
  parallel: '并发上限',
  timeout: '请求超时',
  rpm: '每分钟请求数',
  tpm: '每分钟 tokens',
}
type Review = {
  review: string
  changes: { id: string; before: Change; after: Change }[]
  impact: Impact
}
type Change = {
  name: string
  label: string
  enabled: boolean
  parallel: number
  timeout: number
  rpm: number
  tpm: number
}
const display = (key: keyof typeof names, row: Change) => {
  if (key === 'label') return row.label || '未分组'
  if (key === 'enabled') return row.enabled ? '启用' : '暂停'
  if (key === 'timeout') return row.timeout + ' 秒'
  return row[key] ? number(row[key]) : '不限'
}
export function BatchEditor({
  action,
  rows,
  groups,
  done,
  close,
}: {
  action: Action
  rows: Channel[]
  groups: string[]
  done: () => void
  close: () => void
}) {
  const { busy, run, error } = useAction()
  const [review, show] = useState<Review>()
  const [confirm, accept] = useState(false),
    [label, rename] = useState('')
  const [limits, change] = useState({ parallel: '', timeout: '', rpm: '', tpm: '' })
  const payload = {
    action,
    items: rows.map((c) => ({ id: c.id, version: c.version })),
    ...(action === 'label'
      ? { label }
      : action === 'limits'
        ? {
            limits: Object.fromEntries(
              Object.entries(limits)
                .filter(([, v]) => v !== '')
                .map(([k, v]) => [k, Number(v)]),
            ),
          }
        : {}),
  }
  const check = () =>
    run(
      async () => {
        show(await api<Review>('extensions/channels/preview', payload))
      },
      '',
      false,
    )
  const apply = () =>
    run(
      async () => {
        await api('extensions/channels/apply', { ...payload, review: review?.review, confirm })
        done()
      },
      '已更新 ' + (review?.changes.length || 0) + ' 条渠道',
    )
  const fill = Object.entries(limits).filter(([, v]) => v !== '')
  const invalid =
    action === 'limits' && (!fill.length || fill.some(([, v]) => !Number.isSafeInteger(Number(v))))
  const impact = review?.impact
  const reset = () => {
    show(undefined)
    accept(false)
  }
  return (
    <Overlay
      title={actions[action] + ' · ' + rows.length + ' 条'}
      subtitle={
        review
          ? '仅更新有变化的渠道。提交前将再次检查版本和影响范围。'
          : '下一步可核对每条渠道的变化，尚未修改配置。'
      }
      close={close}
      width={640}
      step={review ? 'review' : 'edit'}
      back={review ? reset : undefined}
      foot={
        <>
          {review ? (
            <>
              <B variant="ghost" disabled={busy} onClick={reset}>
                返回编辑
              </B>
              <B
                busy={busy}
                disabled={!review.changes.length || (!!impact?.needsConfirmation && !confirm)}
                variant={action === 'pause' ? 'danger' : 'primary'}
                onClick={apply}
              >
                确认{actions[action]}
              </B>
            </>
          ) : (
            <>
              <B variant="ghost" onClick={close}>
                取消
              </B>
              <B busy={busy} disabled={invalid} onClick={check} end={ArrowRight}>
                预览变更
              </B>
            </>
          )}
        </>
      }
    >
      <div className="stack">
        {error && <Hint tone="orange">{error}</Hint>}
        {review && impact ? (
          <>
            {!review.changes.length ? (
              <Empty title="所选渠道无需更新" detail="这些渠道已经符合目标配置。" />
            ) : (
              <>
                <div className="ex-summary">
                  <b>
                    更新 {review.changes.length} 条 · 跳过 {rows.length - review.changes.length} 条
                  </b>
                  <span>关联 {impact.models.length} 个启用模型</span>
                </div>
                <ImpactHints impact={impact} />
                <div className="ec-review">
                  {review.changes.map(({ id, before, after }) => (
                    <div className="ex-change" key={id}>
                      <div>
                        <strong>{before.name}</strong>
                        {(Object.keys(names) as (keyof typeof names)[])
                          .filter((k) => before[k] !== after[k])
                          .map((k) => (
                            <p key={k}>
                              {names[k]} · {display(k, before)} → {display(k, after)}
                            </p>
                          ))}
                      </div>
                    </div>
                  ))}
                </div>
                {impact.needsConfirmation && (
                  <Row
                    name="已确认可能出现的服务中断"
                    desc="请先告知受影响的项目或配置备用线路。"
                    side={<Toggle label="已确认服务影响" on={confirm} change={accept} />}
                  />
                )}
              </>
            )}
          </>
        ) : (
          <>
            <div className="ec-picks">
              {rows.map((c) => (
                <Label key={c.id}>{c.name}</Label>
              ))}
            </div>
            {action === 'label' ? (
              <>
                <Input
                  label="分组名称"
                  maxLength={24}
                  v={label}
                  change={rename}
                  disabled={busy}
                  placeholder="例如 上海主线路"
                  hint="留空移除分组。分组仅用于筛选和管理，不改变选路。"
                />
                {groups.length > 0 && (
                  <div className="ec-picks">
                    {groups.map((g) => (
                      <B
                        key={g}
                        size="sm"
                        variant={label === g ? 'soft' : 'border'}
                        onClick={() => rename(g)}
                        disabled={busy}
                      >
                        {g}
                      </B>
                    ))}
                  </div>
                )}
              </>
            ) : action === 'limits' ? (
              <>
                <div className="live-fields">
                  {(Object.keys(limits) as (keyof typeof limits)[]).map((k) => (
                    <Input
                      key={k}
                      label={names[k] + (k === 'timeout' ? ' · 秒' : '')}
                      type="number"
                      step={1}
                      min={k === 'parallel' ? 1 : k === 'timeout' ? 2 : 0}
                      v={limits[k]}
                      disabled={busy}
                      change={(v) => change({ ...limits, [k]: v })}
                      placeholder="保持原值"
                    />
                  ))}
                </div>
                <Hint>
                  仅调整已填写的项。并发 1–512，请求超时 2–600 秒。每分钟的限额填 0 表示不单独限制。
                </Hint>
              </>
            ) : (
              <Hint tone={action === 'pause' ? 'orange' : 'blue'}>
                {action === 'pause'
                  ? '暂停后不再为新请求选用这些渠道。将检查独占线路与项目白名单。'
                  : '启用后，已配置模型的线路可再次参与调度。提交前请确认上游凭据有效。'}
              </Hint>
            )}
          </>
        )}
      </div>
    </Overlay>
  )
}

type Discovery = {
  channel: string
  error?: string
  items: number
  addedCount: number
  removedCount: number
  missingCount: number
}
export function Discover({
  rows,
  close,
  refresh,
}: {
  rows: Channel[]
  close: () => void
  refresh: () => void
}) {
  const { pop } = useSite()
  const { busy, error, run } = useAction()
  const [result, fill] = useState<Discovery[]>()
  const collect = () =>
    run(
      async () => {
        const reply = await api<{ results: Discovery[] }>('inventory/check', {
          channels: rows.map((c) => c.id),
          versions: Object.fromEntries(rows.map((c) => [c.id, c.version])),
          compact: true,
        })
        fill(reply.results)
        refresh()
      },
      '',
      false,
    )
  return (
    <Overlay
      title="批量检查目录"
      width={610}
      subtitle="只拉取模型目录并记录差异，不进行模型推理或自动修改公开模型。"
      close={close}
      foot={
        result ? (
          <B onClick={close}>完成</B>
        ) : (
          <>
            <B variant="ghost" onClick={close}>
              取消
            </B>
            <B icon={CloudDownload} busy={busy} disabled={rows.length > 12} onClick={collect}>
              检查 {rows.length} 条渠道
            </B>
          </>
        )
      }
    >
      <div className="stack">
        {error && <Hint tone="orange">{error}</Hint>}
        {rows.length > 12 && <Hint tone="orange">请一次选择至多 12 条渠道。</Hint>}
        {rows.map((c) => {
          const d = result?.find((r) => r.channel === c.id)
          return (
            <div className="ex-change" key={c.id}>
              <div>
                <strong>{c.name}</strong>
                {d?.error ? (
                  <p>检查未成功 · {failureText(d.error)}</p>
                ) : d ? (
                  <p>
                    共 {d.items} 个 · 新增 {d.addedCount} · 移除 {d.removedCount} · 已关联但缺失{' '}
                    {d.missingCount}
                  </p>
                ) : (
                  <p>{c.url}</p>
                )}
              </div>
              {d && (
                <B
                  size="sm"
                  variant="border"
                  onClick={() => {
                    close()
                    pop('inventory', c.id)
                  }}
                >
                  查看差异
                </B>
              )}
            </div>
          )
        })}
      </div>
    </Overlay>
  )
}
