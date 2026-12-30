import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  ListChecks,
  FileSearch,
  Code2,
  GitCompareArrows,
  SlidersHorizontal,
  Square,
  Archive,
  NotebookPen,
  Maximize2,
  Minimize2,
  Undo2,
  Paperclip,
  PencilLine,
  History,
  MessageSquarePlus,
  Check,
  Settings2,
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
  agreement?: import('./data').Agreement | null
  agreement_version: number
  model: string
  price_version: number
  input_estimate: number
  price_window?: string
  route_reason?: string
  constraint?: { scope?: string } | null
  reserve: string
  available: string | null
  budget_ok: boolean
  session_route?: string | null
  capacity_reason?: string | null
  route_available: boolean
  price_ok: boolean
  limit_ok: boolean
  redactions?: Record<string, number>
}
import { StudioLibrary } from './studio-library'
import { ReplyText } from './reply'
import type { Turn, Reply, Thread, Recipe } from './conversations'
type Piece = { content?: string; reasoning_content?: string; reasoning?: string; refusal?: string }
type Chunk = {
  error?: { message?: string }
  choices?: { delta?: Piece; message?: Piece }[]
  usage?: { total_tokens: number; completion_tokens?: number }
}
type Pane = 'settings' | 'history' | 'prompts'
type Media = { url: string; name: string }
const modes = [
  ['history', '会话', History],
  ['prompts', '提示词', NotebookPen],
  ['settings', '参数', Settings2],
] as const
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
  const [selected, choose] = useState(decode(target.split('~')[0])),
    [second, compare] = useState(decode(target.split('~')[1] || '')),
    [input, write] = useState(''),
    [key, setKey] = useState('')
  const [preference, route] = useState('default'),
    [limit, setLimit] = useState('512'),
    [cap, restrict] = useState(''),
    [temperature, temp] = useState(''),
    [stream, streaming] = useState(true)
  const [system, setSystem] = useState(''),
    [depth, setDepth] = useState('8'),
    [topP, setTopP] = useState('')
  const [pane, setPane] = useState<Pane>('prompts'),
    [focus, enlarge] = useState(false),
    [ctrlSend, setCtrlSend] = useState(false),
    [preflight, setPreflight] = useState(false)
  const [media, attach] = useState<Media>(),
    [processing, processingFile] = useState(false)
  const [undo, setUndo] = useState<{
    turns: Turn[]
    input: string
    system: string
    media?: Media
    model: string
    twin: string
  }>()
  const file = useRef<HTMLInputElement>(null)
  const conversation = useRef('')
  const [panel, config] = useState(() => matchMedia('(min-width:1380px)').matches && !target.includes('~')),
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
  const accepts = (k: (typeof keys)[number]) =>
    [selected, second].filter(Boolean).every((id) => !k.models.length || k.models.includes(id))
  const active =
    keys.find((k) => k.id === key) ||
    (s.demo ? keys.find((k) => k.name === '工作台试用' && accepts(k)) : undefined) ||
    keys.find(accepts) ||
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
  const canStream = chosen.every((x) => !x?.blocked?.includes('stream'))
  const isStream = stream && canStream
  const vision = chosen.every((x) => x?.card?.vision && !x?.blocked?.includes('vision'))
  const locked = busy || estimating || processing
  const open = (p: Pane) => {
    setPane(p)
    config(true)
  }
  useEffect(() => {
    conversation.current = ''
  }, [active?.id, s.project])
  const sessionHeader = (): Record<string, string> => {
    if (Number(depth) <= 0) return {}
    conversation.current ||= crypto.randomUUID()
    return { 'x-niceapi-session': conversation.current }
  }
  const remember = () => {
    if (turns.length || input || system || media)
      setUndo({ turns, input, system, media, model: m?.id || '', twin: twin?.id || '' })
  }
  const focusInput = () => requestAnimationFrame(() => textarea.current?.focus())
  const fresh = () => {
    if (locked) return
    remember()
    conversation.current = ''
    history([])
    write('')
    setSystem('')
    attach(undefined)
    quote([])
    focusInput()
  }
  const revert = () => {
    if (locked || !undo) return
    conversation.current = ''
    history(undo.turns)
    write(undo.input)
    setSystem(undo.system)
    attach(undo.media)
    choose(undo.model)
    compare(undo.twin)
    setUndo(undefined)
    quote([])
  }
  const edit = (idx: number) => {
    if (locked) return
    remember()
    history(turns.slice(0, idx))
    write(turns[idx].prompt)
    attach(undefined)
    quote([])
    focusInput()
    if (turns[idx].image) note('请重新选择需要的图片。')
  }
  const apply = (r: Recipe) => {
    if (locked) return
    setSystem(r.instruction)
    if (r.prompt) write(r.prompt)
    if (matchMedia('(max-width:1120px)').matches) config(false)
    focusInput()
  }
  const restore = (t: Thread) => {
    if (locked) return
    if (!t.models.length || !t.models.every((id) => list.some((x) => x.id === id)))
      return note('当前密钥无法使用这份收藏的模型，请先切换密钥。', true)
    remember()
    conversation.current = ''
    history(t.turns)
    write('')
    setSystem('')
    attach(undefined)
    choose(t.models[0])
    compare(t.models[1] || '')
    if (matchMedia('(max-width:1120px)').matches) config(false)
    stick.current = true
    focusInput()
  }
  const upload = async (f: File | undefined) => {
    if (!f || locked || !vision) return
    if (
      !['image/jpeg', 'image/png', 'image/webp'].includes(f.type) ||
      !f.size ||
      f.size > Math.min(1024 * 1024, s.maxBody * 0.68)
    )
      return note('请选择不超过 1 MiB 且符合站点大小限制的 PNG、JPEG 或 WebP 图片。', true)
    processingFile(true)
    try {
      const url = await new Promise<string>((ok, bad) => {
        const reader = new FileReader()
        reader.onload = () => ok(String(reader.result))
        reader.onerror = bad
        reader.readAsDataURL(f)
      })
      const img = new Image()
      img.src = url
      await img.decode()
      if (img.width * img.height > 16_000_000) throw Error('图片过大')
      attach({ url, name: f.name })
    } catch {
      note('图片无法读取或超过 1600 万像素。', true)
    } finally {
      processingFile(false)
    }
  }
  useEffect(
    () => () => {
      ctrl.current?.abort()
    },
    [],
  )
  useEffect(() => {
    quote([])
  }, [
    input,
    limit,
    cap,
    temperature,
    policy,
    isStream,
    m?.id,
    twin?.id,
    active?.id,
    system,
    depth,
    topP,
    media,
  ])
  useEffect(() => {
    const el = textarea.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 169) + 'px'
  }, [input, m?.id, focus, panel])
  useEffect(() => {
    if (!focus) return
    const old = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = old
    }
  }, [focus])
  useEffect(() => {
    if (scroll.current && stick.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [turns])
  useEffect(() => {
    const action = (e: KeyboardEvent) => {
      if (document.querySelector('.pick-pop,[role=dialog]') || e.isComposing) return
      if (e.key === 'Escape') {
        if (focus) enlarge(false)
        else if (panel) config(false)
      }
      if (e.altKey && !e.ctrlKey && ['n', 'p', 'h'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        if (e.key.toLowerCase() === 'n') fresh()
        else open(e.key.toLowerCase() === 'p' ? 'prompts' : 'history')
      }
    }
    window.addEventListener('keydown', action)
    return () => window.removeEventListener('keydown', action)
  })
  const prepare = (model: Model, prompt: string) => {
    const past = (+depth ? turns.slice(-Number(depth)) : []).flatMap((t) => {
      if (t.image) return []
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
      stream: isStream,
      max_tokens: currentLimit,
      ...(topP !== '' ? { top_p: Number(topP) } : {}),
      ...(temperature !== '' ? { temperature: Number(temperature) } : {}),
      ...(isStream ? { stream_options: { include_usage: true } } : {}),
      messages: [
        ...(system.trim() ? [{ role: 'system', content: system.trim() }] : []),
        ...past,
        {
          role: 'user',
          content: media
            ? [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: media.url } },
              ]
            : prompt,
        },
      ],
    }
    return { project: s.project, key: active?.id, request }
  }
  const guards = (model: Model, quote?: Quote): Record<string, string> => ({
    ...sessionHeader(),
    'x-niceapi-preference': policy,
    'x-niceapi-price-version': String(quote?.price_version || model.priceId),
    ...(quote || s.user?.role !== 'admin'
      ? {
          'x-niceapi-agreement-version': String(
            quote?.agreement_version ?? model.applied.agreement?.version ?? 0,
          ),
        }
      : {}),
    ...(quote?.price_window ? { 'x-niceapi-price-window': quote.price_window } : {}),
    ...(cap.trim() ? { 'x-niceapi-max-usd': cap.trim() } : {}),
  })
  const issue = (q: Quote) =>
    !q.price_ok
      ? '价格已更新，请刷新'
      : !q.limit_ok
        ? '超过单次预留上限'
        : q.capacity_reason
          ? q.capacity_reason
          : !q.budget_ok
            ? q.constraint?.scope === 'project'
              ? '项目预算不足'
              : '可用额度不足'
            : !q.route_available
              ? q.route_reason || '暂无可用线路'
              : ''
  const blocked = quotes.find((q) => issue(q))
  const validSettings = () => {
    if ((selected && selected !== m?.id) || (second && !twin)) return '模型不可用，请先核对实际选择'
    if (media && !vision) return '当前模型未声明支持图片，请移除附件或切换模型'
    if (topP !== '' && (!Number.isFinite(+topP) || +topP < 0 || +topP > 1)) return 'Top P 范围为 0 到 1'
    if (depth === '' || !Number.isInteger(+depth) || +depth < 0 || +depth > 30)
      return '请选择 0 至 30 轮上下文'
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
    if (preflight && !quotes.length) {
      await inspect()
      return
    }
    const controller = new AbortController()
    ctrl.current = controller
    stick.current = true
    const turn = {
      id: crypto.randomUUID(),
      prompt,
      image: !!media,
      answers: chosen.map((model) => ({ model: model.id, text: '', reasoning: '' })),
    }
    setBusy(true)
    write('')
    attach(undefined)
    setUndo(undefined)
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
            first = 0,
            generated = 0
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
              const d = piece?.delta || piece?.message
              text += d?.content || d?.refusal || ''
              thoughts += d?.reasoning_content || d?.reasoning || ''
              if (v.usage) {
                tokens = v.usage.total_tokens
                generated = v.usage.completion_tokens || 0
              }
              if (!first && (text || thoughts) && isStream)
                first = Math.max(1, Math.round(performance.now() - start))
              update(i, { text, reasoning: thoughts, tokens, ms: first })
            }
            if (isStream) await readSSE(resp, apply)
            else apply(await resp.json())
            const duration = Math.round(performance.now() - start)
            const speed =
              first && duration - first >= 50 && generated > 1
                ? Math.round(((generated - 1) * 1000) / (duration - first))
                : undefined
            update(i, { done: true, duration, speed })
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
            {!readOnly && current?.rules.protection?.documents && (
              <B
                icon={FileSearch}
                variant="border"
                disabled={locked}
                onClick={() => workspace('batch/library')}
              >
                文档检索
              </B>
            )}
            <B
              icon={SlidersHorizontal}
              variant={panel && pane === 'settings' ? 'soft' : 'border'}
              onClick={() => (panel && pane === 'settings' ? config(false) : open('settings'))}
            >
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
        <div className={cx('play-room', 'studio', panel && 'config-open', focus && 'studio-focus')}>
          <Box extra="chat">
            <div className="chat-head">
              <div className="model-select">
                <Logo name={m.logo} size={22} />
                <Select
                  label="主模型"
                  value={m.id}
                  options={options(list)}
                  onChange={(id) => {
                    if (second === id) compare(m.id)
                    choose(id)
                  }}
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
              <div className="studio-head-tools">
                <IconBtn
                  label="新对话 · Alt + N"
                  size={17}
                  icon={MessageSquarePlus}
                  disabled={locked}
                  onClick={fresh}
                />
                <IconBtn
                  label="本机收藏 · Alt + H"
                  size={17}
                  icon={Archive}
                  onClick={() => open('history')}
                />
                <IconBtn
                  label={focus ? '退出专注' : '专注模式'}
                  size={17}
                  icon={focus ? Minimize2 : Maximize2}
                  onClick={() => enlarge(!focus)}
                />
              </div>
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
              {((selected && selected !== m.id) || (second && !twin)) && (
                <div className="studio-missing">
                  <Hint tone="orange">
                    选定模型不在当前密钥范围。请核对实际模型或切换密钥。
                    <button
                      className="text-action"
                      onClick={() => {
                        choose(m.id)
                        compare(twin?.id || '')
                      }}
                    >
                      使用当前选择
                    </button>
                  </Hint>
                </div>
              )}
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
                    {system && (
                      <button onClick={() => open('settings')}>
                        <NotebookPen size={16} />
                        已设指令
                      </button>
                    )}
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
                  {turns.map((t, idx) => (
                    <div className="turn" key={t.id}>
                      <div className="studio-question">
                        <IconBtn
                          label="编辑并从此处继续"
                          size={15}
                          disabled={locked}
                          icon={PencilLine}
                          onClick={() => edit(idx)}
                        />
                        <div className="my-question">
                          {t.image && <small>图片仅用于本轮 · </small>}
                          {t.prompt}
                        </div>
                      </div>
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
                            {a.done ? (
                              <ReplyText text={a.text} />
                            ) : (
                              <div className="prose-output">
                                {a.text}
                                <i />
                              </div>
                            )}
                            {a.error && <Hint tone="orange">{a.error}</Hint>}
                            {a.done && (
                              <div className="response-tools">
                                {!!a.ms && <span>首字 {a.ms} ms</span>}
                                {!!a.speed && <span>{a.speed} t/s</span>}
                                {!!a.duration && <span>{(a.duration / 1000).toFixed(2)} 秒</span>}
                                {!!a.tokens && <span>{a.tokens} tokens</span>}
                                {a.rid && (
                                  <button onClick={() => pop('receipt', a.rid)}>
                                    <ReceiptText size={14} />
                                    查看明细
                                  </button>
                                )}
                                {a.text && <CopyButton text={a.text} />}
                                {a.text && t.answers.length > 1 && list.some((x) => x.id === a.model) && (
                                  <button
                                    disabled={locked}
                                    onClick={() => {
                                      choose(a.model)
                                      compare('')
                                      focusInput()
                                    }}
                                  >
                                    沿用此模型
                                  </button>
                                )}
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
              {undo && (
                <div className="studio-undo">
                  未发送前可以恢复上一份对话
                  <button onClick={revert}>
                    <Undo2 size={13} />
                    恢复
                  </button>
                  <button aria-label="放弃恢复" onClick={() => setUndo(undefined)}>
                    <X size={14} />
                  </button>
                </div>
              )}
              {quotes.map((q) => (
                <div className="quote-info" key={q.model}>
                  <span>
                    {q.model}
                    {q.agreement ? ' · ' + q.agreement.label + ' ' + q.agreement.bps / 100 + '%' : ''} ·
                    预留上限 ${q.reserve}
                    {q.session_route &&
                      !issue(q) &&
                      (['optimal', 'reused'].includes(q.session_route)
                        ? ' · 预计沿用线路'
                        : q.session_route === 'new'
                          ? ''
                          : ' · 重新选路')}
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
                {(system || media) && (
                  <div className="studio-attachments">
                    {system && (
                      <span>
                        <button title={system} onClick={() => open('settings')}>
                          <NotebookPen size={14} />
                          {system.slice(0, 24)}
                        </button>
                        <button disabled={locked} aria-label="移除系统指令" onClick={() => setSystem('')}>
                          <X size={13} />
                        </button>
                      </span>
                    )}
                    {media && (
                      <span>
                        <img src={media.url} width={26} height={26} alt="本轮图片" />
                        {media.name.slice(0, 32)}
                        <button aria-label="移除图片" onClick={() => attach(undefined)}>
                          <X size={13} />
                        </button>
                      </span>
                    )}
                  </div>
                )}
                <textarea
                  aria-label="输入消息"
                  readOnly={estimating}
                  onPaste={(e) => {
                    if (vision && e.clipboardData.files[0]) {
                      e.preventDefault()
                      void upload(e.clipboardData.files[0])
                    }
                  }}
                  ref={textarea}
                  rows={2}
                  value={input}
                  onChange={(e) => write(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      (!ctrlSend || e.ctrlKey || e.metaKey) &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault()
                      void send()
                    }
                  }}
                  placeholder={
                    ctrlSend ? '输入消息，Ctrl + Enter 发送…' : '输入消息，按 Enter 发送，Shift + Enter 换行…'
                  }
                />
                <div className="actions-row">
                  <IconBtn
                    size={17}
                    icon={NotebookPen}
                    label="提示词 · Alt + P"
                    onClick={() => open('prompts')}
                  />
                  {vision && (
                    <>
                      <input
                        type="file"
                        accept="image/png,image/webp,image/jpeg"
                        ref={file}
                        hidden
                        onChange={(e) => {
                          void upload(e.target.files?.[0])
                          e.target.value = ''
                        }}
                      />
                      <IconBtn
                        label="添加图片"
                        size={17}
                        icon={Paperclip}
                        disabled={locked}
                        onClick={() => file.current?.click()}
                      />
                    </>
                  )}
                  {prefs}
                  <button className="fixed-route" disabled={!input.trim() || locked} onClick={inspect}>
                    <Coins size={15} />
                    {estimating ? '预估中' : '预估费用'}
                  </button>
                  <button
                    aria-label={busy ? '停止生成' : preflight && !quotes.length ? '发送前预估' : '发送消息'}
                    className="send-btn"
                    disabled={
                      !busy &&
                      (!input.trim() ||
                        locked ||
                        !!blocked ||
                        !!((selected && selected !== m.id) || (second && !twin)))
                    }
                    onClick={() => (busy ? ctrl.current?.abort() : void send())}
                  >
                    {busy ? (
                      <Square size={15} />
                    ) : preflight ? (
                      quotes.length ? (
                        <Check size={17} />
                      ) : (
                        <Coins size={17} />
                      )
                    ) : (
                      <ArrowUp size={19} />
                    )}
                  </button>
                </div>
              </div>
              <div className="chat-note">
                <LockKeyhole size={12} />
                {s.demo ? '本机模拟上游' : '按实际用量结算'} · {active.name} ·{' '}
                {+depth ? '最近 ' + depth + ' 轮' : '单轮对话'}
                {preflight ? ' · 先预估再发送' : ''}
              </div>
            </div>
          </Box>
          {panel && (
            <>
              <button className="chat-scrim" aria-label="关闭设置" onClick={() => config(false)} />
              <Box extra="play-side">
                <div className="studio-tabs">
                  {modes.map(([mode, label, I]) => (
                    <button key={mode} aria-pressed={pane === mode} onClick={() => setPane(mode)}>
                      <I size={15} />
                      {label}
                    </button>
                  ))}
                  <IconBtn icon={X} size={15} label="收起调用设置" onClick={() => config(false)} />
                </div>
                <section className="studio-side-scroll">
                  {pane === 'settings' ? (
                    <div className="chat-settings stack">
                      <Field label="访问密钥">
                        <Select
                          label="访问密钥"
                          value={active.id}
                          disabled={locked}
                          options={options(keys)}
                          onChange={(v) => {
                            setKey(v)
                            history([])
                            setUndo(undefined)
                            write('')
                            attach(undefined)
                            setSystem('')
                            compare('')
                            choose('')
                          }}
                        />
                      </Field>
                      <div className="studio-field-pair">
                        <Input
                          label="保留轮数"
                          type="number"
                          min="0"
                          max="30"
                          disabled={locked}
                          v={depth}
                          change={setDepth}
                          hint="0 为单轮"
                        />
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
                      </div>
                      <div className="studio-field-pair">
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
                          label="Top P"
                          type="number"
                          step="0.05"
                          min={0}
                          max={1}
                          placeholder="跟随模型"
                          v={topP}
                          disabled={locked}
                          change={setTopP}
                        />
                      </div>
                      <Field label="系统指令">
                        <textarea
                          aria-label="系统指令"
                          className="entry"
                          maxLength={8192}
                          rows={4}
                          value={system}
                          placeholder="设置回答语气、格式和任务边界…"
                          onChange={(e) => setSystem(e.target.value)}
                          disabled={locked}
                        />
                      </Field>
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
                        side={
                          <Toggle
                            label="流式输出"
                            disabled={locked || !canStream}
                            on={isStream}
                            change={streaming}
                          />
                        }
                      />
                      <Row
                        name="发送前先预估"
                        desc="按发送键先试算，再按一次确认。"
                        side={
                          <Toggle
                            label="发送前先预估"
                            on={preflight}
                            change={setPreflight}
                            disabled={locked}
                          />
                        }
                      />
                      <Row
                        name="用 Ctrl + Enter 发送"
                        side={
                          <Toggle
                            label="用 Ctrl + Enter 发送"
                            on={ctrlSend}
                            change={setCtrlSend}
                            disabled={locked}
                          />
                        }
                      />
                      <details className="live-detail">
                        <summary>复制接入信息</summary>
                        <EndpointRows model={m} />
                      </details>

                      <Hint>
                        切换密钥会清空当前对话。图片只在当前轮发送，含图轮次不会作为后续上下文。对话默认不存档。
                      </Hint>
                    </div>
                  ) : (
                    <StudioLibrary
                      key={pane}
                      tab={pane}
                      turns={turns}
                      locked={locked}
                      modelIds={chosen.map((x) => x.id)}
                      instruction={system}
                      prompt={input}
                      start={fresh}
                      restore={restore}
                      apply={apply}
                    />
                  )}
                </section>
              </Box>
            </>
          )}
        </div>
      )}
    </>
  )
}
