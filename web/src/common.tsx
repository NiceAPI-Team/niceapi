import { lazy, Suspense, useState, type ReactNode, type FormEvent, type InputHTMLAttributes } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  RefreshCw,
  Route,
  ShieldCheck,
  BookOpen,
  LockKeyhole,
} from 'lucide-react'
import { useSite, useAction, ApiError } from './brain'
import {
  B,
  Avatar,
  art,
  Overlay,
  cx,
  Field,
  Empty,
  Hint,
  Pair,
  Box,
  Label,
  Seg,
  CopyButton,
  Logo,
} from './ui'
import { tilt } from './visual'
import { BaseStrip, ConnectionBox, EndpointRows, baseURL, curlFor } from './connect'
import { RateDetails, OtherRates } from './rate-windows'
import { policies } from './data'
type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'size'> & {
  label: string
  v?: string | number
  change?: (v: string) => void
  hint?: ReactNode
  tip?: ReactNode
}
export function Input({ label, v, change, hint, tip, ...attrs }: InputProps) {
  return (
    <Field label={label} hint={hint} tip={tip}>
      <input
        className="entry"
        aria-label={label}
        {...attrs}
        value={v}
        onChange={change ? (e) => change(e.currentTarget.value) : undefined}
      />
    </Field>
  )
}
export function Form({
  children,
  onSubmit,
  submit = '保存',
  busy,
  extra,
  disabled,
  secondary,
}: {
  children: ReactNode
  onSubmit: (d: FormData) => void
  submit?: string
  busy?: boolean
  extra?: ReactNode
  disabled?: boolean
  secondary?: ReactNode
}) {
  return (
    <form
      className="stack live-form"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault()
        if (!busy && !disabled) onSubmit(new FormData(e.currentTarget))
      }}
    >
      {children}
      {extra}
      <div className="live-submit">
        {secondary}
        <B submit busy={busy} disabled={disabled}>
          {submit}
        </B>
      </div>
    </form>
  )
}
export function LoadState({ error, retry }: { error?: string; retry?: () => void }) {
  return error ? (
    <Empty
      title="暂时无法加载"
      detail={error}
      action={
        retry && (
          <B size="sm" icon={RefreshCw} onClick={retry}>
            重试
          </B>
        )
      }
    />
  ) : (
    <div className="live-loading" role="status">
      <i />
      正在加载…
    </div>
  )
}
const demoAccounts = [
  ['self', '林夏', '个人工作台', '模型体验、访问密钥、钱包和奖励', 'sky'],
  ['team', '北辰设计', '团队空间', '共享项目额度，查看成员用量', 'mint'],
  ['admin', '许知遥', '管理后台', '管理上游、路由、价格和用户', 'violet'],
  ['viewer', '只读体验', '只读成员', '查看项目用量和费用明细', 'sky'],
]
const IdentityLogin = lazy(() => import('./identity-login'))
export function Login() {
  const { session, popup, user, login, privatePage, go, dismiss, base } = useSite()
  const { run, busy, error } = useAction()
  const [factor, show] = useState(false)
  const { demo, setup } = session
  const next = popup?.id || 'home'
  if (!setup && !demo && !user)
    return (
      <Suspense fallback={<LoadState />}>
        <IdentityLogin next={next} close={() => (privatePage || base === 'login' ? go('') : dismiss())} />
      </Suspense>
    )
  const name = setup ? '初始化 NiceAPI' : user ? '切换演示账号' : '欢迎使用 NiceAPI'
  return (
    <Overlay
      title={name}
      className="login-modal"
      plain
      width={462}
      close={() => (!user && (privatePage || base === 'login') ? go('') : dismiss())}
    >
      <div className="identity-art" {...tilt()}>
        <img src={art.current} alt="" />
      </div>
      <h2>{name}</h2>
      <p>
        {demo
          ? '选择身份，体验不同的工作空间。'
          : setup
            ? '创建首位管理员。初始化口令见启动服务的终端。'
            : '登录你的账号，继续使用工作空间。'}
      </p>
      {demo ? (
        <>
          <div className="identity-list">
            {demoAccounts.map(([id, name, title, description, tone]) => (
              <button
                key={id}
                disabled={busy}
                className={cx('identity-option', popup?.value === id && 'prefer')}
                onClick={() =>
                  run(
                    () =>
                      login(
                        'demo',
                        { role: id },
                        (id === 'admin' && popup?.value !== 'admin') || (id !== 'admin' && base === 'admin')
                          ? 'home'
                          : next,
                      ),
                    '',
                    false,
                  )
                }
              >
                <Avatar name={name} tone={tone} size={41} />
                <div>
                  <b>{title}</b> <small>{name}</small>
                  <p>{description}</p>
                </div>
                <ChevronRight size={17} />
              </button>
            ))}
          </div>
          <small className="local-disclosure">仅限本机 · 示例余额与模拟上游 · 重启后重置</small>
        </>
      ) : (
        <Form
          submit={setup ? '创建管理员' : '登录'}
          busy={busy}
          onSubmit={(d) =>
            run(
              async () => {
                try {
                  await login(setup ? 'setup' : 'login', Object.fromEntries(d), next)
                } catch (e) {
                  if (e instanceof ApiError && e.code === 'factor_required') show(true)
                  throw e
                }
              },
              '',
              false,
            )
          }
        >
          {setup && <Input label="初始化口令" required name="token" type="password" autoComplete="off" />}
          <Input label="用户名" name="name" required autoComplete="username" minLength={2} maxLength={48} />
          <Input
            label="密码"
            name="password"
            type="password"
            required
            minLength={setup ? 12 : 1}
            maxLength={256}
            autoComplete={setup ? 'new-password' : 'current-password'}
            hint={setup ? '至少 12 个字符' : undefined}
          />
          {factor && (
            <Input label="动态码或恢复码" name="code" required autoFocus autoComplete="one-time-code" />
          )}
          {error && <Hint tone="red">{error}</Hint>}
        </Form>
      )}
      {!user && !setup && !demo && (
        <button className="text-action" onClick={() => go('quota')}>
          只查询密钥用量
        </button>
      )}
    </Overlay>
  )
}
export function Tour() {
  const { role, access } = useSite(),
    [mode, set] = useState('adaptive'),
    [off, fail] = useState(false)
  const lines = [
    { name: '华东', ttft: 240, tps: 32 },
    { name: '华南', ttft: 510, tps: 77 },
    { name: '亚太', ttft: 320, tps: 58 },
  ]
  const order = lines.filter((_, i) => !off || i !== 1)
  const score = (line: (typeof lines)[number]) =>
    mode === 'latency' ? line.ttft : mode === 'throughput' ? -line.tps : line.ttft + 100000 / line.tps
  const best = [...order].sort((a, b) => score(a) - score(b))[0]
  return (
    <Overlay
      width={558}
      title="智能路由如何选线"
      subtitle="示意数据 · 预计生成 100 个 tokens"
      foot={
        <B end={ArrowRight} onClick={() => access(role === 'admin' ? 'routing' : 'play')}>
          {role === 'admin' ? '打开策略配置' : '体验模型'}
        </B>
      }
    >
      <div className="stack">
        <Seg
          name="优先目标"
          value={mode}
          onChange={set}
          options={{ adaptive: '智能优选', latency: '低延迟', throughput: '高速度' }}
        />
        {lines.map((l, i) => (
          <div className={cx('live-row', best === l && 'selected-line')} key={l.name}>
            <Route size={17} />
            <div>
              <b>{l.name}</b>
              <small>
                首字 {l.ttft} ms · {l.tps} tokens/s
              </small>
            </div>
            {i === 1 && off ? (
              <Label tone="orange">暂不可用</Label>
            ) : l === best ? (
              <Label tone="green">已选中</Label>
            ) : (
              <Label>备用</Label>
            )}
          </div>
        ))}
        <Hint>
          {policies[mode]}。
          {mode === 'adaptive'
            ? '预计总耗时包括首字等待和生成耗时，实际调度还会参考近期错误率和并发占用。'
            : mode === 'latency'
              ? '在健康线路中优先选择首字等待更短的线路。'
              : '在健康线路中优先选择持续生成更快的线路。'}
        </Hint>
        <B variant="border" onClick={() => fail(!off)}>
          {off ? '恢复华南线路' : '模拟华南线路不可用'}
        </B>
      </div>
    </Overlay>
  )
}
export function Info() {
  const { popup, s, copy, session } = useSite()
  switch (popup?.kind) {
    case 'about':
      return (
        <Overlay title="关于本站">
          <div className="stack">
            <img alt="NiceAPI" src={art.lockup} width={146} />
            <p>让每一次调用，都更好。</p>
            <Pair k="服务版本" v={'Rust · v' + session.version + (s.demo ? ' · 本机演示' : '')} />
            <a className="text-action" href="/licenses.txt" target="_blank" rel="noreferrer">
              开源组件声明
            </a>
          </div>
        </Overlay>
      )
    case 'notice':
      return (
        <Overlay title="站点公告">
          <p>{s.settings.notice}</p>
        </Overlay>
      )
    case 'copy':
      return (
        <Overlay title="复制内容">
          <textarea
            className="entry mono"
            readOnly
            value={popup.id}
            onFocus={(e) => e.target.select()}
            autoFocus
          />
        </Overlay>
      )
    case 'secret':
      return (
        <Overlay title={popup.value || '密钥已生成'} width={534}>
          <div className="stack">
            <Hint tone="orange">完整内容仅展示这一次。请妥善保存，关闭后无法再次查看。</Hint>
            <textarea
              className="entry mono"
              rows={3}
              readOnly
              value={popup.id}
              onFocus={(e) => e.target.select()}
            />
            <B
              icon={Check}
              onClick={() => {
                void copy(popup.id || '', '已复制密钥，请妥善保存')
              }}
            >
              复制密钥
            </B>
          </div>
        </Overlay>
      )
    default:
      return null
  }
}
const ClientKit = lazy(() => import('./client-kit'))
function Kit({ model, expanded = false }: { model: import('./data').Model; expanded?: boolean }) {
  const [open, set] = useState(expanded)
  return (
    <details className="live-detail kit-shell" open={open} onToggle={(e) => set(e.currentTarget.open)}>
      <summary>客户端配置与接入检查</summary>
      {open && (
        <Suspense fallback={<LoadState />}>
          <ClientKit key={model.id} m={model} />
        </Suspense>
      )}
    </details>
  )
}
export function Docs() {
  const { s, role, access, privatePage, workspace, target } = useSite()
  const list = s.models.filter((m) => m.enabled)
  const [id, select] = useState(() => {
    try {
      return decodeURIComponent(target)
    } catch {
      return ''
    }
  })
  const selected = list.find((m) => m.id === id) || list.find((m) => m.kind === 'chat') || list[0]
  const realtime = selected?.kind === 'realtime'
  const chat = !selected || selected.kind === 'chat'
  const model = selected?.id || 'your-model'
  const url = baseURL()
  const [lang, choose] = useState('python')
  const batch = `import json, os, uuid
import requests

base = "${url}"
auth = {"Authorization": "Bearer " + os.environ["NICEAPI_KEY"]}
def call(path, **kw):
    result = requests.post(base+path, headers=auth, timeout=60, **kw)
    result.raise_for_status()
    return result.json()

endpoint = "/v1/chat/completions"
lines = [{"custom_id": str(i), "method": "POST", "url": endpoint,
          "body": {"model": ${JSON.stringify(model)}, "max_tokens": 128,
                   "messages": [{"role": "user", "content": prompt}]}}
         for i, prompt in enumerate(["你好", "介绍一下你自己"])]
content = "\\n".join(json.dumps(row) for row in lines)
f = call("/files", data={"purpose": "batch"},
         files={"file": ("test.jsonl", content, "application/jsonl")})
data = {"input_file_id": f["id"], "endpoint": endpoint,
        "completion_window": "24h"}
quote = call("/batches/preview", json=data)
print("预留上限 (USD)", quote["reserve_usd"])
if quote["budget_ok"] and input("输入 yes 继续执行: ") == "yes":
    auth["Idempotency-Key"] = str(uuid.uuid4())
    print(call("/batches", json={**data,
        "price_version": quote["price_version"], "price_window": quote.get("price_window"),
        "max_total_usd": quote["reserve_usd"]})["id"])`
  const example = realtime
    ? ''
    : !chat && selected
      ? curlFor(selected)
      : lang === 'python'
        ? `import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["NICEAPI_KEY"],
    base_url="${url}",
    max_retries=0
)
answer = client.chat.completions.create(
    model=${JSON.stringify(model)},
    messages=[{"role":"user","content":"你好"}]
)
print(answer.choices[0].message.content)`
        : lang === 'js'
          ? `import OpenAI from 'openai'

const client = new OpenAI({
  apiKey: process.env.NICEAPI_KEY,
  baseURL: "${url}", maxRetries: 0
})
const result = await client.chat.completions.create({
  model: ${JSON.stringify(model)},
  messages: [{role:'user',content:'你好'}]
})
console.log(result.choices[0].message.content)`
          : `curl "${url}/chat/completions" \\
  -H "Authorization: Bearer $NICEAPI_KEY" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify({ model, messages: [{ role: 'user', content: '你好' }] }).replaceAll("'", "'\\''")}'`
  return (
    <div className="content-stack">
      <div className="public-intro">
        <div>
          <small>DEVELOPERS</small>
          <h1>接入 NiceAPI</h1>
          <p>
            {realtime
              ? '实时模型使用 WebSocket。复制完整会话地址，在本机运行示例。'
              : 'SDK 填根地址。需要完整路径的客户端，请复制调用地址。'}
          </p>
        </div>
        <B icon={LockKeyhole} onClick={() => (role && privatePage ? workspace('keys') : access('keys'))}>
          {role ? '访问密钥' : '登录并获取密钥'}
        </B>
      </div>
      {!realtime && <BaseStrip />}
      <Box
        title="1. 选择模型与接口"
        sub={
          realtime ? (
            '使用标准 OpenAI 兼容的原生实时线路。'
          ) : (
            <a href="/openapi.json" className="text-action" download="niceapi.openapi.json">
              下载 OpenAPI 3.1 接口定义 ↗
            </a>
          )
        }
      >
        <div className="live-pad">
          {selected ? (
            <div className="stack">
              <ConnectionBox list={list} selected={selected} select={select} />
              {!realtime && <Kit model={selected} expanded />}
            </div>
          ) : (
            <Hint>当前没有公开的模型。登录后可以查看项目支持的模型和地址。</Hint>
          )}
        </div>
      </Box>
      <Box
        title={realtime ? '2. 本机 WebSocket 接入' : '2. 发起第一次请求'}
        sub={
          realtime
            ? '选择回复类型后复制示例。网页不会代发会话。'
            : chat
              ? '将密钥放在服务端环境变量 NICEAPI_KEY 中。'
              : '使用 cURL 请求此接口。涉及文件时请替换示例路径。'
        }
        action={
          chat && (
            <Seg
              value={lang}
              name="示例语言"
              options={{ python: 'Python', js: 'Node.js', curl: 'cURL' }}
              onChange={choose}
            />
          )
        }
      >
        {selected && realtime ? (
          <div className="rt-guide">
            <Suspense fallback={<LoadState />}>
              <ClientKit key={selected.id} m={selected} />
            </Suspense>
          </div>
        ) : (
          <div className="code-wrap">
            <pre>{example}</pre>
            <CopyButton text={example} />
          </div>
        )}
      </Box>
      <Box
        title="3. 核对费用"
        action={
          <a href="#/quota" className="text-action">
            查询密钥用量 ↗
          </a>
        }
      >
        <div className="stack">
          {realtime ? <Pair k="会话价格" v={selected?.info} /> : <Pair k="预估费用" v="POST /v1/estimate" />}
          <Pair k="调用明细" v="GET /v1/requests" />
          <Pair k="剩余额度" v="GET /v1/usage" />
          {realtime ? (
            <Hint>收到 session.created 后按会话计费。断开后请先核对调用明细，重连将新建会话。</Hint>
          ) : (
            <Hint>
              在请求头中使用 X-NiceAPI-Max-USD 限制本次预留金额。若需锁定价表，用预估结果中的 price_version
              设置 X-NiceAPI-Price-Version。
            </Hint>
          )}
        </div>
      </Box>
      {chat && (
        <Box
          title="4. 批量调用"
          sub="适合翻译、分类和离线评测。需在项目保护设置中开启批处理。"
          action={
            <B size="sm" variant="border" onClick={() => (role ? workspace('batch') : access('batch'))}>
              打开批处理
            </B>
          }
        >
          <div className="stack">
            <Hint>
              每份 UTF-8 JSONL 限 2 MiB、100 条。使用同一个模型和接口，每行有唯一的
              custom_id。仅接收独立、非流式输入，文件默认保留 24 小时。
            </Hint>
            <details className="live-detail">
              <summary>Python 示例 · 上传、试算并确认执行</summary>
              <div className="code-wrap">
                <pre>{batch}</pre>
                <CopyButton text={batch} />
              </div>
            </details>
            <Pair k="查看进度" v="GET /v1/batches/{id}" />
            <Pair k="停止后续调用" v="POST /v1/batches/{id}/cancel" />
            <Pair k="下载输出或错误文件" v="GET /v1/files/{file_id}/content" />
            <Pair k="导出未受理项" v="GET /v1/batches/{id}/remaining" />
            <p>
              根据 output_file_id 和 error_file_id
              分别取回文件。取消后，已受理的调用仍会结算。只重试未受理项，避免重复扣费。
            </p>
          </div>
        </Box>
      )}
    </div>
  )
}
export function PublicPlugins() {
  const { role, access } = useSite()
  return (
    <div className="content-stack">
      <div className="public-intro">
        <div>
          <small>BUILT-IN</small>
          <h1>内置扩展</h1>
          <p>按项目开启需要的能力，调用前自动生效。</p>
        </div>
      </div>
      <div className="live-grid">
        {[
          [ShieldCheck, '输入保护', '发送前检查密钥与联系方式，可选择脱敏或拦截。'],
          [Route, '智能调度', '结合延迟、速率与故障情况选择可用线路。'],
          [BookOpen, '用量审计', '按请求查看计价明细，并导出项目账单。'],
        ].map(([Icon, title, desc]) => (
          <Box key={String(title)}>
            <div className="stack">
              <span className="icon-tile">
                <Icon size={22} />
              </span>
              <h3>{String(title)}</h3>
              <p>{String(desc)}</p>
            </div>
          </Box>
        ))}
      </div>
      <B onClick={() => access(role === 'admin' ? 'plugins' : 'home')}>进入控制台</B>
    </div>
  )
}
export function ModelDetail() {
  const { s, popup, role, workspace, access, readOnly } = useSite(),
    m = s.models.find((m) => m.name === popup?.id)
  const [tab, select] = useState('connect')
  if (!m)
    return (
      <Overlay title="模型不可用">
        <Empty title="该模型已下架或不可用" />
      </Overlay>
    )
  const r = m.applied
  const realtime = m.kind === 'realtime'
  return (
    <Overlay
      title={
        <div className="row gap-3">
          <Logo name={m.logo} />
          {m.name}
        </div>
      }
      subtitle={m.vendor + ' · ' + m.type}
      width={985}
      className="model-inspector"
      foot={
        role === 'admin' ? (
          <B onClick={() => workspace('prices/' + encodeURIComponent(m.id))}>管理价格</B>
        ) : !readOnly && m.available !== false ? (
          <B onClick={() => access((m.kind === 'chat' ? 'play/' : 'lab/') + encodeURIComponent(m.id))}>
            {m.kind === 'chat' ? '体验模型' : realtime ? '本机接入' : '调试接口'}
          </B>
        ) : null
      }
    >
      <div className="inspector-grid">
        <aside className="model-overview">
          {m.card?.description && <p>{m.card.description}</p>}
          {!!m.card?.tags.length && (
            <div className="model-tags">
              {m.card.tags.map((t) => (
                <span key={t}>{t}</span>
              ))}
            </div>
          )}
          <div className="model-quote">
            <small>当前售价 · USD</small>
            <b>{m.info}</b>
            <button type="button" className="text-action" onClick={() => select('rates')}>
              价表 #{m.priceId} ↗
            </button>
          </div>
          <div className="model-facts">
            {['chat', 'completion', 'responses'].includes(m.kind) && (
              <>
                <Pair
                  k="上下文"
                  v={m.contextLimit ? m.contextLimit.toLocaleString('zh-CN') + ' tokens' : '未标注'}
                />
                <Pair k="输出上限" v={m.maxOutput.toLocaleString('zh-CN') + ' tokens'} />
              </>
            )}
            {realtime ? (
              <Pair k="会话上限" v="120 秒 · 8 次回复" />
            ) : (
              <Pair k="可选策略" v={m.routingPreferences?.map((k) => policies[k]).join('、') || '站点默认'} />
            )}
            {!realtime && !!m.card?.tools && !m.blocked?.includes('tools') && (
              <Pair k="工具调用" v="已声明支持" />
            )}
            {!realtime && !!m.card?.vision && !m.blocked?.includes('vision') && (
              <Pair k="图片输入" v="已声明支持" />
            )}
          </div>
          {m.available === false && <Hint tone="orange">当前没有可用线路，请联系管理员。</Hint>}
        </aside>
        <section className="inspector-body">
          <Seg
            options={{
              connect: '快速接入',
              client: realtime ? 'Node.js 示例' : '客户端配置',
              rates: '计价明细',
            }}
            value={tab}
            onChange={select}
            name="模型详情"
            style="line"
          />
          {tab === 'connect' ? (
            <div className="stack">
              <EndpointRows model={m} />
              <Hint>
                {realtime
                  ? '此模型支持实时文字和语音。需在本机或服务端建立 WebSocket 连接，收到 session.created 后按会话计费。'
                  : '使用 SDK 时填写根地址。完整调用地址已经包含接口路径，不必重复拼接。'}
              </Hint>
              <div className="row gap-2">
                <B variant="soft" icon={Check} onClick={() => select('client')}>
                  {realtime ? '复制本机接入示例' : '配置与接入检查'}
                </B>
                <B
                  variant="border"
                  onClick={() => access(realtime ? 'start/' + encodeURIComponent(m.id) : 'start')}
                >
                  接入指南
                </B>
              </div>
            </div>
          ) : tab === 'client' ? (
            <Suspense fallback={<LoadState />}>
              <ClientKit key={m.id} m={m} />
            </Suspense>
          ) : (
            <div className="stack">
              <Pair
                k="计费方式"
                v={
                  {
                    free: '免费',
                    tokens: '按用量 · 美元 / 百万 tokens',
                    request: realtime ? '按会话' : '按次',
                    variants: '按规格',
                    metered: '按实际数量',
                  }[r.mode]
                }
              />
              {r.agreement && (
                <Hint>
                  {r.agreement.label} · 按原价的 {r.agreement.bps / 100}%
                  收取，工具费、附加费与最低消费仍按原标准。
                  {r.mode === 'tokens' || m.rate.schedule ? '下方列出站点原价。' : '下方单价已计入优惠。'}
                </Hint>
              )}
              {m.rate.schedule ? (
                <RateDetails rate={m.rate} band={m.priceWindow} />
              ) : r.mode === 'tokens' ? (
                Object.entries({
                  input: '输入',
                  read: '缓存读取',
                  write: '缓存写入',
                  write1h: '一小时缓存写入',
                  output: '输出',
                }).map(([k, label]) => (
                  <Pair
                    key={k}
                    k={label}
                    v={r[k as 'input'] != null ? '$' + r[k as 'input'] : '沿用输入价'}
                  />
                ))
              ) : (
                <p>{m.info}</p>
              )}
              {r.mode === 'metered' && r.unit === 'audioSecond' && (
                <Pair k="单次预留" v={'按 ' + r.maxQuantity + ' 秒，结算以实际时长为准'} />
              )}
              {r.unit === 'image' && <Pair k="每次最多" v={(r.maxQuantity || 1) + ' 张，按有效返回计费'} />}
              {r.unit === 'character' && <Pair k="单次输入" v={'最多 ' + r.maxQuantity + ' 个字符'} />}
              <OtherRates rate={m.rate} />
              {r.values && Object.entries(r.values).map(([k, v]) => <Pair k={k} key={k} v={'$' + v} />)}
              <Pair k="当前价表" v={'#' + m.priceId} />
            </div>
          )}
        </section>
      </div>
    </Overlay>
  )
}
