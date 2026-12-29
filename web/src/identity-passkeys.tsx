import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, KeyRound, Plus, ShieldCheck } from 'lucide-react'
import { api, ApiError, useAction, useLoad, useSite } from './brain'
import { Form, Input } from './common'
import { B, Hint, Overlay, Row } from './ui'
import { Factor } from './identity-github'
import { stamp } from './data'

const routes = 'identity/passkeys/'
type IdRef = Omit<PublicKeyCredentialDescriptor, 'id'> & { id: string }
type Enroll = Omit<PublicKeyCredentialCreationOptions, 'challenge' | 'user' | 'excludeCredentials'> & {
  challenge: string
  user: Omit<PublicKeyCredentialUserEntity, 'id'> & { id: string }
  excludeCredentials?: IdRef[]
}
type Request = Omit<PublicKeyCredentialRequestOptions, 'challenge' | 'allowCredentials'> & {
  challenge: string
  allowCredentials?: IdRef[]
}
type Options<T> = { flow: string; publicKey: T }
type Grant = { flow: string; twoFactor: boolean }

// Convert only the WebAuthn binary fields. This also supports browsers which
// have credentials.create/get but lack Level 3 JSON conversion methods.
function decode(value: string): ArrayBuffer {
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
  const out = new Uint8Array(binary.length)
  for (let n = 0; n < binary.length; n++) out[n] = binary.charCodeAt(n)
  return out.buffer
}
function encode(value: ArrayBuffer) {
  let s = ''
  for (const b of new Uint8Array(value)) s += String.fromCharCode(b)
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
const descriptor = ({ id, ...rest }: IdRef) => ({ ...rest, id: decode(id) })
function serialize(c: Credential | null) {
  if (!(c instanceof PublicKeyCredential)) throw Error('未取得通行密钥。请重试。')
  const r = c.response
  const common = { type: c.type, id: c.id, rawId: encode(c.rawId) }
  const clientDataJSON = encode(r.clientDataJSON)
  if ('attestationObject' in r) {
    const result = c.getClientExtensionResults() as { credProps?: { rk?: boolean } }
    if (result.credProps?.rk === false) throw Error('此设备无法保存可发现的通行密钥，请换用其他设备。')
    return {
      ...common,
      clientExtensionResults: { credProps: result.credProps },
      response: {
        clientDataJSON,
        attestationObject: encode((r as AuthenticatorAttestationResponse).attestationObject),
      },
    }
  }
  const response = r as AuthenticatorAssertionResponse
  if (!response.userHandle) throw Error('通行密钥未提供账号标识，请使用密码登录后重新添加。')
  return {
    ...common,
    response: {
      clientDataJSON,
      authenticatorData: encode(response.authenticatorData),
      signature: encode(response.signature),
      userHandle: encode(response.userHandle),
    },
  }
}
async function device(request: () => Promise<Credential | null>, signal: AbortSignal) {
  let credential
  try {
    credential = await request()
  } catch (e) {
    if (signal.aborted) throw e
    const name = e instanceof Error ? e.name : ''
    if (name === 'InvalidStateError') throw Error('此设备已添加过该通行密钥，可以直接使用。')
    if (name === 'NotAllowedError' || name === 'AbortError')
      throw Error('未完成设备验证。你可以重试或使用密码登录。')
    throw Error('设备暂时无法使用通行密钥。请检查浏览器和系统设置。')
  }
  return serialize(credential)
}

export async function beginLogin(signal: AbortSignal) {
  const request = await api<Options<Request>>(routes + 'login/begin', {}, signal)
  const p = request.publicKey
  const publicKey = {
    ...p,
    challenge: decode(p.challenge),
    allowCredentials: p.allowCredentials?.map(descriptor),
  }
  const credential = await device(() => navigator.credentials.get({ publicKey, signal }), signal)
  return api<Grant>(routes + 'login/finish', { flow: request.flow, credential }, signal)
}

async function register(form: FormData, signal: AbortSignal) {
  const request = await api<Options<Enroll>>(routes + 'register/begin', Object.fromEntries(form), signal)
  const p = request.publicKey
  const publicKey = {
    ...p,
    challenge: decode(p.challenge),
    user: { ...p.user, id: decode(p.user.id) },
    excludeCredentials: p.excludeCredentials?.map(descriptor),
  }
  const credential = await device(() => navigator.credentials.create({ publicKey, signal }), signal)
  await api(routes + 'register/finish', { flow: request.flow, credential }, signal)
}

type Entry = {
  id: string
  name: string
  version: number
  created: number
  lastUsed: number | null
  active: boolean
}
type Summary = { enabled: boolean; limit: number; credentials: Entry[] }
type View = { kind: 'list' | 'add' } | { kind: 'rename' | 'revoke'; entry: Entry }
const titles = { list: '管理通行密钥', add: '添加通行密钥', rename: '重命名通行密钥', revoke: '撤销通行密钥' }
export default function PasskeySettings({ mfa }: { mfa: boolean }) {
  const { epoch } = useSite()
  const { data, error: loadError, reload } = useLoad<Summary>(routes + 'info', epoch)
  const { run, fail, error, busy } = useAction()
  const [view, set] = useState<View | null>(null)
  const task = useRef<AbortController | null>(null)
  useEffect(() => () => task.current?.abort(), [])
  if (loadError)
    return (
      <Row
        icon={KeyRound}
        name="通行密钥"
        desc="暂时无法读取已添加的设备。"
        side={
          <B variant="border" size="sm" onClick={reload}>
            重新加载
          </B>
        }
      />
    )
  if (!data || (!data.enabled && !data.credentials.length)) return null
  const list = data.credentials
  const active = list.filter((c) => c.active).length
  const supported =
    window.isSecureContext &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator.credentials?.create === 'function'
  const canAdd = data.enabled && supported && list.length < data.limit
  const desc = !data.enabled
    ? '本站已暂停通行密钥登录。你仍可撤销已添加的密钥。'
    : !supported
      ? '此浏览器暂不支持通行密钥。请使用支持的浏览器和安全连接。'
      : list.length
        ? '当前站点可用 ' + active + ' 个。也可以继续用密码登录。'
        : '通过设备的指纹、面容或 PIN 登录，无需输入用户名和密码。'
  function open(next: View | null) {
    task.current?.abort()
    fail('')
    set(next)
  }
  function submit(form: FormData) {
    if (!view || view.kind === 'list') return
    const action = view
    const controller = new AbortController()
    task.current = controller
    return run(
      async () => {
        try {
          if ('entry' in action) {
            const { id, version } = action.entry
            await api(routes + action.kind, { ...Object.fromEntries(form), id, version }, controller.signal)
          } else {
            await register(form, controller.signal)
          }
          set(null)
          reload()
        } catch (e) {
          if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
            set({ kind: 'list' })
            reload()
          }
          throw e
        }
      },
      action.kind === 'add'
        ? '已添加通行密钥，其他设备已退出'
        : action.kind === 'revoke'
          ? '已撤销通行密钥，其他设备已退出'
          : '已更新通行密钥名称',
    )
  }
  const entry = view && 'entry' in view ? view.entry : null
  const revoke = view?.kind === 'revoke'
  return (
    <>
      <Row
        icon={KeyRound}
        name="通行密钥"
        desc={desc}
        side={
          <B
            variant="border"
            size="sm"
            disabled={!list.length && !canAdd}
            onClick={() => open({ kind: list.length ? 'list' : 'add' })}
          >
            {list.length ? '管理通行密钥' : '添加通行密钥'}
          </B>
        }
      />
      {view && (
        <Overlay title={titles[view.kind]} width={view.kind === 'list' ? 568 : 466} close={() => open(null)}>
          {view.kind === 'list' ? (
            <div className="stack">
              <div className="id-pk-heading">
                <b>
                  {list.length} / {data.limit} 个通行密钥
                </b>
                {canAdd && (
                  <B icon={Plus} size="sm" variant="border" onClick={() => open({ kind: 'add' })}>
                    添加通行密钥
                  </B>
                )}
              </div>
              <div className="id-pk-list">
                {list.map((c) => (
                  <div key={c.id} className="id-pk-entry">
                    <div>
                      <strong>{c.name}</strong>
                      <small>添加于 {stamp(c.created, true)}</small>
                      <small>
                        {!c.active
                          ? '当前站点不可用'
                          : c.lastUsed
                            ? '上次登录 ' + stamp(c.lastUsed, true)
                            : '尚未用于登录'}
                      </small>
                    </div>
                    <div className="id-pk-actions">
                      <B variant="ghost" size="sm" onClick={() => open({ kind: 'rename', entry: c })}>
                        重命名
                      </B>
                      <B variant="dangerSoft" size="sm" onClick={() => open({ kind: 'revoke', entry: c })}>
                        撤销
                      </B>
                    </div>
                  </div>
                ))}
                {!list.length && <p>还未添加通行密钥。</p>}
              </div>
              <Hint>
                {!data.enabled || !supported
                  ? desc
                  : list.length >= data.limit
                    ? '已达到数量上限，请先撤销不再使用的密钥。'
                    : '丢失设备后，请用密码和已开启的两步验证登录，在这里撤销对应密钥。'}
              </Hint>
              {error && <Hint tone="red">{error}</Hint>}
            </div>
          ) : (
            <Form
              key={view.kind}
              submit={revoke ? '确认撤销' : entry ? '保存名称' : '验证并添加'}
              busy={busy}
              onSubmit={submit}
            >
              {list.length > 0 && (
                <button
                  type="button"
                  className="identity-back id-pk-back"
                  disabled={busy}
                  onClick={() => open({ kind: 'list' })}
                >
                  <ArrowLeft size={15} />
                  返回列表
                </button>
              )}
              {revoke ? (
                <Hint tone="orange">
                  撤销「{entry?.name}
                  」后，使用此密钥的所有设备将无法再用它登录，其他会话也将退出。设备中的副本可在密码管理器里自行删除。
                </Hint>
              ) : (
                <>
                  {!entry && (
                    <div className="id-signup-limit">
                      <ShieldCheck size={18} />
                      <div>
                        <strong>请在自己的设备上添加</strong>
                        <small>
                          指纹、面容和 PIN
                          由设备验证。本站只保存登录所需的公钥和标识。添加后，其他设备会退出。
                        </small>
                      </div>
                    </div>
                  )}
                  <Input
                    label="密钥名称"
                    name="name"
                    placeholder="例如，办公电脑"
                    required
                    maxLength={40}
                    defaultValue={entry?.name}
                    autoComplete="off"
                    autoFocus
                  />
                </>
              )}
              <Factor check={mfa} />
              {!entry && mfa && (
                <Hint>通行密钥登录仍需两步验证。开始添加后，即使取消设备验证，本次验证码也会失效。</Hint>
              )}
              {error && <Hint tone="red">{error}</Hint>}
            </Form>
          )}
        </Overlay>
      )}
    </>
  )
}
