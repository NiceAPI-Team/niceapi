import { useState, useEffect, useRef } from 'react'
import { FileSearch, FileUp, Download, Trash2, RefreshCw, Play, Layers, ShieldCheck } from 'lucide-react'
import { AuthorizedTool, type AccessClient } from './tool-access'
import { useSite, useAction } from './brain'
import { B, Box, CopyButton, Empty, Field, Hint, IconBtn, Label, Overlay, Pair, Row, Seg, Select } from './ui'
import { Input } from './common'
import { stamp } from './data'

type Entry = {
  id: string
  filename: string
  bytes: number
  purpose: 'batch' | 'batch_output'
  expires_at: number
}
type Uploaded = Entry & { niceapi: { model: string; count: number; endpoint: string; redactions: number } }
type Quote = {
  agreement?: import('./data').Agreement | null
  agreement_version: number
  model: string
  price_window?: string
  batch_bps?: number
  price_version: number
  total: number
  route_ready: number
  reserve_usd: string
  available_usd: string | null
  budget_ok: boolean
}
type Job = {
  id: string
  input_file_id: string
  status: string
  created_at: number
  output_file_id: string | null
  error_file_id: string | null
  request_counts: { total: number; completed: number; failed: number }
  niceapi: {
    model: string
    price_version: number
    reserve_usd: string
    unsubmitted: number
    remaining_file_available: boolean
    waiting_for?: string
  }
}
type Draft = { file: Uploaded; intent: string; quote?: Quote }
type Client = {
  name: string
  models: Record<string, string>
  list: Job[]
  http: <T>(path: string, body?: unknown, idem?: string) => Promise<T>
}
type Confirm = { job: Job } | { file: Entry }
const state: Record<string, string> = {
  in_progress: '进行中',
  cancelling: '取消中',
  cancelled: '已取消',
  completed: '已完成',
  failed: '失败',
  expired: '已过期',
}
const sample = '介绍一下咖啡豆的烘焙程度。\n把这句话翻译成英文：今天的天气真好。\n用一句话解释什么是向量。'
const chat = '/v1/chat/completions'
const active = (job: Job) => job.status === 'in_progress' || job.status === 'cancelling'

// Batch content belongs to the calling API key. A console session by itself
// cannot read it. Never put a credential into the URL or persistent storage.
async function connect({ http }: AccessClient): Promise<Client> {
  const jobs = await http<{ data: Job[] }>('batches?limit=100')
  const [usage, catalog] = await Promise.all([
    http<{ name: string }>('usage'),
    http<{ data: { id: string; kind: string }[] }>('models'),
  ])
  return {
    http,
    list: jobs.data,
    name: usage.name,
    models: Object.fromEntries(catalog.data.filter((v) => v.kind === 'chat').map((v) => [v.id, v.id])),
  }
}

