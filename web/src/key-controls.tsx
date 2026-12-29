import { useState } from 'react'
import {
  Plus,
  Trash2,
  ShieldCheck,
  CalendarRange,
  Repeat2,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Pause,
  Play,
  X,
} from 'lucide-react'
import { useSite, api, useAction } from './brain'
import { Input } from './common'
import { B, Select, IconBtn, Field, Hint, Label, Overlay } from './ui'
import { type Capacity, type CapacityUsage, type Key, type Windows, periods, number } from './data'

type Slot = NonNullable<Capacity['hours']>[number]
const days = ['一', '二', '三', '四', '五', '六', '日']
const sh = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3))
const remaining = (q?: CapacityUsage) =>
  q?.calls ? Object.entries(q.calls).sort((a, b) => a[1].remaining - b[1].remaining)[0] : undefined
export function limitInfo(k: Key) {
  const row = remaining(k.capacityUsage)
  return row
    ? periods[row[0]] + ' ' + number(row[1].used) + ' / ' + number(row[1].limit) + ' 次'
    : k.capacity?.tpm
      ? number(k.capacity.tpm) + ' TPM'
      : k.capacity?.hours?.length
        ? '按时段开放'
        : k.capacity?.networks?.length
          ? '限制来源'
          : ''
}
export const depleted = (u?: CapacityUsage) => remaining(u)?.[1].remaining === 0
function bars(list: Slot[], day: number) {
  const rows: Interval[] = []
  for (const v of list) {
    const a = sh(v.start),
      b = sh(v.end)
    if (a === b || !Number.isFinite(a + b)) continue
    if (v.days.includes(day)) rows.push([a, a < b ? b : 1440])
    if (a > b && b > 0 && v.days.includes(day === 1 ? 7 : day - 1)) rows.push([0, b])
  }
  return rows.map(([a, b], i) => <i key={i} style={{ left: a / 14.4 + '%', width: (b - a) / 14.4 + '%' }} />)
}
type Interval = [number, number]
const wk = [1, 2, 3, 4, 5]
const everyday = [...wk, 6, 7]
const slot = (start = '09:00', end = '18:00', days = wk): Slot => ({ start, end, days })
function Schedule({
  hours,
  change,
  zone,
  setZone,
}: {
  hours: Slot[]
  change: (v: Slot[]) => void
  zone: string
  setZone: (s: string) => void
}) {
  const { s } = useSite()
  const zones = Array.from(
    new Set(
      [
        s.zone,
        zone,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        'UTC',
        'Asia/Shanghai',
        'Asia/Hong_Kong',
        'Asia/Tokyo',
        'Asia/Singapore',
        'America/New_York',
        'America/Los_Angeles',
        'Europe/London',
        'Europe/Paris',
        ...Intl.supportedValuesOf('timeZone'),
      ].filter(Boolean),
    ),
  )
  const modify = (i: number, element: Partial<Slot>) =>
    change(hours.map((v, j) => (j === i ? { ...v, ...element } : v)))
  return (
    <div className="cap-schedule stack">
      {hours.length === 0 ? (
        <div className="cap-samples">
          <B size="sm" variant="soft" icon={CalendarRange} onClick={() => change([slot()])}>
            工作日 9 – 18 点
          </B>
          <B
            size="sm"
            variant="border"
            icon={Repeat2}
            onClick={() => change([slot('22:00', '06:00', everyday)])}
          >
            夜间任务
          </B>
          <B
            size="sm"
            variant="border"
            icon={Plus}
            onClick={() => change([slot('00:00', '24:00', everyday)])}
          >
            自定义
          </B>
        </div>
      ) : (
        <>
          <div className="cap-week" aria-label="开放时段预览">
            <div>
              <span />
              <div>
                {['00', '06', '12', '18', '24'].map((v) => (
                  <span key={v}>{v}</span>
                ))}
              </div>
            </div>
            {days.map((name, i) => (
              <div key={i}>
                <span>{name}</span>
                <div>{bars(hours, i + 1)}</div>
              </div>
            ))}
          </div>
          <Field label="访问时区">
            <Select
              label="访问时区"
              value={zone}
              onChange={setZone}
              options={Object.fromEntries(zones.map((z) => [z, z]))}
            />
          </Field>
          {hours.map((v, i) => (
            <div key={i} className="cap-slot">
              <div className="cap-days">
                {days.map((d, j) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={v.days.includes(j + 1)}
                    onClick={() =>
                      modify(i, {
                        days: v.days.includes(j + 1) ? v.days.filter((n) => n !== j + 1) : [...v.days, j + 1],
                      })
                    }
                    aria-label={'星期' + d}
                  >
                    {d}
                  </button>
                ))}
                <IconBtn
                  label={'移除时段 ' + (i + 1)}
                  icon={Trash2}
                  onClick={() => change(hours.filter((_, j) => j !== i))}
                />
              </div>
              <div className="cap-times">
                <input
                  className="entry"
                  type="time"
                  aria-label="开放时间"
                  required
                  value={v.start}
                  onChange={(e) => modify(i, { start: e.target.value })}
                />
                <span>{sh(v.start) > sh(v.end) ? '至次日' : '至'}</span>
                <input
                  className="entry"
                  type="time"
                  aria-label="结束时间"
                  required
                  value={v.end === '24:00' ? '00:00' : v.end}
                  onChange={(e) => modify(i, { end: e.target.value === '00:00' ? '24:00' : e.target.value })}
                />
              </div>
              {(!v.days.length || v.start === v.end) && (
                <small role="alert">{v.days.length ? '请选择不同的起止时间' : '请至少选一天'}</small>
              )}
            </div>
          ))}
          {hours.length < 10 && (
            <B size="sm" variant="ghost" onClick={() => change([...hours, slot()])} icon={Plus}>
              再加一个时段
            </B>
          )}
        </>
      )}
      <Hint>
        {hours.length
          ? '蓝色表示可调用。跨午夜时按开始日计算，多个时段取并集。'
          : '默认全天开放，可添加多个时段。'}
      </Hint>
    </div>
  )
}
export function CapacityPanel({
  value,
  onChange,
  usage,
  project = false,
}: {
  value: Capacity
  onChange: (c: Capacity) => void
  usage?: CapacityUsage
  project?: boolean
}) {
  const { s } = useSite()
  const [networks, enter] = useState(value.networks?.join(', ') || '')
  const hours = value.hours || []
  const patch = (c: Capacity) => onChange({ ...value, ...c })
  const limits = value.calls || {}
  const count = Object.values(limits).filter(Boolean).length
  return (
    <>
      <details className="live-detail cap-edit">
        <summary>
          调用次数与 Token 速率{' '}
          {count || value.tpm ? <Label tone="blue">{count + (value.tpm ? 1 : 0)} 项</Label> : null}
        </summary>
        <div className="stack">
          <Hint>
            {project ? '项目所有密钥共享额度。' : '与项目的总额度同时生效。'}
            实际受理即计次，包括免费和失败请求。预估不计次。按 {s.zone} 重置。
          </Hint>
          <div className="live-fields">
            {Object.entries(periods).map(([k, title]) => {
              const key = k as keyof Windows,
                used = usage?.calls?.[key]?.used
              return (
                <Input
                  label={title + '调用次数'}
                  type="number"
                  key={k}
                  v={String(limits[key] || '')}
                  max={1000000000}
                  min={1}
                  placeholder="不限"
                  hint={used != null ? '已用 ' + number(used) + ' 次' : undefined}
                  change={(v) => patch({ calls: { ...limits, [k]: v ? Number(v) : undefined } })}
                />
              )
            })}
          </div>
          <Input
            label="每分钟 Token 上限 · TPM"
            v={String(value.tpm || '')}
            type="number"
            min={1}
            max={1000000000}
            placeholder="不限"
            change={(v) => patch({ tpm: v ? Number(v) : undefined })}
            hint="最近 60 秒滚动统计，进行中的请求按输入预估和输出上限预留，结束后按实际用量更新。"
          />
        </div>
      </details>
      <details className="live-detail cap-edit">
        <summary>
          {project ? '开放时段' : '开放时段与来源'}{' '}
          {hours.length || value.networks?.length ? <Label tone="blue">已配置</Label> : null}
        </summary>
        <div className="stack">
          <Schedule
            hours={hours}
            change={(hours) => patch({ hours, zone: value.zone || s.zone })}
            zone={value.zone || s.zone}
            setZone={(zone) => patch({ zone })}
          />
          {!project && (
            <Input
              label="密钥来源 IP 或 CIDR"
              v={networks}
              change={(v) => {
                enter(v)
                patch({ networks: v.split(/[\s,，]+/).filter(Boolean) })
              }}
              hint="留空沿用项目范围。填写后只允许同时通过项目和密钥限制的来源。"
              placeholder="多个 IP 或网段用逗号分隔"
            />
          )}
        </div>
      </details>
    </>
  )
}

