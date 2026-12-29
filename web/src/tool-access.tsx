import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, KeyRound } from 'lucide-react'
import { useSite, useAction, api } from './brain'
import { PageTitle, B, Box, Empty, Hint } from './ui'
import { Input } from './common'

type Payload = {
  data?: unknown
  idem?: string
  version?: number
  agreement?: number
  window?: string
  reserve?: string
  signal?: AbortSignal
}
export type AccessClient = {
  send: (path: string, opts?: Payload) => Promise<Response>
  http: <T>(path: string, body?: unknown, idem?: string) => Promise<T>
}

// This client uses only the supplied project credential. Its lifetime is bound
// to the tool page. No cookie, browser storage, referrer or forwarded redirect.
function accessClient(key: string): AccessClient {
  if (!window.isSecureContext) throw Error('请从本机或 HTTPS 站点打开。')
  if (!/^nk_[A-Za-z0-9_-]{12,250}$/.test(key)) throw Error('请输入本站签发的访问密钥。')
  async function send(
    path: string,
    { data, idem, version, agreement, window: band, reserve, signal }: Payload = {},
  ): Promise<Response> {
    if (!/^\/v1(?:beta)?\//.test(path)) throw Error('无效的接口路径')
    const form = data instanceof FormData
    const headers: Record<string, string> = { authorization: 'Bearer ' + key }
    if (data && !form) headers['content-type'] = 'application/json'
    if (idem) headers['idempotency-key'] = idem
    if (version !== undefined) headers['x-niceapi-price-version'] = String(version)
    if (agreement !== undefined) headers['x-niceapi-agreement-version'] = String(agreement)
    if (band) headers['x-niceapi-price-window'] = band
    if (reserve !== undefined) headers['x-niceapi-max-usd'] = reserve
    const res = await fetch(path, {
      method: data === null ? 'DELETE' : data ? 'POST' : 'GET',
      mode: 'same-origin',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers,
      signal: signal || AbortSignal.timeout(45000),
      body: form ? data : data ? JSON.stringify(data) : undefined,
    })
    if (!res.ok) {
      const message = await res.json().catch(() => null)
      throw Error(message?.error?.message || '请求失败，请检查密钥和项目权限。')
    }
    return res
  }
  async function http<T>(path: string, data?: unknown, idem?: string): Promise<T> {
    const res = await send('/v1/' + path, { data, idem })
    if (res.headers.get('content-type')?.startsWith('application/jsonl')) return (await res.blob()) as T
    return res.json()
  }
  return { send, http }
}
export function AuthorizedTool<T extends object>({
  title,
  sub,
  hint,
  connect,
  children,
  extraAction,
}: {
  title: string
  sub: string
  hint: string
  extraAction?: ReactNode
  connect: (client: AccessClient) => Promise<T>
  children: (value: T, leave: () => void) => ReactNode
}) {
  const { workspace, session, s, readOnly } = useSite(),
    { busy, run, error } = useAction()
  const [client, set] = useState<T | null>(null),
    [trial, remember] = useState('')
  const leave = () => {
    set(null)
    remember('')
  }
  useEffect(() => {
    window.addEventListener('pagehide', leave)
    return () => window.removeEventListener('pagehide', leave)
  }, [])
  const enter = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget,
      key = String(new FormData(form).get('access') || '').trim()
    form.reset()
    if (!busy) void run(async () => set(await connect(accessClient(key))), '', false)
  }
  return (
    <>
      <PageTitle
        title={title}
        sub={sub}
        action={
          <>
            {extraAction}
            <B variant="border" icon={ArrowLeft} onClick={() => workspace('play')}>
              {s.user?.role === 'admin' ? '返回模型测试' : '返回模型体验'}
            </B>
          </>
        }
      />
      {readOnly ? (
        <Empty title="只读成员无法发起调用" />
      ) : client ? (
        children(client, leave)
      ) : (
        <div className="batch-enter">
          <Box title="使用访问密钥" sub={hint}>
            <form className="stack live-pad" autoComplete="off" onSubmit={enter}>
              <Input
                name="access"
                label="NiceAPI 访问密钥"
                type="password"
                required
                maxLength={256}
                autoComplete="off"
                placeholder="nk_…"
              />
              <Hint>密钥仅在当前页面内存中使用。请在自己的可信站点操作，离开后需重新输入。</Hint>
              {error && <Hint tone="red">{error}</Hint>}
              <B submit icon={KeyRound} busy={busy} wide>
                进入{title}
              </B>
              {session.demo ? (
                <>
                  <B
                    disabled={busy}
                    variant="soft"
                    onClick={() =>
                      void run(
                        async () => {
                          const key =
                            trial ||
                            (
                              await api<{ token: string }>('keys', {
                                project: s.project,
                                name: '演示' + title,
                              })
                            ).token
                          remember(key)
                          set(await connect(accessClient(key)))
                        },
                        '',
                        false,
                      )
                    }
                  >
                    使用临时演示密钥
                  </B>
                  <small>仅在本机演示中创建，重启后自动清空。请勿使用真实凭据。</small>
                </>
              ) : (
                <B variant="ghost" onClick={() => workspace('keys')}>
                  管理访问密钥
                </B>
              )}
            </form>
          </Box>
        </div>
      )}
    </>
  )
}
