import { Radio } from 'lucide-react'
import { stamp } from './data'
import { Label } from './ui'

export const sampleStates = ['down', 'up', 'pending', 'maintenance'] as const
const labels = {
  up: '探测正常',
  down: '探测异常',
  pending: '正在重试',
  maintenance: '维护中',
  unavailable: '无可用数据',
  stale: '观测已过期',
  unconfigured: '未配置',
}
export type Observation = {
  state: keyof typeof labels
  observedAt: number | null
  uptime24: number | null
}
export type SourceMode = 'live' | 'offline'
export type PublicObservation = Observation & { mode: SourceMode }

export function ObservationResult({ view }: { view: Observation }) {
  const { state, observedAt, uptime24 } = view
  return (
    <div className="kuma-result">
      <Label
        tone={
          state === 'up'
            ? 'green'
            : state === 'down'
              ? 'red'
              : state === 'maintenance'
                ? 'blue'
                : state === 'pending'
                  ? 'orange'
                  : 'muted'
        }
        dot
      >
        {labels[state]}
      </Label>
      {uptime24 != null && (
        <span>
          24 小时可用率 <b>{uptime24.toFixed(2)}%</b>
        </span>
      )}
      {observedAt != null && (
        <time dateTime={new Date(observedAt).toISOString()}>
          {state === 'stale' || state === 'unavailable' ? '最后观测 ' : '观测于 '}
          {stamp(observedAt, true)}
        </time>
      )}
    </div>
  )
}

export function ExternalLine({ view }: { view: PublicObservation }) {
  return (
    <div className="kuma-line">
      <span>
        <Radio size={14} /> 站外观测
        {view.state === 'unconfigured' ? '' : view.mode === 'offline' ? ' · 离线快照' : ' · Uptime Kuma'}
      </span>
      <ObservationResult view={view} />
    </div>
  )
}
