import { useState, useRef, useEffect, lazy, Suspense } from 'react'
import {
  Check,
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
  FileClock,
  ScanLine,
} from 'lucide-react'
import { api, ApiError, useAction, useLoad, useSite } from './brain'
import { Input, Form } from './common'
import { Overlay, Hint, Field, IconBtn, B, art } from './ui'
import { stamp } from './data'
import { tilt } from './visual'
import { GithubLogin } from './identity-github'
import type { OAuthSource } from './identity-oauth'
const OAuthLogin = lazy(() => import('./identity-oauth').then((m) => ({ default: m.OAuthLogin })))

type Gate = {
  mode: 'closed' | 'open' | 'review'
  version: number
  gated: boolean
  paused?: boolean
  github?: boolean
  passkeys?: boolean
  oauth?: OAuthSource[]
  note: string
  modelCount: number
  budget: string
  rpm: number
  parallel: number
}
type Receipt = {
  receipt?: string
  credit?: string
  status: 'pending' | 'approved' | 'declined'
  name?: string
  expires: number
}
const headings = {
  login: '欢迎回来',
  passkey: '完成两步验证',
  apply: '申请加入',
  register: '创建个人账号',
  status: '查询注册申请',
  activate: '设置登录密码',
  recover: '重置登录密码',
  receipt: '请保存申请回执',
  done: '密码已重置',
}
type Page = keyof typeof headings

