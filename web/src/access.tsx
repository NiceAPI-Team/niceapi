import { useState, type ReactNode } from 'react'
import {
  Check,
  Plus,
  RotateCw,
  KeyRound,
  Trash2,
  UserRoundPlus,
  UsersRound,
  ChevronRight,
  Settings2,
  ShieldCheck,
  CopyPlus,
  CalendarClock,
  Layers3,
  Fingerprint,
  Gauge,
} from 'lucide-react'
import { useSite, api, useAction } from './brain'
import {
  day,
  stamp,
  roles,
  periods,
  decimal,
  options,
  money,
  type Project,
  type Windows,
  type Capacity,
  type Protection,
} from './data'
import { Input, Form } from './common'
import { BaseStrip } from './connect'
import { ExpiryPicker } from './expiry'
import { CapacityPanel, KeySelection, IssuedKeys, depleted, limitInfo, type Issued } from './key-controls'
import {
  PageTitle,
  Box,
  Empty,
  Label,
  B,
  Overlay,
  Hint,
  Row,
  Field,
  Toggle,
  Avatar,
  Seg,
  SearchBox,
  Select,
  Pair,
  IconBtn,
  Meter,
} from './ui'
export function Table({
  columns,
  children,
  layout,
}: {
  columns: string[]
  children: ReactNode
  layout?: string
}) {
  return (
    <div className="live-table" data-layout={layout}>
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}
export function Choices({
  options,
  selected,
  change,
  label,
  all = '全部',
}: {
  options: Record<string, string>
  selected: string[]
  change: (v: string[]) => void
  label: string
  all?: string
}) {
  return (
    <div className="live-choices" aria-label={label}>
      <button type="button" aria-pressed={selected.length === 0} onClick={() => change([])}>
        {all}
      </button>
      {Object.entries(options).map(([id, name]) => (
        <button
          type="button"
          key={id}
          aria-pressed={selected.includes(id)}
          onClick={() => change(selected.includes(id) ? selected.filter((k) => k !== id) : [...selected, id])}
        >
          {selected.includes(id) && <Check size={13} />}
          {name}
        </button>
      ))}
    </div>
  )
}
const endDate = (str: string) => (str ? new Date(str + 'T23:59:59.999').getTime() : null)
import { lazy, Suspense } from 'react'
const IdentityHub = lazy(() => import('./identity-hub'))
const Assistance = lazy(() => import('./identity-hub').then((m) => ({ default: m.Assistance })))
export function Accounts() {
  const { s, pop } = useSite(),
    [query, set] = useState(''),
    [role, select] = useState(''),
    [project, pick] = useState(''),
    [status, filter] = useState('')
  const list = s.users.filter(
    (u) =>
      (!query || u.name.toLowerCase().includes(query.toLowerCase())) &&
      (!role || role === u.role) &&
      (!project || u.project === project) &&
      (!status || u.enabled === (status === 'on')),
  )
  return (
    <>
      <PageTitle
        title="用户管理"
        sub="按项目分配权限。变更身份或暂停账号后，原有登录会话会立即失效。"
        action={
          <>
            <B variant="border" icon={UsersRound} onClick={() => pop('invite')}>
              生成邀请
            </B>
            <B icon={UserRoundPlus} onClick={() => pop('account')}>
              新建用户
            </B>
          </>
        }
      />
      <Suspense
        fallback={
          <div className="live-loading" role="status">
            载入用户管理…
          </div>
        }
      >
        <IdentityHub>
          <div className="live-filters">
            <SearchBox value={query} onChange={set} placeholder="搜索用户名" />
            <Select label="角色" value={role} options={{ '': '全部角色', ...roles }} onChange={select} />
            <Select
              label="项目"
              value={project}
              options={{ '': '全部项目', ...options(s.projects) }}
              onChange={pick}
            />
            <Select
              label="状态"
              value={status}
              options={{ '': '全部状态', on: '已启用', off: '已暂停' }}
              onChange={filter}
            />
          </div>
          <Box>
            {list.length ? (
              <Table columns={['用户', '角色', '所属项目', '创建时间', '状态', '操作']}>
                {list.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <div className="row gap-3">
                        <Avatar name={u.name} tone={u.role === 'admin' ? 'violet' : 'sky'} />
                        <strong>{u.name}</strong>
                        {u.id === s.viewerId && <Label>我</Label>}
                      </div>
                    </td>
                    <td>
                      <Label tone={u.role === 'admin' ? 'purple' : 'muted'}>{roles[u.role]}</Label>
                    </td>
                    <td>
                      {u.role === 'admin'
                        ? '全部项目'
                        : s.projects.find((p) => p.id === u.project)?.name || '—'}
                    </td>
                    <td>{stamp(u.created, true)}</td>
                    <td>
                      <Label tone={u.enabled ? 'green' : 'orange'} dot>
                        {u.enabled ? '已启用' : '已暂停'}
                      </Label>
                    </td>
                    <td>
                      <B variant="ghost" size="sm" onClick={() => pop('account', u.id)}>
                        管理
                      </B>
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty title="没有符合条件的用户" />
            )}
          </Box>
        </IdentityHub>
      </Suspense>
    </>
  )
}
export function AccountForm() {
  const { s, popup, dismiss, workspace } = useSite(),
    u = s.users.find((v) => v.id === popup?.id),
    [role, choose] = useState<string>(u?.role || 'member')
  const [project, pick] = useState(u?.project || s.project),
    [enabled, toggle] = useState(u?.enabled ?? true)
  const { busy, run } = useAction()
  const [assist, show] = useState(false)
  if (u?.id === s.viewerId)
    return (
      <Overlay title="我的账号">
        <div className="stack">
          <Hint>当前账号的凭据和安全选项在个人设置中管理。</Hint>
          <B onClick={() => workspace('profile')}>前往个人设置</B>
        </div>
      </Overlay>
    )
  if (u && assist)
    return (
      <Suspense fallback={null}>
        <Assistance user={u} back={() => show(false)} />
      </Suspense>
    )
  return (
    <Overlay title={u ? '管理用户' : '新建用户'} subtitle={u?.name} width={484}>
      <Form
        busy={busy}
        submit={u ? '保存变更' : '创建用户'}
        onSubmit={(d) =>
          run(
            async () => {
              await api(u ? 'users/' + u.id : 'users', {
                ...Object.fromEntries(d),
                role,
                project: role === 'admin' ? null : project,
                enabled,
              })
              dismiss()
            },
            u ? '用户已更新' : '用户已创建',
          )
        }
      >
        {!u && <Input label="用户名" name="name" autoComplete="off" required minLength={2} maxLength={48} />}
        <Field label="账号角色">
          <Select label="账号角色" value={role} options={roles} onChange={choose} />
        </Field>
        {role === 'admin' ? (
          <Hint tone="orange">平台管理员可查看所有项目、配置上游和调整账务。请谨慎授权。</Hint>
        ) : (
          <Field
            label="所属项目"
            hint={
              role === 'viewer'
                ? '只读成员可以查阅项目用量，不能调用模型或变更密钥。'
                : '该用户只能访问所选项目。'
            }
          >
            <Select label="所属项目" value={project} onChange={pick} options={options(s.projects)} />
          </Field>
        )}
        {!u && (
          <Input
            label="初始密码"
            name="password"
            type="password"
            minLength={12}
            maxLength={256}
            required
            autoComplete="new-password"
            placeholder="至少 12 位"
          />
        )}
        {u && u.role !== 'admin' && (
          <Row
            name="登录安全"
            desc="退出设备，或签发一次性找回码。"
            side={
              <B variant="border" size="sm" onClick={() => show(true)} disabled={busy}>
                协助用户
              </B>
            }
          />
        )}
        <Row
          name="允许登录"
          desc={enabled ? '账号启用中' : '保存后将立即退出所有设备'}
          side={<Toggle label="允许登录" on={enabled} change={toggle} />}
        />
        {s.demo && <Hint>这是临时演示环境，请勿填写真实密码。</Hint>}
      </Form>
    </Overlay>
  )
}
export function Projects() {
  const { s, pop, workspace, switchProject } = useSite(),
    [query, set] = useState('')
  const rows = s.projects.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()))
  return (
    <>
      <PageTitle
        title="项目与预算"
        sub="月度预算、成员权限和上游范围按项目隔离。"
        action={
          <>
            <B icon={Settings2} variant="border" onClick={() => workspace('accounts/groups')}>
              策略模板
            </B>
            <B icon={Plus} onClick={() => pop('project')}>
              新建项目
            </B>
          </>
        }
      />
      <div className="live-filters">
        <SearchBox placeholder="搜索项目" value={query} onChange={set} />
      </div>
      <div className="live-grid">
        {rows.map((p) => (
          <Box key={p.id}>
            <div className="stack">
              <div className="row justify-between">
                <h3>{p.name}</h3>
                <Label tone={p.enabled ? 'green' : 'orange'} dot>
                  {p.enabled ? '已启用' : '暂停'}
                </Label>
              </div>
              <div>
                <Pair
                  k="本月已用"
                  v={money(p.usage.spent) + ' / ' + (p.budget == null ? '不限' : money(p.budget))}
                />
                {p.budget != null && (
                  <Meter v={(100 * (p.usage.held + p.usage.spent)) / Math.max(p.budget, 1)} />
                )}
              </div>
              <Pair k="项目成员" v={s.users.filter((u) => u.project === p.id).length + ' 人'} />
              <Pair
                k="生效密钥"
                v={
                  s.keys.filter(
                    (k) =>
                      k.project === p.id && !k.revoked && k.enabled && (!k.expires || k.expires > s.clock),
                  ).length + ' 枚'
                }
              />
              <Pair
                k="项目可用额度"
                v={p.allowance?.remaining == null ? '未设上限' : money(p.allowance.remaining)}
              />
              <div className="row justify-between">
                <B variant="border" size="sm" icon={Settings2} onClick={() => pop('project', p.id)}>
                  配置项目
                </B>
                <B
                  end={ChevronRight}
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    switchProject(p.id)
                    workspace('finance')
                  }}
                >
                  管理资金
                </B>
              </div>
            </div>
          </Box>
        ))}
      </div>
      {!rows.length && <Empty title="未找到匹配的项目" />}
    </>
  )
}
export const rulesDefault: Protection = {
  channels: [],
  networks: [],
  stateless: false,
  batches: false,
  documents: false,
  contact: 'off',
  secrets: 'off',
}
export function ProtectionEditor({ p, change }: { p: Protection; change: (v: Protection) => void }) {
  const { s } = useSite()
  const modes = { off: '不检查', mask: '替换为占位符', block: '拒绝请求' }
  const [net, setNet] = useState(p.networks.join(', '))
  return (
    <div className="stack">
      <Row
        name="仅无状态请求"
        desc="不允许上游存储或续接会话。开启后，已保存的会话标识立即失效。"
        side={
          <Toggle
            label="仅无状态请求"
            on={p.stateless}
            change={(v) =>
              change({
                ...p,
                stateless: v,
                batches: v ? false : p.batches,
                documents: v ? false : p.documents,
              })
            }
          />
        }
      />
      {!p.stateless && (
        <Row
          name="允许批处理"
          desc="允许项目密钥上传加密的 JSONL 文件，在后台逐项执行。输入与结果默认保留 24 小时。"
          side={<Toggle label="允许批处理" on={p.batches} change={(batches) => change({ ...p, batches })} />}
        />
      )}
      {!p.stateless && (
        <Row
          name="允许文档检索"
          desc="允许密钥在本站保存加密文本并按段检索，最长保留 24 小时。资料按密钥隔离，不会自动发给模型。"
          side={
            <Toggle
              label="允许文档检索"
              on={!!p.documents}
              change={(documents) => change({ ...p, documents })}
            />
          }
        />
      )}
      <Field label="疑似密钥">
        <Select
          label="疑似密钥"
          value={p.secrets}
          options={modes}
          onChange={(v) => change({ ...p, secrets: v })}
        />
      </Field>
      <Field label="联系方式">
        <Select
          label="联系方式"
          value={p.contact}
          options={modes}
          onChange={(v) => change({ ...p, contact: v })}
        />
      </Field>
      {(p.contact !== 'off' || p.secrets !== 'off') && (
        <Hint>保护规则只检查可识别的文本，文件和无法检查的内容会被拦截。请先用测试请求验证兼容性。</Hint>
      )}
      <Field label="限定上游渠道" hint="留空时沿用模型已配置的渠道。">
        <Choices
          label="限定上游渠道"
          selected={p.channels}
          change={(v) => change({ ...p, channels: v })}
          options={options(s.channels)}
        />
      </Field>
      <Input
        label="允许的来源 IP 或 CIDR"
        v={net}
        change={(v) => {
          setNet(v)
          change({ ...p, networks: v.split(/[\s,，]+/).filter(Boolean) })
        }}
        placeholder="留空不限制，多个地址用逗号分隔"
      />
    </div>
  )
}
type StringMap = Record<string, string>
const budgetValues = (windows?: Windows | Record<string, number>): StringMap =>
  Object.fromEntries(Object.entries(windows || {}).map(([k, v]) => [k, decimal(v)]))
