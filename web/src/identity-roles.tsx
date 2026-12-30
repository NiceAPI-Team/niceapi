import { useState } from 'react'
import { Check, ChevronRight, Copy, Plus, ShieldCheck, Trash2, UsersRound, Undo2 } from 'lucide-react'
import { B, Box, Hint, Label, cx } from './ui'
import { Form, Input } from './common'
import {
  allowed,
  areas,
  scoped,
  type Overview,
  type RequestChange,
  type StaffRole,
} from './identity-permission-catalog'

const examples: StaffRole[] = [
  {
    id: 'support',
    name: '服务值班',
    permissions: ['alerts.read', 'alerts.claim', 'channels.read', 'models.read'],
    cap: null,
  },
  {
    id: 'billing',
    name: '充值复核员',
    permissions: ['finance.read', 'finance.review', 'projects.read'],
    cap: '100',
  },
  {
    id: 'registration',
    name: '注册审核员',
    permissions: ['applications.read', 'applications.review'],
    cap: null,
  },
  {
    id: 'review',
    name: '运营观察员',
    permissions: ['projects.read', 'audit.read', 'pricing.read'],
    cap: null,
  },
  { id: 'empty', name: '', permissions: [], cap: null },
]
type RoleProps = {
  data: Overview
  focus: string
  select: (v: string) => void
  assign: (role: string) => void
  submit: (c: RequestChange) => void
}
export default function Roles({ data, focus, select, assign, submit }: RoleProps) {
  const role = data.roles.find((r) => r.id === focus || 'name:' + r.name === focus)
  const sample = examples.find((r) => 'preset:' + r.id === focus)
  const copy = data.roles.find((r) => 'copy:' + r.id === focus)
  const selection = role || copy || sample || data.roles[0] || examples[0]
  const editing = data.roles.includes(selection) && !copy
  const initial = copy ? { ...copy, name: copy.name.slice(0, 28) + ' 副本' } : selection
  const { previous } = data
  function undo() {
    if (!previous) return
    const affected = data.grants.filter((v) => v.role === previous.role).length
    const restore = previous.before
    const title = restore ? '恢复上一版角色' : '撤销创建角色'
    submit({
      title,
      submit: restore ? '确认恢复' : '确认撤销',
      path: 'roles/undo',
      payload: { affected },
      focus: restore?.id,
      explain:
        (restore ? '恢复「' + restore.name + '」此前的权限。' : '移除刚创建的「' + previous.name + '」。') +
        (affected ? ' 将退出 ' + affected + ' 个已授权账号的会话。' : ' 不会恢复已撤销的成员授权。'),
      keys: restore?.permissions,
    })
  }
  return (
    <div className="perm-layout">
      <div className="perm-side">
        {data.roles.length > 0 && (
          <Box
            title="自定义角色"
            action={
              <Label>
                {data.roles.length} / {data.roleLimit}
              </Label>
            }
          >
            <div className="perm-links">
              {data.roles.map((r) => {
                const n = data.grants.filter(
                  (g) => g.role === r.id && (!g.expires || g.expires > data.time),
                ).length
                return (
                  <button
                    key={r.id}
                    type="button"
                    aria-pressed={editing && r.id === selection.id}
                    onClick={() => select(r.id)}
                  >
                    <ShieldCheck size={17} />
                    <span>
                      <b>{r.name}</b>
                      <small>
                        {allowed(r.permissions).length} 项职责 · {n} 人使用
                      </small>
                    </span>
                    <ChevronRight size={15} />
                  </button>
                )
              })}
            </div>
          </Box>
        )}
        <Box title="从示例开始" sub="选中后可编辑，不会直接授予权限。">
          <div className="perm-links">
            {examples.map((r) => (
              <button
                type="button"
                key={r.id}
                aria-pressed={!editing && !copy && r.id === selection.id}
                onClick={() => select('preset:' + r.id)}
              >
                <Plus size={16} />
                <span>{r.name || '空白角色'}</span>
              </button>
            ))}
          </div>
        </Box>
        {previous && (
          <B icon={Undo2} variant="border" wide onClick={undo}>
            {previous.before ? '恢复上一版角色' : '撤销上次创建'}
          </B>
        )}
      </div>
      <RoleEditor
        key={focus + ':' + data.version}
        data={data}
        initial={initial}
        editing={editing}
        select={select}
        assign={assign}
        submit={submit}
      />
    </div>
  )
}

