import { lazy, Suspense, useState } from 'react'
import { Check, Plus, ShieldCheck, UserPlus } from 'lucide-react'
import { api, ApiError, useAction, useLoad, useSite } from './brain'
import { stamp } from './data'
import { Form, Input, LoadState } from './common'
import { B, Box, Empty, Hint, Label, Overlay, PageTitle, Seg } from './ui'
import { Factor } from './identity-github'
import {
  allowed,
  endpoint,
  labels,
  verbs,
  type Editing,
  type Overview,
  type RequestChange,
} from './identity-permission-catalog'
import Roles from './identity-roles'
import { Assign, MemberList, candidates } from './identity-assignment'
const Duties = lazy(() => import('./identity-duties'))

function Confirm({
  data,
  request,
  close,
  done,
}: {
  data: Overview
  request: RequestChange
  close: () => void
  done: (focus?: string) => void
}) {
  const { run, busy, error } = useAction()
  function submit(form: FormData) {
    return run(
      async () => {
        try {
          await api(endpoint + request.path, {
            ...Object.fromEntries(form),
            ...request.payload,
            version: data.version,
          })
          done(request.focus)
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) done()
          throw e
        }
      },
      request.path === 'revoke' ? '已撤销成员授权' : '角色设置已更新',
    )
  }
  const keys = request.keys
  return (
    <Overlay title={request.title} width={484} close={close}>
      <Form onSubmit={submit} submit={request.submit} busy={busy}>
        <Hint tone={request.path === 'roles/save' && !request.payload.affected ? 'blue' : 'orange'}>
          {request.explain}
        </Hint>
        {keys && (
          <div className="perm-capabilities">
            {allowed(keys).map((a) => (
              <Label key={a.id} tone={keys.includes(a.write) ? 'blue' : 'muted'}>
                {a.label} · {keys.includes(a.write) ? a.action : '查看'}
              </Label>
            ))}
          </div>
        )}
        <Input
          label="变更原因"
          name="reason"
          placeholder="说明本次调整，便于审计追溯"
          autoComplete="off"
          maxLength={160}
          required
          autoFocus
        />
        <Factor check={data.twoFactor} />
        {error && <Hint tone="red">{error}</Hint>}
      </Form>
    </Overlay>
  )
}
function History({ data }: { data: Overview }) {
  const { s, workspace } = useSite()
  const reasons: Record<string, string> = {
    password: '账号密码变更',
    recovery: '账号找回',
    mfa: '两步验证变更',
    account: '项目、角色或账号状态变更',
  }
  return (
    <Box
      title="近期变更"
      sub="最近 24 条角色变更与受托操作。解锁记录可在审计日志查看。"
      action={
        <B size="sm" variant="border" onClick={() => workspace('audit')}>
          查看审计日志
        </B>
      }
    >
      {!data.events.length ? (
        <Empty title="还没有变更记录" detail="创建角色、分配授权或处理工作台任务后会记录在这里。" />
      ) : (
        <div className="perm-table-wrap">
          <table className="perm-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>操作者</th>
                <th>操作与对象</th>
                <th>原因</th>
              </tr>
            </thead>
            <tbody>
              {data.events.map((e, i) => {
                const user = s.users.find((u) => u.id === e.subject)
                const action = e.detail.action
                const why = e.detail.reason || ''
                return (
                  <tr key={i}>
                    <td>
                      <small>{stamp(e.at, true)}</small>
                    </td>
                    <td>{e.actor === 'system' ? '安全策略' : e.actor}</td>
                    <td>
                      <b>
                        {labels[e.action] || e.action}
                        {action && ' · ' + (verbs[action] || action)}
                      </b>
                      <small>{user?.name || e.detail.name || e.subject}</small>
                    </td>
                    <td>{e.action === 'permissions.invalidate' ? reasons[why] || why : why || '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Box>
  )
}
function Admin() {
  const { s, epoch, workspace } = useSite()
  const { data, error, reload } = useLoad<Overview>(endpoint + 'overview', epoch)
  const [page, show] = useState<'matrix' | 'members' | 'events'>('matrix')
  const [selected, focus] = useState('')
  const [edit, open] = useState<Editing>()
  const [request, review] = useState<RequestChange>()
  if (!data) return <LoadState error={error} retry={reload} />
  const active = data.grants.filter((g) => !g.expires || g.expires > data.time)
  const users = candidates(s.users)
  const assign = (role?: string) => {
    const user = users.find((u) => !active.some((g) => g.user === u.id)) || users[0]
    if (user) open({ user, role })
    else show('members')
  }
  const create = () => {
    show('matrix')
    focus('preset:empty')
  }
  const done = (value?: string) => {
    review(undefined)
    if (value) focus(value)
    else if (page === 'matrix') focus('')
    reload()
  }
  return (
    <div className="stack perm-console">
      <PageTitle
        title="角色与权限"
        sub="按职责授权后台操作。项目身份保持独立，管理员始终保留完整控制权。"
        action={
          <>
            <B
              icon={Plus}
              variant={data.roles.length ? 'border' : 'primary'}
              disabled={data.roles.length >= data.roleLimit}
              onClick={create}
            >
              新建角色
            </B>
            {data.roles.length > 0 && (
              <B icon={UserPlus} onClick={() => assign()}>
                分配角色
              </B>
            )}
          </>
        }
      />
      <div className="perm-tabs">
        <Seg
          name="授权管理"
          style="line"
          options={{ matrix: '权限矩阵', members: '成员授权', events: '变更记录' }}
          value={page}
          onChange={show}
        />
        <span>
          <ShieldCheck size={15} />
          {active.length} 人已获授权 · {s.users.filter((u) => u.role === 'admin' && u.enabled).length}{' '}
          位平台管理员
        </span>
      </div>
      {s.demo && <Hint>演示模式可预览权限规则，不能创建授权。</Hint>}
      {page === 'matrix' ? (
        <Roles data={data} focus={selected} select={focus} submit={review} assign={assign} />
      ) : page === 'events' ? (
        <History data={data} />
      ) : !data.roles.length ? (
        <Box>
          <Empty
            icon={ShieldCheck}
            title="先创建一个后台角色"
            detail="可以从示例开始，确认可查看的资料和可执行的操作后分配给成员。"
            action={<B onClick={() => show('matrix')}>设置权限矩阵</B>}
          />
        </Box>
      ) : (
        <MemberList data={data} open={open} submit={review} />
      )}
      {page === 'members' && !!data.roles.length && !!users.length && (
        <div className="perm-note">
          <Check size={16} />
          仅显示已启用的成员和只读成员。
          <button className="text-action" onClick={() => workspace('accounts')}>
            管理账号
          </button>
        </div>
      )}
      {request && <Confirm data={data} request={request} close={() => review(undefined)} done={done} />}
      {edit && (
        <Assign
          data={data}
          editing={edit}
          close={() => open(undefined)}
          refresh={() => {
            show('members')
            reload()
          }}
        />
      )}
    </div>
  )
}
export default function Authorization() {
  const { inAdmin } = useSite()
  return inAdmin ? (
    <Admin />
  ) : (
    <Suspense fallback={<LoadState />}>
      <Duties />
    </Suspense>
  )
}