function Password({ current = false }: { current?: boolean }) {
  const [visible, set] = useState(false)
  return (
    <Field label={current ? '密码' : '新密码'} hint={current ? undefined : '请使用 12 至 256 个字符。'}>
      <div className="identity-password">
        <input
          type={visible ? 'text' : 'password'}
          name="password"
          aria-label={current ? '密码' : '新密码'}
          required
          minLength={current ? 1 : 12}
          maxLength={256}
          className="entry"
          autoComplete={current ? 'current-password' : 'new-password'}
        />
        <IconBtn
          icon={visible ? EyeOff : Eye}
          label={visible ? '隐藏密码' : '显示密码'}
          onClick={() => set((v) => !v)}
        />
      </div>
    </Field>
  )
}
export default function IdentityLogin({ next, close }: { next: string; close: () => void }) {
  const { login, copy, go, s } = useSite()
  const { data: gate, error: loadError, reload } = useLoad<Gate>('identity/options')
  const { busy, run, error, fail } = useAction()
  const [page, set] = useState<Page>('login')
  const [factor, prompt] = useState(false)
  const [passkeyFlow, setPasskeyFlow] = useState('')
  const passkeyTask = useRef<AbortController | null>(null)
  const [confirmingDevice, showConfirmation] = useState(false)
  useEffect(() => () => passkeyTask.current?.abort(), [])
  const passkeyReady =
    gate?.passkeys &&
    window.isSecureContext &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator.credentials?.get === 'function'
  function passkeyLogin() {
    const controller = new AbortController()
    passkeyTask.current = controller
    showConfirmation(true)
    prompt(false)
    return run(
      async () => {
        const { beginLogin } = await import('./identity-passkeys')
        const proof = await beginLogin(controller.signal)
        if (controller.signal.aborted) return
        if (proof.twoFactor) {
          setPasskeyFlow(proof.flow)
          set('passkey')
          return
        }
        await login('identity/passkeys/login/complete', { flow: proof.flow }, next)
      },
      '',
      false,
    ).finally(() => {
      if (passkeyTask.current === controller) {
        passkeyTask.current = null
        showConfirmation(false)
      }
    })
  }
  const [key, enter] = useState('')
  const [record, detail] = useState<Receipt>()
  const [confirm, confirmCancel] = useState(false)
  const [name, remember] = useState('')
  function open(v: Page) {
    setPasskeyFlow('')
    prompt(false)
    fail('')
    confirmCancel(false)
    set(v)
  }
  function perform(fn: () => Promise<void>) {
    return run(
      async () => {
        try {
          await fn()
        } catch (e) {
          if (e instanceof ApiError) {
            if (e.code === 'factor_required') prompt(true)
            if (['conflict', 'registration_closed', 'expired_receipt'].includes(e.code)) reload()
          }
          throw e
        }
      },
      '',
      false,
    )
  }
  const lookup = () =>
    perform(async () => {
      const r = await api<Receipt>('identity/status', { receipt: key.trim() })
      detail(r)
      if (r.status === 'approved') open('activate')
    })
  const cancel = () =>
    perform(async () => {
      await api('identity/withdraw', { receipt: key.trim() })
      enter('')
      detail(undefined)
      open('login')
    })
  const headline = page === 'login' ? '登录 ' + s.settings.site : headings[page]
  const register = gate?.mode === 'open' ? 'register' : 'apply'
  const otp = factor && (
    <Input
      label="动态码或恢复码"
      name="code"
      required
      autoFocus
      autoComplete="one-time-code"
      maxLength={64}
    />
  )
  const pending = record?.status === 'pending'
  const okToCheck = page === 'status' || page === 'activate'
  const request = page === 'apply'
  const grant = page === 'register'
  return (
    <Overlay title={headline} className="login-modal identity-public" plain width={476} close={close}>
      <div className="identity-art" {...tilt()}>
        <img src={art.current} alt="" />
      </div>
      {page !== 'login' && (
        <button type="button" className="identity-back" onClick={() => open('login')} disabled={busy}>
          <ArrowLeft size={15} />
          返回登录
        </button>
      )}
      <h2>{headline}</h2>
      {page === 'login' && (
        <>
          <p>登录后，打开你的工作空间。</p>
          <Form
            busy={busy && !confirmingDevice}
            submit="登录"
            disabled={confirmingDevice}
            onSubmit={(f) => perform(() => login('login', Object.fromEntries(f), next))}
          >
            <Input
              label="用户名"
              name="name"
              autoComplete="username"
              required
              minLength={2}
              maxLength={48}
              defaultValue={name}
            />
            <Password current />
            {otp}
            <div className="id-login-links">
              <button type="button" disabled={busy} onClick={() => open('recover')}>
                忘记密码
              </button>
              <button type="button" disabled={busy} onClick={() => go('quota')}>
                只查询密钥用量
              </button>
            </div>
            {error && <Hint tone="red">{error}</Hint>}
          </Form>
          {passkeyReady && (
            <B
              icon={KeyRound}
              wide
              variant="border"
              className="id-gh-login"
              busy={confirmingDevice}
              disabled={busy}
              onClick={passkeyLogin}
            >
              使用通行密钥登录
            </B>
          )}
          {gate?.github && <GithubLogin disabled={busy} />}
          {!!gate?.oauth?.length && (
            <Suspense fallback={null}>
              <OAuthLogin providers={gate.oauth} disabled={busy} />
            </Suspense>
          )}
          {gate && gate.mode !== 'closed' && (
            <div className="id-login-join">
              {gate.paused ? (
                <span>暂时停止注册，请联系管理员。</span>
              ) : (
                <button type="button" disabled={busy} onClick={() => open(register)}>
                  {headings[register]}
                  <ArrowRight size={14} />
                </button>
              )}
              {gate.mode === 'review' && (
                <button type="button" onClick={() => open('status')} disabled={busy}>
                  <FileClock size={14} />
                  查询申请
                </button>
              )}
            </div>
          )}
          {loadError && (
            <button type="button" className="text-action" onClick={reload}>
              重新加载注册方式
            </button>
          )}
        </>
      )}
      {page === 'passkey' && (
        <>
          <p>已确认通行密钥。请在两分钟内输入动态码或一次性恢复码。</p>
          <Form
            busy={busy}
            submit="验证并登录"
            onSubmit={(f) =>
              run(
                async () => {
                  try {
                    await login(
                      'identity/passkeys/login/complete',
                      { flow: passkeyFlow, code: f.get('code') },
                      next,
                    )
                  } catch (e) {
                    open('login')
                    throw Error(
                      (e instanceof ApiError ? e.message : '未能完成登录。') +
                        ' 请重新使用通行密钥或密码登录。',
                    )
                  }
                },
                '',
                false,
              )
            }
          >
            <Input
              label="动态码或恢复码"
              name="code"
              required
              autoFocus
              autoComplete="one-time-code"
              maxLength={64}
            />
          </Form>
        </>
      )}
      {(request || grant) && gate && (
        <>
          <p>{gate.note || '新账号会获得独立的预付费项目。'}</p>
          {gate.mode === 'closed' || gate.paused || register !== page ? (
            <Hint tone="orange">注册规则已变更，请返回登录重新查看。</Hint>
          ) : (
            <>
              <div className="id-signup-limit">
                <ShieldCheck size={18} />
                <div>
                  <strong>独立项目 · 初始余额 $0</strong>
                  <small>
                    {gate.modelCount} 款模型，每月消费上限 {'$' + gate.budget}，每分钟 {gate.rpm} 次，最多{' '}
                    {gate.parallel} 并发。
                  </small>
                </div>
              </div>
              <Form
                key={page}
                busy={busy}
                submit={request ? '提交申请' : '创建并登录'}
                onSubmit={(form) =>
                  perform(async () => {
                    const data = { ...Object.fromEntries(form), version: gate.version }
                    if (grant) return login('identity/register', data, next)
                    const info = await api<Receipt>('identity/apply', data)
                    detail(info)
                    enter(info.receipt || '')
                    open('receipt')
                  })
                }
              >
                <Input
                  label="用户名"
                  name="name"
                  required
                  autoComplete="username"
                  minLength={2}
                  maxLength={48}
                  hint="2 至 48 个字符，可使用中文、英文或数字"
                />
                {gate.gated && (
                  <Input
                    label="注册口令"
                    name="accessCode"
                    type="password"
                    required
                    autoComplete="off"
                    placeholder="由管理员提供"
                  />
                )}
                {request ? (
                  <Input
                    label="申请用途"
                    name="note"
                    required
                    maxLength={180}
                    placeholder="简单说明使用场景，请勿填写隐私或密钥"
                    hint="管理员审核通过后，再由你设置密码。"
                  />
                ) : (
                  <Password />
                )}
                {error && <Hint tone="red">{error}</Hint>}
              </Form>
            </>
          )}
        </>
      )}
      {page === 'receipt' && (
        <div className="stack id-receipt">
          <p>回执是查询、撤回及开通账号的唯一凭证，请私下保存。</p>
          <code>{key}</code>
          <small>有效期至 {stamp(record?.expires || 0, true)}</small>
          <B icon={KeyRound} onClick={() => void copy(key, '已复制注册回执，请妥善保存')}>
            复制回执
          </B>
          <button type="button" className="text-action" onClick={() => open('status')}>
            查询申请进度
          </button>
        </div>
      )}
      {page === 'status' && (
        <>
          <p>输入申请时保存的回执，查看审核进度。</p>
          <Form submit="查询进度" onSubmit={() => lookup()} busy={busy}>
            <Input
              label="申请回执"
              v={key}
              type="password"
              required
              autoComplete="off"
              change={(v) => {
                enter(v)
                detail(undefined)
                confirmCancel(false)
              }}
            />
            {record && (
              <Hint tone={pending ? 'blue' : 'orange'}>
                {pending
                  ? '正在等待管理员审核。'
                  : record.status === 'approved'
                    ? '申请已通过。'
                    : '申请未通过，请联系管理员。'}
                回执有效期至 {stamp(record.expires, true)}。
              </Hint>
            )}
            {error && <Hint tone="red">{error}</Hint>}
          </Form>
        </>
      )}
      {page === 'activate' && record && (
        <>
          <p>
            {record.name} 的申请已通过。请在 {stamp(record.expires, true)} 前设置密码。
          </p>
          {record.credit && Number(record.credit) > 0 && (
            <Hint tone="green">账号开通后，项目钱包将收到 {'$' + record.credit} 体验金。</Hint>
          )}
          <Form
            submit="开通并登录"
            busy={busy}
            onSubmit={(f) =>
              perform(() =>
                login('identity/activate', { receipt: key.trim(), ...Object.fromEntries(f) }, next),
              )
            }
          >
            <Password />
            {error && <Hint tone="red">{error}</Hint>}
          </Form>
        </>
      )}
      {okToCheck && record && record.status !== 'declined' && (
        <div className="id-withdraw">
          {confirm ? (
            <>
              <span>撤回后，回执将失效。</span>
              <B variant="ghost" size="sm" disabled={busy} onClick={() => confirmCancel(false)}>
                取消
              </B>
              <B variant="danger" size="sm" busy={busy} onClick={cancel}>
                确认撤回
              </B>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => confirmCancel(true)}>
              撤回申请
            </button>
          )}
        </div>
      )}
      {page === 'recover' && (
        <>
          <p>联系管理员核实身份，获取一次性找回码。找回码在 15 分钟内有效。</p>
          <Form
            key="recover"
            submit="更新密码"
            busy={busy}
            onSubmit={(f) =>
              perform(async () => {
                await api('identity/recover', Object.fromEntries(f))
                remember(String(f.get('name') || ''))
                open('done')
              })
            }
          >
            <Input label="用户名" name="name" required autoComplete="username" minLength={2} maxLength={48} />
            <Input
              label="一次性找回码"
              name="token"
              required
              type="password"
              autoComplete="off"
              maxLength={96}
            />
            <Password />
            {otp}
            {error && <Hint tone="red">{error}</Hint>}
          </Form>
        </>
      )}
      {page === 'done' && (
        <div className="stack id-receipt">
          <div className="id-signup-limit">
            <Check size={16} />
            <span>原有会话已退出，两步验证设置保留。</span>
          </div>
          <B icon={ScanLine} onClick={() => open('login')}>
            使用新密码登录
          </B>
        </div>
      )}
    </Overlay>
  )
}