function RoleEditor({
  data,
  initial,
  editing,
  select,
  assign,
  submit,
}: Omit<RoleProps, 'focus'> & { initial: StaffRole; editing: boolean }) {
  const { id } = initial
  const [name, setName] = useState(initial.name)
  const [permissions, setKeys] = useState(initial.permissions)
  const [cap, setCap] = useState(initial.cap || '100')
  const review = permissions.includes('finance.review')
  const count = allowed(permissions).length
  const holders = editing ? data.grants.filter((v) => v.role === id) : []
  const affected = holders.length
  const changed =
    !editing ||
    name.trim() !== initial.name ||
    permissions.slice().sort().join() !== initial.permissions.slice().sort().join() ||
    (review && cap !== initial.cap)
  function toggle(key: string, read: string, write: string) {
    setKeys((current) => {
      const next = new Set(current)
      if (next.has(key)) {
        next.delete(key)
        if (key === read) next.delete(write)
      } else {
        next.add(key)
        if (key === write) next.add(read)
      }
      return Array.from(next)
    })
  }
  function save() {
    submit({
      path: 'roles/save',
      title: editing ? '确认角色变更' : '确认新建角色',
      submit: editing ? '确认更新' : '确认创建',
      focus: 'name:' + name.trim(),
      payload: {
        name: name.trim(),
        permissions,
        cap: review ? cap : null,
        id: editing ? id : null,
        affected,
      },
      keys: permissions,
      explain:
        '「' +
        name.trim() +
        '」包含 ' +
        count +
        ' 项职责。' +
        (affected
          ? '将同步更新 ' + affected + ' 个账号的职责并退出其登录会话。'
          : '保存后须单独为成员分配角色。') +
        (review ? ' 单笔人工充值复核上限 $' + cap + '。' : ''),
    })
  }
  function remove() {
    submit({
      path: 'roles/remove',
      title: '删除角色',
      submit: '确认删除',
      payload: { id, affected },
      explain: '删除未分配的「' + initial.name + '」。原有项目成员身份不受影响。',
    })
  }
  return (
    <Box
      extra="perm-matrix"
      title={editing ? '角色权限' : '新建角色'}
      sub={editing ? affected + ' 份授权关联此角色。' : '设置可以查看的资料和可以执行的操作。'}
      action={
        editing ? (
          <div className="row gap-2 flex-wrap">
            <B icon={Copy} size="sm" variant="border" onClick={() => select('copy:' + id)}>
              复制
            </B>
            <B icon={UsersRound} size="sm" variant="border" disabled={changed} onClick={() => assign(id)}>
              分配角色
            </B>
          </div>
        ) : (
          <Label tone="blue">草稿</Label>
        )
      }
    >
      <Form
        submit={editing ? '保存变更' : '创建角色'}
        onSubmit={save}
        disabled={
          !permissions.length || !name.trim() || !changed || (!editing && data.roles.length >= data.roleLimit)
        }
        secondary={
          editing ? (
            <B
              variant="dangerSoft"
              icon={Trash2}
              disabled={!!affected}
              tip={affected ? '请先撤销或移交所有授权' : '删除角色'}
              onClick={remove}
            >
              删除角色
            </B>
          ) : undefined
        }
      >
        <div className="perm-fields">
          <Input
            label="角色名称"
            name="roleName"
            v={name}
            change={setName}
            placeholder="如，财务值班"
            required
            maxLength={32}
            autoComplete="off"
          />
          {review && (
            <Input
              label="单笔复核上限（USD）"
              name="cap"
              type="number"
              v={cap}
              change={setCap}
              step="0.01"
              min="1"
              max="10000"
              required
            />
          )}
        </div>
        <div className="perm-grid">
          <div className="perm-head">
            <b>职责与范围</b>
            <b>查看</b>
            <b>操作</b>
          </div>
          {areas.map(({ id, icon: Icon, action, detail, write, label }) => {
            const read = id + '.read'
            const on = permissions.includes(read)
            const act = permissions.includes(write)
            return (
              <div key={id} className={cx('perm-scope', on && 'is-on')}>
                <div>
                  <Icon size={17} />
                  <span>
                    <b>{label}</b>
                    <small>{detail}</small>
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={label + ' · 查看'}
                  role="checkbox"
                  aria-checked={on}
                  className="perm-check"
                  onClick={() => toggle(read, read, write)}
                >
                  <i>{on && <Check size={13} strokeWidth={3} />}</i>
                </button>
                {write ? (
                  <button
                    type="button"
                    aria-label={label + ' · ' + action}
                    role="checkbox"
                    aria-checked={act}
                    className="perm-check"
                    onClick={() => toggle(write, read, write)}
                  >
                    <i>{act && <Check size={13} strokeWidth={3} />}</i>
                    <span>{action}</span>
                  </button>
                ) : (
                  <small>仅查看</small>
                )}
              </div>
            )
          })}
        </div>
        <div className="perm-guide">
          <span>
            已选 <b>{count}</b> 项查看，<b>{permissions.length - count}</b> 项操作
          </span>
          <span>
            {scoped(permissions) ? '授权时需设置项目范围。' : '不授予账号管理、访问密钥或资金配置权限。'}
          </span>
        </div>
        {affected > 0 && changed && (
          <Hint tone="orange">变更会影响所有关联账号。若只需调整部分人员，建议复制此角色后再单独分配。</Hint>
        )}
      </Form>
    </Box>
  )
}
