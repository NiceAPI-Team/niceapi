import { useState } from 'react'
import {
  Terminal,
  ArrowLeft,
  ArrowUpRight,
  Copy,
  Eye,
  EyeOff,
  Check,
  ShieldCheck,
  Activity,
  Wallet,
  KeyRound,
  Radio,
  ScrollText,
  RefreshCw,
  Plus,
  RotateCcw,
  Ban,
} from 'lucide-react'
import { api, useLoad, useSite, useAction } from './brain'
import { Form, Input, LoadState } from './common'
import { B, Box, Hint, Field, Select, Pair, IconBtn, Overlay, Label, Empty } from './ui'
import { stamp } from './data'

const catalog = {
  usage: ['项目用量', '请求与 Token 数、费用合计', Activity],
  ledger: ['项目收支', '余额与钱包流水，不含备注', Wallet],
  keys: ['密钥清单', '限额及状态，不含密钥原文', KeyRound],
  health: ['渠道健康', '全站渠道状态、负载与失败次数', Radio],
  audit: ['审计统计', '全站事件分类与次数，不含详情', ScrollText],
} as const
type Scope = keyof typeof catalog
type Entry = {
  id: string
  name: string
  project: string
  scopes: Scope[]
  expires: number
  created: number
  version: number
  revoked?: number
  reason?: string
  lastUsed?: number
  rotated?: number
  calls: number
  events: { at: number; action: string; status: number }[]
}
type Response = { token: string | null; item: Entry }
type Overview = {
  tokens: Entry[]
  scopes: Scope[]
  limit: number
  rpm: number
  clock: number
  demo: boolean
  twoFactor: boolean
}
type Action = { mode: 'issue'; item?: undefined } | { mode: 'rotate' | 'revoke' | 'detail'; item: Entry }
const reasons: Record<string, string> = {
  password: '密码变更',
  owner: '手动吊销',
  account: '权限变更',
  recovery: '密码找回',
  mfa: '两步验证变更',
}
const lifetimes = { '1': '1 小时', '24': '24 小时', '168': '7 天', '720': '30 天', '2160': '90 天' }
const retired = (e: Entry, t: number) => !!e.revoked || e.expires <= t
const short = (id: string) => id.slice(0, 4) + '…' + id.slice(-6)
const shells: Record<string, string> = { sh: 'cURL', ps: 'PowerShell' }
const base = location.origin + '/api/management/v1/'
function Usage({ item }: { item: Entry }) {
  const { copy } = useSite()
  const [endpoint, choose] = useState<string>(item.scopes[0] || 'whoami')
  const options = Object.fromEntries([['whoami', '检查凭证'], ...item.scopes.map((k) => [k, catalog[k][0]])])
  const [shell, pickShell] = useState('sh')
  const url = base + endpoint
  const command =
    shell === 'ps'
      ? `Invoke-RestMethod -Uri '${url.replaceAll("'", "''")}' -MaximumRedirection 0 -Headers @{
  Authorization = "Bearer $env:NICEAPI_MANAGEMENT_TOKEN"
}`
      : `printf 'Authorization: Bearer %s\\n' "$NICEAPI_MANAGEMENT_TOKEN" |
  curl -q -fsS -H @- '${url.replaceAll("'", "'\\''")}'`
  return (
    <div className="id-at-example">
      <div>
        <Select label="调用示例" value={endpoint} options={options} onChange={choose} />
        <Select label="示例命令语言" value={shell} options={shells} onChange={pickShell} />
        <B icon={Copy} size="sm" variant="ghost" onClick={() => void copy(url, '已复制管理 API 地址')}>
          复制地址
        </B>
      </div>
      <code>{command}</code>
      <div>
        <small>先在脚本环境设置 NICEAPI_MANAGEMENT_TOKEN。</small>
        <B
          variant="border"
          size="sm"
          icon={Terminal}
          onClick={() => void copy(command, '已复制命令，未包含凭证原文')}
        >
          复制 {shells[shell]}
        </B>
      </div>
    </div>
  )
}
function Once({ result, close }: { result: Response; close: () => void }) {
  const { copy } = useSite()
  const [open, reveal] = useState(false)
  if (!result.token) return null
  return (
    <Overlay title="妥善保存管理凭证" width={610} close={close}>
      <div className="stack">
        <Hint tone="orange">凭证原文仅在这里显示一次。请放入密钥管理工具，避免写进源代码或分享截图。</Hint>
        <div className="id-at-secret">
          <code>{open ? result.token : result.item.id + '.••••••••••••••••'}</code>
          <IconBtn
            label={open ? '隐藏凭证' : '显示凭证'}
            icon={open ? EyeOff : Eye}
            onClick={() => reveal((v) => !v)}
          />
          <B icon={Copy} size="sm" onClick={() => void copy(result.token || '', '管理凭证已复制')}>
            复制凭证
          </B>
        </div>
        <Usage item={result.item} />
        <B wide variant="border" onClick={close}>
          我已保存
        </B>
      </div>
    </Overlay>
  )
}
function Change({
  action,
  info,
  done,
  close,
}: {
  action: Action
  info: Overview
  done: (r: Response) => void
  close: () => void
}) {
  const { s } = useSite()
  const { busy, run, error } = useAction()
  const projects = s.projects.filter((p) => p.enabled && (!p.rules.expires || p.rules.expires > info.clock))
  const [project, pick] = useState(projects.find((p) => p.id === s.project)?.id || projects[0]?.id || '')
  const [duration, choose] = useState('168')
  const [scopes, allow] = useState<Scope[]>(['usage'])
  const edit = action.mode === 'issue'
  const rotate = action.mode === 'rotate'
  const title = edit ? '创建管理凭证' : rotate ? '轮换管理凭证' : '吊销管理凭证'
  const endpoint = 'identity/automation/' + action.mode
  const full = scopes.some((k) => k === 'audit' || k === 'health')
  const submit = (f: FormData) =>
    run(
      async () => {
        const subject = edit
          ? { project, scopes, hours: +duration }
          : { id: action.item?.id, version: action.item?.version }
        done(await api<Response>(endpoint, { ...Object.fromEntries(f), ...subject }))
      },
      '',
      false,
    )
  return (
    <Overlay
      title={title}
      subtitle={action.item?.name || '用于脚本和报表，只读访问'}
      close={close}
      width={edit ? 610 : 490}
    >
      <Form
        submit={edit ? '创建并显示一次' : rotate ? '立即轮换' : '确认吊销'}
        busy={busy}
        disabled={edit && (!project || !scopes.length)}
        onSubmit={submit}
      >
        {edit ? (
          <>
            <Input
              label="凭证名称"
              required
              maxLength={48}
              placeholder="例如 · 每日用量报表"
              name="name"
              autoComplete="off"
            />
            <div className="live-fields">
              <Field label="绑定项目">
                {projects.length > 1 ? (
                  <Select
                    value={project}
                    label="绑定项目"
                    options={Object.fromEntries(projects.map((p) => [p.id, p.name]))}
                    onChange={pick}
                  />
                ) : (
                  <div className="id-at-bound">{projects[0]?.name || '暂无可用项目'}</div>
                )}
              </Field>
              <Field label="有效期">
                <Select value={duration} label="有效期" options={lifetimes} onChange={choose} />
              </Field>
            </div>
            <Field label="可查询的数据" hint="无法调用模型、修改配置、操作账户或转移余额。">
              <div className="id-at-scopes" role="group" aria-label="只读权限">
                {info.scopes.map((k) => {
                  const [name, help, Icon] = catalog[k]
                  const enabled = scopes.includes(k)
                  return (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={enabled}
                      onClick={() => allow(enabled ? scopes.filter((v) => v !== k) : [...scopes, k])}
                    >
                      <Icon size={17} />
                      <span>
                        <b>{name}</b>
                        <small>{help}</small>
                      </span>
                      <i>{enabled && <Check size={13} />}</i>
                    </button>
                  )
                })}
              </div>
            </Field>
            {full && (
              <Hint tone="orange">渠道健康和审计统计覆盖全站。只把这些权限授予受信任的运维脚本。</Hint>
            )}
          </>
        ) : (
          <Hint tone="orange">
            {rotate
              ? '旧凭证会立即失效。新凭证保留原权限及有效期，请同步更新使用它的脚本。'
              : '所有使用此凭证的脚本会立即失去访问权限。此操作无法撤回。'}
          </Hint>
        )}
        <Input label="当前登录密码" required type="password" name="current" autoComplete="current-password" />
        {info.twoFactor && <Input label="动态码或恢复码" name="code" autoComplete="one-time-code" required />}
        {error && <Hint tone="red">{error}</Hint>}
      </Form>
    </Overlay>
  )
}
function Details({
  item,
  info,
  change,
  close,
}: {
  item: Entry
  info: Overview
  change: (a: Action) => void
  close: () => void
}) {
  const { s } = useSite()
  const active = !retired(item, info.clock)
  return (
    <Overlay
      title={item.name}
      subtitle={short(item.id) + ' · 只读'}
      width={630}
      close={close}
      foot={
        active ? (
          <>
            <B variant="dangerSoft" icon={Ban} onClick={() => change({ mode: 'revoke', item })}>
              吊销
            </B>
            <B variant="border" icon={RotateCcw} onClick={() => change({ mode: 'rotate', item })}>
              轮换凭证
            </B>
          </>
        ) : undefined
      }
    >
      <div className="stack">
        <div>
          <Pair k="绑定项目" v={s.projects.find((p) => p.id === item.project)?.name || '原项目不可见'} />
          <Pair k="创建时间" v={stamp(item.created, true)} />
          <Pair k={item.revoked ? '吊销时间' : '到期时间'} v={stamp(item.revoked || item.expires, true)} />
          {item.rotated && <Pair k="上次轮换" v={stamp(item.rotated, true)} />}
        </div>
        <div className="id-chips">
          {item.scopes.map((k) => (
            <span key={k}>{catalog[k][0]}</span>
          ))}
        </div>
        {active && <Usage item={item} />}
        <div className="id-at-history">
          <h3>
            最近访问 <small>最多 12 条</small>
          </h3>
          {item.events.map((e, i) => (
            <div key={i}>
              <code>GET /{e.action}</code>
              <Label tone={e.status === 200 ? 'green' : 'orange'}>{e.status}</Label>
              <small>{stamp(e.at, true)}</small>
            </div>
          ))}
          {!item.events.length && <p>尚无访问记录。</p>}
        </div>
      </div>
    </Overlay>
  )
}
export default function Automation() {
  const { workspace, epoch, note, s } = useSite()
  const { data, error, reload } = useLoad<Overview>('identity/automation/list', epoch)
  const [action, change] = useState<Action>()
  const [result, save] = useState<Response>()
  const [history, expand] = useState(false)
  if (!data) return <LoadState retry={reload} error={error} />
  const active = data.tokens.filter((x) => !retired(x, data.clock))
  const retiredCount = data.tokens.length - active.length
  const rows = history ? data.tokens : active
  const close = () => {
    change(undefined)
    save(undefined)
  }
  const done = (v: Response) => {
    change(undefined)
    if (v.token) save(v)
    else note('已吊销管理凭证')
    reload()
  }
  return (
    <div className="stack">
      <button className="identity-back id-at-back" onClick={() => workspace('profile/security')}>
        <ArrowLeft size={15} />
        安全与设备
      </button>
      <Box
        title="脚本访问"
        sub={'只读管理 API · 每份凭证每分钟 ' + data.rpm + ' 次'}
        action={<IconBtn icon={RefreshCw} label="刷新凭证" onClick={reload} />}
      >
        <div className="stack live-pad pt-0">
          <div className="id-at-summary">
            <span className="id-badge">
              <Terminal size={21} />
            </span>
            <div>
              <b>
                已启用 {active.length} / {data.limit}
              </b>
              <p>绑定项目和账号，用于自动生成报表或监控服务状态。</p>
            </div>
            {!data.demo && (
              <B icon={Plus} disabled={active.length >= data.limit} onClick={() => change({ mode: 'issue' })}>
                创建凭证
              </B>
            )}
          </div>
          {data.demo ? (
            <Hint>演示环境不签发管理凭证。</Hint>
          ) : (
            <>
              {rows.length ? (
                <div className="id-at-rows">
                  {rows.map((x) => {
                    const muted = retired(x, data.clock)
                    const project = s.projects.find((p) => p.id === x.project)
                    return (
                      <button key={x.id} onClick={() => change({ mode: 'detail', item: x })}>
                        <div>
                          <b>{x.name}</b>
                          <small>
                            {short(x.id)} · {project?.name || '原项目不可见'}
                          </small>
                        </div>
                        <div>
                          <span>{x.scopes.map((k) => catalog[k][0]).join('、')}</span>
                          <small>
                            {x.lastUsed ? '上次使用 ' + stamp(x.lastUsed, true) : '尚未使用'} · {x.calls} 次
                          </small>
                        </div>
                        <div>
                          <Label tone={muted ? 'muted' : 'green'}>
                            {x.revoked ? '已吊销' : muted ? '已过期' : '有效'}
                          </Label>
                          <small>
                            {x.revoked
                              ? reasons[x.reason || ''] || '已吊销'
                              : stamp(x.expires, true).slice(0, 10) + ' 到期'}
                          </small>
                        </div>
                        <ArrowUpRight size={16} />
                      </button>
                    )
                  })}
                </div>
              ) : (
                <Empty
                  title="尚无有效凭证"
                  icon={ShieldCheck}
                  detail="脚本只能查询明确授权的数据。调用模型请使用访问密钥。"
                />
              )}
              {!!retiredCount && (
                <button type="button" className="text-action" onClick={() => expand((v) => !v)}>
                  {history ? '收起失效凭证' : '查看失效凭证 · ' + retiredCount}
                </button>
              )}
              <Hint>修改密码、找回账号、切换项目归属、变更角色或开关两步验证会使已有管理凭证失效。</Hint>
            </>
          )}
        </div>
      </Box>
      {action &&
        (action.mode === 'detail' ? (
          <Details item={action.item} info={data} change={change} close={close} />
        ) : (
          <Change action={action} info={data} done={done} close={close} />
        ))}
      {result && <Once result={result} close={close} />}
    </div>
  )
}
