import { useState } from 'react'
import RealtimeClient from './realtime-client'
import { CheckCircle2, Download, Cable, TriangleAlert } from 'lucide-react'
import { useSite, errorText } from './brain'
import { type Result, blockedBy, suitable, checkRoute } from './preflight'
import { baseURL, callURL, CopyAction, curlFor } from './connect'
import { example, formEndpoint, endpoints } from './lab-requests'
import { B, Field, Hint, Select } from './ui'
import { number, type Model } from './data'
const json = (d: unknown) => JSON.stringify(d, null, 2)
export const feature = (m: Model, k: 'vision' | 'tools') => !!m.card?.[k] && !m.blocked?.includes(k)
function snippet(m: Model, kind: string) {
  const url = callURL(m),
    base =
      m.kind === 'messages'
        ? location.origin
        : ['generate', 'embedContent', 'batchEmbedContents'].includes(m.kind)
          ? location.origin + '/v1beta'
          : baseURL()
  const body = example({ id: m.id, kind: m.kind, max_output_tokens: m.maxOutput }, m.kind)
  const max = m.contextLimit
    ? Math.min(m.maxOutput, Math.max(1, Math.floor(m.contextLimit / 4)))
    : m.maxOutput
  const short = !!m.contextLimit && m.contextLimit < 8192
  switch (kind) {
    case 'socket': {
      const query = example({ id: m.id, kind: m.kind, max_output_tokens: m.maxOutput }, 'responses')
      return {
        hint: 'Node.js 24 · 在服务端设置 NICEAPI_KEY。示例走 Responses 流，完成后关闭连接。发送前可在下方检查该模型的 Responses 线路。',
        code: `const ws = new WebSocket(${JSON.stringify(location.origin.replace(/^http/, 'ws') + '/v1/responses')}, {
  headers: { Authorization: 'Bearer ' + process.env.NICEAPI_KEY }
})
ws.onopen = () => ws.send(JSON.stringify(${json({ type: 'response.create', stream_id: 'main', store: false, ...query })}))
ws.onmessage = ({ data }) => {
  const event = JSON.parse(data)
  if (event.type === 'response.output_text.delta') process.stdout.write(event.delta)
  if (event.type === 'error') console.error(event.error)
  if (['error', 'response.completed', 'response.incomplete'].includes(event.type)) ws.close()
}
ws.onerror = () => console.error('请检查访问密钥和 WebSocket 代理设置')`,
      }
    }
    case 'editor': {
      const ok = m.contextLimit && m.contextLimit > max
      return {
        hint: ok
          ? '在 VS Code 的「管理语言模型」中添加 Custom Endpoint，在 models 数组里添加以下单项，保留编辑器生成的密钥引用。'
          : '当前线路未提供足够的上下文上限信息。请向管理员确认后再配置编辑器。',
        warn: short
          ? '该模型上下文较短，系统指令和工具定义可能已占满窗口。建议使用站内体验或精简客户端，勿虚增上限。'
          : '',
        code: ok
          ? json({
              id: m.id,
              name: m.id,
              url,
              apiType: m.kind === 'chat' ? 'chat-completions' : 'responses',
              toolCalling: feature(m, 'tools'),
              vision: feature(m, 'vision'),
              maxInputTokens: m.contextLimit! - max,
              maxOutputTokens: max,
              ...(m.blocked?.includes('stream') ? { streaming: false } : {}),
            })
          : '',
        doc: 'https://code.visualstudio.com/docs/agent-customization/model-providers',
      }
    }
    case 'fetch':
      return {
        hint: 'Node.js · 在服务端环境配置 NICEAPI_KEY。直接调用会产生实际用量。',
        code: `const result = await fetch(${JSON.stringify(url)}, {
  method: "POST",
  headers: {
    Authorization: "Bearer " + process.env.NICEAPI_KEY,
    "Content-Type": "application/json",
    "Idempotency-Key": crypto.randomUUID()
  },
  body: JSON.stringify(${JSON.stringify(body)}),
  signal: AbortSignal.timeout(120000)
})
console.log(result.status, result.headers.get("x-request-id"))
if (!result.ok) throw new Error(await result.text())
${m.kind === 'speech' ? 'const audio = await result.arrayBuffer()' : 'console.log(await result.json())'}`,
      }
    case 'http':
      return {
        hint: '保存成 .http，替换变量引用。建议使用编辑器提供的本地私密环境。',
        code: `POST ${url}
Authorization: Bearer {{NICEAPI_KEY}}
Content-Type: application/json

${json(body)}`,
      }
    case 'postman':
      return {
        hint: '在 Postman 导入此集合，在本地环境创建 NICEAPI_KEY。第一项只列出模型，第二项会实际调用。',
        file: 'niceapi.postman_collection.json',
        code: json({
          info: {
            name: 'NiceAPI · ' + m.id,
            schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
          },
          auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{NICEAPI_KEY}}', type: 'string' }] },
          item: [
            { name: '列出授权模型', request: { method: 'GET', url: baseURL() + '/models' } },
            {
              name: m.id,
              request: {
                method: 'POST',
                url,
                header: [{ key: 'Content-Type', value: 'application/json' }],
                body: { mode: 'raw', raw: json(body), options: { raw: { language: 'json' } } },
              },
            },
          ],
        }),
      }
    case 'pwsh':
      return {
        hint: 'PowerShell 7 · 先在当前终端环境设置 NICEAPI_KEY。执行后会实际调用。',
        code: `$headers = @{
    Authorization = "Bearer $env:NICEAPI_KEY"
    "Idempotency-Key" = [guid]::NewGuid().ToString()
}
$payload = @'
${json(body)}
'@
Invoke-RestMethod -Method Post -Uri '${url}' -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $payload${m.kind === 'speech' ? " -OutFile 'voice.mp3'" : ''}`,
      }
    case 'curl':
      return { hint: '使用环境变量 NICEAPI_KEY。执行后会实际调用，上传文件时请修改路径。', code: curlFor(m) }
    default:
      return {
        hint:
          m.kind === 'messages'
            ? 'Anthropic SDK 会拼接 /v1/messages，Base URL 填站点根地址。发送厂商专属参数前请先检查线路。'
            : ['generate', 'embedContent', 'batchEmbedContents'].includes(m.kind)
              ? 'Gemini 原生 REST 接口使用 /v1beta。支持请求头 x-goog-api-key，密钥不可写进网址。'
              : '兼容 OpenAI 的客户端通常填写根地址。需要完整路径时使用下方调用地址。密钥请单独填写。',
        code: json({
          base_url: base,
          model: m.id,
          url,
          api: m.kind === 'chat' ? 'chat-completions' : m.kind,
          ...(m.contextLimit ? { context_window: m.contextLimit } : {}),
          ...(['chat', 'responses', 'completion'].includes(m.kind) ? { max_output_tokens: m.maxOutput } : {}),
        }),
      }
  }
}
function download(data: string, name: string) {
  const href = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = href
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 30000)
}
export default function ClientKit({ m }: { m: Model }) {
  return m.kind === 'realtime' ? <RealtimeClient id={m.id} /> : <HttpClientKit m={m} />
}
function HttpClientKit({ m }: { m: Model }) {
  const { s, readOnly, privatePage, access } = useSite()
  const [selected, pick] = useState('info'),
    [mode, switchMode] = useState(m.kind),
    [key, change] = useState(''),
    [busy, checking] = useState(false)
  const [result, show] = useState<Result>(),
    [err, fail] = useState('')
  const keys = suitable(s, m)
  const usable = keys.find((k) => k.id === key) || keys[0]
  const protocols = endpoints({
    id: m.id,
    kind: m.kind,
    max_output_tokens: m.maxOutput,
    endpoints: m.endpoints || [m.kind],
  })
  const protocol = Object.hasOwn(protocols, mode) ? mode : m.kind
  const target = { ...m, kind: protocol }
  const presets: Record<string, string> = { info: '通用参数', curl: 'cURL' }
  if (!formEndpoint(m.kind))
    Object.assign(presets, {
      pwsh: 'PowerShell',
      fetch: 'Node.js · fetch',
      http: 'HTTP 文件',
      postman: 'Postman 集合',
    })
  if (['chat', 'responses'].includes(protocol)) {
    presets.editor = 'VS Code'
    if (!m.blocked?.includes('stream') && m.endpoints?.includes('responses')) presets.socket = 'WebSocket'
  }
  const which = Object.hasOwn(presets, selected) ? selected : 'info'
  const data = snippet(target, which)
  async function check() {
    if (!usable || busy) return
    checking(true)
    fail('')
    show(undefined)
    try {
      show(
        await checkRoute(
          m,
          s.project,
          usable.id,
          which === 'socket' ? 'responses' : protocol,
          which === 'socket',
        ),
      )
    } catch (e) {
      fail(errorText(e))
    } finally {
      checking(false)
    }
  }
  const issue = blockedBy(result)
  return (
    <div className="stack client-kit">
      {Object.keys(protocols).length > 1 && (
        <div className="kit-protocol">
          <Field label="调用协议">
            <Select
              label="调用协议"
              options={protocols}
              value={protocol}
              disabled={busy}
              onChange={(v) => {
                switchMode(v)
                show(undefined)
                fail('')
              }}
            />
          </Field>
          <code title={callURL(target)}>{callURL(target)}</code>
          <CopyAction label="复制此接口" text={callURL(target)} variant="compact" />
        </div>
      )}
      <div className="kit-bar">
        <Select
          label="客户端"
          options={presets}
          value={which}
          disabled={busy}
          onChange={(item) => {
            pick(item)
            show(undefined)
            fail('')
          }}
        />
        {data.code && <CopyAction label="复制配置" text={data.code} />}
        {data.file && (
          <B size="sm" variant="border" icon={Download} onClick={() => download(data.code, data.file!)}>
            下载
          </B>
        )}
      </div>
      <p>
        {data.hint}{' '}
        {data.doc && (
          <a href={data.doc} className="text-action" rel="noreferrer" target="_blank">
            配置文档 ↗
          </a>
        )}
      </p>
      {data.warn && <Hint tone="orange">{data.warn}</Hint>}
      {!!data.code && <pre className="kit-code">{data.code}</pre>}
      {!readOnly && (
        <div className="kit-test">
          {privatePage && usable ? (
            <>
              <Field label="调用身份">
                <Select
                  label="检查密钥"
                  value={usable.id}
                  options={Object.fromEntries(keys.map((k) => [k.id, k.name + ' · ' + k.prefix]))}
                  onChange={(v) => {
                    change(v)
                    show(undefined)
                    fail('')
                  }}
                  disabled={busy}
                />
              </Field>
              <B variant="soft" icon={Cable} onClick={check} busy={busy}>
                检查接入
              </B>
            </>
          ) : (
            <B variant="border" icon={Cable} onClick={() => access(privatePage ? 'keys' : 'start')}>
              {!privatePage ? '在工作台检查接入' : '配置可用密钥'}
            </B>
          )}
        </div>
      )}
      {!!(err || result) && (
        <div className="kit-result" data-fail={!!(err || issue)}>
          {err || issue ? <TriangleAlert size={17} /> : <CheckCircle2 size={17} />}
          {err || issue || '可发起调用'}
          {result && (
            <span>
              示例输入约 {number(result.input_estimate)} tokens · 预留上限 {'$' + result.reserve} · 价表 #
              {result.price_version}
              {result.agreement
                ? ' · ' + result.agreement.label + ' ' + result.agreement.bps / 100 + '%'
                : ''}
            </span>
          )}
        </div>
      )}
      {!readOnly && <small>只检查示例请求的授权、预算和路由，不调用上游，不扣费。</small>}
    </div>
  )
}
