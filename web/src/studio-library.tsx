import { useState } from 'react'
import {
  ArrowDownToLine,
  Archive,
  BookMarked,
  Clock3,
  History,
  Plus,
  Pin,
  Star,
  Trash2,
  X,
  PencilLine,
  Check,
  Copy,
  Download,
  RotateCcw,
} from 'lucide-react'
import { useSite, errorText } from './brain'
import { Input } from './common'
import { B, IconBtn, cx, Hint, Field, Seg, SearchBox } from './ui'
import {
  type Turn,
  type Library,
  type Recipe,
  type Thread,
  startingRecipes,
  downloadText,
  libraryKey,
  snapshot,
  readLibrary,
  writeLibrary,
  transcript,
} from './conversations'

type Props = {
  turns: Turn[]
  locked: boolean
  modelIds: string[]
  instruction: string
  prompt: string
  apply: (r: Recipe) => void
  restore: (v: Thread) => void
  start: () => void
  tab: 'prompts' | 'history'
}
const starter = { id: '', name: '', instruction: '', prompt: '' }
const date = (at: number) =>
  new Date(at).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
export function StudioLibrary({
  turns,
  locked,
  modelIds,
  instruction,
  prompt,
  apply,
  restore,
  start,
  tab,
}: Props) {
  const { s, note, copy } = useSite()
  const key = libraryKey(s.viewerId, s.project)
  const [lib, update] = useState<Library>(() => {
    try {
      return readLibrary(key)
    } catch {
      return { threads: [], recipes: [] }
    }
  })
  const [confirm, ask] = useState(''),
    [query, search] = useState(''),
    [form, edit] = useState<Recipe | null>(null),
    [label, rename] = useState(''),
    [group, groupBy] = useState('all')
  const [issue, fail] = useState('')
  const write = (next: () => Library, success: string) => {
    try {
      update(writeLibrary(key, lib, next()))
      ask('')
      fail('')
      if (success) note(success)
      return true
    } catch (e) {
      fail(errorText(e))
      return false
    }
  }
  const includes = (v: string) => v.toLowerCase().includes(query.toLowerCase().trim())
  const visible = lib.threads
    .filter((t) => includes([t.title, ...t.models].join(' ')))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at)
  const custom = lib.recipes
  const recipes = [...custom, ...(group === 'all' ? startingRecipes : [])].filter((r) =>
    includes([r.name, r.prompt, r.instruction].join(' ')),
  )
  const confirmRow = (title: string, action: () => void) => (
    <div className="studio-confirm">
      <span>{title}</span>
      <button className="text-action" disabled={locked} onClick={action}>
        确认
      </button>
      <button onClick={() => ask('')}>取消</button>
    </div>
  )
  const select = (r: Recipe) => {
    if ((prompt.trim() && r.prompt && r.prompt !== prompt) || (instruction && instruction !== r.instruction))
      ask('apply-' + r.id)
    else apply(r)
  }
  const archive = () => {
    if (
      write(
        () => ({ ...lib, threads: [snapshot(turns, modelIds, label), ...lib.threads] }),
        '已在本机保存对话副本',
      )
    )
      rename('')
  }
  return (
    <div className="studio-library">
      {issue && <Hint tone="orange">{issue}</Hint>}
      {tab === 'prompts' ? (
        <>
          {form ? (
            <div className="stack">
              <div className="studio-lib-top">
                <strong>{form.id ? '编辑模板' : '新建模板'}</strong>
                <IconBtn label="取消编辑" icon={X} onClick={() => edit(null)} />
              </div>
              <Input
                label="模板名称"
                v={form.name}
                change={(name) => edit({ ...form, name })}
                maxLength={36}
                placeholder="例如 周报整理"
              />
              <Field label="系统指令">
                <textarea
                  aria-label="模板系统指令"
                  value={form.instruction}
                  onChange={(e) => edit({ ...form, instruction: e.target.value })}
                  className="entry"
                  rows={5}
                  maxLength={8192}
                />
              </Field>
              <Field label="开场消息">
                <textarea
                  aria-label="模板开场消息"
                  value={form.prompt}
                  onChange={(e) => edit({ ...form, prompt: e.target.value })}
                  className="entry"
                  rows={4}
                  maxLength={8192}
                />
              </Field>
              <B
                icon={Check}
                disabled={!form.name.trim() || !(form.instruction.trim() || form.prompt.trim())}
                onClick={() => {
                  const next = { ...form, name: form.name.trim(), id: form.id || crypto.randomUUID() }
                  if (
                    write(
                      () => ({ ...lib, recipes: [next, ...custom.filter((r) => r.id !== next.id)] }),
                      '模板已保存在本机',
                    )
                  ) {
                    edit(null)
                    search('')
                  }
                }}
              >
                保存到本机
              </B>
              <small>模板只保存在当前浏览器，公共电脑请勿保存敏感内容。</small>
            </div>
          ) : (
            <>
              <div className="studio-lib-top">
                <Seg
                  name="模板来源"
                  options={{ all: '全部', mine: '我的' }}
                  value={group}
                  onChange={groupBy}
                />
                <B
                  variant="soft"
                  size="sm"
                  icon={Plus}
                  onClick={() => edit({ ...starter, instruction, prompt })}
                >
                  新建
                </B>
              </div>
              {custom.length > 0 && <SearchBox value={query} onChange={search} placeholder="搜索提示词" />}
              <div className="studio-lib-list">
                {recipes.map((r, i) => {
                  const mine = custom.some((c) => c.id === r.id)
                  return (
                    <div
                      className={cx(
                        'studio-recipe',
                        r.instruction && r.instruction === instruction ? 'is-chosen' : '',
                      )}
                      key={r.id}
                    >
                      <button
                        className="studio-use"
                        disabled={locked}
                        onClick={() => select(r)}
                        title={r.instruction || r.prompt}
                      >
                        <strong>
                          <span>{mine ? <Star size={14} /> : String(i + 1).padStart(2, '0')}</span>
                          {r.name}
                        </strong>
                        <span>{r.instruction || r.prompt}</span>
                      </button>
                      <div className="studio-edit">
                        <IconBtn
                          label={(mine ? '编辑 ' : '复制模板 ') + r.name}
                          icon={mine ? PencilLine : Copy}
                          size={14}
                          onClick={() => edit(mine ? r : { ...r, id: '' })}
                        />
                        {mine && (
                          <IconBtn
                            label={'移除 ' + r.name}
                            icon={Trash2}
                            size={14}
                            onClick={() => ask('delete-' + r.id)}
                          />
                        )}
                      </div>
                      {confirm === 'apply-' + r.id &&
                        confirmRow('替换指令或草稿？', () => {
                          ask('')
                          apply(r)
                        })}
                      {confirm === 'delete-' + r.id &&
                        confirmRow('删除这个模板？', () =>
                          write(
                            () => ({ ...lib, recipes: custom.filter((v) => v.id !== r.id) }),
                            '已删除模板',
                          ),
                        )}
                    </div>
                  )
                })}
                {!recipes.length && (
                  <div className="studio-empty">
                    <BookMarked size={28} />
                    <p>{query ? '没有匹配的模板' : '把常用指令保存成模板，下次直接使用。'}</p>
                  </div>
                )}
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <div className="studio-lib-top">
            <strong>
              <History size={16} />
              本机收藏
            </strong>
            <B
              size="sm"
              variant="soft"
              icon={Archive}
              disabled={locked || !turns.length}
              onClick={() => {
                rename('')
                ask('archive')
              }}
            >
              保存副本
            </B>
          </div>
          {confirm === 'archive' && (
            <div className="stack studio-recorder">
              <Input
                label="收藏标题"
                maxLength={60}
                v={label}
                change={rename}
                placeholder={turns[0]?.prompt?.slice(0, 22) || '对话副本'}
              />
              <small>
                只保存可见问答与请求编号。不会保存附件、密钥、推理过程或系统指令。共享电脑请勿保存敏感内容。
              </small>
              <div className="row gap-2">
                <B size="sm" onClick={archive} disabled={locked || !turns.length}>
                  保存在本机
                </B>
                <B size="sm" variant="ghost" onClick={() => ask('')}>
                  取消
                </B>
              </div>
            </div>
          )}
          <div className="studio-export">
            <button
              title="复制当前问答"
              disabled={!turns.length || locked}
              onClick={() => copy(transcript(turns), '已复制当前问答')}
            >
              <Copy size={14} />
              复制
            </button>
            <button
              title="导出当前对话 Markdown"
              disabled={!turns.length || locked}
              onClick={() => downloadText('niceapi-chat.md', transcript(turns))}
            >
              <Download size={14} />
              导出
            </button>
            <button disabled={locked} onClick={start}>
              <Plus size={14} />
              新对话
            </button>
          </div>
          {lib.threads.length > 2 && (
            <SearchBox value={query} onChange={search} placeholder="搜索标题或模型" />
          )}
          {!visible.length && (
            <div className="studio-empty">
              <Clock3 size={26} />
              <p>{query ? '暂无匹配的对话' : '对话默认不留存。在这里保存副本，方便以后接着聊。'}</p>
            </div>
          )}
          <div className="studio-lib-list">
            {visible.map((t) => (
              <div key={t.id} className="studio-recipe">
                <button className="studio-use" disabled={locked} onClick={() => ask('restore-' + t.id)}>
                  <strong>
                    {t.pinned && <Pin size={14} />}
                    {t.title}
                  </strong>
                  <span>
                    {date(t.at)} · {t.turns.length} 轮
                  </span>
                  <span>{t.models.join(' / ')}</span>
                </button>
                <div className="studio-edit">
                  <IconBtn
                    size={14}
                    label={t.pinned ? '取消置顶' : '置顶'}
                    icon={Pin}
                    onClick={() =>
                      write(
                        () => ({
                          ...lib,
                          threads: lib.threads.map((v) => (v.id === t.id ? { ...t, pinned: !t.pinned } : v)),
                        }),
                        '',
                      )
                    }
                  />
                  <IconBtn
                    size={14}
                    label="导出这份收藏"
                    icon={ArrowDownToLine}
                    onClick={() => downloadText('niceapi-chat.md', transcript(t.turns))}
                  />
                  <IconBtn
                    size={14}
                    label="删除这份收藏"
                    icon={Trash2}
                    onClick={() => ask('delete-' + t.id)}
                  />
                </div>
                {confirm === 'restore-' + t.id &&
                  confirmRow('恢复问答并沿用当前密钥？', () => {
                    ask('')
                    restore(t)
                  })}
                {confirm === 'delete-' + t.id &&
                  confirmRow('永久删除这份副本？', () =>
                    write(
                      () => ({ ...lib, threads: lib.threads.filter((v) => v.id !== t.id) }),
                      '已移除收藏',
                    ),
                  )}
              </div>
            ))}
          </div>
          {(lib.threads.length > 0 || issue) && (
            <button className="studio-wipe" onClick={() => ask('clear')}>
              <RotateCcw size={13} />
              清空本机收藏
            </button>
          )}
          {confirm === 'clear' &&
            confirmRow('移除所有对话副本？', () => write(() => ({ ...lib, threads: [] }), '已清空本机对话'))}
        </>
      )}
    </div>
  )
}
