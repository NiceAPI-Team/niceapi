import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  ListChecks,
  Code2,
  GitCompareArrows,
  SlidersHorizontal,
  Square,
  Trash2,
  ReceiptText,
  Route,
  Coins,
  X,
  LockKeyhole,
  KeyRound,
} from 'lucide-react'
import { api, errorText, headers, useSite } from './brain'
import {
  B,
  PageTitle,
  Box,
  CopyButton,
  IconBtn,
  Logo,
  Field,
  Hint,
  Select,
  Label,
  Empty,
  Toggle,
  Row,
  cx,
} from './ui'
import { Flow, Crystal, tilt } from './visual'
import { Input } from './common'
import { EndpointRows } from './connect'
import { policies, options, brand, type Model } from './data'
type Quote = {
  model: string
  price_version: number
  input_estimate: number
  price_window?: string
  route_reason?: string
  constraint?: { scope?: string } | null
  reserve: string
  available: string | null
  budget_ok: boolean
  route_available: boolean
  price_ok: boolean
  limit_ok: boolean
  redactions?: Record<string, number>
}
type Reply = {
  model: string
  text: string
  reasoning: string
  rid?: string
  error?: string
  tokens?: number
  ms?: number
  done?: boolean
}
type Turn = { id: string; prompt: string; answers: Reply[] }
type Chunk = {
  error?: { message?: string }
  choices?: { delta?: { content?: string; reasoning_content?: string }; message?: { content?: string } }[]
  usage?: { total_tokens: number }
}
const templates = [
  ['智能选路', 'NiceAPI 如何自动选择更快的线路？', Route],
  ['费用明细', '一次模型请求如何计费？', Coins],
  ['示例代码', '用 Python 写一个简单的 API 客户端。', Code2],
] as const
const decode = (id: string) => {
  try {
    return decodeURIComponent(id)
  } catch {
    return ''
  }
}
async function readSSE(resp: Response, update: (d: Chunk) => void) {
  if (!resp.body) throw Error('未收到响应正文')
  const data = resp.body.pipeThrough(new TextDecoderStream()).getReader()
  let part = ''
  try {
    for (;;) {
      const { value, done } = await data.read()
      if (done) break
      part += value
      const frames = part.split(/\r?\n\r?\n/)
      part = frames.pop() || ''
      for (const event of frames) {
        const payload = event
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n')
        if (!payload) continue
        if (payload === '[DONE]') return
        const chunk: Chunk = JSON.parse(payload)
        if (chunk.error) throw Error(chunk.error.message || '响应中断')
        update(chunk)
      }
    }
    throw Error('连接提前结束，请检查调用明细。')
  } finally {
    await data.cancel().catch(() => {})
  }
}
export function Play() {
  const { s, readOnly, current, inAdmin, pop, workspace, reload, target, note, switchProject } = useSite()
  const [selected, choose] = useState(decode(target)),
    [second, compare] = useState(''),
    [input, write] = useState(''),
    [key, setKey] = useState('')
  const [preference, route] = useState('default'),
    [limit, setLimit] = useState('512'),
    [cap, restrict] = useState(''),
    [temperature, temp] = useState(''),
    [stream, streaming] = useState(true)
  const [panel, config] = useState(false),
    [turns, history] = useState<Turn[]>([]),
    [busy, setBusy] = useState(false),
    [estimating, waiting] = useState(false),
    [quotes, quote] = useState<Quote[]>([])
  const ctrl = useRef<AbortController | null>(null),
    scroll = useRef<HTMLDivElement>(null),
    textarea = useRef<HTMLTextAreaElement>(null),
    stick = useRef(true)
  const keys = s.keys.filter(
    (k) => k.enabled && !k.revoked && (!k.expires || k.expires > Date.now()) && k.project === current?.id,
  )
  const active =
    keys.find((k) => k.id === key) ||
    (s.demo ? keys.find((k) => k.name === '工作台试用') : undefined) ||
    keys[0]
  const list = s.models.filter(
    (m) =>
      m.enabled &&
      m.kind === 'chat' &&
      m.available !== false &&
      (!active?.models.length || active.models.includes(m.id)) &&
      (!current?.rules.models.length || current.rules.models.includes(m.id)),
  )
  const m = list.find((x) => x.id === selected) || list[0]
  const others = list.filter((x) => x.id !== m?.id),
    twin = others.find((x) => x.id === second)
  const chosen = twin ? [m, twin] : [m],
    max = twin ? Math.min(twin.maxOutput, m.maxOutput) : m?.maxOutput
  const preferences = Object.fromEntries(
    (m?.routingPreferences || [])
      .filter((p) => !twin || twin.routingPreferences.includes(p))
      .map((p) => [p, policies[p]]),
  )
  const policy = preferences[preference] ? preference : 'default'
  const currentLimit = Math.min(Number(limit), max || 512)
  const locked = busy || estimating
  useEffect(
    () => () => {
      ctrl.current?.abort()
    },
    [],
  )
  useEffect(() => {
    quote([])
  }, [input, limit, cap, temperature, policy, stream, m?.id, twin?.id, active?.id])
  useEffect(() => {
    if (scroll.current && stick.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [turns])
  useEffect(() => {
    if (!panel) return
    const hide = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.pick-pop')) config(false)
    }
    window.addEventListener('keydown', hide)
    return () => window.removeEventListener('keydown', hide)
  }, [panel])
  const prepare = (model: Model, prompt: string) => {
    const past = turns.slice(-12).flatMap((t) => {
      const r = t.answers.find((a) => a.model === model.id)
      return r?.done && !r.error && r.text
        ? [
            { role: 'user', content: t.prompt },
            { role: 'assistant', content: r.text },
          ]
        : []
    })
    const request = {
      model: model.id,
      stream,
      max_tokens: currentLimit,
      ...(temperature !== '' ? { temperature: Number(temperature) } : {}),
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      messages: [...past, { role: 'user', content: prompt }],
    }
    return { project: s.project, key: active?.id, request }
  }
  const guards = (model: Model, quote?: Quote): Record<string, string> => ({
    'x-niceapi-preference': policy,
    'x-niceapi-price-version': String(quote?.price_version || model.priceId),
    ...(quote?.price_window ? { 'x-niceapi-price-window': quote.price_window } : {}),
    ...(cap.trim() ? { 'x-niceapi-max-usd': cap.trim() } : {}),
  })
  const issue = (q: Quote) =>
    !q.price_ok
      ? '价格已更新，请刷新'
      : !q.limit_ok
        ? '超过单次预留上限'
        : !q.budget_ok
          ? q.constraint?.scope === 'project'
            ? '项目预算不足'
            : '可用额度不足'
          : !q.route_available
            ? q.route_reason || '暂无可用线路'
            : ''
  const blocked = quotes.find((q) => issue(q))
  const validSettings = () => {
    if (!Number.isInteger(currentLimit) || currentLimit < 1) return '请填写有效的输出上限'
    if (cap.trim() && !/^(0|[1-9]\d{0,6})(\.\d{1,9})?$/.test(cap.trim()))
      return '单次预留上限需为非负美元金额，最多 9 位小数'
    if (
      temperature !== '' &&
      (!Number.isFinite(Number(temperature)) || Number(temperature) < 0 || Number(temperature) > 2)
    )
      return '温度范围为 0 到 2'
    return ''
  }
  const inspect = async () => {
    if (!input.trim() || !active || !m || locked) return
    const msg = validSettings()
    if (msg) return note(msg, true)
    quote([])
    waiting(true)
    try {
      quote(
        await Promise.all(
          chosen.map((model) =>
            api<Quote>('play/estimate', prepare(model, input.trim()), undefined, guards(model)),
          ),
        ),
      )
    } catch (e) {
      note(errorText(e), true)
    } finally {
      waiting(false)
    }
  }
  async function send() {
    const prompt = input.trim()
    if (!prompt || !active || !m || locked || ctrl.current) return
    const msg = validSettings() || (blocked ? issue(blocked) : '')
    if (msg) return note(msg, true)
    const controller = new AbortController()
    ctrl.current = controller
    stick.current = true
    const turn = {
      id: crypto.randomUUID(),
      prompt,
      answers: chosen.map((model) => ({ model: model.id, text: '', reasoning: '' })),
    }
    setBusy(true)
    write('')
    quote([])
    history((v) => [...v.slice(-39), turn])
    const update = (i: number, data: Partial<Reply>) =>
      history((prev) =>
        prev.map((t) =>
          t.id === turn.id
            ? { ...t, answers: t.answers.map((r, j) => (i === j ? { ...r, ...data } : r)) }
            : t,
        ),
      )
    try {
      await Promise.all(
        chosen.map(async (model, i) => {
          const start = performance.now()
          let text = '',
            thoughts = '',
            tokens = 0,
            first = 0
          try {
            const quoted = quotes.find((v) => v.model === model.id)
            const resp = await fetch('/api/play', {
              method: 'POST',
              headers: {
                ...headers(),
                ...guards(model, quoted),
                'idempotency-key': turn.id + '-' + i,
              },
              body: JSON.stringify(prepare(model, prompt)),
              signal: controller.signal,
            })
            update(i, { rid: resp.headers.get('x-request-id') || undefined })
            if (!resp.ok) {
              const err = await resp.json()
              throw Error(err.error?.message || '请求失败')
            }
            const apply = (v: Chunk) => {
              const piece = v.choices?.[0]
              text += piece?.delta?.content || piece?.message?.content || ''
              thoughts += piece?.delta?.reasoning_content || ''
              if (v.usage) tokens = v.usage.total_tokens
              if (!first && (text || thoughts)) first = Math.round(performance.now() - start)
              update(i, { text, reasoning: thoughts, tokens, ms: first })
            }
            if (stream) await readSSE(resp, apply)
            else apply(await resp.json())
            update(i, { done: true })
          } catch (e) {
            update(i, { error: controller.signal.aborted ? '已停止生成' : errorText(e), done: true })
          }
        }),
      )
    } finally {
      ctrl.current = null
      setBusy(false)
      void reload().catch((e) => note(errorText(e), true))
    }
  }
  const prefs = !Object.keys(preferences).length ? null : (
    <Select
      label="路由偏好"
      value={policy}
      options={{ default: '跟随平台', ...preferences }}
      onChange={route}
      disabled={locked || !Object.keys(preferences).length}
      className="route-choice"
      details={{
        default: '沿用模型当前策略',
        adaptive: '综合首字耗时、吞吐和成功率',
        latency: '优先更快开始回答',
        throughput: '优先持续生成速度',
        economy: '按上游采购费用优选',
      }}
    />
  )
  if (readOnly)
    return (
      <Empty
        icon={LockKeyhole}
        title="当前身份仅能查看用量"
        action={<B onClick={() => workspace('logs')}>查看用量</B>}
      />
    )
  return (
    <>
      <PageTitle
        title={inAdmin ? '模型测试' : '模型体验'}
        action={
          <>
            {inAdmin && (
              <Select
                label="测试项目"
                value={s.project}
                options={options(s.projects)}
                disabled={locked}
                onChange={(v) => {
                  switchProject(v)
                  history([])
                }}
              />
            )}
            {!readOnly && (
              <B icon={Code2} variant="border" disabled={locked} onClick={() => workspace('lab')}>
                接口调试
              </B>
            )}
            {!readOnly && (
              <B icon={ListChecks} variant="border" disabled={locked} onClick={() => workspace('batch')}>
                批处理
              </B>
            )}
            <B icon={SlidersHorizontal} variant="border" onClick={() => config(!panel)}>
              调用设置
            </B>
          </>
        }
      />
      {!active ? (
        <Empty
          icon={KeyRound}
          title="请先创建一枚可用密钥"
          detail="体验请求会计入真实项目用量，密钥本身不会发送给浏览器。"
          action={<B onClick={() => pop('key')}>创建密钥</B>}
        />
      ) : !m ? (
        <Empty
          title="暂无可用的对话模型"
          action={<B onClick={() => workspace(inAdmin ? 'models' : 'keys')}>查看配置</B>}
        />
      ) : (
        <div className={cx('play-room', panel && 'config-open')}>
          <Box extra="chat">
            <div className="chat-head">
              <div className="model-select">
                <Logo name={m.logo} size={22} />
                <Select
                  label="主模型"
                  value={m.id}
                  options={options(list)}
                  onChange={choose}
                  disabled={locked}
                />
              </div>
              {twin ? (
                <div className="model-select second-model">
                  <Logo name={twin.logo} size={21} />
                  <Select
                    label="对比模型"
                    value={twin.id}
                    options={options(others)}
                    onChange={compare}
                    disabled={locked}
                  />
                  <IconBtn
                    label="退出对比"
                    icon={X}
                    onClick={() => {
                      if (!locked) compare('')
                    }}
                  />
                </div>
              ) : (
                others.length > 0 && (
                  <B
                    icon={GitCompareArrows}
                    size="sm"
                    variant="soft"
                    disabled={locked}
                    onClick={() => compare(others[0].id)}
                  >
                    对比
                  </B>
                )
              )}
              <IconBtn
                label="清空对话"
                className="clear-chat"
                icon={Trash2}
                onClick={() => {
                  if (!locked) {
                    history([])
                    quote([])
                  }
                }}
              />
            </div>
            <div
              className="chat-scroll"
              ref={scroll}
              onScroll={(e) => {
                const t = e.currentTarget
                stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 92
              }}
              aria-live="polite"
            >
              {!turns.length ? (
                <div className="play-intro">
                  <div className="play-art" {...tilt()}>
                    <Flow compact />
                    <Crystal />
                  </div>
                  <h2>{twin ? '同一个问题，两种回答。' : '想从哪里开始？'}</h2>
                  <p>
                    {twin ? m.id + ' 与 ' + twin.id + ' 将分别计费。' : '选择下方的话题，或输入自己的问题。'}
                  </p>
                  <div className="starter-ideas">
                    {templates.map(([text, prompt, I]) => (
                      <button
                        key={text}
                        onClick={() => {
                          write(prompt)
                          textarea.current?.focus()
                        }}
                      >
                        <I size={16} />
                        {text}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="turns">
                  {turns.map((t) => (
                    <div className="turn" key={t.id}>
                      <div className="my-question">{t.prompt}</div>
                      <div className={cx('responses', t.answers.length > 1 && 'twins')}>
                        {t.answers.map((a) => (
                          <div key={a.model} className="response">
                            <div className="row gap-2">
                              <Logo name={brand(a.model)} size={21} />
                              <b>{a.model}</b>
                            </div>
                            {a.reasoning && (
                              <details className="live-detail">
                                <summary>推理摘要</summary>
                                <div className="prose-output">{a.reasoning}</div>
                              </details>
                            )}
                            <div className="prose-output">
                              {a.text}
                              {!a.done && <i />}
                            </div>
                            {a.error && <Hint tone="orange">{a.error}</Hint>}
                            {a.done && (
                              <div className="response-tools">
                                {!!a.ms && <span>{a.ms} ms</span>}
                                {!!a.tokens && <span>{a.tokens} tokens</span>}
                                {a.rid && (
                                  <button onClick={() => pop('receipt', a.rid)}>
                                    <ReceiptText size={14} />
                                    查看明细
                                  </button>
                                )}
                                {a.text && <CopyButton text={a.text} />}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="composer-wrap">
              {quotes.map((q) => (
                <div className="quote-info" key={q.model}>
                  <span>
                    {q.model} · 预留上限 ${q.reserve}
                  </span>
                  <Label tone={issue(q) ? 'orange' : 'green'}>
                    {issue(q) ||
                      '输入约 ' +
                        q.input_estimate +
                        ' tokens · #' +
                        q.price_version +
                        (q.price_window === 'peak' ? ' 高峰' : q.price_window ? ' 低峰' : '')}
                  </Label>
                </div>
              ))}
              <div className="composer">
                <textarea
                  aria-label="输入消息"
                  ref={textarea}
                  rows={2}
                  value={input}
                  onChange={(e) => write(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void send()
                    }
                  }}
                  placeholder="输入消息，按 Enter 发送，Shift + Enter 换行…"
                />
                <div className="actions-row">
                  {prefs}
                  <button className="fixed-route" disabled={!input.trim() || locked} onClick={inspect}>
                    <Coins size={15} />
                    {estimating ? '预估中' : '预估费用'}
                  </button>
                  <button
                    aria-label={busy ? '停止生成' : '发送消息'}
                    className="send-btn"
                    disabled={!busy && (!input.trim() || estimating || !!blocked)}
                    onClick={() => (busy ? ctrl.current?.abort() : void send())}
                  >
                    {busy ? <Square size={15} /> : <ArrowUp size={19} />}
                  </button>
                </div>
              </div>
              <div className="chat-note">
                <LockKeyhole size={12} />
                {s.demo ? '本机模拟上游，仅产生演示账单' : '仅本页保留对话，按实际用量结算'} · {active.name}
              </div>
            </div>
          </Box>
          {panel && (
            <>
              <button className="chat-scrim" aria-label="关闭设置" onClick={() => config(false)} />
              <Box extra="play-side">
                <div className="chat-settings stack">
                  <div className="row justify-between">
                    <h3>调用设置</h3>
                    <IconBtn icon={X} label="收起调用设置" onClick={() => config(false)} />
                  </div>
                  <Field label="访问密钥">
                    <Select
                      label="访问密钥"
                      value={active.id}
                      disabled={locked}
                      options={options(keys)}
                      onChange={(v) => {
                        setKey(v)
                        history([])
                      }}
                    />
                  </Field>
                  <Input
                    label="最大输出 tokens"
                    type="number"
                    min={1}
                    max={max}
                    v={Math.min(Number(limit), max)}
                    disabled={locked}
                    change={setLimit}
                    hint={'模型上限 ' + max}
                  />
                  <Input
                    label="温度"
                    v={temperature}
                    disabled={locked}
                    type="number"
                    step={0.1}
                    min={0}
                    max={2}
                    placeholder="跟随模型"
                    change={temp}
                  />
                  <Input
                    label="单次预留上限 · USD"
                    v={cap}
                    inputMode="decimal"
                    change={restrict}
                    disabled={locked}
                    placeholder="留空不限"
                    hint="对比时每个模型单独受限。"
                  />
                  <Row
                    name="流式输出"
                    side={<Toggle label="流式输出" disabled={locked} on={stream} change={streaming} />}
                  />
                  <details className="live-detail">
                    <summary>复制接入信息</summary>
                    <EndpointRows model={m} />
                  </details>
                  <Hint>切换密钥会清空当前对话。每次发送最多带上该模型最近 12 轮上下文。</Hint>
                </div>
              </Box>
            </>
          )}
        </div>
      )}
    </>
  )
}
