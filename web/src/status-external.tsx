import { useRef, useState } from 'react'
import { ChevronDown, RefreshCw, Upload } from 'lucide-react'
import { api, useAction, useSite } from './brain'
import { stamp } from './data'
import { B, Box, Hint, Label, Select } from './ui'
import { extractSamples, type Sample, type Samples } from './status-external-file'
import { ObservationResult, sampleStates, type Observation, type SourceMode } from './status-external-view'

type Service = { model: string; label: string }
export type ExternalConfig = {
  mode: SourceMode | 'off'
  network: 'ready' | 'off' | 'invalid'
  checked: number | null
  nextAt: number | null
  issue: string | null
  bindings: { model: string; monitor: string; view: Observation }[]
}
type Probe = { at: number; probe: string; samples: Samples }
type Candidate = { mode: SourceMode; samples: Samples; probe?: string; at: number }
type Props = {
  settings: ExternalConfig
  services: Service[]
  version: number
  dirty: boolean
  preview: (change: { action: string } & Record<string, unknown>) => void
}
const issues: Record<string, string> = {
  source: '部署地址已变更或移除，原映射已停止更新。请重新读取并发布。',
  format: '站外响应格式或大小不符合要求。',
  response: '公开心跳接口暂时不可用。',
  network: '站外连接失败或超时。',
}
function viewOf(s: Sample | null): Observation {
  if (!s) return { state: 'unavailable', observedAt: null, uptime24: null }
  const stale = Date.now() - s.at > 900000
  return {
    state: stale ? 'stale' : sampleStates[s.status],
    observedAt: s.at,
    uptime24: stale || s.ratio === null ? null : Math.round(s.ratio * 10000) / 100,
  }
}

