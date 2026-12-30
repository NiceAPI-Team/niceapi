import { useState } from 'react'
import { ArrowUpRight, Building2, ChevronLeft, Link2, ShieldCheck, Unlink } from 'lucide-react'
import { api, useAction, useLoad, useSite } from './brain'
import { Form, LoadState } from './common'
import { B, Row, Hint, art, Select, Overlay } from './ui'
import { tilt } from './visual'
import { stamp } from './data'
import { Factor } from './identity-github'

type Identity = { id: string; label: string; origin: string }
export type OAuthSource = Identity & { authorize: string }
type Link = Identity & { link: string; hint: string; enabled: boolean }
type Summary = { providers: OAuthSource[]; links: Link[]; canBind: boolean; invalid: boolean }
type Ticket = {
  mode: 'login' | 'bind'
  provider: string
  label: string
  origin: string
  hint: string
  confirmation: string
  twoFactor: boolean
  expires: number
}
const prefix = 'identity/oauth/'
const host = (v: Identity | Ticket) => v.origin.replace(/^https:\/\//, '')
async function start(source: OAuthSource, mode: Ticket['mode']) {
  const { url } = await api<{ url: string }>(prefix + 'begin', { mode, provider: source.id })
  const u = new URL(url)
  const wechat = source.authorize === 'https://open.weixin.qq.com/connect/qrconnect'
  const callback = location.origin + '/auth/oauth/' + source.id + '/callback'
  if (
    u.protocol !== 'https:' ||
    u.origin !== source.origin ||
    u.origin + u.pathname !== source.authorize ||
    u.hash !== (wechat ? '#wechat_redirect' : '') ||
    u.username ||
    u.password ||
    u.searchParams.get('redirect_uri') !== callback ||
    (wechat
      ? !u.searchParams.get('appid') || u.searchParams.get('scope') !== 'snsapi_login'
      : u.searchParams.get('code_challenge_method') !== 'S256') ||
    !u.searchParams.get('state') ||
    u.searchParams.get('response_type') !== 'code'
  ) {
    throw Error('团队授权地址已变化，请刷新后重试。')
  }
  location.assign(u.href)
}

export function OAuthLogin({ providers, disabled }: { providers: OAuthSource[]; disabled: boolean }) {
  const [id, pick] = useState('')
  const { run, busy } = useAction()
  const current = providers.find((p) => p.id === id) || providers[0]
  if (!current) return null
  return (
    <div className="id-op-entry">
      {providers.length > 1 && (
        <Select
          label="团队登录方式"
          options={Object.fromEntries(providers.map((p) => [p.id, p.label]))}
          details={Object.fromEntries(providers.map((p) => [p.id, host(p)]))}
          disabled={disabled || busy}
          value={current.id}
          onChange={pick}
        />
      )}
      <B
        icon={providers.length > 1 ? ArrowUpRight : Building2}
        wide={providers.length === 1}
        variant="border"
        busy={busy}
        disabled={disabled}
        onClick={() => run(() => start(current, 'login'), '', false)}
      >
        {providers.length > 1 ? '继续登录' : '使用已绑定的 ' + current.label + ' 登录'}
      </B>
      <small>仅已绑定的成员可用 · {host(current)}</small>
    </div>
  )
}

export function OAuthSettings({ mfa }: { mfa: boolean }) {
  const { epoch } = useSite()
  const { data, error: failed, reload } = useLoad<Summary>(prefix + 'info', epoch)
  const { busy, error, run, fail } = useAction()
  const [open, show] = useState(false)
  const [remove, choose] = useState<Link>()
  const close = () => {
    show(false)
    choose(undefined)
    fail('')
  }
  if (failed)
    return (
      <Row
        icon={Building2}
        name="团队登录"
        desc="暂时无法读取登录方式。"
        side={
          <B size="sm" variant="border" onClick={reload}>
            重试
          </B>
        }
      />
    )
  if (!data) return null
  const { links, providers, canBind, invalid } = data
  if (!links.length && !providers.length && !invalid) return null
  const available = canBind ? providers.filter((p) => !links.some((v) => v.id === p.id)) : []
  const active = links.filter((p) => p.enabled)
  const caption = links.length
    ? active.length
      ? '可使用 ' + active.map((p) => p.label).join('、') + ' 登录。'
      : canBind
        ? '之前绑定的身份源已停用或变更。'
        : '管理员仅可使用本地账号登录，可解除旧绑定。'
    : canBind
      ? '先绑定已有账号，再从登录页选择团队身份。'
      : '以下方式仅面向成员和观察员。管理员请使用本地账号登录。'
  return (
    <>
      {invalid && (
        <Hint tone="orange">
          团队登录配置未生效。请检查 HTTPS 站点地址、身份源列表和各应用的独立密钥，修改后重启服务。
        </Hint>
      )}
      {(!!providers.length || !!links.length) && (
        <Row
          icon={Building2}
          name="团队登录"
          desc={caption}
          side={
            <B variant="border" size="sm" onClick={() => show(true)}>
              {canBind || links.length ? '管理绑定' : '查看配置'}
            </B>
          }
        />
      )}
      {open && (
        <Overlay title={remove ? '解除 ' + remove.label + ' 绑定' : '团队登录'} width={560} close={close}>
          {remove ? (
            <Form
              busy={busy}
              submit="确认解除绑定"
              onSubmit={(f) =>
                run(async () => {
                  await api(prefix + 'unlink', {
                    ...Object.fromEntries(f),
                    provider: remove.id,
                    link: remove.link,
                  })
                  close()
                  reload()
                }, '已解除团队登录绑定')
              }
              secondary={
                <B
                  variant="border"
                  disabled={busy}
                  onClick={() => {
                    choose(undefined)
                    fail('')
                  }}
                >
                  返回
                </B>
              }
            >
              <Hint tone="orange">
                {host(remove)} · {remove.hint} 将无法再登录，其他设备会退出。你仍可使用账号密码登录。
              </Hint>
              <Factor check={mfa} />
              {error && <Hint tone="red">{error}</Hint>}
            </Form>
          ) : (
            <div className="stack id-op-sources">
              <Hint>
                {canBind
                  ? '确认授权域名后再继续。绑定时需要当前登录密码和已开启的两步验证。'
                  : '管理员不能使用团队身份源登录。应用配置由部署环境管理。'}
              </Hint>
              {links.map((row) => (
                <Row
                  key={'linked-' + row.id}
                  name={row.label}
                  icon={ShieldCheck}
                  desc={host(row) + ' · ' + row.hint + ' · ' + (row.enabled ? '已绑定' : '已停用，请先解绑')}
                  side={
                    <B
                      size="sm"
                      disabled={busy}
                      variant="border"
                      onClick={() => {
                        fail('')
                        choose(row)
                      }}
                    >
                      解除绑定
                    </B>
                  }
                />
              ))}
              {(canBind ? available : providers).map((p) => (
                <Row
                  key={p.id}
                  icon={Link2}
                  name={p.label}
                  desc={host(p)}
                  side={
                    canBind ? (
                      <B
                        end={ArrowUpRight}
                        size="sm"
                        variant="border"
                        disabled={busy}
                        onClick={() => run(() => start(p, 'bind'), '', false)}
                      >
                        前往绑定
                      </B>
                    ) : (
                      <small>{p.id}</small>
                    )
                  }
                />
              ))}
              {canBind && <small>仅核对稳定的用户 ID。不会根据邮箱合并账号，也不会自动授予角色。</small>}
              {error && <Hint tone="red">{error}</Hint>}
            </div>
          )}
        </Overlay>
      )}
    </>
  )
}

export function OAuthReturn() {
  const { login, user, workspace, go, note } = useSite()
  const { data, error, reload } = useLoad<Ticket>(prefix + 'confirm')
  const { busy, run, error: problem } = useAction()
  const bind = data?.mode === 'bind'
  const back = () => (user ? workspace('profile/security') : go('login'))
  const confirmation = data && { mode: data.mode, provider: data.provider, confirmation: data.confirmation }
  const cancel = () =>
    run(
      async () => {
        try {
          if (confirmation) await api(prefix + 'cancel', confirmation)
        } finally {
          back()
        }
      },
      '',
      false,
    )
  return (
    <div className="box id-gh-return id-op-return">
      <div className="identity-art" {...tilt()}>
        <img src={art.current} alt="" />
      </div>
      <div className="live-pad stack">
        {error ? (
          <>
            <h2>未完成团队授权</h2>
            <Hint tone="orange">{error}</Hint>
            <p>首次使用请先用密码登录，在「个人设置 → 安全与设备」中绑定。团队登录不会新建账号。</p>
            <B icon={ChevronLeft} onClick={back}>
              {user ? '返回安全设置' : '返回登录'}
            </B>
          </>
        ) : !data ? (
          <LoadState retry={reload} />
        ) : (
          <>
            <h2>{bind ? '确认绑定 ' + data.label : '通过 ' + data.label + ' 登录'}</h2>
            <div className="id-signup-limit">
              <ShieldCheck size={18} />
              <div>
                <strong>
                  {host(data)} · {data.hint}
                </strong>
                <small>请在 {stamp(data.expires, true)} 前确认。</small>
              </div>
            </div>
            <p>
              {bind
                ? '绑定到 ' +
                  (user?.name || '当前账号') +
                  ' 后，其他设备会退出。请确认刚才授权的是你自己的账号。'
                : '确认后会登录之前绑定的成员账号。不认识这个身份时，请取消。'}
            </p>
            <Form
              submit={bind ? '确认绑定' : '确认登录'}
              busy={busy}
              onSubmit={(f) =>
                run(
                  async () => {
                    const request = { ...Object.fromEntries(f), ...confirmation }
                    if (!bind) return login(prefix + 'complete', request)
                    await api(prefix + 'complete', request)
                    note('已绑定 ' + data.label)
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
