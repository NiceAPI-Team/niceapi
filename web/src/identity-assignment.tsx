import { useState } from 'react'
import { Clock3, UserPlus } from 'lucide-react'
import { api, ApiError, useAction, useSite } from './brain'
import { Avatar, B, Box, Empty, Field, Hint, Label, Overlay, SearchBox, Seg, Select } from './ui'
import { Form, Input } from './common'
import { Factor } from './identity-github'
import { options, roles, stamp, type User } from './data'
import {
  allowed,
  endpoint,
  scoped,
  writes,
  type Editing,
  type Grant,
  type Overview,
  type RequestChange,
} from './identity-permission-catalog'

type Props = { data: Overview; open: (value: Editing) => void; submit: (c: RequestChange) => void }
const expiry = (g: Grant) => (g.expires ? stamp(g.expires, true) : '长期只读')
function scopeText(g: Grant, labels: Record<string, string>) {
  return g.all ? '全部项目' : g.projects.map((id) => labels[id] || id).join('、')
}
export function candidates(users: User[]) {
  return users.filter((u) => u.role !== 'admin' && u.enabled)
}
export function MemberList({ data, open, submit }: Props) {
  const { s, workspace } = useSite()
  const [q, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const users = candidates(s.users)
  const names = options(s.projects)
  const roleNames = options(data.roles)
  const grants = new Map(data.grants.map((g) => [g.user, g]))
  const visible = users
    .filter((u) => {
      const g = grants.get(u.id)
      if (filter === 'free' && g) return false
      if (filter === 'assigned' && !g) return false
      if (filter === 'expired' && (!g?.expires || g.expires > data.time)) return false
      return [u.name, names[u.project || ''], g && roleNames[g.role]]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase())
    })
    .sort((a, b) => Number(grants.has(b.id)) - Number(grants.has(a.id)))
  const [n, show] = useState(40)
  const active = data.grants.filter((g) => !g.expires || g.expires > data.time).length
  function revoke(user: User, grant: Grant) {
    submit({
      path: 'revoke',
      title: '撤销成员授权',
      submit: '确认撤销',
      payload: { user: user.id, previous: grant.id },
      explain:
        '将撤销「' +
        user.name +
        '」的「' +
        roleNames[grant.role] +
        '」职责并退出其所有会话。原项目身份和访问密钥保持不变。',
    })
  }
  if (!users.length)
    return (
      <Box>
        <Empty
          icon={UserPlus}
          title="还没有可授权的成员"
          detail="请先创建成员或只读成员。平台管理员无需分配角色。"
          action={<B onClick={() => workspace('accounts')}>前往用户管理</B>}
        />
      </Box>
    )
  return (
    <Box
      title="成员授权"
      sub={active + ' 份生效中的授权。每个账号同时只能使用一个后台角色。'}
      extra="perm-members"
    >
      <div className="perm-filter">
        <SearchBox placeholder="搜索成员、项目或角色" value={q} onChange={setQuery} />
        <Select
          label="授权状态"
          options={{ all: '全部状态', assigned: '已分配', free: '未分配', expired: '已过期' }}
          value={filter}
          onChange={setFilter}
        />
      </div>
      {visible.length ? (
        <div className="perm-table-wrap">
          <table className="perm-table">
            <thead>
              <tr>
                <th>成员与项目</th>
                <th>后台角色</th>
                <th>有效期</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, n).map((u) => {
                const g = grants.get(u.id)
                const role = data.roles.find((r) => r.id === g?.role)
                const expired = g?.expires && g.expires <= data.time
                const scope = g && role && scoped(role.permissions) ? scopeText(g, names) : ''
                return (
                  <tr key={u.id}>
                    <td>
                      <div className="perm-who">
                        <Avatar name={u.name} size={31} />
                        <span>
                          <b>{u.name}</b>
                          <small>
                            {roles[u.role]} · {names[u.project || ''] || '—'}
                          </small>
                        </span>
                      </div>
                    </td>
                    <td>
                      {g ? (
                        <>
                          <Label tone={expired ? 'orange' : 'blue'}>{role?.name || '角色失效'}</Label>
                          {scope && (
                            <small title={scope} className="perm-elide">
                              {scope}
                            </small>
                          )}
                        </>
                      ) : (
                        <small>未分配</small>
                      )}
                    </td>
                    <td>
                      {g ? (
                        <>
                          <b>{expired ? '已过期' : expiry(g)}</b>
                          <small>{expired ? expiry(g) : g.issuer + ' 授权'}</small>
                        </>
                      ) : (
                        <small>—</small>
                      )}
                    </td>
                    <td>
                      <div className="perm-buttons">
                        <B
                          size="sm"
                          variant="border"
                          disabled={!data.roles.length}
                          onClick={() => open({ user: u, grant: g })}
                        >
                          {g ? '调整授权' : '分配角色'}
                        </B>
                        {g && (
                          <B size="sm" variant="dangerSoft" onClick={() => revoke(u, g)}>
                            撤销
                          </B>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="未找到匹配成员" detail="试试其他用户名、项目或授权状态。" />
      )}
      {visible.length > n && (
        <div className="perm-more">
          <B size="sm" variant="border" onClick={() => show(n + 40)}>
            显示更多成员
          </B>
        </div>
      )}
    </Box>
  )
}

export function Assign({
  data,
  editing,
  close,
  refresh,
}: {
  data: Overview
  editing: Editing
  close: () => void
  refresh: () => void
}) {
  const { s } = useSite()
  const { run, busy, error } = useAction()
  const [userId, setUser] = useState(editing.user.id)
  const [roleId, setRole] = useState(editing.role || editing.grant?.role || data.roles[0].id)
  const [period, duration] = useState('7')
  const users = candidates(s.users)
  const user = users.find((u) => u.id === userId)
  const current = data.grants.find((g) => g.user === userId)
  const role = data.roles.find((r) => r.id === roleId)
  const [all, every] = useState(editing.grant?.all ?? false)
  const [picked, pick] = useState<string[]>(editing.grant?.projects || [])
  const [q, query] = useState('')
  const eligible = s.projects.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()))
  if (!user || !role)
    return (
      <Overlay close={close} title="需要刷新">
        <Hint tone="orange">账号或角色已变更，请关闭窗口后重新选择。</Hint>
      </Overlay>
    )
  const useProjects = scoped(role.permissions)
  const periods: Record<string, string> = {
    hour: '1 小时',
    '1': '1 天',
    '7': '7 天',
    '30': '30 天',
    '90': '90 天',
    '180': '180 天',
  }
  if (!writes(role.permissions)) periods.forever = '长期只读'
  const permissions = allowed(role.permissions)
  const select = (id: string) => {
    setUser(id)
    every(false)
    pick([])
  }
  const switchRole = (id: string) => {
    setRole(id)
    every(false)
    pick([])
    if (period === 'forever') duration('7')
  }
  const submit = (form: FormData) =>
    run(async () => {
      const expires =
        period === 'forever' ? null : Date.now() + (period === 'hour' ? 3600000 : Number(period) * 86400000)
      try {
        await api(endpoint + 'assign', {
          ...Object.fromEntries(form),
          version: data.version,
          role: role.id,
          user: user.id,
          accountRole: user.role,
          accountProject: user.project,
          accountName: user.name,
          previous: current?.id || null,
          expires,
          all: useProjects && all,
          projects: useProjects && !all ? picked : [],
        })
        close()
        refresh()
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          close()
          refresh()
        }
        throw e
      }
    }, '已分配角色。成员重新登录后可以使用授权工作台。')
  return (
    <Overlay title={current ? '调整成员授权' : '分配角色'} width={580} close={close}>
      <Form
        busy={busy}
        submit={current ? '确认调整' : '确认分配'}
        onSubmit={submit}
        disabled={useProjects && !all && !picked.length}
      >
        <Field label="成员">
          <Select
            label="成员"
            value={userId}
            onChange={select}
            options={options(users)}
            disabled={!!editing.grant}
            details={Object.fromEntries(
              users.map((u) => [
                u.id,
                roles[u.role] + ' · ' + (s.projects.find((p) => p.id === u.project)?.name || '—'),
              ]),
            )}
          />
        </Field>
        <div className="perm-two">
          <Field label="后台角色">
            <Select label="后台角色" value={role.id} onChange={switchRole} options={options(data.roles)} />
          </Field>
          <Field label="授权时长">
            <Select label="授权时长" value={period} onChange={duration} options={periods} />
          </Field>
        </div>
        <div className="perm-capabilities">
          {permissions.map((a) => (
            <Label key={a.id} tone={role.permissions.includes(a.write) ? 'blue' : 'muted'}>
              {a.label} · {role.permissions.includes(a.write) ? a.action : '查看'}
            </Label>
          ))}
        </div>
        {useProjects && (
          <Field label="项目数据范围" hint="仅限制项目概况与充值复核。渠道、审批、告警等其他职责为全站范围。">
            <Seg
              name="可查看的项目"
              value={all ? 'all' : 'selected'}
              options={{ selected: '指定项目', all: '全部项目' }}
              onChange={(v) => every(v === 'all')}
            />
            {all ? (
              <Hint tone="orange">将包括未来新增的项目。</Hint>
            ) : (
              <div className="perm-project-list">
                {s.projects.length > 5 && (
                  <SearchBox simple placeholder="筛选项目" value={q} onChange={query} />
                )}
                {eligible.map((p) => (
                  <label key={p.id}>
                    <input
                      type="checkbox"
                      checked={picked.includes(p.id)}
                      disabled={picked.length >= data.projectLimit && !picked.includes(p.id)}
                      onChange={(e) =>
                        pick(e.currentTarget.checked ? [...picked, p.id] : picked.filter((v) => v !== p.id))
                      }
                    />
                    {p.name}
                    {p.id === user.project && <small>本人项目</small>}
                  </label>
                ))}
                {!eligible.length && <small>没有匹配的项目</small>}
              </div>
            )}
          </Field>
        )}
        {role.cap && <Hint>单笔人工充值复核上限为 {role.cap} USD。本人和本人项目的订单不可复核。</Hint>}
        <div className="perm-note">
          <Clock3 size={15} />
          <span>
            {current ? '将替换该成员原有授权，' : '本次授权生效后，'}成员需重新登录。项目身份保持不变。
          </span>
        </div>
        <Input
          label="授权原因"
          name="reason"
          required
          maxLength={160}
          placeholder="如，财务轮值至本周五"
          autoComplete="off"
        />
        <Factor check={data.twoFactor} />
        {error && <Hint tone="red">{error}</Hint>}
      </Form>
    </Overlay>
  )
}
