import { useEffect, useState } from 'react'
import { api, errorText } from './brain'
import { Hint, Row, Toggle } from './ui'
export type Impact = {
  models: string[]
  offline: string[]
  restricted: { project: string; model: string }[]
  restrictedCount: number
  monitors: number
  pending: number
  needsConfirmation: boolean
}

export function ImpactHints({ impact }: { impact: Impact }) {
  return (
    <>
      {' '}
      {impact.offline.length > 0 && (
        <Hint tone="red">将失去全部可用线路的模型有 {impact.offline.join('、')}。</Hint>
      )}
      {impact.restrictedCount > 0 && (
        <Hint tone="orange">
          另有 {impact.restrictedCount} 个项目与模型组合会因渠道白名单而失去可用线路。
          {impact.restricted.map((p) => p.project + ' / ' + p.model).join('、')}
          {impact.restrictedCount > impact.restricted.length ? '…' : ''}
        </Hint>
      )}
      {(impact.pending > 0 || impact.monitors > 0) && (
        <Hint tone="orange">
          涉及 {impact.pending} 个待处理视频任务，{impact.monitors} 个监控任务。请核对处理状态。
        </Hint>
      )}
    </>
  )
}
type Review = { review: string; impact: Impact }

export function PauseReview({
  id,
  version,
  accept,
}: {
  id: string
  version: number
  accept: (review?: string) => void
}) {
  const [data, show] = useState<Review>()
  const [ack, check] = useState(false)
  const [error, fail] = useState('')
  const [tries, retry] = useState(0)
  useEffect(() => {
    const ctl = new AbortController()
    accept(undefined)
    check(false)
    show(undefined)
    fail('')
    api<Review>('extensions/channels/preview', { action: 'pause', items: [{ id, version }] }, ctl.signal)
      .then((plan) => {
        if (ctl.signal.aborted) return
        show(plan)
        if (!plan.impact.needsConfirmation) accept(plan.review)
      })
      .catch((e) => {
        if (!ctl.signal.aborted) fail(errorText(e))
      })
    return () => ctl.abort()
  }, [id, version, tries, accept])
  if (error)
    return (
      <Hint tone="orange">
        {error}{' '}
        <button type="button" className="text-action" onClick={() => retry((v) => v + 1)}>
          重新检查
        </button>
      </Hint>
    )
  if (!data) return <Hint>正在检查关联模型和项目的可用线路…</Hint>
  const { impact, review } = data
  return (
    <>
      <ImpactHints impact={impact} />
      {impact.needsConfirmation ? (
        <Row
          name="已确认可能出现的服务中断"
          desc="可先配置备用线路，再暂停此渠道。"
          side={
            <Toggle
              label="已确认暂停影响"
              on={ack}
              change={(v) => {
                check(v)
                accept(v ? review : undefined)
              }}
            />
          }
        />
      ) : (
        <Hint>
          {impact.models.length ? '按当前配置，相关模型与项目仍有其他线路。' : '没有启用中的模型使用此渠道。'}
        </Hint>
      )}
    </>
  )
}
