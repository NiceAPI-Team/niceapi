import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, KeyRound, LockKeyhole, Search, ShieldCheck } from 'lucide-react'
import { useSite } from './brain'
import { B, Box, Hint, Label, Pair, Row } from './ui'
import { Input } from './common'
import { stamp } from './data'

type Meter = { spent: string; held: string; limit: string | null; remaining: string | null }
type Window = Meter & { period: string; scope: string; reset_ms: number | null }
type Usage = Meter & {
  name: string
  prefix: string
  expires: number | null
  period: string
  rotated: boolean
  currency: 'USD'
  zone: string
  windows: Window[]
  models: Record<string, Meter>
  subscription: {
    active: boolean
    paused?: boolean
    cycle_end: number
    available: string
    windows: Window[]
  } | null
}
const cycles: Record<string, string> = { day: '今日', week: '本周', month: '本月', lifetime: '累计' }
const amount = (s: string | null) => (s === null ? '未设置上限' : '$' + s)
function MeterRow({ title, m, sub }: { title: string; m: Meter; sub: string }) {
  const limit = Number(m.limit),
    used = Number(m.spent) + Number(m.held)
  return (
    <div className="quota-line">
      <div className="quota-label">
        <b>{title}</b>
        <span>剩余 {amount(m.remaining)}</span>
      </div>
      {limit > 0 && <progress aria-label={title + '已用及预留'} max={limit} value={Math.min(used, limit)} />}
      <small>
        已用 {amount(m.spent)} · 预留 {amount(m.held)} · {sub}
      </small>
    </div>
  )
}
export function Quota() {
  const { go, session } = useSite(),
    [result, set] = useState<Usage | null>(null),
    [busy, lock] = useState(false),
    [error, fail] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => {
    const clear = () => {
      active.current?.abort()
      set(null)
    }
    window.addEventListener('pagehide', clear)
    return () => {
      window.removeEventListener('pagehide', clear)
      active.current?.abort()
    }
  }, [])
  const lookup = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (busy) return
    const form = e.currentTarget
    const key = String(new FormData(form).get('access') || '').trim()
    form.reset()
    if (!window.isSecureContext) {
      fail('请从本机地址或 HTTPS 页面查询。')
      return
    }
    if (!/^nk_[A-Za-z0-9_-]{12,250}$/.test(key)) {
      fail('请输入本站签发的 nk_ 访问密钥。')
      return
    }
    const controller = new AbortController()
    active.current = controller
    const timeout = setTimeout(() => controller.abort(), 10000)
    lock(true)
    fail('')
    try {
      const r = await fetch('/v1/usage', {
        method: 'GET',
        headers: { authorization: 'Bearer ' + key },
        mode: 'same-origin',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      })
      if (!r.ok) {
        fail(
          r.status === 401
            ? '密钥无效、已停用或已过期。'
            : r.status === 403
              ? '当前来源无权查询此密钥。'
              : '查询未完成，请稍后重试。',
        )
        return
      }
      const data = (await r.json()) as Usage
      if (data.currency !== 'USD' || !Array.isArray(data.windows)) throw Error()
      if (!controller.signal.aborted) set(data)
    } catch {
      fail('连接失败，请检查站点地址后重试。')
    } finally {
      clearTimeout(timeout)
      lock(false)
      active.current = null
    }
  }
  const windows = (items: Window[]) =>
    items.map((w) => (
      <MeterRow
        key={w.scope + w.period}
        title={(cycles[w.period] || w.period) + (w.scope === 'project_key' ? ' · 项目规定' : '')}
        m={w}
        sub={w.reset_ms ? '重置于 ' + stamp(w.reset_ms) : '不自动重置'}
      />
    ))
  return (
    <div className="quota-page content-stack">
      <div className="public-intro">
        <div>
          <small>API USAGE</small>
          <h1>密钥用量查询</h1>
          <p>查看单枚密钥的支出、在途预留和预算，不发起模型请求。</p>
        </div>
      </div>
      {!result ? (
        <Box
          title={
            <span className="row gap-2">
              <KeyRound size={18} />
              查询本站密钥
            </span>
          }
          sub={location.host}
        >
          <form className="stack live-pad" onSubmit={lookup} autoComplete="off">
            {session.demo && (
              <Hint tone="orange">本机演示仅使用本次启动后创建的演示密钥，请勿输入真实凭据。</Hint>
            )}
            <Input
              label="NiceAPI 访问密钥"
              name="access"
              type="password"
              autoComplete="off"
              placeholder="nk_…"
              maxLength={256}
              spellCheck={false}
              disabled={busy}
              required
            />
            {error && (
              <div role="alert">
                <Hint tone="red">{error}</Hint>
              </div>
            )}
            <B submit busy={busy} icon={Search} wide>
              查询用量
            </B>
            <div className="quota-guidance">
              <LockKeyhole size={15} />
              <span>请先核对域名。密钥只通过请求头发送给本站，提交即清空输入框，不写入浏览器存储。</span>
            </div>
          </form>
        </Box>
      ) : (
        <>
          <Box
            title={result.name}
            sub={result.prefix + '… · USD · ' + result.zone}
            action={
              <B
                variant="border"
                size="sm"
                icon={ArrowLeft}
                onClick={() => {
                  set(null)
                  fail('')
                }}
              >
                清除结果
              </B>
            }
          >
            <div className="stack live-pad" role="status">
              <div className="quota-total">
                <span>{cycles[result.period] || '当前'}已用</span>
                <b>{amount(result.spent)}</b>
                <small>预留 {amount(result.held)}</small>
              </div>
              <Pair k="当前周期上限" v={amount(result.limit)} />
              <Pair k="按密钥预算剩余" v={amount(result.remaining)} />
              <Pair k="有效期" v={result.expires ? stamp(result.expires, true) : '长期有效'} />
              {result.rotated && <Hint tone="orange">此密钥正在轮换，请在到期前切换到新密钥。</Hint>}
              <Hint>可调用额度还受项目预算、模型限制、套餐和钱包余额影响。时间按当前设备显示。</Hint>
            </div>
          </Box>
          {result.windows.length > 0 && (
            <Box title="密钥预算">
              <div className="stack live-pad">{windows(result.windows)}</div>
            </Box>
          )}
          {Object.keys(result.models).length > 0 && (
            <Box title="分模型上限">
              <div className="stack live-pad">
                {Object.entries(result.models).map(([name, m]) => (
                  <MeterRow key={name} title={name} m={m} sub={'上限 ' + amount(m.limit)} />
                ))}
              </div>
            </Box>
          )}
          {result.subscription && (
            <Box title="项目套餐">
              <div className="stack live-pad">
                {result.subscription.active ? (
                  <>
                    <Row
                      name="周期可用"
                      desc={'本期至 ' + stamp(result.subscription.cycle_end)}
                      side={<Label tone="green">{amount(result.subscription.available)}</Label>}
                    />
                    {windows(result.subscription.windows)}
                  </>
                ) : (
                  <Hint tone="orange">套餐已到期，项目暂停服务。</Hint>
                )}
              </div>
            </Box>
          )}
          <div className="quota-guidance">
            <ShieldCheck size={16} />
            离开页面会清除本次结果。
          </div>
        </>
      )}
      <B variant="border" onClick={() => go('docs')}>
        查看接入文档
      </B>
    </div>
  )
}
