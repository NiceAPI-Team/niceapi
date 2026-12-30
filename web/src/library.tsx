import { useRef, useState } from 'react'
import {
  FileSearch,
  FileText,
  Search,
  FolderPlus,
  Plus,
  FileUp,
  Trash2,
  RefreshCw,
  Unlink,
  LogOut,
  LibraryBig,
  Code2,
  Layers,
  Copy,
} from 'lucide-react'
import { useSite, useAction } from './brain'
import { B, Box, CopyButton, Empty, Field, Hint, IconBtn, Label, Overlay, Select } from './ui'
import { Input, Form } from './common'
import { AuthorizedTool, type AccessClient } from './tool-access'
import { stamp } from './data'
import { Signal } from './connect'
type Folder = {
  id: string
  name: string
  expires_at: number
  file_counts: { completed: number }
  usage_bytes: number
}
type Doc = {
  id: string
  filename: string
  bytes: number
  expires_at: number
  purpose: string
  redacted?: boolean
}
type Hit = { file_id: string; filename: string; score: number; content: { text: string }[] }
type Group<T> = { data: T[] }
type Snapshot = { folders: Folder[]; files: Doc[]; selected: string; linked: string[] }
type Action = { kind: 'new' | 'code' | 'remove' } | { kind: 'delete' | 'detach'; file: Doc }
const base = 'vector_stores'
const kb = (n: number) => (n < 1024 ? n + ' B' : +(n / 1024).toFixed(1) + ' KiB')
const path = (id: string) => base + '/' + encodeURIComponent(id)
async function read(http: AccessClient['http'], id = ''): Promise<Snapshot> {
  const [{ data: folders }, { data: files }] = await Promise.all([
    http<Group<Folder>>(base),
    http<Group<Doc>>('files?limit=100'),
  ])
  const selected = (folders.find((x) => x.id === id) || folders[0])?.id || ''
  const linked = selected
    ? (await http<Group<{ id: string }>>(path(selected) + '/files')).data.map((x) => x.id)
    : []
  return {
    folders,
    selected,
    linked,
    files: files.filter((f) => f.purpose === 'user_data' || f.purpose === 'assistants'),
  }
}
async function connect({ http }: AccessClient) {
  return { http, initial: await read(http) }
}
type Client = Awaited<ReturnType<typeof connect>>
function excerpt(value: string, query: string) {
  const words = new Set<string>()
  // Build literal alternatives exclusively from alphanumeric text.
  for (const s of query.match(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu) || []) {
    const part = Array.from(s)
    if (part.length >= 2 && /\p{Script=Han}/u.test(s)) {
      for (let n = 1; n < part.length; n++) words.add(part[n - 1] + part[n])
    } else words.add(s)
  }
  if (!words.size) return value
  const matches = new RegExp('(' + [...words].sort((a, b) => b.length - a.length).join('|') + ')', 'giu')
  return value.split(matches).map((v, i) => (i % 2 ? <mark key={i}>{v}</mark> : v))
}
export function DocumentSearch() {
  const { workspace } = useSite()
  return (
    <AuthorizedTool
      title="文档检索"
      sub="在当前密钥的临时资料库里，找到与关键词相关的段落。"
      hint="管理员需先在项目安全中开启文档检索。文档在本站加密保存，最多保留 24 小时。"
      connect={connect}
      extraAction={
        <B variant="border" icon={Layers} onClick={() => workspace('batch')}>
          批处理
        </B>
      }
    >
      {(client, leave) => <Desk client={client} leave={leave} />}
    </AuthorizedTool>
  )
}
function Desk({ client: { http, initial }, leave }: { client: Client; leave: () => void }) {
  const { note, copy } = useSite()
  const { busy, run, error, fail } = useAction()
  const [state, set] = useState(initial)
  const { selected, folders, files, linked } = state
  const folder = folders.find((f) => f.id === selected)
  const [action, view] = useState<Action>()
  const [query, type] = useState('')
  const [last, search] = useState<{ query: string; hits: Hit[] }>()
  const upload = useRef<HTMLInputElement>(null)
  const escape = () => {
    if (!busy) {
      view(undefined)
      fail('')
    }
  }
  const sync = async (id = selected) => {
    search(undefined)
    set(await read(http, id))
  }
  const apiURL = location.origin + '/v1/' + path(selected) + '/search'
  const command = `curl '${apiURL}' \\
  -H "Authorization: Bearer $NICEAPI_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"query":"退款流程","max_num_results":5}'`
  const act = (task: () => Promise<void>) => run(task, '', false)
  const send = (file: File) =>
    act(async () => {
      if (file.size > 131072) throw Error('单个文档最大 128 KiB，请拆分后再试。')
      const form = new FormData()
      form.set('purpose', 'user_data')
      form.set('file', file)
      const doc = await http<Doc>('files', form)
      try {
        await http(path(selected) + '/files', { file_id: doc.id })
      } catch (e) {
        await sync()
        throw e
      }
      await sync()
      note(doc.redacted ? '已自动脱敏并加入资料库' : '文档已加入资料库')
    })
  const find = () =>
    act(async () => {
      const q = query.trim()
      const { data: hits } = await http<Group<Hit>>(path(selected) + '/search', {
        query: q,
        max_num_results: 8,
      })
      search({ hits, query: q })
    })
  function item(file: Doc, inside: boolean) {
    return (
      <div key={file.id} className="doc-row">
        <FileText size={17} />
        <div>
          <b title={file.filename}>{file.filename}</b>
          <small>
            {kb(file.bytes)} · {stamp(file.expires_at * 1000)} 到期
          </small>
        </div>
        {inside ? (
          <IconBtn
            label={'移出 ' + file.filename}
            disabled={busy}
            icon={Unlink}
            onClick={() => view({ kind: 'detach', file })}
          />
        ) : (
          <IconBtn
            label={'加入 ' + file.filename}
            disabled={!folder || busy}
            icon={Plus}
            onClick={() =>
              act(async () => {
                await http(path(selected) + '/files', { file_id: file.id })
                await sync()
              })
            }
          />
        )}
        <IconBtn
          label={'删除 ' + file.filename}
          icon={Trash2}
          disabled={busy}
          onClick={() => view({ kind: 'delete', file })}
        />
      </div>
    )
  }
  const danger = action?.kind === 'remove' || action?.kind === 'delete'
  const out = files.filter((f) => !linked.includes(f.id))
  return (
    <div className="stack doc-desk">
      <div className="doc-bar">
        <span>
          <Label tone="green" dot>
            本站检索
          </Label>{' '}
          不调用模型 · 最长保留 24 小时
        </span>
        <div>
          <IconBtn icon={RefreshCw} label="刷新资料库" disabled={busy} onClick={() => act(() => sync())} />
          {(folder || files.length > 0) && (
            <B
              size="sm"
              variant="border"
              icon={FolderPlus}
              disabled={busy || folders.length >= 8}
              onClick={() => view({ kind: 'new' })}
            >
              新建资料库
            </B>
          )}
          <B variant="ghost" size="sm" icon={LogOut} onClick={leave}>
            断开密钥
          </B>
        </div>
      </div>
      {!action && error && <Hint tone="orange">{error}</Hint>}
      {!folder && !files.length ? (
        <Box>
          <Empty
            title="创建第一个资料库"
            detail="添加 TXT、Markdown、CSV 或 TSV 文本，即可检索可复制的原文片段。"
            icon={LibraryBig}
            action={
              <B icon={FolderPlus} onClick={() => view({ kind: 'new' })}>
                新建资料库
              </B>
            }
          />
        </Box>
      ) : (
        <div className="doc-columns">
          <aside className="box doc-aside">
            {folder ? (
              <>
                <div className="doc-scope">
                  <Select
                    label="当前资料库"
                    options={Object.fromEntries(folders.map((f) => [f.id, f.name]))}
                    value={selected}
                    disabled={busy}
                    onChange={(id) =>
                      act(async () => {
                        await sync(id)
                        type('')
                      })
                    }
                  />
                  <IconBtn
                    label="解散资料库"
                    icon={Trash2}
                    disabled={busy}
                    onClick={() => view({ kind: 'remove' })}
                  />
                </div>
                <div className="doc-summary">
                  <Signal />
                  <div>
                    <span>已用空间</span>
                    <strong>
                      {kb(folder.usage_bytes)} <small>/ 512 KiB</small>
                    </strong>
                    <progress aria-label="已用空间" value={folder.usage_bytes} max={524288} />
                    <small>
                      {linked.length} / 12 份文档 · {stamp(folder.expires_at * 1000)} 到期
                    </small>
                  </div>
                </div>
                <input
                  type="file"
                  aria-label="检索文件"
                  accept=".md,.txt,.csv,.tsv"
                  ref={upload}
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void send(f)
                  }}
                />
                <B
                  wide
                  variant="border"
                  icon={FileUp}
                  disabled={busy || linked.length >= 12}
                  onClick={() => upload.current?.click()}
                >
                  上传文档
                </B>
                <small>UTF-8 文本 · 单份最多 128 KiB</small>
                <div className="doc-list">
                  {files.filter((f) => linked.includes(f.id)).map((f) => item(f, true))}
                </div>
              </>
            ) : (
              <Hint>先新建资料库，再加入下方已有文件。</Hint>
            )}
            {!!out.length && (
              <div className="doc-list">
                <h3>其他文件 · {out.length}</h3>
                {out.map((f) => item(f, false))}
              </div>
            )}
          </aside>
          <Box
            title="查找原文"
            sub="按中英文词项与字词组合排序，分数表示相似度。"
            action={
              folder ? (
                <B size="sm" variant="border" icon={Code2} onClick={() => view({ kind: 'code' })}>
                  调用示例
                </B>
              ) : null
            }
          >
            <div className="doc-search">
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (query.trim() && linked.length && !busy) void find()
                }}
              >
                <input
                  className="entry"
                  aria-label="输入检索词"
                  disabled={busy}
                  maxLength={256}
                  value={query}
                  onChange={(e) => type(e.target.value)}
                  placeholder="输入关键词或一句话，例如 退款流程"
                />
                <B submit icon={Search} disabled={!query.trim() || !linked.length} busy={busy}>
                  检索
                </B>
              </form>
              {!last ? (
                <Empty
                  icon={FileSearch}
                  title={linked.length ? '输入关键词查找相关段落' : '还没有可检索的文档'}
                  detail={
                    linked.length
                      ? '原文仅在本页显示。检索不会向模型发送资料。'
                      : '从左侧上传或选择已保存的文本文件。'
                  }
                />
              ) : last.hits.length ? (
                <div aria-live="polite" className="doc-hits">
                  <small>
                    「{last.query}」· {last.hits.length} 条相关片段
                  </small>
                  {last.hits.map((h, i) => {
                    const value = h.content.map((x) => x.text).join('\n')
                    return (
                      <article key={h.file_id + i}>
                        <div>
                          <FileText size={16} />
                          <b>{h.filename}</b>
                          <Label tone="blue">{Math.round(h.score * 100)}% 相关</Label>
                        </div>
                        <p>{excerpt(value, last.query)}</p>
                        <footer>
                          <CopyButton text={h.file_id} desc="复制文件 ID" />
                          <small>文件 ID</small>
                          <B
                            size="sm"
                            variant="ghost"
                            icon={Copy}
                            onClick={async () => {
                              if (await copy(value)) note('已复制原文')
                            }}
                          >
                            复制原文
                          </B>
                        </footer>
                      </article>
                    )
                  })}
                </div>
              ) : (
                <Empty title="没有匹配到原文" detail="试试资料中的产品名、编号或更短的关键词。" />
              )}
            </div>
          </Box>
        </div>
      )}
      {action && (
        <Overlay
          title={
            action.kind === 'new'
              ? '新建资料库'
              : action.kind === 'code'
                ? '调用示例'
                : action.kind === 'remove'
                  ? '解散资料库'
                  : action.kind === 'delete'
                    ? '删除文档'
                    : '移出资料库'
          }
          width={540}
          close={escape}
        >
          {error && <Hint tone="orange">{error}</Hint>}
          {action.kind === 'new' ? (
            <Form
              busy={busy}
              submit="创建"
              onSubmit={(f) =>
                act(async () => {
                  const created = await http<Folder>(base, { name: String(f.get('name')).trim() })
                  view(undefined)
                  type('')
                  await sync(created.id)
                })
              }
            >
              <Input
                label="资料库名称"
                name="name"
                required
                maxLength={80}
                placeholder="例如 客服手册"
                hint="每把密钥可保存 8 个资料库，创建 24 小时后自动解散。"
              />
            </Form>
          ) : action.kind === 'code' ? (
            <div className="stack">
              <Field label="资料库 ID" tip={<CopyButton text={selected} desc="复制资料库 ID" />}>
                <code>{selected}</code>
              </Field>
              <Field label="检索地址" tip={<CopyButton text={apiURL} desc="复制检索地址" />}>
                <code className="doc-wrap">{apiURL}</code>
              </Field>
              <Field
                label="cURL"
                hint="在本机设置 NICEAPI_KEY 环境变量，示例不包含真实密钥。"
                tip={<CopyButton text={command} desc="复制调用示例" />}
              >
                <pre className="doc-snippet">{command}</pre>
              </Field>
            </div>
          ) : (
            <Form
              busy={busy}
              submit={danger ? (action.kind === 'remove' ? '确认解散' : '确认删除') : '确认移出'}
              secondary={
                <B variant="border" onClick={escape}>
                  取消
                </B>
              }
              onSubmit={() =>
                act(async () => {
                  if (action.kind === 'remove') await http(path(selected), null)
                  else if ('file' in action)
                    await http(
                      (action.kind === 'detach' ? path(selected) + '/' : '') +
                        'files/' +
                        encodeURIComponent(action.file.id),
                      null,
                    )
                  view(undefined)
                  await sync()
                })
              }
            >
              <Hint tone={danger ? 'orange' : 'blue'}>
                {action.kind === 'remove'
                  ? '解散「' + folder?.name + '」后，已上传的文件会独立保留至到期。'
                  : 'file' in action &&
                    (action.kind === 'delete'
                      ? '从所有资料库永久删除「' + action.file.filename + '」，无法撤销。'
                      : '仅解除「' + action.file.filename + '」和当前资料库的关联，文件仍可再次加入。')}
              </Hint>
            </Form>
          )}
        </Overlay>
      )}
    </div>
  )
}
