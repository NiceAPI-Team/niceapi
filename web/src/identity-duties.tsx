import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Clock3, LockKeyhole, RefreshCw, ShieldCheck } from 'lucide-react'
import { api, ApiError, errorText, useAction, useLoad, useSite } from './brain'
import { B, Box, Empty, Hint, Label, Overlay, PageTitle, art } from './ui'
import { Form, Input, LoadState } from './common'
import { Factor } from './identity-github'
import { money, stamp, type User } from './data'
import { tilt } from './visual'
import { allowed, endpoint, labels, verbs, type Area } from './identity-permission-catalog'

type Status = {
  role: NonNullable<User['delegation']>
  until: number | null
  time: number
  cap: string | null
  all: boolean
  scopeCount: number
  twoFactor: boolean
}
type Change = { name: string; label: string; unit: string; previous: string | null; next: string | null }
type Row = {
  id: string
  name?: string
  note?: string
  project?: string
  amount?: number
  created?: number
  expires?: number
  version: number
  changes?: Change[]
  actionable?: boolean
  state?: string
  enabled?: boolean
  mode?: string
  kind?: string
  activeKeys?: number
  lastUsed?: number
  title?: string
  level?: string
  opened?: number
  count?: number
  latest?: number
  provider?: string
  health?: { state?: string; rpm?: number; inFlight?: number }
}
type Result = { page: number; more: boolean; time: number; rows: Row[] }
type Action = { row: Row; verb: string }
const health: Record<string, string> = {
  cooling: '冷却中',
  probe: '等待探测',
  degraded: '不稳定',
  healthy: '健康',
  unknown: '暂无样本',
}
const modes: Record<string, string> = {
  request: '按次',
  tokens: '按 Token',
  metered: '按量',
  variants: '按规格',
  free: '免费',
}
const incidents: Record<string, string> = {
  open: '待认领',
  mine: '由我处理',
  claimed: '已认领',
  muted: '已静默',
}
const audit: Record<string, string> = {
  ...labels,
  'session.login': '登录',
  'session.logout': '退出登录',
  'user.save': '保存账号',
  'identity.apply': '申请注册',
  'order.create': '申请充值',
  'order.settled': '充值到账',
  'channel.update': '更新渠道',
  'model.update': '更新模型',
  'permissions.unlock': '解锁授权工作台',
  'permissions.lock': '锁定授权工作台',
}
const tips: Record<string, string> = {
  pause: '暂停后将不再接收新请求。请先确认已有替代服务，并核对相关探测计划。',
  enable: '此操作将按现有配置重新开放服务。请确认已处理停用原因。',
  ack: '认领后，其他值班人员将看到此告警已在处理中。你可以退回本次认领。',
  resume: '该告警将重新向其他值班人员开放。',
  approve: '申请人可凭原回执按当前审核模板开通账号。不会附赠余额。',
  reject: '该申请将被拒绝。申请人可以重新提出申请。',
  cancel: '将撤回整批待生效的调价计划，当前售价保持不变。',
  settled: '请通过独立渠道核实到账金额与银行流水。确认后立即入账，申请备注不能作为到账凭证。',
  declined: '申请将被驳回，不会产生入账。处理说明对申请人可见。',
}

