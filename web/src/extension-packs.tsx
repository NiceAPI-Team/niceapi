import { useEffect, useRef, useState } from 'react'
import {
  Check,
  Download,
  FileJson2,
  PackageOpen,
  Upload,
  ShieldCheck,
  Sparkles,
  TextCursorInput,
  Gauge,
} from 'lucide-react'
import { api } from './brain'
import { B, Field, Hint, Label, Overlay, Select } from './ui'
import type { Rule } from './extensions'
type Meta = NonNullable<Rule['package']>
type Item = Pick<Rule, 'kind' | 'name'> & Partial<Pick<Rule, 'value' | 'enabled' | 'endpoints'>>
type Pack = { format: 'niceapi.rules/v1'; info: Meta; rules: Item[] }
const item = (name: string, kind: Rule['kind'], value?: number, endpoints?: string[]): Item => ({
  name,
  kind,
  value,
  endpoints,
})
const builtins = [
  {
    id: 'public-demo',
    name: '公开体验站',
    desc: '控制对话长度，减少试用成本',
    Icon: Gauge,
    rules: [
      item('体验站 · 16 条消息', 'messageLimit', 16),
      item('体验站 · 输出上限', 'outputLimit', 1024),
      item('体验站 · 关闭工具', 'noTools'),
    ],
  },
  {
    id: 'private-chat',
    name: '私密对话',
    desc: '阻止密钥、附件和历史引用',
    Icon: ShieldCheck,
    rules: [
      item('私密 · 密钥检查', 'secrets'),
      item('私密 · 仅文本', 'textOnly'),
      item('私密 · 无状态', 'stateless'),
    ],
  },
  {
    id: 'coding',
    name: '代码协作',
    desc: '降低默认随机性，保留工具调用',
    Icon: TextCursorInput,
    rules: [
      item('编码 · 默认温度', 'temperature', 0.15),
      item('编码 · 拒绝高温', 'temperatureLimit', 0.8),
      item('编码 · 密钥检查', 'secrets'),
    ],
  },
  {
    id: 'copywriting',
    name: '创意写作',
    desc: '给创作接口设置灵活的采样值',
    Icon: Sparkles,
    rules: [
      item('创作 · 默认温度', 'temperature', 0.85, ['chat', 'responses', 'messages', 'generate']),
      item('创作 · 核采样', 'topP', 0.94, ['chat', 'generate']),
    ],
  },
]
type Review = {
  info: Meta
  rules: Rule[]
  previous: Rule[]
  offset: number
  length: number
  notices: unknown[]
  changed: boolean
}
const manifest = (info: Meta, rules: Item[]): Pack => ({ format: 'niceapi.rules/v1', info, rules })
function encode(p: Pack) {
  return JSON.stringify(p, null, 2)
}
function download(p: Pack) {
  const url = URL.createObjectURL(new Blob([encode(p) + '\n'], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${p.info.id}-v${p.info.version}.niceapi-rules.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}
const builtin = (n: number) => {
  const { id, name, rules } = builtins[n]
  return manifest({ id, name, version: 1 }, rules)
}
export function PackLibrary({
  rules,
  version,
  kinds,
  projects,
  initial,
  apply,
  close,
}: {
  rules: Rule[]
  version: number
  kinds: Record<Rule['kind'], { name: string; desc: string }>
  projects: Record<string, string>
  initial: string
  apply: (rules: Rule[], offset: number, project: string) => void
  close: () => void
}) {
  const [project, choose] = useState(initial)
  const [raw, set] = useState(() => encode(builtin(0)))
  const [source, select] = useState('public-demo')
  const [error, fail] = useState('')
  const [result, show] = useState<Review>()
  const [loading, wait] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const installed = new Map<string, Meta>()
  for (const r of rules) if (r.projects[0] === project && r.package) installed.set(r.package.id, r.package)
  const member = (r: Rule, id: string) => r.projects[0] === project && r.package?.id === id
  const exportPack = (info: Meta) =>
    manifest(
      info,
      rules
        .filter((r) => member(r, info.id))
        .map(({ name, kind, value, enabled, endpoints }) => ({ name, kind, value, enabled, endpoints })),
    )
  function reset() {
    request.current++
    fail('')
    show(undefined)
    wait(false)
  }
  function pick(id: string, s: string) {
    if (id === source && s === raw) return
    reset()
    select(id)
    set(s)
  }
  useEffect(() => {
    if (!raw.trim()) return
    const ctl = new AbortController()
    const seq = ++request.current
    const timer = setTimeout(
      async () => {
        try {
          wait(true)
          let pack: unknown
          try {
            pack = JSON.parse(raw)
          } catch {
            throw Error('请粘贴完整的 JSON 规则包')
          }
          const fields = (o: unknown, keys: string[]) =>
            !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => keys.includes(k))
          const value = pack as Pack
          if (
            !fields(pack, ['format', 'info', 'rules']) ||
            value.format !== 'niceapi.rules/v1' ||
            !fields(value.info, ['id', 'name', 'version']) ||
            !Array.isArray(value.rules) ||
            !value.rules.every((r) => fields(r, ['kind', 'name', 'value', 'enabled', 'endpoints']))
          )
            throw Error('仅支持 niceapi.rules/v1 格式，不能包含脚本、凭据或额外字段')
          const result = await api<Review>(
            'extensions/packages/preview',
            { version, rules, project, package: pack },
            ctl.signal,
          )
          if (request.current === seq) show(result)
        } catch (e) {
          if (request.current === seq) fail(e instanceof Error ? e.message : '无法核对规则包')
        } finally {
          if (request.current === seq) wait(false)
        }
      },
      source === 'file' ? 300 : 0,
    )
    return () => {
      clearTimeout(timer)
      ctl.abort()
    }
  }, [raw, source, version, rules, project])
  return (
    <Overlay
      title="规则包库"
      subtitle="选定一个项目，先查看变更。加入草稿不会改变线上请求。"
      width={900}
      close={close}
    >
      <div className="pack-layout">
        <div className="pack-list">
          {builtins.map(({ id, name, desc, Icon }, i) => (
            <button
              type="button"
              key={id}
              aria-pressed={id === source}
              onClick={() => pick(id, encode(builtin(i)))}
            >
              <i>
                <Icon size={19} />
              </i>
              <span>
                <b>{name}</b>
                <small>{desc}</small>
              </span>
              {installed.has(id) && <Check size={16} />}
            </button>
          ))}
          <button type="button" aria-pressed={source === 'file'} onClick={() => pick('file', '')}>
            <i>
              <FileJson2 size={19} />
            </i>
            <span>
              <b>导入规则包</b>
              <small>选取文件或粘贴 JSON</small>
            </span>
          </button>
          {Array.from(installed.values())
            .filter((m) => !builtins.some((b) => b.id === m.id))
            .map((m) => (
              <button
                type="button"
                key={m.id}
                aria-pressed={source === m.id}
                onClick={() => pick(m.id, encode(exportPack(m)))}
              >
                <i>
                  <PackageOpen size={19} />
                </i>
                <span>
                  <b>{m.name}</b>
                  <small>当前草稿 · v{m.version}</small>
                </span>
              </button>
            ))}
        </div>
        <div className="stack pack-detail">
          <Field label="应用到项目">
            <Select
              label="应用到项目"
              options={projects}
              value={project}
              onChange={(v) => {
                if (v === project) return
                reset()
                choose(v)
                if (source !== 'file' && !builtins.some((t) => t.id === source))
                  pick('public-demo', encode(builtin(0)))
              }}
            />
          </Field>
          {source === 'file' && (
            <>
              <input
                ref={file}
                type="file"
                hidden
                accept="application/json,.json"
                onChange={async (e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (!f) return
                  if (f.size > 16384) {
                    pick('file', '')
                    fail('文件过大，请选择 16 KiB 以内的规则包')
                    return
                  }
                  try {
                    pick('file', await f.text())
                  } catch {
                    fail('无法读取文件')
                  }
                }}
              />
              <div className="pack-scope">
                <B size="sm" icon={Upload} variant="border" onClick={() => file.current?.click()}>
                  选择 JSON
                </B>
                <B size="sm" variant="ghost" icon={Download} onClick={() => download(builtin(0))}>
                  下载示例
                </B>
              </div>
              <textarea
                className="pack-json"
                maxLength={16384}
                spellCheck={false}
                aria-label="规则包 JSON"
                value={raw}
                placeholder="请粘贴 niceapi.rules/v1 规则包。不要包含口令或密钥。"
                onChange={(e) => pick('file', e.target.value)}
              />
            </>
          )}
          {error && (
            <p className="fin-error" role="alert">
              {error}
            </p>
          )}
          {loading && <p role="status">正在检查版本和适用范围…</p>}
          {result && (
            <>
              <div className="pack-scope">
                <strong>
                  {result.info.name} · v{result.info.version}
                </strong>
                <Label tone="blue">
                  {result.previous.length
                    ? result.changed
                      ? '替换已有组合'
                      : '已在草稿中'
                    : '新增 ' + result.length + ' 项'}
                </Label>
              </div>
              <div className="pack-lines">
                {result.rules.slice(result.offset, result.offset + result.length).map((r) => (
                  <div key={r.name}>
                    <div>
                      <strong>{kinds[r.kind].name}</strong>
                      <small>{kinds[r.kind].desc}</small>
                    </div>
                    <Label tone={r.enabled ? 'green' : 'muted'}>
                      {r.enabled ? (r.value ?? '启用') : '暂停'}
                    </Label>
                  </div>
                ))}
              </div>
              {!!result.notices.length && (
                <Hint tone="orange">合并后有 {result.notices.length} 处重叠或冲突，请在预演中检查。</Hint>
              )}
              {result.changed && !!result.previous.length && (
                <Hint tone="orange">
                  将替换本项目已有的 {result.previous.length}{' '}
                  条关联规则，包括手动调整。先下载当前配置可保留旧值。
                </Hint>
              )}
              <small>
                只导入内置规则及其参数，适用于目标项目的全部文本生成模型。导出保留规则名称及参数，省略本地项目、模型和账号。
              </small>
              <div className="pack-scope">
                <B
                  size="sm"
                  variant="border"
                  icon={Download}
                  onClick={() =>
                    download(
                      result.previous.length
                        ? exportPack(installed.get(result.info.id) || result.info)
                        : JSON.parse(raw),
                    )
                  }
                >
                  {result.previous.length ? '导出当前配置' : '下载规则包'}
                </B>
                {!!result.previous.length && (
                  <B
                    size="sm"
                    variant="dangerSoft"
                    onClick={() =>
                      apply(
                        rules.filter((r) => !member(r, result.info.id)),
                        0,
                        project,
                      )
                    }
                  >
                    从草稿移除
                  </B>
                )}
                <B
                  size="sm"
                  disabled={!result.changed}
                  onClick={() => apply(result.rules, result.offset, project)}
                >
                  {!result.changed ? '已加入' : result.previous.length ? '替换到草稿' : '加入草稿'}
                </B>
              </div>
            </>
          )}
        </div>
      </div>
    </Overlay>
  )
}
