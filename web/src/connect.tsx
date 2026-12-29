import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Link2, Code2, Braces, ChevronRight, Terminal } from 'lucide-react'
import { useSite } from './brain'
import { endpointPath, example, formEndpoint } from './lab-requests'
import { Select, cx } from './ui'
import type { Model } from './data'
import { realtimeAddress } from './realtime'

export const baseURL = () => location.origin + '/v1'
export const callURL = (model: Model) =>
  model.kind === 'realtime'
    ? realtimeAddress(model.id, location.origin)
    : location.origin + endpointPath(model.id, model.kind)
export const curlFor = (m: Model) => {
  if (m.kind === 'realtime') throw new Error('实时模型需要 WebSocket 客户端。')
  const body = example({ id: m.id, kind: m.kind, max_output_tokens: m.maxOutput }, m.kind)
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
  const lines = ['curl ' + quote(callURL(m)), '-H "Authorization: Bearer $NICEAPI_KEY"']
  if (formEndpoint(m.kind)) {
    for (const [field, value] of Object.entries(body))
      lines.push('--form-string ' + quote(field + '=' + String(value)))
    lines.push(m.kind === 'imageEdit' ? "-F 'image=@image.png'" : "-F 'file=@audio.mp3'")
  } else {
    lines.push("-H 'Content-Type: application/json'", '-d ' + quote(JSON.stringify(body)))
  }
  if (m.kind === 'speech') lines.push('--output voice.mp3')
  return lines.join(' \\\n  ')
}

export function CopyAction({
  text,
  label,
  tip,
  icon: Icon = Copy,
  variant = '',
}: {
  text: string
  label: string
  tip?: string
  icon?: typeof Copy
  variant?: string
}) {
  const { copy } = useSite()
  const [ok, set] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    set(false)
    return () => window.clearTimeout(timer.current)
  }, [text])
  return (
    <button
      type="button"
      className={cx('connect-copy', variant, ok && 'is-copied')}
      title={tip || label}
      aria-label={tip || label}
      onClick={async () => {
        if (!(await copy(text, label + '成功'))) return
        set(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => set(false), 1600)
      }}
    >
      {ok ? <Check size={15} /> : <Icon size={15} />}
      <span>{ok ? '已复制' : label}</span>
    </button>
  )
}

export function Signal() {
  return (
    <svg viewBox="0 0 320 84" className="address-wave" aria-hidden="true" preserveAspectRatio="none">
      {Array.from({ length: 17 }, (_, i) => (
        <path
          key={i}
          d={`M-4 ${35 + i * 3} C72 ${120 - i * 6} 110 ${-38 + i * 5} 178 40 S265 ${98 - i * 6} 330 ${10 + i * 3}`}
          stroke={i === 11 ? '#ff9649' : 'currentColor'}
          strokeWidth={i === 11 ? 1.8 : 0.85}
          fill="none"
        />
      ))}
      <circle cx="178" cy="40" r="4" fill="#ff8c42" />
    </svg>
  )
}

export function BaseStrip() {
  return (
    <section className="address-strip" aria-label="接口根地址">
      <Signal />
      <span className="address-icon">
        <Terminal size={20} />
      </span>
      <div className="address-main">
        <strong>
          接口根地址 <small>Base URL</small>
        </strong>
        <code title={baseURL()}>{baseURL()}</code>
      </div>
      <CopyAction text={baseURL()} label="复制根地址" variant="base" />
    </section>
  )
}

export function EndpointRows({ model, hideBase = false }: { model: Model; hideBase?: boolean }) {
  const realtime = model.kind === 'realtime'
  const rows = [
    { name: '模型名', value: model.id },
    ...(!hideBase && !realtime ? [{ name: '根地址', value: baseURL() }] : []),
    { name: realtime ? '会话地址' : '调用地址', value: callURL(model) },
  ]
  return (
    <div className="connect-list">
      {rows.map(({ name, value }) => (
        <div className="connect-field" key={name}>
          <span>{name}</span>
          <code>{value}</code>
          <CopyAction
            label={name === '会话地址' ? '复制 WebSocket 地址' : '复制' + name}
            text={value}
            variant="compact"
          />
        </div>
      ))}
      {realtime ? (
        <small>WebSocket · 在本机服务中使用请求头认证，请勿在地址中附加密钥。</small>
      ) : (
        <div className="connect-export">
          <CopyAction icon={Code2} text={curlFor(model)} label="复制 cURL" />
          <CopyAction
            icon={Braces}
            text={JSON.stringify({ base_url: baseURL(), model: model.id }, null, 2)}
            label="复制 JSON"
          />
          <small>不含密钥</small>
        </div>
      )}
    </div>
  )
}

export function ConnectionBox({
  list,
  selected,
  select,
}: {
  list: Model[]
  selected: Model
  select: (s: string) => void
}) {
  return (
    <div className="connect-deck">
      <Select
        label="选择接入模型"
        value={selected.id}
        onChange={select}
        options={Object.fromEntries(list.map((m) => [m.id, m.id]))}
      />
      <EndpointRows model={selected} hideBase />
    </div>
  )
}

export function ModelActions({ model: m }: { model: Model }) {
  const { access, readOnly, pop } = useSite()
  return (
    <div className="model-actions">
      <CopyAction text={m.id} label="复制名称" tip={'复制模型名 ' + m.id} />
      <CopyAction
        text={callURL(m)}
        label="复制地址"
        icon={Link2}
        tip={(m.kind === 'realtime' ? '复制 WebSocket 地址 ' : '复制调用地址 ') + m.id}
      />
      <button
        type="button"
        className="try-it"
        onClick={() =>
          readOnly || m.available === false
            ? pop('model', m.id)
            : access((m.kind === 'chat' ? 'play/' : 'lab/') + encodeURIComponent(m.id))
        }
      >
        {readOnly || m.available === false
          ? '详情'
          : m.kind === 'chat'
            ? '体验'
            : m.kind === 'realtime'
              ? '接入'
              : '调试'}
        <ChevronRight size={14} />
      </button>
    </div>
  )
}