function BatchDesk({ client, leave }: { client: Client; leave: () => void }) {
  const { http, models } = client,
    { note } = useSite(),
    { busy, run, error } = useAction()
  const [format, mode] = useState<'plain' | 'file'>('plain'),
    [model, pick] = useState(Object.keys(models)[0] || '')
  const [text, write] = useState(''),
    [max, cap] = useState('256'),
    [file, choose] = useState<File | null>(null)
  const [tab, view] = useState<'tasks' | 'files'>('tasks'),
    [jobs, setJobs] = useState(client.list),
    [files, setFiles] = useState<Entry[]>([])
  const [draft, prepare] = useState<Draft | null>(null),
    [confirm, ask] = useState<Confirm | null>(null)
  const [warning, warn] = useState(''),
    [step, increment] = useState(0)
  const sequence = useRef(0)
  const running = jobs.some(active)
  const refresh = async () => {
    const stamp = ++sequence.current
    const [j, f] = await Promise.all([
      http<{ data: Job[] }>('batches?limit=100'),
      http<{ data: Entry[] }>('files?limit=100'),
    ])
    if (stamp === sequence.current) {
      setJobs(j.data)
      setFiles(f.data.filter((f) => f.purpose === 'batch' || f.purpose === 'batch_output'))
      warn('')
    }
  }
  useEffect(() => {
    let ended = false
    const poll = () => {
      if (!ended && !document.hidden) void refresh().catch(() => warn('刷新失败，请确认密钥仍然有效。'))
    }
    poll()
    const timer = running ? setInterval(poll, 3000) : null
    document.addEventListener('visibilitychange', poll)
    return () => {
      ended = true
      sequence.current++
      if (timer) clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [running, client])
  const preview = async (data: Draft) => {
    const q = await http<Quote>('batches/preview', {
      input_file_id: data.file.id,
      endpoint: data.file.niceapi.endpoint,
      completion_window: '24h',
    })
    prepare({ ...data, quote: q })
  }
  const stage = () =>
    run(
      async () => {
        let source = file
        if (format === 'plain') {
          const lines = text
            .split(/\r?\n/)
            .map((v) => v.trim())
            .filter(Boolean)
          if (!model || !lines.length || lines.length > 100)
            throw Error('请选择对话模型，并输入 1 到 100 行提示词。')
          const size = Number(max)
          if (!Number.isInteger(size) || size < 1 || size > 1000000) throw Error('请填写有效的输出上限。')
          const rows = lines.map((content, i) =>
            JSON.stringify({
              custom_id: 'item-' + (i + 1),
              method: 'POST',
              url: chat,
              body: { model, max_tokens: size, messages: [{ role: 'user', content }] },
            }),
          )
          source = new File([rows.join('\n') + '\n'], 'messages.jsonl', { type: 'application/jsonl' })
        }
        if (!source || !source.size || source.size > 2 * 1024 * 1024)
          throw Error('请使用不超过 2 MiB 的非空 JSONL 文件。')
        const form = new FormData()
        form.set('purpose', 'batch')
        form.set('file', source)
        const saved = await http<Uploaded>('files', form)
        const data = { file: saved, intent: crypto.randomUUID() }
        prepare(data)
        await refresh()
        await preview(data)
      },
      '',
      false,
    )
  const submit = (d: Draft) =>
    run(
      async () => {
        const q = d.quote
        if (!q || !q.budget_ok || q.route_ready !== q.total) return
        const job = await http<Job>(
          'batches',
          {
            input_file_id: d.file.id,
            endpoint: d.file.niceapi.endpoint,
            completion_window: '24h',
            price_version: q.price_version,
            agreement_version: q.agreement_version,
            price_window: q.price_window,
            max_total_usd: q.reserve_usd,
          },
          d.intent,
        )
        prepare(null)
        write('')
        choose(null)
        increment((v) => v + 1)
        view('tasks')
        setJobs((v) => [job, ...v.filter((x) => x.id !== job.id)])
        note('已提交，离开页面后任务会继续执行')
        await refresh()
      },
      '',
      false,
    )
  const download = (path: string, name: string) =>
    run(
      async () => {
        const data = await http<Blob>(path)
        if (!(data instanceof Blob)) throw Error('响应格式异常，请稍后重试。')
        const url = URL.createObjectURL(data),
          a = document.createElement('a')
        a.href = url
        a.download = name + '.jsonl'
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 15000)
      },
      '',
      false,
    )
  const operate = (c: Confirm) =>
    run(
      async () => {
        if ('job' in c) await http('batches/' + encodeURIComponent(c.job.id) + '/cancel', {})
        else {
          await http('files/' + encodeURIComponent(c.file.id), null)
          if (draft?.file.id === c.file.id) {
            prepare(null)
            choose(null)
            increment((v) => v + 1)
          }
        }
        ask(null)
        await refresh()
      },
      'job' in c ? '已申请取消剩余任务' : '已删除文件',
      false,
    )
  const q = draft?.quote
  return (
    <div className="content-stack">
      <Box extra="batch-access">
        <Row
          name={
            <span className="row gap-2">
              <ShieldCheck size={16} />
              {client.name}
            </span>
          }
          desc="只显示这枚密钥的内容。关闭页面后需重新输入。"
          side={
            <B variant="border" size="sm" disabled={busy} onClick={leave}>
              断开密钥
            </B>
          }
        />
      </Box>
      {error && <Hint tone="red">{error}</Hint>}
      <div className="batch-grid">
        <Box
          title={draft ? '核对任务' : '创建批次'}
          sub={
            draft ? '预览不调用模型。确认后按每条请求的实际用量结算。' : '先预估费用，确认后才发送给上游。'
          }
        >
          <div className="stack live-pad">
            {draft ? (
              <>
                <Pair k="输入文件" v={draft.file.filename} />
                <Pair k="模型" v={draft.file.niceapi.model} />
                <Pair k="请求数" v={draft.file.niceapi.count + ' 条'} />
                {draft.file.niceapi.redactions > 0 && (
                  <Hint>上传时已自动脱敏 {draft.file.niceapi.redactions} 处。</Hint>
                )}
                {q && (
                  <>
                    {q.agreement && (
                      <Pair
                        k="项目协议价"
                        v={q.agreement.label + ' · 收取 ' + q.agreement.bps / 100 + '% · 按提交时锁价'}
                      />
                    )}
                    <Pair k="可用线路覆盖" v={q.route_ready + ' / ' + q.total} />
                    <Pair
                      k="锁定价表"
                      v={
                        '#' +
                        q.price_version +
                        (q.price_window === 'peak' ? ' · 高峰' : q.price_window ? ' · 低峰' : '')
                      }
                    />
                    {q.batch_bps && <Pair k="批处理价" v={'原价的 ' + q.batch_bps / 100 + '%'} />}
                    <div className="batch-money">
                      <span>整批预留上限 · USD</span>
                      <b>{'$' + q.reserve_usd}</b>
                      <small>
                        {q.available_usd === null ? '未配置金额上限' : '当前可用 $' + q.available_usd}
                      </small>
                    </div>
                    {(!q.budget_ok || q.route_ready < q.total) && (
                      <Hint tone="orange">
                        {!q.budget_ok
                          ? '当前预算不足，请减少请求或调整上限。'
                          : '部分请求没有可用线路，请检查模型和渠道。'}
                      </Hint>
                    )}
                  </>
                )}
                <B
                  wide
                  busy={busy}
                  icon={Play}
                  disabled={!q?.budget_ok || q.route_ready !== q.total}
                  onClick={() => void submit(draft)}
                >
                  确认提交
                </B>
                <div className="live-inline">
                  <B
                    variant="border"
                    size="sm"
                    disabled={busy}
                    onClick={() => void run(() => preview(draft), '', false)}
                  >
                    重新预估
                  </B>
                  <B
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      prepare(null)
                      view('files')
                    }}
                  >
                    保留文件并返回
                  </B>
                  <B variant="dangerSoft" size="sm" disabled={busy} onClick={() => ask({ file: draft.file })}>
                    删除输入
                  </B>
                </div>
              </>
            ) : (
              <>
                <Seg
                  name="输入方式"
                  value={format}
                  onChange={mode}
                  options={{ plain: '逐行输入', file: '上传 JSONL' }}
                />
                {format === 'plain' ? (
                  <>
                    {model ? (
                      <Field label="对话模型">
                        <Select label="批量调用模型" value={model} onChange={pick} options={models} />
                      </Field>
                    ) : (
                      <Hint tone="orange">此密钥没有可用的对话模型，可改用 JSONL 文件。</Hint>
                    )}
                    <Input
                      label="每条输出上限"
                      type="number"
                      min={1}
                      max={1000000}
                      v={max}
                      change={cap}
                      hint="单位为 tokens，较大的上限会增加预留金额。"
                    />
                    <Field label="一行一个提示词">
                      <textarea
                        className="entry batch-source"
                        rows={5}
                        aria-label="一行一个提示词"
                        value={text}
                        onChange={(e) => write(e.target.value)}
                        placeholder="每行会独立发送，不共享上下文。"
                      />
                    </Field>
                    <div className="batch-count">
                      <small>{text.split(/\r?\n/).filter((s) => s.trim()).length} / 100 条</small>
                      <B size="sm" variant="ghost" disabled={!!text} onClick={() => write(sample)}>
                        填入示例
                      </B>
                    </div>
                  </>
                ) : (
                  <>
                    <label className="migration-upload live-file">
                      <FileUp size={22} />
                      <span aria-live="polite">
                        <b>{file?.name || '选择 JSONL 文件'}</b>
                        <small>
                          {file
                            ? (file.size / 1024).toFixed(1) + ' KiB · 点击更换文件'
                            : '从设备中选择 · 最大 2 MiB'}
                        </small>
                      </span>
                      <input
                        key={step}
                        type="file"
                        accept=".jsonl,application/jsonl"
                        aria-label="选择 JSONL 文件"
                        disabled={busy}
                        onChange={(e) => choose(e.target.files?.[0] || null)}
                      />
                    </label>
                    <Hint>
                      每行一个 JSON 对象，使用同一接口和模型。请勿上传密钥、请求头或包含私人信息的文本。
                    </Hint>
                  </>
                )}
                <B
                  busy={busy}
                  icon={FileUp}
                  wide
                  disabled={format === 'file' ? !file : !model || !text.trim()}
                  onClick={() => void stage()}
                >
                  上传并预估
                </B>
                <small>
                  每份文件最多 2 MiB、100 条。文件加密存放在本网关，默认保留 24 小时，可在文件列表删除。
                </small>
              </>
            )}
          </div>
        </Box>
        <Box
          title="近期任务"
          action={
            <div className="live-inline">
              <Seg name="批处理列表" value={tab} onChange={view} options={{ tasks: '批次', files: '文件' }} />
              <IconBtn label="刷新批处理" icon={RefreshCw} onClick={() => void run(refresh, '', false)} />
            </div>
          }
        >
          {warning && <Hint tone="orange">{warning}</Hint>}
          {tab === 'tasks' ? (
            jobs.length ? (
              jobs.map((j) => {
                const a = j.request_counts,
                  end = j.status !== 'in_progress',
                  id = encodeURIComponent(j.id)
                return (
                  <section className="batch-item" key={j.id}>
                    <div className="batch-count">
                      <b>{j.niceapi.model}</b>
                      <Label
                        tone={j.status === 'completed' && !a.failed ? 'green' : active(j) ? 'blue' : 'orange'}
                      >
                        {state[j.status] || j.status}
                      </Label>
                    </div>
                    <div className="batch-count">
                      <small>
                        {stamp(j.created_at * 1000)} · 价表 #{j.niceapi.price_version}
                      </small>
                      <small>
                        成功 {a.completed} · 失败 {a.failed} · 共 {a.total} 条
                      </small>
                    </div>
                    <progress max={a.total} value={a.completed + a.failed} aria-label="任务进度" />
                    {active(j) && j.niceapi.waiting_for && <small>排队中 · {j.niceapi.waiting_for}</small>}
                    <div className="live-inline">
                      {j.output_file_id && (
                        <B
                          variant="soft"
                          size="sm"
                          disabled={busy}
                          icon={Download}
                          onClick={() =>
                            void download(
                              'files/' + encodeURIComponent(j.output_file_id!) + '/content',
                              id + '-output',
                            )
                          }
                        >
                          下载结果
                        </B>
                      )}
                      {j.error_file_id && (
                        <B
                          variant="border"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void download(
                              'files/' + encodeURIComponent(j.error_file_id!) + '/content',
                              id + '-errors',
                            )
                          }
                        >
                          下载错误
                        </B>
                      )}
                      {!active(j) && j.niceapi.remaining_file_available && (
                        <B
                          variant="border"
                          size="sm"
                          disabled={busy}
                          onClick={() => void download('batches/' + id + '/remaining', id + '-remaining')}
                        >
                          导出未发送项
                        </B>
                      )}
                      {!end && (
                        <B variant="dangerSoft" size="sm" disabled={busy} onClick={() => ask({ job: j })}>
                          取消剩余请求
                        </B>
                      )}
                      <CopyButton text={j.id} desc="复制编号" />
                    </div>
                  </section>
                )
              })
            ) : (
              <Empty title="还没有批次" icon={Layers} detail="上传并核对第一批请求，提交后在这里查看进度。" />
            )
          ) : files.length ? (
            files.map((f) => (
              <div key={f.id} className="batch-item">
                <div className="batch-count">
                  <b>{f.filename}</b>
                  <Label>{f.purpose === 'batch' ? '输入' : '输出'}</Label>
                </div>
                <small>
                  {(f.bytes / 1024).toFixed(1)} KiB · {stamp(f.expires_at * 1000)} 到期
                </small>
                <div className="live-inline">
                  <B
                    size="sm"
                    variant="border"
                    disabled={busy}
                    icon={Download}
                    onClick={() => void download('files/' + encodeURIComponent(f.id) + '/content', f.id)}
                  >
                    下载文件
                  </B>
                  <CopyButton text={f.id} desc="复制编号" />
                  <IconBtn icon={Trash2} label={'删除 ' + f.filename} onClick={() => ask({ file: f })} />
                </div>
              </div>
            ))
          ) : (
            <Empty icon={FileUp} title="没有可用文件" />
          )}
        </Box>
      </div>
      {confirm && (
        <Overlay title={'job' in confirm ? '取消剩余请求？' : '删除这个文件？'} close={() => ask(null)}>
          <div className="stack">
            <Hint tone="orange">
              {'job' in confirm
                ? '已受理的请求会继续结算。批次结束后可以导出未发送项。'
                : '删除后无法恢复。先确认文件已下载，删除输入文件会影响未发送项的导出。'}
            </Hint>
            <b>{'job' in confirm ? confirm.job.niceapi.model : confirm.file.filename}</b>
            <div className="live-submit">
              <B variant="border" onClick={() => ask(null)}>
                返回
              </B>
              <B busy={busy} variant="danger" onClick={() => void operate(confirm)}>
                {'job' in confirm ? '确认取消' : '确认删除'}
              </B>
            </div>
          </div>
        </Overlay>
      )}
    </div>
  )
}

export function Batches() {
  const { workspace } = useSite()
  return (
    <AuthorizedTool
      title="批处理"
      extraAction={
        <B icon={FileSearch} variant="border" onClick={() => workspace('batch/library')}>
          文档检索
        </B>
      }
      sub="批量运行独立请求，按行取回结果和收据。"
      hint="批次与文件按密钥隔离。其他成员登录同一项目，也不能直接读取文件。"
      connect={connect}
    >
      {(client, leave) => <BatchDesk client={client} leave={leave} />}
    </AuthorizedTool>
  )
}