const cleaned = (vals: StringMap, skip = '') =>
  Object.fromEntries(Object.entries(vals).filter(([k, v]) => k !== skip && v !== ''))
function WindowsEditor({
  values,
  set,
  skip = '',
}: {
  values: StringMap
  set: (w: StringMap) => void
  skip?: string
}) {
  return (
    <div className="live-fields">
      {Object.entries(periods)
        .filter(([name]) => name !== skip)
        .map(([k, label]) => (
          <Input
            key={k}
            label={label + '预算 · USD'}
            inputMode="decimal"
            v={values[k] ?? ''}
            change={(n) => set({ ...values, [k]: n })}
            placeholder="不限"
          />
        ))}
    </div>
  )
}
export const projectPayload = (p: Project) => ({ version: p.version, name: p.name })
export function ProjectForm() {
  const { s, popup, dismiss } = useSite(),
    p = s.projects.find((r) => r.id === popup?.id),
    r = p?.rules
  const { busy, run } = useAction()
  const [enabled, toggle] = useState(p?.enabled ?? true),
    [prepaid, setPrepaid] = useState(r?.prepaid ?? false),
    [protect, change] = useState(r?.protection || rulesDefault)
  const [capacity, setCapacity] = useState<Capacity>(r?.capacity || {})
  const [models, setModels] = useState(r?.models || []),
    [windows, setWindows] = useState(budgetValues(r?.windows)),
    [perKey, limit] = useState(budgetValues(r?.perKey))
  const [expiry, setExpiry] = useState(r?.expires ? day(r.expires) : '')
  return (
    <Overlay title={p ? '配置项目' : '新建项目'} sheet width={545}>
      <Form
        busy={busy}
        onSubmit={(f) =>
          run(async () => {
            await api(p ? 'projects/' + p.id : 'projects', {
              version: p?.version || 0,
              name: f.get('name'),
              budget: f.get('budget'),
              enabled,
              prepaid,
              models,
              expires: endDate(expiry),
              rpm: Number(f.get('rpm')),
              parallel: Number(f.get('parallel')),
              protection: protect,
              capacity,
              perKey: cleaned(perKey),
              windows: cleaned(windows, 'month'),
            })
            dismiss()
          }, '项目配置已保存')
        }
      >
        <Input label="项目名称" name="name" defaultValue={p?.name} required maxLength={96} />
        <Row
          name="项目启用"
          desc="暂停后该项目的全部密钥停止服务。"
          side={<Toggle label="项目启用" on={enabled} change={toggle} />}
        />
        <Row
          name="预付费钱包"
          desc={prepaid ? '根据套餐和余额验证可用额度。新项目需先充值。' : '记录使用费用，受预算限制。'}
          side={<Toggle label="预付费钱包" on={prepaid} change={setPrepaid} />}
        />
        <Input
          label="项目月预算 · USD"
          name="budget"
          inputMode="decimal"
          defaultValue={decimal(p?.budget)}
          placeholder="留空不限"
        />
        <Field label="项目有效期">
          <ExpiryPicker value={expiry} onChange={setExpiry} />
        </Field>
        <Field label="允许的模型">
          <Choices label="允许的模型" selected={models} change={setModels} options={options(s.models)} />
        </Field>
        <details className="live-detail">
          <summary>并发与附加预算</summary>
          <div className="stack">
            <div className="live-fields">
              <Input label="每分钟请求数" name="rpm" type="number" min={0} defaultValue={r?.rpm || 0} />
              <Input
                label="同时进行的请求"
                name="parallel"
                type="number"
                min={0}
                defaultValue={r?.parallel || 0}
              />
            </div>
            <Hint>请求速率和并发填 0 时不限。预算留空表示不限，填 0 会禁止产生费用。</Hint>
            <b>项目附加预算</b>
            <WindowsEditor values={windows} set={setWindows} skip="month" />
            <b>每枚密钥的统一上限</b>
            <WindowsEditor values={perKey} set={limit} />
          </div>
        </details>
        <CapacityPanel value={capacity} onChange={setCapacity} usage={p?.capacityUsage} project />
        <details className="live-detail" open={popup?.value === 'protection'}>
          <summary>渠道、来源与输入保护</summary>
          <ProtectionEditor p={protect} change={change} />
        </details>
      </Form>
    </Overlay>
  )
}
export function Keys() {
  const { s, pop, readOnly, inAdmin, workspace } = useSite(),
    [project, filter] = useState(inAdmin ? '' : s.project),
    [query, set] = useState(''),
    [group, pick] = useState('active')
  const [selected, mark] = useState<string[]>([])
  const [status, match] = useState('')
  const stateOf = (k: (typeof s.keys)[number]) => {
    const p = s.projects.find((x) => x.id === k.project)
    if (k.revoked) return '已撤销'
    if (k.expires && k.expires <= s.clock) return '已到期'
    if (!k.enabled) return '已暂停'
    if (!p?.enabled || (p.rules.expires && p.rules.expires <= s.clock)) return '项目不可用'
    if (k.capacityUsage?.open === false || p.capacityUsage?.open === false) return '时段外'
    if (depleted(k.capacityUsage) || depleted(p.capacityUsage)) return '次数已用完'
    return '使用中'
  }
  const statusOptions = {
    '': '全部状态',
    使用中: '使用中',
    已暂停: '已暂停',
    已到期: '已到期',
    临近到期: '7 天内到期',
    时段外: '时段外',
    次数已用完: '次数已用完',
    项目不可用: '项目不可用',
    未使用: '从未调用',
  }
  const list = s.keys.filter(
    (k) =>
      (!project || k.project === project) &&
      (!query ||
        [k.name, k.prefix, ...k.models].some((x) => x.toLowerCase().includes(query.toLowerCase().trim()))) &&
      (group === 'old' ||
        !status ||
        (status === '临近到期'
          ? k.expires && k.expires > s.clock && k.expires <= s.clock + 604800000
          : status === '未使用'
            ? !k.lastUsed
            : stateOf(k) === status)) &&
      Boolean(k.revoked) === (group === 'old'),
  )
  const picked = list.filter((k) => selected.includes(k.id))
  return (
    <>
      <PageTitle
        title="访问密钥"
        sub="每个应用使用独立密钥，单独设置模型、调用频率和支出上限。"
        action={
          <>
            <B size="md" variant="border" onClick={() => workspace('start')}>
              接入指南
            </B>
            {!readOnly && (
              <B variant="border" icon={Layers3} onClick={() => pop('key', 'bulk', project || s.project)}>
                批量创建
              </B>
            )}
            {!readOnly && (
              <B icon={Plus} onClick={() => pop('key', undefined, project || s.project)}>
                新建密钥
              </B>
            )}
          </>
        }
      />
      {!inAdmin && <BaseStrip />}
      <div className="live-filters">
        <SearchBox
          value={query}
          onChange={(v) => {
            set(v)
            mark([])
          }}
          placeholder="搜索名称、前缀或模型"
        />
        {group === 'active' && (
          <Select
            label="筛选密钥"
            value={status}
            onChange={(v) => {
              mark([])
              match(v)
            }}
            options={statusOptions}
          />
        )}
        {inAdmin && (
          <Select
            label="项目"
            value={project}
            onChange={(v) => {
              filter(v)
              mark([])
            }}
            options={{ '': '全部项目', ...options(s.projects) }}
          />
        )}
        <Seg
          name="密钥状态"
          value={group}
          onChange={(v) => {
            pick(v)
            mark([])
          }}
          options={{ active: '当前密钥', old: '已撤销' }}
        />
      </div>
      {group === 'active' && !readOnly && <KeySelection rows={picked} select={mark} choices={list} />}
      <Box>
        {list.length ? (
          <Table
            layout="key"
            columns={[
              '密钥名称',
              ...(inAdmin ? ['项目'] : []),
              '状态',
              '用量 / 预算',
              '最近调用',
              '有效期',
              '操作',
            ]}
          >
            {list.map((k) => {
              const state = stateOf(k),
                ok = state === '使用中',
                info = limitInfo(k),
                checked = selected.includes(k.id)
              return (
                <tr key={k.id}>
                  <td>
                    <div className="key-label">
                      {!readOnly && !k.revoked ? (
                        <input
                          type="checkbox"
                          aria-label={'选择 ' + k.name}
                          checked={checked}
                          disabled={
                            !checked &&
                            (picked.length >= 100 || (!!picked.length && picked[0].project !== k.project))
                          }
                          onChange={(e) =>
                            mark(
                              e.currentTarget.checked
                                ? [...selected, k.id]
                                : selected.filter((id) => id !== k.id),
                            )
                          }
                        />
                      ) : (
                        <KeyRound size={18} />
                      )}
                      <div>
                        <strong>{k.name}</strong>
                        <small className="live-code">{k.prefix}••••••</small>
                      </div>
                      {!readOnly && !k.revoked && (
                        <IconBtn
                          label={'沿用 ' + k.name + ' 的配置'}
                          icon={CopyPlus}
                          onClick={() => pop('key', k.id, 'clone')}
                        />
                      )}
                    </div>
                  </td>
                  {inAdmin && (
                    <td className="key-project">{s.projects.find((p) => p.id === k.project)?.name}</td>
                  )}
                  <td>
                    <Label tone={ok ? 'green' : 'orange'} dot>
                      {state}
                    </Label>
                    {!!k.graceUntil && k.graceUntil > s.clock && <small>轮换过渡中</small>}
                    {!!info && <small>{info}</small>}
                  </td>
                  <td>
                    {money(k.spent)} / {k.budget == null ? '不限' : money(k.budget)}
                    <small>
                      {periods[k.period]}
                      {k.held ? ' · 已预留 ' + money(k.held) : ''}
                    </small>
                    {k.budget != null && <Meter v={(100 * (k.spent + k.held)) / Math.max(k.budget, 1)} />}
                  </td>
                  <td data-hint="最近调用">{stamp(k.lastUsed)}</td>
                  <td data-hint="有效期">{k.expires ? day(k.expires) : '长期有效'}</td>
                  <td>
                    {!readOnly && !k.revoked ? (
                      <div className="row justify-end gap-2">
                        <B size="sm" variant="ghost" onClick={() => workspace('logs/' + k.id)}>
                          用量
                        </B>
                        <B size="sm" variant="ghost" onClick={() => pop('key', k.id)}>
                          管理
                        </B>
                        <IconBtn
                          icon={RotateCw}
                          label={'轮换 ' + k.name}
                          onClick={() => pop('rotate', k.id)}
                        />
                        <IconBtn icon={Trash2} label={'撤销 ' + k.name} onClick={() => pop('revoke', k.id)} />
                      </div>
                    ) : (
                      <B variant="ghost" size="sm" onClick={() => workspace('logs/' + k.id)}>
                        用量
                      </B>
                    )}
                  </td>
                </tr>
              )
            })}
          </Table>
        ) : (
          <Empty
            icon={KeyRound}
            title={group === 'old' ? '暂无撤销记录' : '暂无匹配的密钥'}
            detail={group === 'active' && !query ? '创建密钥后，可直接在模型体验页试用。' : undefined}
            action={
              group === 'active' &&
              !readOnly && (
                <B icon={Plus} onClick={() => pop('key')}>
                  创建密钥
                </B>
              )
            }
          />
        )}
      </Box>
    </>
  )
}
export function KeyForm() {
  const { s, popup, pop, dismiss } = useSite(),
    source = s.keys.find((x) => x.id === popup?.id),
    clone = popup?.value === 'clone',
    k = clone ? undefined : source
  const { busy, run } = useAction()
  const [issued, deliver] = useState<Issued[]>([])
  const [multiple, setMultiple] = useState(popup?.id === 'bulk')
  const [labels, setLabels] = useState('')
  const names = labels
    .split(/\r?\n/g)
    .map((n) => n.trim())
    .filter(Boolean)
  const [capacity, setCapacity] = useState<Capacity>(source?.capacity || {})
  const [project, pick] = useState(source?.project || popup?.value || s.project),
    [period, select] = useState(source?.period || 'month')
  const [models, setModels] = useState(source?.models || []),
    [expiry, setExpiry] = useState(source?.expires ? day(source.expires) : ''),
    [enabled, toggle] = useState(k?.enabled ?? true)
  const [windows, setWindows] = useState(budgetValues(source?.windows)),
    [caps, setCaps] = useState(budgetValues(source?.modelCaps))
  const p = s.projects.find((p) => p.id === project),
    allowed = s.models.filter((m) => !p?.rules.models.length || p.rules.models.includes(m.id))
  if (issued.length) return <IssuedKeys rows={issued} />
  return (
    <Overlay
      title={k ? '管理密钥' : multiple ? '批量创建密钥' : '新建密钥'}
      width={960}
      className="key-control"
      close={() => {
        if (!busy) dismiss()
      }}
      subtitle={
        k
          ? k.prefix + '••••••'
          : clone
            ? '已沿用 ' + source?.name + ' 的配置，新密钥将单独计量。'
            : '仅在创建完成时显示一次完整密钥。'
      }
    >
      <Form
        busy={busy}
        submit={k ? '保存变更' : multiple ? '创建 ' + names.length + ' 把密钥' : '创建密钥'}
        disabled={multiple && (!names.length || names.length > 25 || names.length !== new Set(names).size)}
        onSubmit={(d) =>
          run(
            async () => {
              const result = await api<{ id: string; token?: string; keys?: Issued[] }>(
                k ? 'keys/' + k.id : multiple ? 'keys/bulk' : 'keys',
                {
                  ...(multiple ? { action: 'create', names } : { name: d.get('name') }),
                  capacity,
                  version: k?.version || 0,
                  project,
                  budget: d.get('budget'),
                  period,
                  models,
                  expires: endDate(expiry),
                  enabled,
                  rpm: Number(d.get('rpm')),
                  parallel: Number(d.get('parallel')),
                  windows: cleaned(windows, period),
                  modelCaps: Object.fromEntries(
                    Object.entries(cleaned(caps)).filter(([id]) => !models.length || models.includes(id)),
                  ),
                },
              )
              if (result.keys) deliver(result.keys)
              else if (result.token) pop('secret', result.token, '密钥已创建')
              else dismiss()
            },
            k ? '密钥已更新' : '',
          )
        }
      >
        <div className="key-control-fields">
          <div className="stack">
            {k ? (
              <div className="key-controls-heading">
                <Fingerprint size={17} />
                <b>用途与权限</b>
              </div>
            ) : (
              <Seg
                name="发放方式"
                value={multiple ? 'bulk' : 'one'}
                onChange={(v) => setMultiple(v === 'bulk')}
                options={{ one: '单把密钥', bulk: '批量创建' }}
              />
            )}
            {multiple ? (
              <Field
                label="密钥名称，每行一个"
                hint={
                  names.length !== new Set(names).size
                    ? '请先移除重复名称'
                    : names.length + ' / 25 把，共用下方配置，每把密钥单独计算预算与次数。'
                }
              >
                <textarea
                  className="entry"
                  aria-label="批量密钥名称"
                  rows={4}
                  maxLength={2600}
                  value={labels}
                  onChange={(e) => setLabels(e.target.value)}
                  placeholder={'智能助手 · 生产环境\n智能助手 · 测试环境'}
                />
              </Field>
            ) : (
              <Input
                label="密钥名称"
                name="name"
                defaultValue={clone ? source?.name + ' · 副本' : k?.name}
                placeholder="例如 智能助手生产环境"
                required
                maxLength={96}
              />
            )}
            <Field label="所属项目">
              <Select
                label="所属项目"
                value={project}
                onChange={(p) => {
                  pick(p)
                  setModels([])
                  setCaps({})
                }}
                disabled={!!k || s.projects.length === 1}
                options={options(s.projects)}
              />
            </Field>
            <div className="live-fields">
              <Input
                label="预算 · USD"
                name="budget"
                inputMode="decimal"
                placeholder="留空不另设限制"
                defaultValue={decimal(source?.budget)}
              />
              <Field label="重置周期">
                <Select label="重置周期" value={period} options={periods} onChange={select} />
              </Field>
            </div>
            <Field label="到期日">
              <ExpiryPicker value={expiry} onChange={setExpiry} />
            </Field>
            <Field label="模型权限" hint="仅能使用项目允许的模型。">
              <Choices label="模型权限" options={options(allowed)} selected={models} change={setModels} />
            </Field>
            {k && (
              <Row
                name="启用密钥"
                desc="可临时暂停，恢复后无需更换密钥。"
                side={<Toggle label="启用密钥" on={enabled} change={toggle} />}
              />
            )}
          </div>
          <div className="stack">
            <div className="key-controls-heading">
              <Gauge size={17} />
              <b>用量控制</b>
            </div>
            <div className="live-fields">
              <Input
                label="每分钟请求数"
                name="rpm"
                type="number"
                min={1}
                max={100000}
                defaultValue={source?.rpm || 60}
              />
              <Input
                label="并发上限"
                name="parallel"
                type="number"
                min={1}
                max={256}
                defaultValue={source?.parallel || 8}
              />
            </div>
            <CapacityPanel value={capacity} onChange={setCapacity} usage={k?.capacityUsage} />
            <details className="live-detail cap-edit">
              <summary>附加预算与模型子预算</summary>
              <div className="stack">
                <b>附加周期上限</b>
                <WindowsEditor values={windows} set={setWindows} skip={period} />
                <b>单个模型预算 · USD</b>
                <div className="live-fields">
                  {allowed
                    .filter((m) => !models.length || models.includes(m.id))
                    .map((m) => (
                      <Input
                        key={m.id}
                        label={m.name}
                        v={caps[m.id] ?? ''}
                        change={(v) => setCaps({ ...caps, [m.id]: v })}
                        inputMode="decimal"
                        placeholder="不限"
                      />
                    ))}
                </div>
              </div>
            </details>
            <div className="key-flag">
              <CalendarClock size={16} />
              {p?.name} · {s.zone}
            </div>
            <Hint>
              {p?.rules.rpm ? '项目合计每分钟最多 ' + p.rules.rpm + ' 次请求。' : ''}
              密钥还受项目统一限制。留空表示沿用项目范围，预算填 0 时只能使用免费模型。
            </Hint>
            {k?.graceUntil && k.graceUntil > s.clock ? (
              <Row
                name="旧密钥过渡中"
                desc={'已使用 ' + (k.graceUses || 0) + ' 次，将于 ' + stamp(k.graceUntil, true) + ' 失效'}
                side={
                  <B size="sm" variant="dangerSoft" onClick={() => pop('retire', k.id)}>
                    提前结束
                  </B>
                }
              />
            ) : null}
          </div>
        </div>
      </Form>
    </Overlay>
  )
}
export function KeyAction() {
  const { s, popup, pop, dismiss } = useSite(),
    k = s.keys.find((v) => v.id === popup?.id)
  const { busy, run } = useAction(),
    [grace, set] = useState('60')
  if (!k) return null
  const rotate = popup?.kind === 'rotate',
    revoke = popup?.kind === 'revoke'
  const title = rotate ? '轮换密钥' : revoke ? '撤销密钥' : '提前结束过渡'
  return (
    <Overlay
      title={title}
      subtitle={k.name}
      foot={
        <>
          <B variant="border" onClick={dismiss}>
            取消
          </B>
          <B
            variant={rotate ? 'primary' : 'danger'}
            busy={busy}
            onClick={() =>
              run(
                async () => {
                  const result = await api<{ token?: string }>('keys/' + k.id + '/' + popup?.kind, {
                    version: k.version,
                    graceMinutes: Number(grace),
                  })
                  if (result.token) pop('secret', result.token, '密钥已轮换')
                  else dismiss()
                },
                rotate ? '' : '旧密钥已失效',
              )
            }
          >
            确认{title}
          </B>
        </>
      }
    >
      <div className="stack">
        {rotate ? (
          <>
            <Row name="保留原有预算和权限" icon={ShieldCheck} side={<Label>安全轮换</Label>} />
            <Field label="旧密钥过渡期" hint="过渡结束后，旧密钥自动失效。">
              <Select
                label="旧密钥过渡期"
                value={grace}
                onChange={set}
                options={{ '0': '立即失效', '15': '15 分钟', '60': '1 小时', '1440': '24 小时' }}
              />
            </Field>
          </>
        ) : (
          <Hint tone="orange">
            {revoke
              ? '该密钥及关联的会话标识将立即失效，撤销后无法恢复。'
              : '过渡中的旧密钥将立即失效，新密钥不受影响。'}
          </Hint>
        )}
      </div>
    </Overlay>
  )
}
