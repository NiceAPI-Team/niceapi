import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Braces, Download, FileUp, Play, RefreshCw, RotateCcw, ShieldCheck, Square } from 'lucide-react'
import { useAction, useSite } from './brain'
import { B, Box, CopyButton, Empty, Field, Hint, Label, Pair, PageTitle, Row, Select } from './ui'
import { EndpointRows } from './connect'
import { kinds } from './data'
import { AuthorizedTool, type AccessClient } from './tool-access'
import {
  endpointPath,
  endpoints,
  example,
  formEndpoint,
  parseBody,
  withFiles,
  type CatalogEntry,
} from './lab-requests'

const RealtimeClient = lazy(() => import('./realtime-client'))
async function connect(client: AccessClient) {
  const [usage, models] = await Promise.all([
    client.http<{ name: string }>('usage'),
    client.http<{ data: CatalogEntry[] }>('models'),
  ])
  return { client, name: usage.name, models: models.data.filter((m) => m.kind !== 'realtime') }
}
type LabClient = Awaited<ReturnType<typeof connect>>
type Quote = {
  agreement?: import('./data').Agreement | null
  agreement_version: number
  capacity_reason?: string | null
  capacity_ok?: boolean
  conversions?: string[]
  budget_ok: boolean
  route_available: boolean
  price_window?: string
  route_reason?: string
  price_version: number
  reserve: string
  available: string | null
  input_estimate: number
  conversion_issue?: string
}
type Answer = {
  text: string
  blob: Blob
  name: string
  ms: number
  rid: string
  cost: string
  task?: string
  review: boolean
}
const print = (obj: unknown) => JSON.stringify(obj, null, 2)
function save(item: Answer) {
  const url = URL.createObjectURL(item.blob)
  const a = document.createElement('a')
  a.href = url
  a.download = item.name
  document.body.append(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 8000)
}
async function readAnswer(resp: Response, started: number, ep: string): Promise<Answer> {
  const content = resp.headers.get('content-type')?.split(';')[0] || ''
  const blob = await resp.blob()
  const ms = Math.round(performance.now() - started)
  const rid = resp.headers.get('x-niceapi-request-id') || ''
  const cost = resp.headers.get('x-niceapi-cost-usd') || ''
  const review = resp.headers.get('x-niceapi-status') === 'review'
  const audio: Record<string, string> = {
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/wav': 'wav',
    'audio/ogg': 'ogg',
    'audio/aac': 'aac',
    'audio/flac': 'flac',
    'audio/mp4': 'm4a',
    'audio/opus': 'opus',
    'audio/pcm': 'pcm',
  }
  const json = content === 'application/json'
  const ext = json ? 'json' : content === 'text/plain' ? 'txt' : audio[content] || 'bin'
  let text = content + ' · ' + (blob.size / 1024).toFixed(1) + ' KiB'
  let task: string | undefined
  if (json || content === 'text/plain') {
    text = await blob.slice(0, 32000).text()
    if (blob.size > 32000) text += '\n\n… 内容较长，请下载完整响应。'
    else if (json) {
      const data = JSON.parse(text)
      if (ep === 'mj' && typeof data?.result === 'string') task = data.result
      if (ep === 'video' && typeof data?.id === 'string') task = data.id
      text = print(data)
    }
  }
  return { text, blob, name: 'niceapi-' + ep + '.' + ext, ms, rid, cost, task, review }
}
function Upload({
  name,
  accept,
  file,
  disabled,
  select,
}: {
  name: string
  accept: string
  file?: File
  disabled: boolean
  select: (v?: File) => void
}) {
  return (
    <label className="migration-upload live-file">
      <FileUp size={22} />
      <span aria-live="polite">
        <b>{file?.name || name}</b>
        <small>
          {file
            ? (file.size / 1024).toFixed(1) + ' KiB · 点击更换'
            : accept
                .split(',')
                .map((x) => x.slice(1).toUpperCase())
                .join(' · ')}
        </small>
      </span>
      <input
        type="file"
        disabled={disabled}
        aria-label={name}
        accept={accept}
        onChange={(e) => select(e.target.files?.[0])}
      />
    </label>
  )
}
function Desk({ access, leave }: { access: LabClient; leave: () => void }) {
  const { name, models, client } = access,
    { s, target } = useSite()
  const start =
    models.find((v) => encodeURIComponent(v.id) === target) ||
    models.find((v) => v.kind === 'embedding') ||
    models[0]
  const [model, select] = useState(start),
    [ep, kind] = useState(start?.kind || '')
  const [raw, write] = useState(() => (start ? print(example(start, start.kind)) : ''))
  const [file, upload] = useState<File>(),
    [mask, layer] = useState<File>(),
    [quote, preview] = useState<Quote>(),
    [answer, reply] = useState<Answer>()
  const [op, stage] = useState(''),
    [job, status] = useState(''),
    [identifier, mark] = useState('')
  const { run, busy, error, fail } = useAction(),
    ctl = useRef<AbortController | null>(null)
  useEffect(() => () => ctl.current?.abort(), [])
  if (!model)
    return <Empty title="这枚密钥没有可用的 HTTP 调试模型" action={<B onClick={leave}>更换密钥</B>} />
  const path = endpointPath(model.id, ep),
    multipart = formEndpoint(ep)
  const clear = () => {
    preview(undefined)
    reply(undefined)
    fail('')
    status('')
    mark('')
  }
  const reset = (m: CatalogEntry, e: string) => {
    clear()
    select(m)
    kind(e)
    write(print(example(m, e)))
    upload(undefined)
    layer(undefined)
  }
  const ready =
    !!quote?.budget_ok && quote.capacity_ok !== false && quote.route_available && !quote.conversion_issue
  const act = (mode: 'preview' | 'send' | 'task' | 'receipt') =>
    run(
      async () => {
        if (mode === 'send' && (!ready || !quote)) return
        stage(mode)
        const abort = new AbortController()
        ctl.current = abort
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(180000)])
        try {
          if (mode === 'task' || mode === 'receipt') {
            const url =
              mode === 'task'
                ? ep === 'mj'
                  ? '/mj/task/' + encodeURIComponent(answer?.task || '') + '/fetch'
                  : '/v1/video/tasks/' + encodeURIComponent(answer?.task || '')
                : '/v1/requests/by-idempotency-key'
            const resp = await client.send(url, { signal, idem: mode === 'receipt' ? identifier : undefined })
            status(print(await resp.json()).slice(0, 24000))
            return
          }
          const body = parseBody(model, ep, raw)
          if (mode === 'preview') {
            clear()
            const resp = await client.send('/v1/estimate', {
              data: { request: body, model: model.id, endpoint: ep },
              signal,
            })
            preview(await resp.json())
            return
          }
          if (!quote) return
          const data = withFiles(ep, body, s.maxBody || 8 * 1024 * 1024, file, mask)
          const start = performance.now(),
            idem = crypto.randomUUID()
          mark(idem)
          preview(undefined)
          const resp = await client.send(path, {
            data,
            idem,
            version: quote.price_version,
            agreement: quote.agreement_version,
            window: quote.price_window,
            reserve: quote.reserve,
            signal,
          })
          reply(await readAnswer(resp, start, ep))
        } catch (e) {
          if (signal.aborted)
            throw Error(mode === 'send' ? '已停止等待。上游可能已受理，请先查询收据。' : '已停止本次查询。')
          throw e
        } finally {
          ctl.current = null
          stage('')
        }
      },
      '',
      false,
    )
  const waiting = busy && op === 'send'
  return (
    <div className="content-stack">
      <Box extra="batch-access">
        <Row
          name={
            <span className="row gap-2">
              <ShieldCheck size={16} />
              {name}
            </span>
          }
          desc={
            s.demo
              ? '仅访问本机模拟上游，结果用于验证接口格式。'
              : '仅显示该密钥可调用的模型。执行请求可能产生费用。'
          }
          side={
            <B variant="border" size="sm" disabled={busy} onClick={leave}>
              断开密钥
            </B>
          }
        />
      </Box>
      <div className="lab-grid">
        <Box
          title="请求参数"
          action={
            <B variant="ghost" size="sm" icon={RotateCcw} disabled={busy} onClick={() => reset(model, ep)}>
              重置示例
            </B>
          }
        >
          <div className="stack live-pad">
            <div className="lab-pair">
              <Field label="请求模型">
                <Select
                  label="请求模型"
                  disabled={busy}
                  value={model.id}
                  options={Object.fromEntries(models.map((m) => [m.id, m.id]))}
                  onChange={(v) => {
                    const m = models.find((k) => k.id === v)
                    if (m) reset(m, m.kind)
                  }}
                />
              </Field>
              <Field label="请求接口">
                <Select
                  label="请求接口"
                  disabled={busy}
                  value={ep}
                  options={endpoints(model)}
                  onChange={(v) => reset(model, v)}
                />
              </Field>
            </div>
            <div className="lab-url">
              <Label tone="blue">POST</Label>
              <code>{path}</code>
              <CopyButton text={location.origin + path} desc="复制接口地址" />
            </div>
            {multipart && (
              <div className="stack" key={model.id + ep}>
                <Upload
                  name={ep === 'imageEdit' ? '选择原图' : '选择音频文件'}
                  disabled={busy}
                  file={file}
                  accept={
                    ep === 'imageEdit'
                      ? '.png,.jpg,.jpeg,.webp'
                      : '.mp3,.wav,.flac,.m4a,.mp4,.mpeg,.mpga,.ogg'
                  }
                  select={(v) => {
                    clear()
                    upload(v)
                  }}
                />
                {ep === 'imageEdit' && (
                  <Upload
                    name="选择蒙版（可选）"
                    accept=".png"
                    file={mask}
                    disabled={busy}
                    select={(v) => {
                      clear()
                      layer(v)
                    }}
                  />
                )}
                <small>
                  表单上限 {(s.maxBody || 8388608) / 1048576}{' '}
                  MiB。预估时文件只留在本机，点击「确认发送」才会上传。
                </small>
              </div>
            )}
            <Field
              label={multipart ? '表单参数 · JSON' : '请求体 · JSON'}
              tip={<CopyButton desc="复制参数" text={raw} />}
            >
              <textarea
                value={raw}
                className="entry lab-code"
                aria-label="调试参数"
                onChange={(e) => {
                  clear()
                  write(e.target.value)
                }}
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
                maxLength={260000}
              />
            </Field>
            <B
              icon={Braces}
              busy={busy && op === 'preview'}
              disabled={busy || !raw.trim()}
              onClick={() => void act('preview')}
              wide
            >
              预估并检查
            </B>
          </div>
        </Box>
        <div className="stack lab-aside">
          <Box
            title={answer ? '响应结果' : '调用检查'}
            action={
              answer ? (
                <B size="sm" variant="border" disabled={busy} icon={Download} onClick={() => save(answer)}>
                  下载响应
                </B>
              ) : (
                <Label>{kinds[model.kind] || model.kind}</Label>
              )
            }
          >
            <div className="stack live-pad" aria-live="polite">
              {error && <Hint tone="red">{error}</Hint>}
              {waiting ? (
                <>
                  <Hint>等待上游响应。停止等待后，请通过收据确认最终费用。</Hint>
                  <B variant="dangerSoft" icon={Square} onClick={() => ctl.current?.abort()}>
                    停止等待
                  </B>
                </>
              ) : answer ? (
                <>
                  <Pair k="响应时间" v={answer.ms + ' ms'} />
                  <Pair
                    k="结算金额"
                    v={answer.review ? '待核对' : answer.cost ? '$' + answer.cost : '结算中'}
                  />
                  {answer.rid && (
                    <div className="lab-url">
                      <small>请求</small>
                      <code>{answer.rid}</code>
                      <CopyButton desc="复制请求编号" text={answer.rid} />
                    </div>
                  )}
                  <pre className="lab-result" tabIndex={0}>
                    {answer.text}
                  </pre>
                  {answer.task && (
                    <B icon={RefreshCw} disabled={busy} variant="soft" onClick={() => void act('task')}>
                      查询任务
                    </B>
                  )}
                </>
              ) : quote ? (
                <>
                  <Pair
                    k="锁定价表"
                    v={
                      '#' +
                      quote.price_version +
                      (quote.price_window === 'peak' ? ' · 高峰' : quote.price_window ? ' · 低峰' : '')
                    }
                  />
                  {quote.agreement && (
                    <Pair
                      k="项目协议价"
                      v={quote.agreement.label + ' · 收取 ' + quote.agreement.bps / 100 + '%'}
                    />
                  )}
                  {!!quote.conversions?.length && (
                    <Pair
                      k="可能的上游转换"
                      v={quote.conversions
                        .map((x) => (x === 'chat' ? 'Chat Completions' : x === 'responses' ? 'Responses' : x))
                        .join('、')}
                    />
                  )}
                  <Pair k="可用线路" v={quote.route_available ? '可用' : '暂无'} />
                  <Pair k="当前可用" v={quote.available == null ? '不限' : '$' + quote.available} />
                  <div className="batch-estimate lab-amount">
                    <span>本次预留上限 · USD</span>
                    <strong>{'$' + quote.reserve}</strong>
                  </div>
                  {!ready ? (
                    <Hint tone="orange">
                      {quote.conversion_issue ||
                        quote.capacity_reason ||
                        (!quote.budget_ok
                          ? '当前可用预算不足。'
                          : quote.route_reason || '暂时没有支持这项请求的线路。')}
                    </Hint>
                  ) : (
                    <Hint>本次将使用预估的价表和费用上限。按最终收据结算。</Hint>
                  )}
                  {multipart && !file && <Hint tone="orange">发送前需要选择附件，添加后请重新预估。</Hint>}
                  <B
                    wide
                    disabled={busy || !ready || (multipart && !file)}
                    icon={Play}
                    onClick={() => void act('send')}
                  >
                    确认发送
                  </B>
                </>
              ) : (
                !error &&
                !busy && (
                  <Empty
                    icon={Braces}
                    title="先核对，再发送"
                    detail="选择模型和接口，编辑示例参数。预估只检查线路和额度，不调用模型。"
                  />
                )
              )}
              {identifier && !waiting && (
                <B
                  variant="border"
                  busy={busy && op === 'receipt'}
                  disabled={busy}
                  onClick={() => void act('receipt')}
                >
                  核对本次收据
                </B>
              )}
              {job && (
                <pre className="lab-result" tabIndex={0}>
                  {job}
                </pre>
              )}
              {busy && !waiting && <small>正在获取最新信息…</small>}
            </div>
          </Box>
        </div>
      </div>
    </div>
  )
}
export function Lab() {
  const { s, target, workspace } = useSite()
  const realtime = s.models.filter((m) => m.enabled && m.kind === 'realtime')
  const available = realtime.filter((m) => m.available !== false)
  const http = s.models.some((m) => m.enabled && m.kind !== 'realtime')
  const first = available[0] || realtime[0]
  const current = realtime.find((m) => encodeURIComponent(m.id) === target) || (!http ? first : undefined)
  const open = (id: string) => workspace('lab/' + encodeURIComponent(id))
  if (current)
    return (
      <>
        <PageTitle
          title="本机实时接入"
          sub="使用服务端 WebSocket 连接。此页只生成示例，无需在网页填写密钥。"
          action={
            <>
              <B variant="border" onClick={() => workspace('models')}>
                {s.user?.role === 'admin' ? '模型管理' : '模型广场'}
              </B>
              {http && (
                <B variant="border" onClick={() => workspace('lab')}>
                  HTTP 调试
                </B>
              )}
            </>
          }
        />
        <Box title="实时语音与文字" sub={current.info}>
          <div className="rt-guide">
            <div className="rt-protocol">
              <Label tone="blue">WebSocket</Label>
              {available.length > 0 && (
                <Select
                  label="实时模型"
                  value={current.id}
                  onChange={open}
                  options={Object.fromEntries(
                    realtime
                      .filter((m) => m.id === current.id || m.available !== false)
                      .map((m) => [m.id, m.name]),
                  )}
                />
              )}
            </div>
            {current.available === false ? (
              <Hint tone="orange">当前模型没有可用的实时线路，请先核对上游配置。</Hint>
            ) : (
              <>
                <EndpointRows model={current} />
                <Suspense fallback={<small role="status">正在载入示例…</small>}>
                  <RealtimeClient id={current.id} key={current.id} />
                </Suspense>
              </>
            )}
          </div>
        </Box>
      </>
    )
  return (
    <AuthorizedTool
      extraAction={
        available.length > 0 && (
          <B variant="border" onClick={() => open(available[0].id)}>
            本机实时接入
          </B>
        )
      }
      title="接口调试"
      sub="验证模型接口与参数，检查授权、价格和真实响应。"
      hint={
        available.length
          ? '此处仅测试 HTTP 接口。实时模型请使用「本机实时接入」。'
          : '使用应用的访问密钥进行测试，调用遵循它的模型权限与预算限制。'
      }
      connect={connect}
    >
      {(access, leave) => <Desk access={access} leave={leave} />}
    </AuthorizedTool>
  )
}