export function KeySelection({
  rows,
  select,
  choices,
}: {
  rows: Key[]
  select: (ids: string[]) => void
  choices: Key[]
}) {
  const { s, note } = useSite()
  const [action, pick] = useState('')
  const { busy, run } = useAction()
  const project = rows[0]?.project
  if (!project) return null
  const options: Record<string, string> = { pause: '暂停', enable: '启用', revoke: '撤销' }
  const apply = rows.filter((k) => action === 'revoke' || (action === 'pause' ? k.enabled : !k.enabled))
  const batch = choices.filter((k) => k.project === project && !k.revoked)
  const done = () => {
    pick('')
    select([])
  }
  return (
    <>
      <div className="key-sel">
        <strong>
          {s.projects.find((p) => p.id === project)?.name} · 已选 {rows.length} 把
        </strong>
        <B size="sm" variant="ghost" onClick={() => select(batch.slice(0, 100).map((k) => k.id))}>
          选中此项目{batch.length > 100 ? '前 100 把' : '全部匹配项'}
        </B>
        <div />
        <B
          size="sm"
          variant="border"
          icon={Pause}
          disabled={!rows.some((k) => k.enabled)}
          onClick={() => pick('pause')}
        >
          暂停
        </B>
        <B
          size="sm"
          variant="border"
          icon={Play}
          disabled={!rows.some((k) => !k.enabled)}
          onClick={() => pick('enable')}
        >
          启用
        </B>
        <B size="sm" variant="dangerSoft" icon={Trash2} onClick={() => pick('revoke')}>
          撤销
        </B>
        <IconBtn label="清除选择" icon={X} onClick={done} />
      </div>
      {action && (
        <Overlay
          title={options[action] + ' ' + apply.length + ' 把密钥'}
          subtitle={s.projects.find((p) => p.id === project)?.name}
          close={() => {
            if (!busy) pick('')
          }}
          foot={
            <>
              <B variant="border" disabled={busy} onClick={() => pick('')}>
                返回
              </B>
              <B
                variant={action === 'revoke' ? 'danger' : 'primary'}
                busy={busy}
                disabled={!apply.length}
                onClick={() =>
                  run(async () => {
                    const v = await api<{ count: number }>('keys/bulk', {
                      project,
                      action,
                      keys: apply.map(({ id, version }) => ({ id, version })),
                    })
                    note('已' + options[action] + ' ' + v.count + ' 把密钥')
                    done()
                  })
                }
              >
                确认{options[action]}
              </B>
            </>
          }
        >
          <div className="stack">
            <Hint tone={action === 'revoke' ? 'orange' : 'blue'}>
              {action === 'revoke'
                ? '这些密钥和过渡中的旧密钥会立即失效。撤销后无法恢复，历史用量保留。'
                : action === 'pause'
                  ? '临时阻止新请求。重新启用后，已有密钥仍可使用。'
                  : '启用后仍受项目、来源、时段与用量限制。'}
            </Hint>
            {rows.length !== apply.length && (
              <small>跳过 {rows.length - apply.length} 把状态未变化的密钥</small>
            )}
            <div className="key-batch-list">
              {apply.map((k) => (
                <div key={k.id}>
                  <strong>{k.name}</strong>
                  <code>{k.prefix}••••</code>
                </div>
              ))}
            </div>
          </div>
        </Overlay>
      )}
    </>
  )
}