function Summary({ area, row: r }: { area: Area; row: Row }) {
  const id = area.id
  let title = r.name || r.title || r.id
  let sub = '',
    tag = '',
    tone = 'muted'
  if (id === 'finance') {
    title = money(r.amount, 2) + ' · ' + title
    sub = stamp(r.created) + ' · ' + r.id
    tag = '人工充值'
  } else if (id === 'applications') {
    sub = '申请于 ' + stamp(r.created) + ' · ' + stamp(r.expires) + ' 到期'
    tag = '待审核'
    tone = 'orange'
  } else if (id === 'alerts') {
    tag = incidents[r.state || ''] || '待处理'
    sub = '发现于 ' + stamp(r.opened) + ' · ' + r.id
    tone = r.level === 'bad' ? 'red' : 'orange'
  } else if (id === 'channels' || id === 'models') {
    tag = r.enabled ? '已启用' : '已暂停'
    tone = r.enabled ? 'green' : 'muted'
    sub =
      id === 'channels'
        ? [
            r.provider,
            health[r.health?.state || 'unknown'],
            (r.health?.rpm || 0) + ' RPM',
            '在途 ' + (r.health?.inFlight || 0),
          ].join(' · ')
        : [r.kind, modes[r.mode || ''] || r.mode].join(' · ')
  } else if (id === 'pricing') {
    title = '计划调价 · ' + (r.count || 0) + ' 个模型'
    sub = '预定生效 ' + stamp(r.version, true)
    tag = '待生效'
    tone = 'blue'
  } else if (id === 'projects') {
    tag = r.enabled ? '已启用' : '已停用'
    tone = r.enabled ? 'green' : 'muted'
    sub = '活跃密钥 ' + r.activeKeys + ' 个 · ' + (r.lastUsed ? '上次调用 ' + stamp(r.lastUsed) : '暂无调用')
  } else if (id === 'audit') {
    title = audit[r.id] || r.id
    tag = r.count + ' 次'
    sub = '最近一次 ' + stamp(r.latest, true)
  }
  return (
    <div className="perm-summary">
      <div>
        <b>{title}</b>
        <Label tone={tone}>{tag}</Label>
      </div>
      <small>{sub}</small>
      {r.note && <p>{r.note}</p>}
      {r.changes && (
        <div className="perm-prices">
          {r.changes.slice(0, 8).map((v, i) => (
            <div key={i}>
              <b>{v.name}</b>
              {v.label ? (
                <span>
                  {v.label} · {v.previous ?? '—'} → {v.next ?? '—'} / {v.unit}
                </span>
              ) : (
                <span>计费条件变更</span>
              )}
            </div>
          ))}
          {r.changes.length > 8 && <small>仅列前 8 项。撤回将影响整个计划。</small>}
        </div>
      )}
    </div>
  )
}
function options(area: Area, r: Row): string[] {
  switch (area.id) {
    case 'channels':
    case 'models':
      return [r.enabled ? 'pause' : 'enable']
    case 'finance':
      return r.actionable ? ['settled', 'declined'] : []
    case 'applications':
      return ['approve', 'reject']
    case 'alerts':
      return r.state === 'mine' ? ['resume'] : r.state === 'open' ? ['ack'] : []
    case 'pricing':
      return r.actionable ? ['cancel'] : []
    default:
      return []
  }
}
function idempotency() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  )
}
function Decision({
  action,
  area,
  check,
  close,
  reload,
  lock,
}: {
  action: Action
  area: Area
  check: boolean
  close: () => void
  reload: () => void
  lock: () => void
}) {
  const { run, busy, error } = useAction()
  const [intent] = useState(idempotency)
  const { row, verb } = action
  const finance = area.id === 'finance'
  const submit = (f: FormData) =>
    run(
      async () => {
        try {
          await api(endpoint + 'act/' + area.id, {
            ...Object.fromEntries(f),
            id: row.id,
            action: verb,
            version: row.version,
            ...(finance ? { intent, project: row.project, expected: row.amount } : {}),
          })
          close()
          reload()
        } catch (e) {
          if (e instanceof ApiError) {
            if (e.status === 403) {
              close()
              lock()
            } else if (e.status === 404 || e.status === 409) {
              close()
              reload()
            }
          }
          throw e
        }
      },
      '已完成' + verbs[verb],
      false,
    )
  return (
    <Overlay title={verbs[verb] + ' · ' + area.label} width={492} close={close}>
      <Form
        onSubmit={submit}
        busy={busy}
        submit={verb === 'settled' ? '确认入账 ' + money(row.amount, 2) : '确认' + verbs[verb]}
      >
        <Summary row={row} area={area} />
        <Hint tone={['settled', 'cancel', 'pause', 'reject', 'declined'].includes(verb) ? 'orange' : 'blue'}>
          {tips[verb]}
        </Hint>
        {verb === 'settled' && (
          <Input
            name="reference"
            label="外部流水号"
            autoComplete="off"
            minLength={5}
            maxLength={96}
            required
            hint="用于防止重复入账，系统只保留用于比对的摘要。"
          />
        )}
        <Input
          name="reason"
          label={finance ? '处理说明（申请人可见）' : '处理原因'}
          required
          maxLength={140}
          autoComplete="off"
          placeholder="请勿填写密码或密钥"
        />
        {finance && (
          <>
            <Factor check={check} />
            {check && <small>请使用本次新生成的动态码，已用于解锁的验证码不能重复使用。</small>}
          </>
        )}
        {error && <Hint tone="red">{error}</Hint>}
      </Form>
    </Overlay>
  )
}
function Section({ area, gate, lock }: { area: Area; gate: Status; lock: () => void }) {
  const [page, set] = useState(1)
  const [action, open] = useState<Action>()
  const { data, error, reload } = useLoad<Result>(endpoint + 'data/' + area.id + '/' + page)
  const write = gate.role.permissions.includes(area.write)
  useEffect(() => {
    if (data && !data.rows.length && page > 1) set((n) => Math.max(1, n - 1))
  }, [data, page])
  return (
    <Box
      title={
        <span className="perm-title">
          {area.label} <Label tone={write ? 'blue' : 'muted'}>{write ? area.action : '仅查看'}</Label>
        </span>
      }
      sub={area.detail}
      action={
        <B variant="border" size="sm" icon={RefreshCw} onClick={reload}>
          刷新
        </B>
      }
    >
      {['finance', 'projects'].includes(area.id) && (
        <div className="perm-note perm-scope-hint">
          <ShieldCheck size={15} />
          {gate.all ? '全部项目' : '已指定 ' + gate.scopeCount + ' 个项目'}
          {area.id === 'finance' && gate.cap && ' · 单笔复核上限 $' + gate.cap}
        </div>
      )}
      {error ? (
        <Empty
          title="当前无法查看这些任务"
          detail={error}
          action={
            <B variant="border" onClick={lock}>
              重新验证权限
            </B>
          }
        />
      ) : !data ? (
        <LoadState />
      ) : !data.rows.length ? (
        <Empty title={area.empty} icon={area.icon} detail="可以稍后刷新，或切换到其他已授权的职责。" />
      ) : (
        <>
          <div className="perm-queue">
            {data.rows.map((row) => (
              <div key={row.id} className="perm-job">
                <Summary row={row} area={area} />
                {write && (
                  <div className="perm-buttons">
                    {options(area, row).map((verb) => (
                      <B
                        key={verb}
                        size="sm"
                        variant={
                          ['declined', 'reject', 'pause', 'cancel'].includes(verb) ? 'dangerSoft' : 'border'
                        }
                        onClick={() => open({ verb, row })}
                      >
                        {verbs[verb]}
                      </B>
                    ))}
                    {area.id === 'finance' && !row.actionable && <small>需平台管理员复核</small>}
                    {area.id === 'pricing' && !row.actionable && <small>不可处理本人计划</small>}
                  </div>
                )}
              </div>
            ))}
          </div>
          {(page > 1 || data.more) && (
            <div className="perm-more">
              <B
                icon={ArrowLeft}
                variant="border"
                size="sm"
                disabled={page === 1}
                onClick={() => set(page - 1)}
              >
                上一页
              </B>
              <span>第 {page} 页</span>
              <B
                end={ArrowRight}
                size="sm"
                variant="border"
                disabled={!data.more}
                onClick={() => set(page + 1)}
              >
                下一页
              </B>
            </div>
          )}
        </>
      )}
      {action && (
        <Decision
          area={area}
          action={action}
          check={gate.twoFactor}
          close={() => open(undefined)}
          reload={reload}
          lock={lock}
        />
      )}
    </Box>
  )
}

