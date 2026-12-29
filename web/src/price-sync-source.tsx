import { useEffect, useRef, useState } from 'react'
import { CloudDownload, FileJson, Upload } from 'lucide-react'
import { useSite } from './brain'
import { B, Field, Hint, Overlay } from './ui'
import { byteLimit, parseCatalog, sources, type Catalog } from './price-sync-data'

export type Loaded = { catalog: Catalog; origin: string; at: number }
const addresses = {
  openrouter: 'openrouter.ai/api/v1/models',
  litellm: 'BerriAI/litellm · model_prices_and_context_window.json',
}

export function QuoteSource({ close, loaded }: { close: () => void; loaded: (value: Loaded) => void }) {
  const { s } = useSite()
  const file = useRef<HTMLInputElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const active = useRef<AbortController | null>(null)
  const [busy, work] = useState('')
  const [error, fail] = useState('')
  useEffect(() => () => active.current?.abort(), [])
  const read = async (source?: keyof typeof addresses, local?: File) => {
    if (active.current) return
    const ctl = new AbortController()
    active.current = ctl
    work(source || 'local')
    fail('')
    const timer = window.setTimeout(() => ctl.abort(), 30000)
    try {
      let raw = ''
      let origin = '本地导入'
      let at = Date.now()
      if (source) {
        const response = await fetch('/api/pricing/catalog?source=' + source, {
          method: 'GET',
          credentials: 'same-origin',
          redirect: 'error',
          cache: 'no-store',
          headers: { 'x-niceapi': '1' },
          signal: ctl.signal,
        })
        if (!response.ok)
          throw new Error(
            response.status === 403
              ? '仅管理员可以获取公开报价。'
              : `未能获取公开报价（HTTP ${response.status}），请稍后重试或导入本地文件。`,
          )
        const fetched = Number(response.headers.get('X-NiceAPI-Quote-Fetched-At'))
        const known = fetched > 0 && Number.isSafeInteger(fetched) && fetched <= Date.now() + 300000
        at = known ? fetched : Date.now()
        origin = known ? '网关获取' : '本次读取'
        raw = await response.text()
      } else if (local) {
        if (!local.name.toLowerCase().endsWith('.json')) throw new Error('请选取 .json 文件。')
        if (local.size > byteLimit) throw new Error('报价文件不能超过 8 MiB。')
        raw = await local.text()
      } else {
        raw = input.current?.value || ''
        if (input.current) input.current.value = ''
        if (!raw.trim()) throw new Error('请先粘贴脱敏后的 JSON。')
      }
      if (!ctl.signal.aborted) loaded({ catalog: parseCatalog(raw, source), origin, at })
    } catch (error) {
      fail(
        error instanceof TypeError || error instanceof DOMException
          ? '无法读取报价，请重试或改用本地 JSON。'
          : error instanceof Error
            ? error.message
            : '无法读取报价。',
      )
    } finally {
      active.current = null
      window.clearTimeout(timer)
      work('')
    }
  }
  return (
    <Overlay
      title="导入报价 / 比价"
      subtitle="只解析公开价格目录，无需提供密钥。关闭后清除本次导入。"
      width={690}
      close={close}
      className="quote-dialog"
    >
      <div className="quote-source stack">
        <div className="quote-local">
          <FileJson size={25} />
          <div>
            <strong>本地 JSON</strong>
            <small>OpenRouter、LiteLLM、New API 或 NiceAPI 报价快照 · 最大 8 MiB</small>
          </div>
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            hidden
            aria-label="选择报价文件"
            onChange={(event) => {
              const selected = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (selected) void read(undefined, selected)
            }}
          />
          <B icon={Upload} size="sm" variant="border" disabled={!!busy} onClick={() => file.current?.click()}>
            选择文件
          </B>
        </div>
        <details className="live-detail">
          <summary>从 New API 迁入报价</summary>
          <small>
            从有权访问的源站保存 <code>/api/pricing</code> 的完整 JSON，或选用已开放的{' '}
            <code>/api/ratio_config</code> 响应。文件只在本机读取。请勿粘贴管理接口数据、地址或密钥。
          </small>
        </details>
        <Field label="粘贴脱敏报价" hint="源文件仅在浏览器内解析。不要粘贴配置、请求日志或访问凭据。">
          <textarea
            ref={input}
            className="entry quote-paste"
            spellCheck={false}
            autoComplete="off"
            aria-label="粘贴脱敏报价"
            disabled={!!busy}
            placeholder={
              '示例格式\n{"data":[{"id":"vendor/model","pricing":{"prompt":"0.000002","completion":"0.000008"}}]}'
            }
          />
        </Field>
        {error && (
          <div role="alert">
            <Hint tone="orange">{error}</Hint>
          </div>
        )}
        <B busy={busy === 'local'} disabled={!!busy} onClick={() => read()}>
          解析并比价
        </B>
        <div className="quote-online">
          <strong>也可手动获取公开报价</strong>
          <small>
            {s.demo
              ? '演示模式只支持本地导入。'
              : '本站网关只请求固定公开目录，超时 20 秒，缓存 15 分钟。不会发送本地模型、用量或价格。'}
          </small>
          {(['openrouter', 'litellm'] as const).map((id) => (
            <div key={id}>
              <div>
                <b>{sources[id]}</b>
                <small>{addresses[id]}</small>
              </div>
              <B
                icon={CloudDownload}
                variant="border"
                size="sm"
                busy={busy === id}
                disabled={!!busy || s.demo}
                onClick={() => read(id)}
              >
                获取 {sources[id]}
              </B>
            </div>
          ))}
        </div>
      </div>
    </Overlay>
  )
}