export type Issued = { name: string; token: string; id: string }
export function IssuedKeys({ rows }: { rows: Issued[] }) {
  const { dismiss, note } = useSite()
  const [seen, reveal] = useState(''),
    [confirm, ask] = useState(false)
  const save = () => {
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            rows.map(({ name, token }) => ({ name, token })),
            null,
            2,
          ),
        ],
        { type: 'application/json' },
      ),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = 'niceapi-private-keys-' + new Date().toISOString().slice(0, 10) + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }
  const close = () => {
    if (confirm) dismiss()
    else ask(true)
  }
  const copy = async (row: Issued) => {
    try {
      await navigator.clipboard.writeText(row.token)
      note('已复制 ' + row.name)
    } catch {
      reveal(row.id)
      note('请选中复制，浏览器未授予剪贴板权限', true)
    }
  }
  return (
    <Overlay
      title={'已创建 ' + rows.length + ' 把密钥'}
      width={680}
      subtitle="完整密钥仅展示这一次，请妥善保存。"
      close={close}
      foot={
        <>
          <B variant="border" icon={Download} onClick={save}>
            下载明文 JSON
          </B>
          <B icon={Check} onClick={confirm ? dismiss : close}>
            {confirm ? '确认关闭' : '已保存'}
          </B>
        </>
      }
    >
      <div className="stack">
        {confirm ? (
          <Hint tone="orange">确认已保存？关闭后无法再次获取明文，未保存时请先复制或下载。</Hint>
        ) : (
          <div className="key-privacy">
            <ShieldCheck size={20} />
            不要将密钥文件加入代码仓库或发送到公共群聊。
          </div>
        )}
        <div className="key-batch-list">
          {rows.map((k) => (
            <div key={k.id}>
              <strong>{k.name}</strong>
              <code>{seen === k.id ? k.token : k.token.slice(0, 10) + '••••••'}</code>
              <IconBtn
                icon={seen === k.id ? EyeOff : Eye}
                label={(seen === k.id ? '隐藏 ' : '显示 ') + k.name}
                onClick={() => reveal(seen === k.id ? '' : k.id)}
              />
              <IconBtn icon={Copy} label={'复制 ' + k.name} onClick={() => copy(k)} />
            </div>
          ))}
        </div>
      </div>
    </Overlay>
  )
}
