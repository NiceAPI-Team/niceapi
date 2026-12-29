import { useState, lazy, Suspense } from 'react'
import {
  Monitor,
  Terminal,
  ShieldCheck,
  Fingerprint,
  KeyRound,
  LockKeyhole,
  LogOut,
  Sun,
  Moon,
  Check,
  Copy,
} from 'lucide-react'
import { api, useAction, useSite, useLoad } from './brain'
import { roles, stamp, options, type Profile, type Session } from './data'
import {
  Avatar,
  B,
  Box,
  Field,
  Hint,
  Label,
  Overlay,
  PageTitle,
  Row,
  Select,
  Toggle,
  CopyButton,
  IconBtn,
  Seg,
  art,
} from './ui'
import { Form, Input, LoadState } from './common'
import { GithubSettings } from './identity-github'
const Automation = lazy(() => import('./identity-automation'))
const OAuthSettings = lazy(() => import('./identity-oauth').then((m) => ({ default: m.OAuthSettings })))
const ReminderSettings = lazy(() => import('./site-reminders'))
const PasskeySettings = lazy(() => import('./identity-passkeys'))

type Device = { id: string; device: string; started: number; expires: number; current: boolean }
type Security = {
  devices: Device[]
  twoFactor: boolean
  remaining: number
  recent?: { at: number; action: string; device?: string }[]
}
const sessions: Record<string, string> = {
  'session.login': '登录',
  'session.revoke': '退出设备',
  'session.revokeOthers': '退出其他设备',
  'security.confirm': '启用两步验证',
  'security.disable': '关闭两步验证',
  'security.codes': '生成恢复码',
  'security.recovery': '使用恢复码',
  'user.password': '更改密码',
  'identity.reset.issue': '管理员签发找回码',
  'identity.recovered': '重置密码',
  'identity.sessions.revoke': '管理员已退出当前账号的设备',
  'identity.passkey.add': '添加通行密钥',
  'identity.passkey.rename': '重命名通行密钥',
  'identity.passkey.revoke': '撤销通行密钥',
  'identity.passkey.invalidated': '账号保护已撤销通行密钥',
  'identity.github.bind': '已绑定 GitHub',
  'identity.github.unbind': '已解除 GitHub 绑定',
  'identity.oauth.bind': '已绑定团队登录',
  'identity.oauth.unbind': '已解除团队登录绑定',
  'automation.issue': '创建管理凭证',
  'automation.rotate': '轮换管理凭证',
  'automation.revoke': '吊销管理凭证',
  'automation.invalidated': '账号保护已吊销管理凭证',
}
type Step = 'password' | 'enroll' | 'confirm' | 'codes' | 'disable'
const labels = {
  password: '更改密码',
  enroll: '开启两步验证',
  confirm: '绑定身份验证器',
  codes: '重新生成恢复码',
  disable: '关闭两步验证',
}
import { localQr } from './local-qr'
function Verify({
  step,
  enabled,
  done,
  close,
}: {
  step: Step
  enabled: boolean
  done: () => void
  close: () => void
}) {
  const { busy, run } = useAction(),
    { copy, load } = useSite(),
    [action, advance] = useState(step),
    [secret, show] = useState(''),
    [codes, save] = useState<string[]>([])
  const [qr, display] = useState('')
  const submit = (data: FormData) =>
    run(
      async () => {
        const input = Object.fromEntries(data)
        if (action === 'password') {
          if (input.repeat !== input.password) throw Error('两次新密码不匹配')
          const session = await api<Session>('password', {
            current: input.current,
            password: input.password,
            code: input.code,
          })
          await load(session)
          done()
          close()
          return
        }
        const result = await api<{ secret: string; uri: string; codes: string[] }>(
          'security/' + action,
          input,
        )
        if (action === 'enroll') {
          show(result.secret)
          advance('confirm')
          void localQr(result.uri)
            .then(display)
            .catch(() => display(''))
          return
        }
        show('')
        display('')
        done()
        if (result.codes?.length) save(result.codes)
        else close()
      },
      action === 'enroll' ? '' : '安全设置已更新',
      false,
    )
  return (
    <Overlay title={codes.length ? '请保存一次性恢复码' : labels[action]} close={close} width={494}>
      {codes.length ? (
        <div className="stack">
          <Hint tone="orange">仅显示一次。请离线保管，登录时可用一枚恢复码替代动态码。</Hint>
          <div className="code-wrap live-pad">
            <pre>{codes.join('\n')}</pre>
          </div>
          <div className="live-submit">
            <B icon={Copy} variant="border" onClick={() => copy(codes.join('\n'))}>
              复制全部
            </B>
            <B onClick={close}>我已保存</B>
          </div>
        </div>
      ) : (
        <Form
          key={action}
          busy={busy}
          submit={action === 'enroll' ? '下一步' : action === 'confirm' ? '完成绑定' : labels[action]}
          onSubmit={submit}
        >
          {action === 'confirm' ? (
            <>
              <Hint>
                {qr
                  ? '请用身份验证器扫码，或手动输入下方密钥。'
                  : '请在身份验证器中添加基于时间的一次性密码，输入下方密钥。'}
                请在 10 分钟内完成绑定。
              </Hint>
              {qr && <img className="auth-qr" alt="身份验证器绑定二维码" width={196} height={196} src={qr} />}
              <div className="row gap-2">
                <code className="code-wrap grow live-pad">{secret}</code>
                <CopyButton text={secret} />
              </div>
              <Input
                label="6 位动态码"
                name="code"
                inputMode="numeric"
                minLength={6}
                maxLength={6}
                required
                autoComplete="one-time-code"
              />
            </>
          ) : (
            <>
              <Hint tone={action === 'disable' ? 'orange' : 'blue'}>
                {action === 'codes'
                  ? '生成后，旧的恢复码将失效。'
                  : action === 'disable'
                    ? '关闭后，登录不再需要动态码。'
                    : '请先验证当前密码。'}
                {action === 'codes'
                  ? '其他设备将退出登录。'
                  : '完成后其他设备将退出登录，已有管理凭证将失效。请及时更新报表和监控脚本。'}
              </Hint>
              <Input
                label="当前密码"
                type="password"
                name="current"
                autoComplete="current-password"
                required
                maxLength={256}
              />
              {action === 'password' && (
                <>
                  <Input
                    label="新密码"
                    type="password"
                    name="password"
                    autoComplete="new-password"
                    required
                    minLength={12}
                    maxLength={256}
                    hint="至少使用 12 个字符。"
                  />
                  <Input
                    label="确认新密码"
                    type="password"
                    name="repeat"
                    autoComplete="new-password"
                    required
                    minLength={12}
                    maxLength={256}
                  />
                </>
              )}
              {enabled && (
                <Input
                  name="code"
                  label="动态码或一次性恢复码"
                  autoComplete="one-time-code"
                  required
                  maxLength={64}
                />
              )}
            </>
          )}
        </Form>
      )}
    </Overlay>
  )
}
function SecurityPanel() {
  const { s, epoch, workspace } = useSite(),
    { data, error, reload } = useLoad<Security>('security', epoch),
    { run, busy } = useAction(),
    [step, pick] = useState<Step | null>(null)
  if (!data) return <LoadState error={error} retry={reload} />
  return (
    <div className="stack">
      {s.demo && <Hint>本机演示使用预设身份，已关闭密码与身份验证器变更。</Hint>}
      <Box title="登录保护">
        <div className="settings-list">
          <Row
            name={
              <div className="row gap-2">
                <KeyRound size={16} />
                登录密码
              </div>
            }
            desc="修改密码后，其他设备会退出，已有通行密钥和管理凭证会失效。"
            side={
              <B size="sm" variant="border" disabled={s.demo} onClick={() => pick('password')}>
                更改密码
              </B>
            }
          />
          <Row
            name={
              <div className="row gap-2">
                <Fingerprint size={16} />
                两步验证
              </div>
            }
            desc={
              data.twoFactor
                ? '已开启，每次登录都需要动态码或恢复码。'
                : '在密码之外，使用身份验证器生成的动态码。'
            }
            side={
              <B
                size="sm"
                variant={data.twoFactor ? 'border' : 'primary'}
                disabled={s.demo}
                onClick={() => pick(data.twoFactor ? 'disable' : 'enroll')}
              >
                {data.twoFactor ? '关闭' : '开启'}
              </B>
            }
          />
          {!s.demo && (
            <Suspense fallback={null}>
              <PasskeySettings mfa={data.twoFactor} />
            </Suspense>
          )}
          {!s.demo && <GithubSettings mfa={data.twoFactor} />}
          {!s.demo && (
            <Suspense fallback={null}>
              <OAuthSettings mfa={data.twoFactor} />
            </Suspense>
          )}
          <Row
            icon={Terminal}
            name="脚本访问"
            desc="创建只读管理凭证，用于自动报表和监控。"
            side={
              <B variant="border" size="sm" onClick={() => workspace('profile/automation')}>
                管理凭证
              </B>
            }
          />
          {data.twoFactor && (
            <Row
              name="一次性恢复码"
              desc={'剩余 ' + data.remaining + ' 枚'}
              side={
                <B size="sm" variant="border" disabled={s.demo} onClick={() => pick('codes')}>
                  重新生成
                </B>
              }
            />
          )}
        </div>
      </Box>
      <Box
        title="已登录设备"
        sub="设备信息由浏览器提供。退出登录不影响访问密钥。"
        action={
          data.devices.length > 1 && (
            <B
              size="sm"
              icon={LogOut}
              variant="border"
              busy={busy}
              onClick={() =>
                run(
                  async () => {
                    await api('security/logout-others', {})
                    reload()
                  },
                  '已退出其他设备',
                  false,
                )
              }
            >
              退出其他设备
            </B>
          )
        }
      >
        <div className="live-list">
          {data.devices.map((d) => (
            <div key={d.id} className="live-row">
              <Monitor size={19} />
              <div>
                <b>{d.device || '未知设备'}</b>
                <small>
                  {stamp(d.started, true)} 登录 · {stamp(d.expires, true)} 过期
                </small>
              </div>
              {d.current ? (
                <Label tone="green">当前设备</Label>
              ) : (
                <IconBtn
                  label="退出此设备"
                  icon={LogOut}
                  disabled={busy}
                  onClick={() =>
                    run(
                      async () => {
                        await api('security/logout', { id: d.id })
                        reload()
                      },
                      '已退出此设备',
                      false,
                    )
                  }
                />
              )}
            </div>
          ))}
        </div>
      </Box>
      {!!data.recent?.length && (
        <Box title="安全记录" sub="最近 10 次登录和账号保护操作">
          <div className="live-list">
            {data.recent.map((v, i) => (
              <div key={i} className="live-row">
                <ShieldCheck size={17} />
                <div>
                  <b>{sessions[v.action] || '更新账号安全'}</b>
                  {v.device && <small>{v.device}</small>}
                </div>
                <small>{stamp(v.at, true)}</small>
              </div>
            ))}
          </div>
        </Box>
      )}
      {step && <Verify step={step} enabled={data.twoFactor} close={() => pick(null)} done={() => reload()} />}
    </div>
  )
}
function Preferences({ tab }: { tab: string }) {
  const { profile, s, user, inAdmin, setTheme, switchProject, readOnly } = useSite(),
    { run, busy } = useAction()
  const [data, edit] = useState<Profile>({
    ...profile,
    theme: profile.theme === 'auto' ? 'system' : profile.theme,
  })
  const change = (v: Partial<Profile>) => edit({ ...data, ...v })
  const submit = () =>
    run(async () => {
      const saved = await api<Profile>('profile', data)
      edit(saved)
      setTheme(saved.theme)
      if (saved.project !== profile.project) switchProject(saved.project)
    }, '偏好已保存')
  const pages: Record<string, string> = {
    home: inAdmin ? '运营总览' : '工作台',
    models: inAdmin ? '模型管理' : '模型广场',
    keys: '访问密钥',
    logs: '调用记录',
  }
  if (!readOnly) pages.play = inAdmin ? '模型测试' : '模型体验'
  if (inAdmin) Object.assign(pages, { health: '服务监控', routing: '智能路由', finance: '资金管理' })
  else pages.wallet = '钱包与套餐'
  return (
    <Form submit="保存偏好" busy={busy} onSubmit={submit}>
      {tab === 'basic' ? (
        <>
          <Box title="个人资料">
            <div className="stack live-pad pt-0">
              <div className="live-fields">
                <Input
                  label="显示名称"
                  v={data.displayName}
                  change={(displayName) => change({ displayName })}
                  placeholder={user?.name}
                  maxLength={48}
                />
                <Input label="登录名" readOnly v={user?.name} />
                <Field label="默认项目">
                  <Select
                    label="默认项目"
                    value={data.project || ''}
                    onChange={(project) => change({ project })}
                    options={{ '': '使用账号所属项目', ...options(s.projects) }}
                  />
                </Field>
                <Field label="登录后打开">
                  <Select
                    label="登录后打开"
                    value={pages[data.start] ? data.start : 'home'}
                    options={pages}
                    onChange={(start) => change({ start })}
                  />
                </Field>
              </div>
            </div>
          </Box>
          <Box title="界面偏好">
            <div className="settings-list">
              <div className="theme-grid">
                {(
                  [
                    ['system', '跟随系统', Monitor],
                    ['light', '浅色', Sun],
                    ['dark', '深色', Moon],
                  ] as const
                ).map(([id, title, Icon]) => (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={data.theme === id}
                    onClick={() => change({ theme: id })}
                  >
                    <div className={'theme-sample theme-' + id}>
                      <i />
                      <i />
                      <i />
                      <i />
                    </div>
                    <span>
                      <Icon size={16} />
                      {title}
                      {data.theme === id && <Check size={16} />}
                    </span>
                  </button>
                ))}
              </div>
              <Row
                name="界面动效"
                desc="控制品牌线条和卡片过渡。系统减少动态效果的偏好优先。"
                side={<Toggle label="界面动效" on={data.motion} change={(motion) => change({ motion })} />}
              />
              <Row
                name="紧凑布局"
                desc="收窄表格行距，适合需要频繁核对数据的工作。"
                side={<Toggle label="紧凑布局" on={data.compact} change={(compact) => change({ compact })} />}
              />
            </div>
          </Box>
        </>
      ) : (
        <Box title="站内提醒" sub="提醒显示在工作台右上角，无需额外授权。">
          <div className="live-pad stack pt-0">
            <div className="live-fields">
              <Input
                label="项目预算达到 · %"
                type="number"
                min={1}
                max={100}
                v={data.budgetAlert}
                change={(v) => change({ budgetAlert: Number(v) })}
              />
              <Input
                label="可用余额低于 · USD"
                v={data.balanceAlert}
                inputMode="decimal"
                change={(balanceAlert) => change({ balanceAlert })}
              />
              <Input
                label="密钥到期前 · 天"
                type="number"
                min={0}
                max={100}
                v={data.expiryDays}
                change={(v) => change({ expiryDays: Number(v) })}
              />
              <Input
                label="套餐到期前 · 天"
                type="number"
                min={0}
                max={100}
                v={data.planDays}
                change={(v) => change({ planDays: Number(v) })}
              />
            </div>
            <Row
              name="有待核对的调用"
              desc="用量缺失或输出中断时提醒查看对应账单。"
              side={
                <Toggle label="有待核对的调用" on={data.review} change={(review) => change({ review })} />
              }
            />
          </div>
        </Box>
      )}
    </Form>
  )
}
export function ProfilePage() {
  const { s, user, profile, session, target, workspace } = useSite()
  const tab =
    target === 'automation' ? 'security' : target === 'security' || target === 'notice' ? target : 'basic'
  if (!user) return null
  return (
    <>
      <PageTitle title="个人设置" sub="管理账号、界面与登录安全。" />
      <div className="person-grid">
        <div className="box person-summary">
          <div className="personal-ribbon">
            <img src={art.weave} alt="" />
            <LockKeyhole size={19} />
          </div>
          <Avatar
            name={profile.displayName || user.name}
            size={62}
            tone={user.role === 'admin' ? 'violet' : 'sky'}
          />
          <h2>{profile.displayName || user.name}</h2>
          <Label>{roles[user.role]}</Label>
          <div className="person-info">
            <span>
              <ShieldCheck size={15} /> {session.demo ? '本机演示' : '已登录'}
            </span>
            <small>加入于 {stamp(user.created, true).slice(0, 10)}</small>
          </div>
        </div>
        <div className="stack min-w-0">
          <div>
            <Seg
              name="个人设置"
              value={tab}
              options={{ basic: '资料与外观', notice: '消息提醒', security: '安全与设备' }}
              onChange={(v) => workspace(v === 'basic' ? 'profile' : 'profile/' + v)}
            />
          </div>
          {target === 'automation' ? (
            <Suspense fallback={<LoadState />}>
              <Automation />
            </Suspense>
          ) : tab === 'security' ? (
            <SecurityPanel />
          ) : tab === 'notice' && s.reminders ? (
            <Suspense fallback={<LoadState />}>
              <ReminderSettings key={s.viewerId + '-' + s.reminders.project} data={s.reminders} />
            </Suspense>
          ) : (
            <Preferences key={profile.version} tab={tab} />
          )}
        </div>
      </div>
    </>
  )
}
