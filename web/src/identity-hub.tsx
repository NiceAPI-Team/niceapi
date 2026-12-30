import { useState, lazy, Suspense, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Check,
  UserPlus,
  FileInput,
  Clock3,
  UsersRound,
  Layers3,
  Settings2,
  ShieldCheck,
  ArrowRight,
  RefreshCw,
  X,
  MailCheck,
  Plus,
  Fingerprint,
  Ticket,
  LockKeyhole,
  ChevronRight,
} from 'lucide-react'
import { api, useLoad, useAction, useSite } from './brain'
import { stamp, type User } from './data'
import {
  B,
  Label,
  Overlay,
  Field,
  Box,
  Empty,
  Hint,
  Select,
  Row,
  IconBtn,
  Avatar,
  Pair,
  SearchBox,
} from './ui'
import { Input, Form, LoadState } from './common'
import { Signal } from './connect'
import { tilt } from './visual'
const MemberImport = lazy(() => import('./identity-members'))
const PolicyPanel = lazy(() => import('./identity-policies'))
export type Policy = {
  id: string
  name: string
  version: number
  models: string[]
  rpm: number
  parallel: number
  budget: string
  updated: number
}
type Last = { id: string; name: string; projects: string[]; until: number; actor: string }
type Gate = {
  mode: 'closed' | 'review' | 'open'
  version: number
  note: string
  gated: boolean
  template: string
  daily: number
  perNetwork: number
  used: number
}
type Application = {
  id: string
  name?: string | null
  created: number
  expires: number
  version: number
  status: 'approved' | 'pending' | 'declined'
  note: string | null
  credit?: string | null
}
type Account = { id: string; twoFactor: boolean; devices: number; lastLogin?: number; resetUntil?: number }
export type Overview = {
  gate: Gate
  policies: Policy[]
  lastRollout?: Last
  queue: Application[]
  queueRevision: string
  accounts: Account[]
  time: number
}
const modes = { closed: '邀请注册', review: '审核注册', open: '开放注册' }
const statusNames = { pending: '待审核', approved: '待开通', declined: '已拒绝' }
const accountTabs = [
  ['members', '成员列表', UsersRound],
  ['queue', '注册审批', Clock3],
  ['gate', '注册设置', Settings2],
  ['groups', '策略模板', Layers3],
] as const
function Code({
  title,
  value,
  description,
  onDone,
}: {
  title: string
  value: string
  description: string
  onDone: () => void
}) {
  const { copy } = useSite()
  return (
    <div className="stack id-receipt">
      <Hint tone="orange">{description}</Hint>
      <div className="id-signup-limit">
        <Ticket size={18} />
        <strong>{title}</strong>
      </div>
      <code>{value}</code>
      <B variant="soft" onClick={() => void copy(value, '已复制，请通过可信渠道交付')}>
        复制{title}
      </B>
      <B onClick={onDone}>已妥善保存</B>
    </div>
  )
}
function AccessBar({ info }: { info: Overview }) {
  const { s, workspace } = useSite()
  const { queue, gate, accounts } = info
  const pending = queue.filter((r) => r.status === 'pending').length
  const second = accounts.filter((a) => a.twoFactor).length
  const online = accounts.filter((a) => a.devices > 0).length
  const active = s.users.filter((u) => u.enabled).length
  const button = pending ? 'queue' : 'gate'
  return (
    <div className="identity-ribbon" {...tilt()}>
      <div className="id-register-state">
        <span className="id-badge">
          <UserPlus size={21} />
        </span>
        <div>
          <strong>
            {modes[gate.mode]}
            {gate.gated ? ' · 需要口令' : ''}
          </strong>
          <small>
            {pending
              ? pending + ' 份申请正在等你审核'
              : gate.mode === 'closed'
                ? '新成员通过邀请或管理员创建账号'
                : '今日已受理 ' + gate.used + ' / ' + gate.daily + ' 份注册'}
          </small>
        </div>
        <B size="sm" variant="border" end={ArrowUpRight} onClick={() => workspace('accounts/' + button)}>
          {pending ? '审核' : '设置'}
        </B>
        <Signal />
      </div>
      <div className="id-admin-kpi">
        <span>已启用账号</span>
        <strong>
          {active}
          <small> / {s.users.length}</small>
        </strong>
      </div>
      <div className="id-admin-kpi">
        <span>有登录会话</span>
        <strong>{online}</strong>
      </div>
      <div className="id-admin-kpi">
        <span>已开启两步验证</span>
        <strong>
          {second}
          <small> 人</small>
        </strong>
      </div>
    </div>
  )
}
export default function IdentityHub({ children }: { children: ReactNode }) {
  const { epoch, target, workspace, reload: refresh, note, s } = useSite()
  const [importing, setImporting] = useState(false)
  const { data, error, reload } = useLoad<Overview>('identity/overview', epoch)
  const tab = accountTabs.find(([id]) => id === target)?.[0] || 'members'
  const pending = data?.queue.filter((r) => r.status === 'pending').length || 0
  return (
    <>
      <nav className="id-tabs" aria-label="账号管理">
        {accountTabs.map(([id, title, Icon]) => (
          <button
            key={id}
            type="button"
            aria-current={tab === id ? 'page' : undefined}
            onClick={() => workspace(id === 'members' ? 'accounts' : 'accounts/' + id)}
          >
            <Icon size={15} />
            {title}
            {id === 'queue' && !!pending && <b>{pending}</b>}
          </button>
        ))}
        {tab === 'members' && data && !s.demo && (
          <button type="button" className="members-launch" onClick={() => setImporting(true)}>
            <FileInput size={15} />
            迁入成员
          </button>
        )}
        <IconBtn
          label="刷新账号信息"
          icon={RefreshCw}
          onClick={
            tab === 'members'
              ? () => void refresh().catch(() => note('账号信息刷新失败，请重试。', true))
              : reload
          }
        />
      </nav>
      {tab === 'members' ? (
        <>
          {data && <AccessBar info={data} />}
          {importing && data && (
            <Suspense fallback={<LoadState />}>
              <MemberImport data={data} close={() => setImporting(false)} />
            </Suspense>
          )}
          {error && <Hint tone="orange">{error}</Hint>}
          {children}
        </>
      ) : !data ? (
        <LoadState error={error} retry={reload} />
      ) : tab === 'gate' ? (
        <GateForm key={data.gate.version} data={data} />
      ) : tab === 'queue' ? (
        <Review info={data} reload={reload} />
      ) : (
        <Suspense fallback={<LoadState />}>
          <PolicyPanel data={data} />
        </Suspense>
      )}
    </>
  )
}
function GateForm({ data }: { data: Overview }) {
  const { gate, policies, queue } = data
  const { workspace, reload, s } = useSite()
  const { busy, run, error } = useAction()
  const [mode, set] = useState(gate.mode)
  const [template, pick] = useState(gate.template || policies[0]?.id || '')
  const [rotate, control] = useState(gate.gated ? 'keep' : 'none')
  const [daily, total] = useState(String(gate.daily))
  const [perNetwork, limit] = useState(String(gate.perNetwork))
  const [note, write] = useState(gate.note)
  const [approval, confirm] = useState('')
  const [code, expose] = useState('')
  const selected = policies.find((p) => p.id === template)
  const active = mode !== 'closed'
  const unavailable =
    selected?.models.filter((name) => !s.models.some((model) => model.name === name && model.enabled)) || []
  const access: Record<string, string> = gate.gated
    ? { keep: '继续使用当前口令', rotate: '生成新口令', none: '无需口令' }
    : { none: '无需口令', rotate: '生成随机口令' }
  const changesAccess =
    mode !== gate.mode ||
    template !== gate.template ||
    rotate === 'rotate' ||
    (gate.gated && rotate === 'none')
  const invalidates = changesAccess && queue.length > 0
  const accept = approval === data.queueRevision
  const denied = (active && (!selected || !!unavailable.length)) || (invalidates && !accept)
  const send = () =>
    run(
      async () => {
        const out = await api<{ accessCode?: string }>('identity/settings', {
          mode,
          version: gate.version,
          access: rotate,
          daily: active ? +daily : gate.daily,
          perNetwork: active ? +perNetwork : gate.perNetwork,
          note,
          template,
          templateVersion: selected?.version,
          queueRevision: data.queueRevision,
          invalidate: invalidates && accept,
        })
        if (out.accessCode) expose(out.accessCode)
        else await reload()
      },
      '注册设置已更新',
      false,
    )
  const done = () => {
    expose('')
    void reload()
  }
  return (
    <div className="identity-grid">
      <Box title="谁可以加入" sub="自助注册为新用户建立独立项目。加入现有项目请使用成员邀请。">
        <div className="live-pad pt-0">
          <Form
            busy={busy}
            submit={active ? '保存注册设置' : '仅保留邀请注册'}
            onSubmit={send}
            disabled={denied}
          >
            <div role="group" aria-label="注册方式" className="id-gate-modes">
              {(
                [
                  ['closed', '仅邀请', '保留现有邀请码', LockKeyhole],
                  ['review', '申请后审核', '核对用途再开通', ShieldCheck],
                  ['open', '直接注册', '注册后即可使用', UserPlus],
                ] as const
              ).map(([id, label, helper, I]) => (
                <button type="button" key={id} onClick={() => set(id)} aria-pressed={mode === id}>
                  <I size={20} />
                  <strong>{label}</strong>
                  <small>{helper}</small>
                  {mode === id && <Check size={15} />}
                </button>
              ))}
            </div>
            {active && (
              <>
                {policies.length ? (
                  <Field label="新项目策略" hint="新项目复制模板的可用模型、月预算和速度限制。">
                    <Select
                      label="新项目策略"
                      value={template}
                      options={Object.fromEntries(policies.map((p) => [p.id, p.name]))}
                      onChange={pick}
                    />
                  </Field>
                ) : (
                  <div className="id-empty-policy">
                    <span>先准备一个项目模板，限定可用模型与预算。</span>
                    <B variant="soft" size="sm" icon={Plus} onClick={() => workspace('accounts/groups')}>
                      创建模板
                    </B>
                  </div>
                )}
                <div className="live-fields">
                  <Input
                    label="每日总名额"
                    type="number"
                    v={daily}
                    change={total}
                    min={1}
                    max={500}
                    required
                  />
                  <Input
                    label="每个网络每日名额"
                    type="number"
                    min={1}
                    max={50}
                    required
                    v={perNetwork}
                    change={limit}
                  />
                </div>
                <Field label="注册口令" hint="启用后还需要管理员提供的口令。重新生成将作废旧口令。">
                  <Select label="注册口令" options={access} value={rotate} onChange={control} />
                </Field>
                <Input
                  label="注册说明"
                  v={note}
                  change={write}
                  maxLength={180}
                  placeholder="用途、审核时间或联系渠道"
                />
              </>
            )}
            {invalidates && (
              <label className="id-confirm">
                <input
                  type="checkbox"
                  checked={accept}
                  onChange={(e) => confirm(e.target.checked ? data.queueRevision : '')}
                />
                我已核对，保存会使当前 {queue.length} 份回执失效，已开通的账号不受影响。
              </label>
            )}
            {error && <Hint tone="red">{error}</Hint>}
          </Form>
        </div>
      </Box>
      <aside className="stack">
        <Box title="新用户将获得" action={<Label tone={active ? 'green' : 'muted'}>{modes[mode]}</Label>}>
          <div className="stack live-pad pt-0">
            {active && selected ? (
              <>
                <div className="id-live-limit">
                  <span>{selected.name}</span>
                  <b>
                    {'$' + selected.budget} <small>/ 月</small>
                  </b>
                  <small>消费上限 · 初始钱包 $0</small>
                </div>
                {!!unavailable.length && (
                  <Hint tone="orange">{unavailable.join('、')} 已停用。请切换到可用模板，再开放注册。</Hint>
                )}
                <Pair k="账号身份" v="项目成员" />
                <Pair k="并发与速率" v={selected.parallel + ' 并发 · ' + selected.rpm + ' RPM'} />
                <div className="id-chips">
                  {selected.models.map((m) => (
                    <span key={m}>{m}</span>
                  ))}
                </div>
                <B variant="border" end={ChevronRight} onClick={() => workspace('accounts/groups')}>
                  查看策略模板
                </B>
              </>
            ) : (
              <Hint>
                {active
                  ? '请选择策略模板。'
                  : '关闭自助注册后，访客仍可以使用团队邀请链接和已授权的邀请机制。'}
              </Hint>
            )}
          </div>
        </Box>
        <Box title="注册保护">
          <div className="id-notes live-pad pt-0">
            <p>
              初始余额为 $0{mode === 'review' ? '，通过申请时可单独赠送体验金' : ''}
              。新项目默认拦截敏感密钥，访问密钥由用户自行创建。
            </p>
            <p>按站点时区每天重置，按 IPv4 地址或 IPv6 /64 网段限制。名额在提交成功时扣减，撤回不返还。</p>
            {mode === 'review' && <p>回执自提交起有效 72 小时，审核通过后仍需用户完成设置密码。</p>}
          </div>
        </Box>
      </aside>
      {code && (
        <Overlay title="新口令已生成" close={done}>
          <Code
            title="注册口令"
            description="只显示一次。请将口令私下分享给获邀用户。"
            value={code}
            onDone={done}
          />
        </Overlay>
      )}
    </div>
  )
}
function Review({ info, reload }: { info: Overview; reload: () => void }) {
  const { workspace } = useSite()
  const { run, busy, error, fail } = useAction()
  const [show, choose] = useState('pending')
  const [query, search] = useState('')
  const [credit, amount] = useState('')
  const [ack, acknowledge] = useState(false)
  const [limit, more] = useState(12)
  const [focus, act] = useState<{ row: Application; action: string }>()
  const rule = info.policies.find((p) => p.id === info.gate.template)
  const lookup = query.trim().toLowerCase()
  const rows = info.queue.filter(
    (r) =>
      (show === 'all' || r.status === show) &&
      (!lookup || [r.name, r.note].some((v) => v?.toLowerCase().includes(lookup))),
  )
  const offer = focus?.action === 'approve' && rule && Number(rule.budget) > 0
  const requested = offer && Boolean(credit.trim())
  const invalid =
    requested && (!/^\d+(\.\d{1,9})?$/.test(credit.trim()) || Number(credit) > Number(rule.budget))
  const gift = requested && !invalid && Number(credit) > 0
  const dismiss = () => {
    act(undefined)
    amount('')
    acknowledge(false)
    fail('')
  }
  const verdict =
    focus?.action === 'approve' ? '通过申请' : focus?.action === 'reject' ? '拒绝申请' : '撤销回执'
  const decide = () =>
    run(
      async () => {
        if (!focus) return
        await api('identity/decide', {
          id: focus.row.id,
          version: focus.row.version,
          action: focus.action,
          ...(gift ? { credit: credit.trim(), confirmCredit: ack, templateVersion: rule?.version } : {}),
        })
        dismiss()
        reload()
      },
      verdict + '成功',
      false,
    )
  return (
    <div className="identity-grid">
      <Box
        title="注册审批"
        sub="按提交时间排序，只展示未过期回执。"
        action={
          <Select
            label="审核状态"
            value={show}
            onChange={(v) => {
              choose(v)
              more(12)
            }}
            options={{ pending: '待审核', approved: '待开通', declined: '已拒绝', all: '全部记录' }}
          />
        }
      >
        {(info.queue.length > 6 || query) && (
          <div className="live-pad pt-0">
            <SearchBox
              value={query}
              onChange={(v) => {
                search(v)
                more(12)
              }}
              placeholder="搜索用户名或申请用途"
            />
          </div>
        )}
        {rows.length ? (
          <div className="id-requests">
            {rows.slice(0, limit).map((row) => (
              <article key={row.id}>
                <div>
                  <Avatar name={row.name || '—'} size={34} />
                  <strong>{row.name || '已释放用户名'}</strong>
                  <Label
                    tone={row.status === 'pending' ? 'orange' : row.status === 'approved' ? 'green' : 'muted'}
                  >
                    {statusNames[row.status]}
                  </Label>
                  {row.credit && Number(row.credit) > 0 && (
                    <Label tone="blue">待入账 {'$' + row.credit}</Label>
                  )}
                  <small>{stamp(row.created, true)}</small>
                </div>
                {row.note && <p>{row.note}</p>}
                <div>
                  <small>{stamp(row.expires, true)} 前有效</small>
                  {row.status === 'pending' ? (
                    <>
                      <B icon={X} size="sm" variant="ghost" onClick={() => act({ row, action: 'reject' })}>
                        拒绝
                      </B>
                      <B icon={Check} size="sm" onClick={() => act({ row, action: 'approve' })}>
                        通过
                      </B>
                    </>
                  ) : (
                    <B size="sm" variant="border" onClick={() => act({ row, action: 'revoke' })}>
                      撤销回执
                    </B>
                  )}
                </div>
              </article>
            ))}
            {rows.length > limit && (
              <div className="live-pad">
                <B wide variant="border" onClick={() => more((n) => n + 12)}>
                  显示更多 · 剩余 {rows.length - limit} 份
                </B>
              </div>
            )}
          </div>
        ) : (
          <Empty
            icon={MailCheck}
            title={!lookup && show === 'pending' ? '暂无待审核申请' : '没有符合条件的申请'}
            action={
              <B variant="border" icon={RefreshCw} onClick={reload}>
                刷新列表
              </B>
            }
          />
        )}
      </Box>
      <aside>
        <Box title="注册规则">
          <div className="stack live-pad pt-0">
            <Pair k="当前模式" v={modes[info.gate.mode]} />
            <Pair k="今日已受理" v={info.gate.used + ' / ' + info.gate.daily} />
            {rule && (
              <>
                <Pair k="策略" v={rule.name} />
                <Pair k="项目月预算" v={'$' + rule.budget} />
              </>
            )}
            <Hint>审批不创建账号。申请者使用原回执设置密码后，再创建预付费项目。</Hint>
            <B variant="border" end={ArrowRight} onClick={() => workspace('accounts/gate')}>
              调整注册设置
            </B>
          </div>
        </Box>
      </aside>
      {focus && (
        <Overlay
          title={verdict}
          close={dismiss}
          foot={
            <>
              <B variant="ghost" onClick={dismiss} disabled={busy}>
                返回
              </B>
              <B
                variant={focus.action === 'approve' ? 'primary' : 'danger'}
                busy={busy}
                disabled={!!invalid || (!!gift && !ack)}
                onClick={decide}
              >
                {gift ? '通过并赠送 $' + credit : verdict}
              </B>
            </>
          }
        >
          <div className="stack">
            <p>
              {focus.row.name || '此回执'} · {stamp(focus.row.created, true)}
            </p>
            {focus.action === 'approve' && rule ? (
              <>
                <Pair k="可用模型" v={rule.models.length + ' 款'} />
                <Pair k="每月上限" v={'$' + rule.budget} />
                {offer && (
                  <Input
                    label="开通时赠送体验金 · USD"
                    placeholder="0"
                    inputMode="decimal"
                    maxLength={22}
                    v={credit}
                    change={(v) => {
                      amount(v)
                      acknowledge(false)
                    }}
                    hint="可选。仅对本次申请有效，最高为项目月预算。"
                  />
                )}
                {invalid ? (
                  <Hint tone="red">请填写不超过月预算的美元金额，最多 9 位小数。</Hint>
                ) : gift ? (
                  <label className="id-confirm">
                    <input type="checkbox" checked={ack} onChange={(e) => acknowledge(e.target.checked)} />
                    确认向 {focus.row.name} 赠送 {'$' + credit}
                    。用户设置密码后会自动入账，回执过期或撤销不入账。
                  </label>
                ) : (
                  <Hint>初始余额 $0，申请者凭原回执自行设置密码。</Hint>
                )}
              </>
            ) : (
              <Hint tone="orange">
                用户将无法使用此回执开通账号。{Number(focus.row.credit) > 0 ? '已核准的体验金不会入账。' : ''}
              </Hint>
            )}
            {error && <Hint tone="red">{error}</Hint>}
          </div>
        </Overlay>
      )}
    </div>
  )
}
export function Assistance({ user, back }: { user: User; back: () => void }) {
  const { s, dismiss } = useSite()
  const { data, error, reload } = useLoad<Overview>('identity/overview')
  const account = data?.accounts.find((a) => a.id === user.id)
  const admin = data?.accounts.find((a) => a.id === s.viewerId)
  const { run, busy } = useAction()
  const [show, reveal] = useState(false)
  const [result, grant] = useState<{ token: string; expires: number }>()
  const [confirm, ask] = useState(false)
  const action = (v: string) =>
    run(
      async () => {
        await api('identity/' + v, { id: user.id })
        ask(false)
        reload()
      },
      v === 'reset/revoke' ? '已撤销找回码' : '已退出所有设备',
      false,
    )
  return (
    <Overlay
      title="协助用户"
      subtitle={user.name}
      close={dismiss}
      back={result ? undefined : back}
      width={495}
    >
      {result ? (
        <Code
          title="一次性找回码"
          value={result.token}
          description={
            '仅显示一次，有效期至 ' +
            stamp(result.expires, true) +
            '。核实用户身份后私下发送，不要发到公共频道。'
          }
          onDone={dismiss}
        />
      ) : !account ? (
        <LoadState error={error} retry={reload} />
      ) : (
        <div className="stack">
          <Row
            name="账号的两步验证"
            icon={Fingerprint}
            desc="找回密码不解除原有验证。"
            side={
              <Label tone={account.twoFactor ? 'green' : 'muted'}>
                {account.twoFactor ? '已开启' : '未开启'}
              </Label>
            }
          />
          <Row
            name={'已有 ' + account.devices + ' 个登录会话'}
            desc="不影响已有 API 密钥。"
            side={
              account.devices ? (
                <B
                  size="sm"
                  variant={confirm ? 'danger' : 'border'}
                  busy={busy}
                  onClick={() => (confirm ? action('sessions/revoke') : ask(true))}
                >
                  {confirm ? '确认退出' : '全部退出'}
                </B>
              ) : (
                <span>—</span>
              )
            }
          />
          {account.resetUntil && (
            <Row
              name="已有找回码"
              desc={stamp(account.resetUntil, true) + ' 过期'}
              side={
                <B size="sm" variant="dangerSoft" busy={busy} onClick={() => action('reset/revoke')}>
                  立即撤销
                </B>
              }
            />
          )}
          {s.demo ? (
            <Hint>演示环境不签发找回码。</Hint>
          ) : !user.enabled ? (
            <Hint>账号已暂停，暂不可签发找回码。</Hint>
          ) : show ? (
            <Form
              busy={busy}
              submit="签发并退出其所有设备"
              onSubmit={(f) =>
                run(
                  async () => {
                    grant(
                      await api<{ token: string; expires: number }>('identity/reset/issue', {
                        id: user.id,
                        name: user.name,
                        ...Object.fromEntries(f),
                      }),
                    )
                  },
                  '',
                  false,
                )
              }
            >
              <Hint tone="orange">
                先核实用户身份。新找回码有效 15 分钟。签发后旧码失效，该用户的登录会话和管理凭证都会被吊销。
              </Hint>
              <Input
                label="你的管理员密码"
                type="password"
                name="current"
                autoComplete="current-password"
                required
              />
              {admin?.twoFactor && (
                <Input label="你的动态码或恢复码" name="code" autoComplete="one-time-code" required />
              )}
            </Form>
          ) : (
            <B icon={LockKeyhole} onClick={() => reveal(true)}>
              签发一次性找回码
            </B>
          )}
        </div>
      )}
    </Overlay>
  )
}