export default function Duties() {
  const { target, workspace } = useSite()
  const { run, busy, error } = useAction()
  const [gate, update] = useState<Status>()
  const [fault, fail] = useState('')
  const [version, recheck] = useState(0)
  function reset() {
    update(undefined)
    fail('')
    recheck((v) => v + 1)
  }
  useEffect(() => {
    const ctl = new AbortController()
    api<Status>(endpoint + 'status', undefined, ctl.signal)
      .then((v) => {
        if (!ctl.signal.aborted) update(v)
      })
      .catch((e) => {
        if (!ctl.signal.aborted) fail(errorText(e))
      })
    return () => ctl.abort()
  }, [version])
  useEffect(() => {
    if (!gate?.until) return
    const remaining = gate.until - gate.time
    const end = Date.now() + remaining
    const timeout = window.setTimeout(reset, Math.max(0, remaining) + 50)
    const check = () => {
      if (!document.hidden && Date.now() >= end) reset()
    }
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearTimeout(timeout)
      document.removeEventListener('visibilitychange', check)
    }
  }, [gate])
  if (fault)
    return (
      <Box>
        <Empty
          title="暂时无法进入授权工作台"
          detail={fault}
          action={
            <B variant="border" onClick={() => workspace()}>
              返回工作台
            </B>
          }
        />
      </Box>
    )
  if (!gate) return <LoadState />
  const choices = allowed(gate.role.permissions)
  const area = choices.find((a) => a.id === target) || choices[0]
  const expiry = gate.role.expires ? '授权至 ' + stamp(gate.role.expires, true) : '长期只读授权'
  const access = (lock: boolean, form?: FormData) =>
    run(
      async () => {
        try {
          update(
            await api<Status>(endpoint + (lock ? 'lock' : 'unlock'), form ? Object.fromEntries(form) : {}),
          )
        } catch (e) {
          if (lock || (e instanceof ApiError && e.status === 403)) reset()
          throw e
        }
      },
      '',
      false,
    )
  if (!gate.until)
    return (
      <div className="perm-gate box">
        <div className="perm-gate-art" {...tilt()}>
          <img src={art.current} alt="" />
        </div>
        <div className="stack">
          <div>
            <Label tone="blue">{gate.role.name}</Label>
            <h1>解锁授权工作台</h1>
            <p>{expiry}。验证后可在本设备处理任务 15 分钟，其他设备的授权工作台会同时锁定。</p>
          </div>
          <div className="perm-capabilities">
            {choices.map((v) => (
              <Label key={v.id}>{v.label}</Label>
            ))}
          </div>
          <Form busy={busy} submit="验证并进入" onSubmit={(f) => access(false, f)}>
            <Factor check={gate.twoFactor} />
            {error && <Hint tone="red">{error}</Hint>}
          </Form>
        </div>
      </div>
    )
  return (
    <div className="stack perm-console">
      <PageTitle
        title="授权工作台"
        sub={gate.role.name + ' · ' + expiry}
        action={
          <>
            <span className="perm-note">
              <Clock3 size={14} />
              {stamp(gate.until)} 自动锁定
            </span>
            <B variant="border" icon={LockKeyhole} busy={busy} onClick={() => access(true)}>
              锁定
            </B>
          </>
        }
      />
      {choices.length > 1 && (
        <div role="group" aria-label="已授权职责" className="perm-area-tabs">
          {choices.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === area?.id}
              onClick={() => workspace('duties/' + id)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
      )}
      {area && <Section key={area.id} area={area} gate={gate} lock={reset} />}
    </div>
  )
}
