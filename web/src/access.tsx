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
  type Protection,
} from './data'
import { Input, Form } from './common'
import { BaseStrip } from './connect'
import { ExpiryPicker } from './expiry'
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
                  {u.role === 'admin' ? '全部项目' : s.projects.find((p) => p.id === u.project)?.name || '—'}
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
  if (u?.id === s.viewerId)
    return (
      <Overlay title="我的账号">
        <div className="stack">
          <Hint>当前账号的凭据和安全选项在个人设置中管理。</Hint>
          <B onClick={() => workspace('profile')}>前往个人设置</B>
        </div>
      </Overlay>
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
        <Input
          label={u ? '重置密码' : '初始密码'}
          name="password"
          type="password"
          minLength={12}
          maxLength={256}
          required={!u}
          autoComplete="new-password"
          placeholder={u ? '留空则保留现有密码' : '至少 12 位'}
        />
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
          <B icon={Plus} onClick={() => pop('project')}>
            新建项目
          </B>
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
            change={(v) => change({ ...p, stateless: v, batches: v ? false : p.batches })}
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
  const list = s.keys.filter(
    (k) =>
      (!project || k.project === project) &&
      (!query || (k.name + k.prefix).toLowerCase().includes(query.toLowerCase())) &&
      Boolean(k.revoked) === (group === 'old'),
  )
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
              <B icon={Plus} onClick={() => pop('key', undefined, project || s.project)}>
                新建密钥
              </B>
            )}
          </>
        }
      />
      {!inAdmin && <BaseStrip />}
      <div className="live-filters">
        <SearchBox value={query} onChange={set} placeholder="搜索名称或密钥前缀" />
        {inAdmin && (
          <Select
            label="项目"
            value={project}
            onChange={filter}
            options={{ '': '全部项目', ...options(s.projects) }}
          />
        )}
        <Seg name="密钥状态" value={group} onChange={pick} options={{ active: '当前密钥', old: '已撤销' }} />
      </div>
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
              const expired = !!k.expires && k.expires <= s.clock,
                ok = !k.revoked && !expired && k.enabled
              return (
                <tr key={k.id}>
                  <td>
                    <div className="row gap-3">
                      <KeyRound size={18} />
                      <div>
                        <strong>{k.name}</strong>
                        <small className="live-code">{k.prefix}••••••</small>
                      </div>
                    </div>
                  </td>
                  {inAdmin && (
                    <td className="key-project">{s.projects.find((p) => p.id === k.project)?.name}</td>
                  )}
                  <td>
                    <Label tone={ok ? 'green' : 'orange'} dot>
                      {k.revoked ? '已撤销' : expired ? '已到期' : ok ? '使用中' : '已暂停'}
                    </Label>
                    {!!k.graceUntil && k.graceUntil > s.clock && <small>轮换过渡中</small>}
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
    k = s.keys.find((x) => x.id === popup?.id)
  const { busy, run } = useAction()
  const [project, pick] = useState(k?.project || popup?.value || s.project),
    [period, select] = useState(k?.period || 'month')
  const [models, setModels] = useState(k?.models || []),
    [expiry, setExpiry] = useState(k?.expires ? day(k.expires) : ''),
    [enabled, toggle] = useState(k?.enabled ?? true)
  const [windows, setWindows] = useState(budgetValues(k?.windows)),
    [caps, setCaps] = useState(budgetValues(k?.modelCaps))
  const p = s.projects.find((p) => p.id === project),
    allowed = s.models.filter((m) => !p?.rules.models.length || p.rules.models.includes(m.id))
  return (
    <Overlay
      title={k ? '管理密钥' : '新建密钥'}
      sheet
      width={506}
      subtitle={k ? k.prefix + '••••••' : '只在创建完成时显示一次完整密钥。'}
    >
      <Form
        busy={busy}
        submit={k ? '保存变更' : '创建密钥'}
        onSubmit={(d) =>
          run(
            async () => {
              const result = await api<{ id: string; token?: string }>(k ? 'keys/' + k.id : 'keys', {
                name: d.get('name'),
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
              })
              if (result.token) pop('secret', result.token, '密钥已创建')
              else dismiss()
            },
            k ? '密钥已更新' : '',
          )
        }
      >
        <Input
          label="密钥名称"
          name="name"
          defaultValue={k?.name}
          placeholder="例如 智能助手生产环境"
          required
          maxLength={96}
        />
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
            defaultValue={decimal(k?.budget)}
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
        <details className="live-detail">
          <summary>频率、并发和子预算</summary>
          <div className="stack">
            <div className="live-fields">
              <Input
                label="每分钟请求数"
                name="rpm"
                type="number"
                min={1}
                max={100000}
                defaultValue={k?.rpm || 60}
              />
              <Input
                label="并发上限"
                name="parallel"
                type="number"
                min={1}
                max={256}
                defaultValue={k?.parallel || 8}
              />
            </div>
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
