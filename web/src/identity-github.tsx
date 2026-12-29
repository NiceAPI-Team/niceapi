import { useState } from 'react'
import { ArrowUpRight, ChevronLeft, Link2, ShieldCheck, Unlink } from 'lucide-react'
import { useSite, api, useAction, useLoad } from './brain'
import { Form, Input, LoadState } from './common'
import { B, Row, Overlay, Hint, art } from './ui'
import { stamp } from './data'
import { tilt } from './visual'

type Info = { enabled: boolean; github: string | null; link?: string }
type Ticket = {
  github: string
  confirmation: string
  mode: 'login' | 'bind'
  twoFactor: boolean
  expires: number
}

async function start(mode: Ticket['mode']) {
  const grant = await api<{ url: string }>('identity/github/begin', { mode })
  const uri = new URL(grant.url)
  if (
    uri.origin !== 'https://github.com' ||
    uri.pathname !== '/login/oauth/authorize' ||
    uri.username ||
    uri.password
  )
    throw Error('GitHub 授权地址异常')
  location.assign(uri.href)
}

export function GithubLogin({ disabled }: { disabled: boolean }) {
  const { run, busy } = useAction()
  return (
    <B
      wide
      variant="border"
      icon={ArrowUpRight}
      className="id-gh-login"
      disabled={disabled}
      busy={busy}
      onClick={() => run(() => start('login'), '', false)}
    >
      使用已绑定的 GitHub 登录
    </B>
  )
}

export function Factor({ check, secret = true }: { check: boolean; secret?: boolean }) {
  return (
    <>
      {secret && (
        <Input
          label="当前登录密码"
          type="password"
          name="current"
          maxLength={256}
          required
          autoComplete="current-password"
        />
      )}
      {check && (
        <Input label="动态码或恢复码" required name="code" maxLength={64} autoComplete="one-time-code" />
      )}
    </>
  )
}
export function GithubSettings({ mfa }: { mfa: boolean }) {
  const { epoch, user } = useSite()
  const { data, reload } = useLoad<Info>('identity/github/info', epoch)
  const { busy, run, error, fail } = useAction()
  const [confirm, show] = useState(false)
  if (!data?.enabled && !data?.github) return null
  const { github } = data
  return (
    <>
      <Row
        icon={Link2}
        name="GitHub 登录"
        desc={
          github
            ? '已绑定 GitHub ID ' +
              github +
              (data.enabled
                ? ''
                : user?.role === 'admin'
                  ? ' · 管理员仅可使用本地账号登录'
                  : ' · 站点已暂停外部登录')
            : '仅使用 GitHub 数字 ID 识别账号。登录时仍需完成已开启的两步验证。'
        }
        side={
          github ? (
            <B
              variant="border"
              size="sm"
              onClick={() => {
                show(true)
                fail('')
              }}
            >
              解除绑定
            </B>
          ) : (
            <B
              size="sm"
              variant="border"
              end={ArrowUpRight}
              busy={busy}
              onClick={() => run(() => start('bind'), '', false)}
            >
              绑定 GitHub
            </B>
          )
        }
      />
      {github && confirm && (
        <Overlay title="解除 GitHub 绑定" close={() => show(false)} width={450}>
          <Form
            submit="确认解除"
            busy={busy}
            onSubmit={(f) =>
              run(async () => {
                await api('identity/github/unlink', { ...Object.fromEntries(f), github, link: data.link })
                show(false)
                reload()
              }, '已解除 GitHub 绑定')
            }
          >
            <Hint tone="orange">将停止 GitHub ID {github} 登录并退出其他设备。你仍能使用账号密码登录。</Hint>
            <Factor check={mfa} />
            {error && <Hint tone="red">{error}</Hint>}
          </Form>
        </Overlay>
      )}
    </>
  )
}

export function GithubReturn() {
  const { login, workspace, go, user, note } = useSite()
  const { data, error, reload } = useLoad<Ticket>('identity/github/confirm')
  const { busy, run, error: problem } = useAction()
  const bind = data?.mode === 'bind'
  const confirmation = data && { mode: data.mode, github: data.github, confirmation: data.confirmation }
  const back = () => (user ? workspace('profile/security') : go('login'))
  const cancel = () =>
    run(
      async () => {
        try {
          if (confirmation) await api('identity/github/cancel', confirmation)
        } finally {
          back()
        }
      },
      '',
      false,
    )
  return (
    <div className="box id-gh-return">
      <div className="identity-art" {...tilt()}>
        <img src={art.current} alt="" />
      </div>
      <div className="live-pad stack">
        {error ? (
          <>
            <h2>未完成 GitHub 授权</h2>
            <Hint tone="orange">{error}</Hint>
            <p>成员和观察员可先用密码登录，在「安全与设备」绑定 GitHub。管理员请使用本地账号登录。</p>
            <B icon={ChevronLeft} onClick={back}>
              {user ? '返回安全设置' : '返回登录'}
            </B>
          </>
        ) : !data ? (
          <LoadState retry={reload} />
        ) : (
          <>
            <h2>{bind ? '确认绑定 GitHub' : '通过 GitHub 登录'}</h2>
            <div className="id-signup-limit">
              <ShieldCheck size={18} />
              <div>
                <strong>GitHub ID {data.github}</strong>
                <small>请在 {stamp(data.expires, true)} 前完成确认。</small>
              </div>
            </div>
            <p>
              {bind
                ? '绑定到 ' +
                  (user?.name || '当前账号') +
                  ' 后将退出其他设备。只保存数字 ID，不保存 GitHub 访问令牌。'
                : '确认后将登录之前绑定的 NiceAPI 账号。'}
            </p>
            <Form
              submit={bind ? '确认绑定' : '确认登录'}
              busy={busy}
              onSubmit={(f) =>
                run(
                  async () => {
                    const input = { ...Object.fromEntries(f), ...confirmation }
                    if (!bind) return login('identity/github/complete', input)
                    await api('identity/github/complete', input)
                    note('已绑定 GitHub')
                    workspace('profile/security')
                  },
                  '',
                  false,
                )
              }
            >
              <Factor check={data.twoFactor} secret={bind} />
              {problem && <Hint tone="red">{problem}</Hint>}
            </Form>
            <B variant="ghost" icon={Unlink} disabled={busy} onClick={cancel}>
              取消并返回
            </B>
          </>
        )}
      </div>
    </div>
  )
}
