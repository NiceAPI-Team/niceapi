import { useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  ChevronRight,
  Clock3,
  RefreshCw,
} from 'lucide-react'
import { api, useAction, useLoad, useSite } from './brain'
import { stamp } from './data'
import { B, Empty, Hint, IconBtn, Label, Overlay, Row, Select } from './ui'
import { LoadState } from './common'

type Incident = {
  id: string
  state: string
  title: string
  hint: string
  level: string
  action: string
  value: string
  version: number
  opened: number
  owner?: string
  muted?: number
  resolved?: number
}
type Entry = {
  id: string
  event: string
  actor?: string
  minutes?: number
  at: number
  delivery: string
  attempts: number
  code?: number
}
type Detail = Incident & { events: Entry[] }
type History = {
  items: Incident[]
  counts: { opened: number; quiet: number }
  page: number
  total: number
  size: number
  signed: boolean
  sampled: number
  delivery: { waiting: number; failed: number }
}
const states: Record<string, string> = { open: '待处理', ack: '已认领', muted: '静默中', resolved: '已恢复' }
const events: Record<string, string> = {
  opened: '发现异常',
  resumed: '静默已到期',
  acknowledged: '认领处理',
  muted: '设置静默',
  reopened: '返回待处理',
  resolved: '检测到恢复',
}
const delivery: Record<string, string> = {
  done: '已通知',
  waiting: '等待投递',
  failed: '投递失败',
  skipped: '跳过投递',
  local: '站内记录',
}
function State({ r }: { r: Incident }) {
  return (
    <Label
      dot
      tone={
        r.state === 'resolved'
          ? 'green'
          : r.state === 'open'
            ? r.level === 'bad'
              ? 'red'
              : r.level === 'neutral'
                ? 'blue'
                : 'orange'
            : 'muted'
      }
    >
      {states[r.state]}
    </Label>
  )
}
export function Alerts() {
  const { epoch } = useSite()
  const [filter, pick] = useState('active'),
    [page, turn] = useState(1),
    [id, open] = useState(''),
    [tick, rescan] = useState(0)
  const path = 'alerts?state=' + filter + '&page=' + page + '&limit=12' + (tick ? '&refresh=1' : '')
  const { data: v, error, reload } = useLoad<History>(id ? null : path, epoch + tick)
  const back = () => {
    open('')
    rescan((n) => n + 1)
  }
  return (
    <Overlay
      title={id ? '事件详情' : '告警中心'}
      sheet
      width={578}
      subtitle={id ? '追踪处理人、触发时间和恢复记录。' : '自动检查线路、用量、余额和价格发布状态。'}
    >
      {id ? (
        <IncidentDetail key={id} id={id} back={back} />
      ) : (
        <div className="stack">
          <div className="row gap-2 justify-between">
            <Select
              label="事件状态"
              options={{
                active: '进行中',
                open: '待处理',
                quiet: '已认领或静默',
                resolved: '已恢复',
                failed: '通知失败',
                all: '全部记录',
              }}
              value={filter}
              onChange={(s) => {
                pick(s)
                turn(1)
              }}
            />
            <div className="row gap-2">
              <small>{v ? '检查于 ' + stamp(v.sampled) : ''}</small>
              <IconBtn icon={RefreshCw} label="重新检查告警" onClick={() => rescan((v) => v + 1)} />
            </div>
          </div>
          {!v ? (
            <LoadState error={error} retry={reload} />
          ) : (
            <>
              <div className="incident-count">
                {[
                  [AlertTriangle, '待处理', v.counts.opened],
                  [Clock3, '跟进中', v.counts.quiet],
                  [Bell, '通知失败', v.delivery.failed],
                ].map(([Icon, title, count], i) => {
                  const I = Icon as typeof Bell
                  return (
                    <button
                      key={i}
                      onClick={() => {
                        pick(['open', 'quiet', 'failed'][i])
                        turn(1)
                      }}
                    >
                      <span>
                        <I size={15} />
                        {String(title)}
                      </span>
                      <b>{String(count)}</b>
                    </button>
                  )
                })}
              </div>
              <div>
                {v.items.length ? (
                  v.items.map((r) => (
                    <button className="live-row incident-line" key={r.id} onClick={() => open(r.id)}>
                      <div>
                        <div className="row gap-2">
                          <State r={r} />
                          <small>{stamp(r.opened)}</small>
                          {r.owner && <small>{r.owner}</small>}
                        </div>
                        <b>{r.title}</b>
                        <small>{r.hint}</small>
                      </div>
                      <ChevronRight size={17} />
                    </button>
                  ))
                ) : (
                  <Empty
                    icon={CheckCheck}
                    title={filter === 'active' || filter === 'open' ? '暂无需要处理的告警' : '没有匹配的事件'}
                    detail="服务运行期间会定期检查，恢复后保留 30 天记录。"
                  />
                )}
              </div>
              {(v.total > v.size || page > 1) && (
                <div className="row gap-2 justify-end">
                  <B size="sm" variant="border" disabled={page <= 1} onClick={() => turn(page - 1)}>
                    上一页
                  </B>
                  <small>
                    第 {page} 页 · 共 {v.total} 条
                  </small>
                  <B
                    size="sm"
                    variant="border"
                    disabled={page * v.size >= v.total}
                    onClick={() => turn(page + 1)}
                  >
                    下一页
                  </B>
                </div>
              )}
              <details className="live-detail">
                <summary>
                  {v.signed ? '签名通知已启用 · 待发送 ' + v.delivery.waiting + ' 条' : '仅站内提醒'}
                </summary>
                <p>
                  外部通知需在服务端设置 HTTPS
                  接收地址和独立签名密钥。通知只含事件编号、类别、级别和时间，省略账号、金额和请求正文。
                </p>
              </details>
            </>
          )}
        </div>
      )}
    </Overlay>
  )
}
function IncidentDetail({ id, back }: { id: string; back: () => void }) {
  const { workspace, pop, epoch, switchProject } = useSite(),
    { data: r, error, reload } = useLoad<Detail>('alerts/' + id, epoch)
  const [duration, set] = useState('60')
  const { busy, run } = useAction()
  if (!r) return <LoadState error={error} retry={reload} />
  const change = (action: string) =>
    run(async () => {
      await api('alerts/change', {
        id: r.id,
        version: r.version,
        action,
        minutes: action === 'mute' ? Number(duration) : undefined,
      })
      reload()
    })
  const active = r.state !== 'resolved'
  const go = () => {
    const controls: Record<string, string> = {
      'edit-key': 'key',
      'edit-project': 'project',
      'edit-channel': 'channel',
      inventory: 'inventory',
      'price-release': 'release',
    }
    if (controls[r.action]) {
      pop(controls[r.action], r.value)
      return
    }
    if (['term-list', 'wallet'].includes(r.action) && r.value) switchProject(r.value)
    const pages: Record<string, string> = {
      'term-list': 'finance',
      deposits: 'finance',
      wallet: 'finance',
      simulate: 'routing/' + encodeURIComponent(r.value),
      'review-list': 'logs/review',
    }
    workspace(pages[r.action] || 'health')
  }
  return (
    <div className="stack">
      <div className="row justify-between">
        <B size="sm" variant="ghost" icon={ArrowLeft} onClick={back}>
          事件列表
        </B>
        <State r={r} />
      </div>
      <div className="live-block">
        <b>{r.title}</b>
        <p>{r.hint}</p>
      </div>
      {active && (
        <>
          {r.owner && (
            <Hint>
              {r.owner} 已接手{r.muted ? '，静默至 ' + stamp(r.muted, true) : '。'}
            </Hint>
          )}
          <div className="row gap-2">
            <B end={ArrowUpRight} onClick={go}>
              查看相关设置或记录
            </B>
            {r.state === 'open' ? (
              <B busy={busy} variant="border" icon={Check} onClick={() => void change('ack')}>
                我来处理
              </B>
            ) : (
              <B busy={busy} variant="border" onClick={() => void change('resume')}>
                返回待处理
              </B>
            )}
          </div>
          <Row
            name="限时静默"
            desc="到期后若问题仍存在，重新提醒。"
            side={
              <div className="row gap-2">
                <Select
                  label="静默时长"
                  value={duration}
                  onChange={set}
                  options={{ 60: '1 小时', 480: '8 小时', 1440: '24 小时' }}
                />
                <B
                  size="sm"
                  icon={BellOff}
                  disabled={busy}
                  variant="soft"
                  onClick={() => void change('mute')}
                >
                  静默
                </B>
              </div>
            }
          />
        </>
      )}
      <strong>处理记录</strong>
      <div>
        {r.events.map((e) => (
          <Row
            key={e.id}
            name={
              (e.actor ? e.actor + ' · ' : '') +
              (events[e.event] || e.event) +
              (e.minutes ? ' · ' + e.minutes / 60 + ' 小时' : '')
            }
            desc={stamp(e.at, true) + (e.attempts ? ' · 已发送 ' + e.attempts + ' 次' : '')}
            side={
              <Label tone={e.delivery === 'failed' ? 'orange' : 'muted'}>
                {delivery[e.delivery]}
                {e.code ? ' · ' + e.code : ''}
              </Label>
            }
          />
        ))}
      </div>
    </div>
  )
}