export default function ExternalSettings({ settings: c, services, version, dirty, preview }: Props) {
  const { session } = useSite()
  const { run, busy, error, fail } = useAction()
  const file = useRef<HTMLInputElement>(null)
  const [candidate, set] = useState<Candidate | null>(null)
  const [choices, choose] = useState<string[]>([])
  const active = c.mode !== 'off'
  const [expanded, open] = useState(active)
  const live = c.network === 'ready' && !session.demo
  const start = (v: Candidate) => {
    if (!Object.keys(v.samples).length) throw new Error('没有可选的监控项，请核对公开状态页。')
    const existing = c.mode === 'live' && v.mode === 'live' && c.issue !== 'source'
    choose(
      services.map(({ model }) => {
        const id = existing && c.bindings.find((b) => b.model === model)?.monitor
        return id && Object.hasOwn(v.samples, id) ? id : ''
      }),
    )
    set(v)
  }
  const read = () =>
    run(
      async () => {
        const response = await api<Probe>('status-page/external/check', { version })
        start({ ...response, mode: 'live' })
      },
      '',
      false,
    )
  const local = (f: File) =>
    run(
      async () => {
        if (f.size > 1024 * 1024) throw new Error('心跳文件不能超过 1 MiB。')
        const text = await f.text().catch(() => {
          throw new Error('无法读取文件，请重新选择。')
        })
        const at = Date.now()
        start({ mode: 'offline', samples: extractSamples(text, at), at })
      },
      '',
      false,
    )
  const selected = choices.filter(Boolean).length
  const apply = () => {
    if (!candidate || !selected) return
    const { mode, samples, probe } = candidate
    const bindings = services.flatMap(({ model }, i) => {
      const monitor = choices[i]
      return monitor ? [{ model, monitor, ...(mode === 'offline' ? { sample: samples[monitor] } : {}) }] : []
    })
    preview({ action: 'external', mode, bindings, ...(mode === 'live' ? { probe } : {}) })
  }
  return (
    <Box
      title="站外观测"
      sub="单独展示 Uptime Kuma 的心跳与 24 小时可用率。不会改变本站状态、计费或选路。"
      action={
        <div className="kuma-actions">
          <Label tone={!active ? 'muted' : c.issue ? 'orange' : 'blue'}>
            {!active ? '未配置' : c.issue ? '检查异常' : c.mode === 'live' ? '定时更新' : '离线快照'}
          </Label>
          <B size="sm" variant="border" end={ChevronDown} onClick={() => open(!expanded)}>
            {expanded ? '收起' : active ? '管理' : '接入观测'}
          </B>
        </div>
      }
    >
      {expanded && (
        <div className="kuma-settings">
          {dirty && <Hint tone="orange">请先发布上方的状态页修改，再调整站外观测。</Hint>}
          {c.issue && <Hint tone="orange">{issues[c.issue] || issues.network}</Hint>}
          {active && !candidate && (
            <div className="kuma-current">
              {c.bindings.map((b) => (
                <div className="kuma-mapped" key={b.model}>
                  <div>
                    <b>{services.find((s) => s.model === b.model)?.label}</b>
                    <small>监控 #{b.monitor}</small>
                  </div>
                  <ObservationResult view={b.view} />
                </div>
              ))}
              <small>
                {c.mode === 'live' ? '上次读取' : '导入时间'} {stamp(c.checked, true)}
                {c.nextAt ? ' · 下次约在 ' + stamp(c.nextAt) : ''}
              </small>
            </div>
          )}
          <div className="kuma-source">
            <div>
              <b>{live ? '固定公开状态页' : '本地心跳文件'}</b>
              <p>
                {live
                  ? '仅请求部署时指定的公开心跳接口。确认发布后约每 5 分钟更新，超过 15 分钟的心跳标为过期。'
                  : session.demo
                    ? '演示模式支持离线导入，不访问外部站点。'
                    : c.network === 'invalid'
                      ? '部署地址无效。请核对 NICEAPI_UPTIME_KUMA_PAGE 或使用离线文件。'
                      : '可离线导入。如需定时更新，请在部署环境中设置 NICEAPI_UPTIME_KUMA_PAGE。'}
              </p>
            </div>
            <div className="kuma-actions">
              {live && (
                <B size="sm" variant="border" icon={RefreshCw} disabled={dirty || busy} onClick={read}>
                  读取公开心跳
                </B>
              )}
              <B
                size="sm"
                variant="border"
                icon={Upload}
                disabled={dirty || busy}
                onClick={() => file.current?.click()}
              >
                导入心跳文件
              </B>
              <input
                hidden
                type="file"
                accept=".json,application/json"
                ref={file}
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  if (f) void local(f)
                }}
              />
            </div>
          </div>
          <details className="kuma-help">
            <summary>如何获取心跳数据</summary>
            <p>
              网关固定地址格式为 <code>https://status.example.com/status/demo</code>
              。若仅需离线导入，请自行将同一站点的 <code>/api/status-page/heartbeat/demo</code> 另存为
              JSON，把 demo 替换为实际页面标识。
            </p>
            <p>
              文件上限 1 MiB，浏览器只提交手动选中的编号、状态、观测时间和可用率。监控编号可在 Kuma
              的监控详情页地址中核对。访客看不到编号、原始名称和地址。
            </p>
          </details>
          {error && <Hint tone="orange">{error}</Hint>}
          {candidate ? (
            <>
              <div className="kuma-caption">
                <b>关联已公开的服务</b>
                <small>
                  {candidate.mode === 'live' ? '在线读取 · 10 分钟内有效' : '离线快照 · 不自动更新'} ·{' '}
                  {Object.keys(candidate.samples).length} 项
                </small>
              </div>
              <div className="kuma-bindings">
                {services.map((s, i) => {
                  const monitor = choices[i]
                  const options: Record<string, string> = { none: '不展示' }
                  for (const id of Object.keys(candidate.samples)) {
                    if (id === monitor || !choices.includes(id)) options['m' + id] = '监控 #' + id
                  }
                  return (
                    <div key={s.model} className="kuma-binding">
                      <b>{s.label}</b>
                      <Select
                        label={'关联监控 · ' + s.label}
                        options={options}
                        value={monitor ? 'm' + monitor : 'none'}
                        onChange={(v) =>
                          choose(choices.map((old, n) => (n === i ? (v === 'none' ? '' : v.slice(1)) : old)))
                        }
                      />
                      {monitor ? (
                        <ObservationResult view={viewOf(candidate.samples[monitor])} />
                      ) : (
                        <small>未关联</small>
                      )}
                    </div>
                  )
                })}
              </div>
              <small>确认后将替换原有映射。未关联的服务不显示观测值，过期或无效的心跳不会显示为正常。</small>
              <div className="kuma-actions kuma-end">
                <B
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    set(null)
                    fail('')
                  }}
                >
                  取消
                </B>
                <B disabled={!selected || busy || dirty} onClick={apply}>
                  预览站外观测{selected ? ' · ' + selected : ''}
                </B>
              </div>
            </>
          ) : (
            active && (
              <div className="kuma-actions kuma-end">
                <B
                  variant="border"
                  size="sm"
                  disabled={dirty || busy}
                  onClick={() => preview({ action: 'external', mode: 'off' })}
                >
                  关闭站外观测
                </B>
              </div>
            )
          )}
        </div>
      )}
    </Box>
  )
}
