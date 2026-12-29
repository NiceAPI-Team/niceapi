import { useMemo, useState } from 'react'
import {
  ArrowRight,
  ArrowLeft,
  FileCheck2,
  FileUp,
  Download,
  ShieldCheck,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Table2,
} from 'lucide-react'
import { api, useAction, useLoad, useSite } from './brain'
import { B, CopyButton, Field, Hint, Label, Overlay, Row, SearchBox, Seg, Select, IconBtn, Empty } from './ui'
import { Table } from './access'
import { RateValue } from './prices'
import { kinds, stamp, type Rate, type Lane } from './data'
import {
  assemble,
  columns,
  groups,
  parseLocal,
  projection,
  sampleCsv,
  validatePrefix,
  type Manifest,
  type Sheet,
  type Column,
} from './diagnostics-import'

export type ModelDraft = {
  source: string
  name: string
  at: number
  spec: { kind: string; name: string; rate?: Rate | null; lanes: Lane[] }
}
type Plan = {
  source: string
  channels: (Omit<Manifest['channels'][number], 'url'> & { url: string | null })[]
  models: Manifest['models']
  conflicts: string[]
  blocked: string[]
  proposed: number
  review: string
}
type Payload = { draft: ReturnType<typeof projection>; prefix: string }
type Skip = { channels: string[]; models: string[] }
const command = 'niceapi --migrate backup.sqlite --group=default --out=review.niceapi.json'
const none: Skip = { channels: [], models: [] }

function sample() {
  const url = URL.createObjectURL(new Blob([sampleCsv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'niceapi-channels.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function Intro({ load, busy, example }: { load: (file: File) => void; busy: boolean; example: () => void }) {
  const { s } = useSite()
  return (
    <>
      <div className="dm-intro">
        <section>
          <strong>
            <Table2 size={17} /> 厂商表格或脱敏渠道
          </strong>
          <p>映射列名、合并同名模型。支持 UTF-8 的 CSV、TSV 和 JSON。每条线路占一行。</p>
          <div className="dg-actions">
            <B size="sm" variant="soft" icon={Download} onClick={sample}>
              下载 CSV 模板
            </B>
            <B size="sm" variant="ghost" onClick={example}>
              试用示例
            </B>
          </div>
        </section>
        <section>
          <strong>
            <ShieldCheck size={17} /> 从 New API 迁移
          </strong>
          <p>完整备份只在原电脑用命令行转换。请按实际情况替换文件名和分组。</p>
          <div className="code-wrap">
            <pre>{command}</pre>
            <CopyButton text={command} />
          </div>
        </section>
      </div>
      {s.demo ? (
        <Hint>演示模式仅提供离线示例，不能导入外部配置。</Hint>
      ) : (
        <>
          <label className="migration-upload dm-upload">
            <FileUp size={26} />
            <span>
              选择本地文件<small>CSV、TSV、脱敏 JSON 或 .niceapi.json · 最多 2 MiB</small>
            </span>
            <input
              type="file"
              aria-label="选择迁移清单"
              accept=".csv,.tsv,.json"
              disabled={busy}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0]
                if (f) load(f)
                e.currentTarget.value = ''
              }}
            />
          </label>
          <Hint>
            选择文件后只在浏览器解析。点击「检查冲突与价格」才会把选中的配置交给本站。请提前删除整列密钥、密码、用户资料和登录信息。
          </Hint>
        </>
      )}
      <details className="live-detail">
        <summary>需要哪些字段？</summary>
        <p>
          必填渠道名称、协议或渠道类型、对外模型。建议显式填写包含版本路径的基础地址。原站使用多组配置时，每次只迁入所选分组。
        </p>
        <p>
          上游名、模型类型、权重和优先级可选。对外模型用逗号分隔时，可用 model_mapping
          名称字典指定上游。单价按美元每百万 tokens 或每次请求填写。
        </p>
        <p>
          每批最多 200 个渠道、500 个模型，每个模型最多 32
          条线路。迁入后全部停用，请核对凭据和定价后单独发布。
        </p>
      </details>
    </>
  )
}

function mapFile(source: Sheet | Manifest | null, chosen: string) {
  if (!source) return { options: [] }
  if ('format' in source) return { draft: source, options: [] }
  let options: string[] = []
  try {
    options = groups(source)
    const group = options.includes(chosen) ? chosen : options[0]
    return { draft: assemble(source, group), options, group }
  } catch (e) {
    return { options, error: e instanceof Error ? e.message : '请检查表格格式。' }
  }
}

function subset(d: Manifest, skip: Skip): Manifest {
  const ids = new Set(skip.channels),
    models = new Set(skip.models)
  return {
    ...d,
    channels: d.channels.filter((c) => !ids.has(c.ref)),
    models: d.models
      .filter((m) => !models.has(m.name))
      .map((m) => ({ ...m, lanes: m.lanes.filter((l) => !ids.has(l.ref)) }))
      .filter((m) => m.lanes.length > 0),
  }
}
function Rows({
  data,
  skip,
  onChange,
}: {
  data: Manifest | Plan
  skip?: Skip
  onChange?: (s: Skip) => void
}) {
  const [mode, view] = useState<'channels' | 'models'>('channels'),
    [query, filter] = useState(''),
    [page, go] = useState(0)
  const channels = mode === 'channels'
  const q = query.trim().toLowerCase()
  const names = new Map(data.channels.map((c) => [c.ref, c.name] as const))
  const filteredChannels = data.channels.filter((c) =>
    [c.name, c.url, c.provider, c.profile].some((s) => s?.toLowerCase().includes(q)),
  )
  const filteredModels = data.models.filter((m) =>
    [m.name, ...m.lanes.map((l) => l.upstream)].some((s) => s.toLowerCase().includes(q)),
  )
  const count = channels ? filteredChannels.length : filteredModels.length
  const size = 8
  const max = Math.max(0, Math.ceil(count / size) - 1),
    start = Math.min(page, max) * size
  const excluded = new Set(skip?.[mode]),
    disabled = new Set(skip?.channels)
  const toggle = (id: string) => {
    if (!skip || !onChange) return
    if (excluded.has(id)) excluded.delete(id)
    else excluded.add(id)
    onChange({ ...skip, [mode]: [...excluded] })
  }
  const item = (id: string, label: string, locked = false) =>
    skip && (
      <td>
        <input
          type="checkbox"
          disabled={locked}
          aria-label={'迁入 ' + label}
          checked={!locked && !excluded.has(id)}
          onChange={() => toggle(id)}
        />
      </td>
    )
  const heads = skip ? ['迁入'] : []
  return (
    <div className="dm-preview">
      <div className="dm-bar">
        <Seg
          name="预览内容"
          value={mode}
          options={{ channels: '渠道 · ' + data.channels.length, models: '模型 · ' + data.models.length }}
          onChange={(v) => {
            view(v)
            go(0)
            filter('')
          }}
        />
        <SearchBox
          value={query}
          onChange={(v) => {
            filter(v)
            go(0)
          }}
          placeholder={channels ? '搜索渠道、协议或地址' : '搜索模型或上游名'}
        />
      </div>
      {count === 0 ? (
        <Empty title="没有匹配的记录" />
      ) : channels ? (
        <Table columns={[...heads, '渠道名称', '协议', '基础地址', '原站状态']}>
          {filteredChannels.slice(start, start + size).map((c) => (
            <tr key={c.ref}>
              {item(c.ref, c.name)}
              <td>
                {c.name}
                {c.multi && <small>多凭据</small>}
              </td>
              <td>{c.profile || c.provider}</td>
              <td>
                <code>{c.url || '未获授权'}</code>
              </td>
              <td>
                <Label tone={c.wasEnabled ? 'green' : 'muted'}>{c.wasEnabled ? '启用' : '停用'}</Label>
              </td>
            </tr>
          ))}
        </Table>
      ) : (
        <Table columns={[...heads, '对外模型', '类型', '渠道 → 上游 · 权重 / 优先级', '试算价 · USD']}>
          {filteredModels.slice(start, start + size).map((m) => {
            const lanes = m.lanes.filter((l) => !disabled.has(l.ref))
            return (
              <tr key={m.name}>
                {item(m.name, m.name, !lanes.length)}
                <td>
                  <strong>{m.name}</strong>
                </td>
                <td>{kinds[m.kind] || m.kind}</td>
                <td>
                  {lanes.length
                    ? lanes.map((l) => (
                        <div className="dm-lane" key={l.ref}>
                          {names.get(l.ref)} → {l.upstream}
                          <small>
                            {' '}
                            · {l.weight} / {l.priority}
                          </small>
                        </div>
                      ))
                    : '已排除全部渠道'}
                </td>
                <td>
                  {!m.rate ? (
                    <Label tone="orange">待定价</Label>
                  ) : m.rate.mode === 'request' ? (
                    m.rate.each + ' / 次'
                  ) : (
                    <>
                      {m.rate.input + ' / ' + m.rate.output}
                      <small>输入 / 输出，按百万</small>
                    </>
                  )}
                </td>
              </tr>
            )
          })}
        </Table>
      )}
      <div className="dm-bar dm-note">
        <span>
          {skip ? '取消渠道会一并排除相关线路。取消模型会保留渠道。' : '渠道默认停用，模型只保存为草稿。'}
        </span>
        {max > 0 && (
          <div className="dg-actions">
            <IconBtn icon={ChevronLeft} label="上一页" disabled={!start} onClick={() => go(page - 1)} />
            {start / size + 1} / {max + 1}
            <IconBtn
              icon={ChevronRight}
              label="下一页"
              disabled={start / size === max}
              onClick={() => go(page + 1)}
            />
          </div>
        )}
      </div>
    </div>
  )
}

function Drafts({ rows }: { rows: ModelDraft[] }) {
  const { s, pop, dismiss, workspace } = useSite(),
    { busy, run, error } = useAction()
  const [q, find] = useState(''),
    [selected, set] = useState<string[]>([]),
    [remove, ask] = useState<ModelDraft[]>([])
  const filtered = rows.filter((r) =>
    (r.source + ' ' + r.name).toLowerCase().includes(q.trim().toLowerCase()),
  )
  const chosen = filtered.filter((r) => selected.includes(r.name))
  const confirm = () =>
    run(async () => {
      await api('imports/discard', { items: remove.map(({ name, at }) => ({ name, at })) })
      set([])
      ask([])
    }, '草稿已移除，渠道配置保留')
  return (
    <>
      <Row
        name="先为上游配置凭据"
        desc="核实上游来源并配置新凭据。模型逐个核对价格和线路后，再对外发布。"
        side={
          <B
            size="sm"
            variant="border"
            onClick={() => {
              dismiss()
              workspace('channels')
            }}
          >
            上游渠道
          </B>
        }
      />
      {error && <Hint tone="orange">{error}</Hint>}
      {remove.length ? (
        <div className="dm-confirm">
          <strong>移除 {remove.length} 份草稿？</strong>
          <p>
            {remove
              .slice(0, 6)
              .map((r) => r.name)
              .join('、')}
            {remove.length > 6 ? '…' : ''}。不会删除渠道或已发布模型。
          </p>
          <div className="dg-actions">
            <B size="sm" disabled={busy} variant="ghost" onClick={() => ask([])}>
              取消
            </B>
            <B busy={busy} variant="danger" size="sm" onClick={confirm}>
              确认移除
            </B>
          </div>
        </div>
      ) : (
        <>
          {rows.length > 0 && (
            <div className="dm-bar">
              <SearchBox
                value={q}
                onChange={(v) => {
                  find(v)
                  set([])
                }}
                placeholder="搜索模型或迁入分组"
              />
              <div className="dg-actions">
                <B
                  size="sm"
                  variant="ghost"
                  disabled={!filtered.length}
                  onClick={() => set(chosen.length ? [] : filtered.slice(0, 500).map((r) => r.name))}
                >
                  {chosen.length ? '取消选择' : filtered.length > 500 ? '选择前 500 个' : '全选当前结果'}
                </B>
                <B
                  size="sm"
                  variant="dangerSoft"
                  disabled={!chosen.length}
                  icon={Trash2}
                  onClick={() => ask(chosen)}
                >
                  移除所选 {chosen.length || ''}
                </B>
              </div>
            </div>
          )}
          {!filtered.length ? (
            <Empty title={q ? '未找到对应草稿' : '暂无待核对草稿'} />
          ) : (
            <div className="dm-preview">
              <Table columns={['选择', '模型 / 来源', '候选线路', '试算价', '核对']}>
                {filtered.map((r) => {
                  const ready = r.spec.lanes.some(
                    (l) =>
                      l.weight > 0 && s.channels.some((c) => c.id === l.channel && c.enabled && c.configured),
                  )
                  const checked = selected.includes(r.name)
                  return (
                    <tr key={r.name}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={'选择草稿 ' + r.name}
                          disabled={!checked && selected.length >= 500}
                          checked={checked}
                          onChange={() =>
                            set(checked ? selected.filter((x) => x !== r.name) : [...selected, r.name])
                          }
                        />
                      </td>
                      <td>
                        <strong>{r.name}</strong>
                        <small>
                          {r.source} · {kinds[r.spec.kind]} · {stamp(r.at, true)}
                        </small>
                      </td>
                      <td>
                        <Label tone={ready ? 'green' : 'orange'}>
                          {r.spec.lanes.length} 条 · {ready ? '可用' : '待启用'}
                        </Label>
                      </td>
                      <td>
                        <RateValue rate={r.spec.rate} />
                      </td>
                      <td>
                        <div className="dg-actions">
                          <IconBtn
                            icon={Trash2}
                            size={15}
                            label={'移除 ' + r.name}
                            onClick={() => ask([r])}
                          />
                          <B
                            size="sm"
                            variant="border"
                            onClick={() => pop('editModel', undefined, JSON.stringify({ draft: r }))}
                          >
                            核对模型
                          </B>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </Table>
            </div>
          )}
        </>
      )}
    </>
  )
}

export function Imports() {
  const { s, epoch } = useSite(),
    { busy, run, error, fail } = useAction()
  const saved = useLoad<ModelDraft[]>('imports', epoch)
  const [tab, view] = useState<'new' | 'review'>(s.draftCount ? 'review' : 'new')
  const [source, set] = useState<Manifest | Sheet | null>(null),
    [example, demo] = useState(false)
  const [prefix, rename] = useState(''),
    [group, choose] = useState(''),
    [skip, exclude] = useState<Skip>(none)
  const [confirmed, ack] = useState(false)
  const [checked, hold] = useState<{ plan: Plan; payload: Payload }>()
  const {
    draft,
    options,
    error: invalid,
    group: currentGroup,
  } = useMemo(() => mapFile(source, group), [source, group])
  const selected = useMemo(() => draft && subset(draft, skip), [draft, skip])
  const table = source && 'heads' in source ? source : null
  const plan = checked?.plan,
    issues = plan ? [...plan.conflicts, ...plan.blocked] : []
  const reset = () => {
    exclude(none)
    demo(false)
    rename('')
    choose('')
    set(null)
    hold(undefined)
    fail('')
    ack(false)
  }
  const load = (file: File) =>
    run(
      async () => {
        reset()
        if (!file.size || file.size > 2097152) throw Error('请选择 2 MiB 以内的非空文件。')
        set(parseLocal(file.name, await file.text()))
      },
      '',
      false,
    )
  const inspect = () =>
    run(
      async () => {
        if (!selected || example || s.demo) return
        validatePrefix(prefix, selected)
        const payload = { prefix, draft: projection(selected) }
        const plan = await api<Plan>('imports/preview', payload)
        hold({ plan, payload })
        ack(false)
      },
      '',
      false,
    )
  const submit = () =>
    run(async () => {
      if (!checked || !confirmed || issues.length || s.demo || example) return
      await api('imports/stage', { ...checked.payload, review: checked.plan.review })
      const hasDrafts = !!checked.plan.models.length
      reset()
      if (hasDrafts) view('review')
    }, '已保存，所有迁入渠道保持停用')
  const step = plan ? 2 : source ? 1 : 0
  return (
    <Overlay
      title="迁入模型"
      subtitle="本地整理配置，站内检查冲突，核对后逐个发布。"
      width={1000}
      step={tab === 'review' ? tab : String(step)}
      back={
        tab === 'new' && source && !busy
          ? () => {
              if (plan) {
                hold(undefined)
                fail('')
              } else reset()
            }
          : undefined
      }
      foot={
        tab === 'new' && source ? (
          <div className="dm-foot">
            <B
              disabled={busy}
              size="sm"
              icon={ArrowLeft}
              variant="ghost"
              onClick={() => {
                if (plan) {
                  hold(undefined)
                  fail('')
                } else reset()
              }}
            >
              {plan ? '返回调整' : '重选文件'}
            </B>
            {example ? (
              <Label tone="blue">示例仅限本地预览</Label>
            ) : plan ? (
              <B end={ArrowRight} disabled={!!issues.length || !confirmed} busy={busy} onClick={submit}>
                保存到待核对列表
              </B>
            ) : (
              <>
                <span>
                  {selected
                    ? selected.channels.length + ' 条渠道 · ' + selected.models.length + ' 个模型'
                    : '请先完成字段映射'}
                </span>
                <B icon={FileCheck2} disabled={!selected?.channels.length} busy={busy} onClick={inspect}>
                  检查冲突与价格
                </B>
              </>
            )}
          </div>
        ) : undefined
      }
    >
      <fieldset className="dm-wizard stack" disabled={busy}>
        <div className="dm-bar">
          <Seg
            name="迁移步骤"
            value={tab}
            options={{ new: '迁入清单', review: '待核对 · ' + (saved.data?.length ?? s.draftCount ?? 0) }}
            onChange={(v) => {
              view(v)
              fail('')
            }}
          />
          {tab === 'new' && (
            <div className="dm-steps">
              {['选择文件', '本地预览', '站内检查'].map((name, i) => (
                <span key={name} aria-current={i === step ? 'step' : undefined}>
                  <i>{i + 1}</i>
                  {name}
                </span>
              ))}
            </div>
          )}
        </div>
        {error && <Hint tone="orange">{error}</Hint>}
        {tab === 'review' ? (
          saved.error ? (
            <Hint tone="orange">{saved.error}</Hint>
          ) : saved.data ? (
            <Drafts rows={saved.data} />
          ) : (
            <Hint>正在读取草稿…</Hint>
          )
        ) : !source ? (
          <Intro
            busy={busy}
            load={load}
            example={() => {
              reset()
              demo(true)
              set(parseLocal('example.csv', sampleCsv))
            }}
          />
        ) : plan ? (
          <>
            <div className="dm-bar">
              <div>
                <strong>
                  {plan.source} · {plan.channels.length} 条渠道 · {plan.models.length} 个模型
                </strong>
                <p className="live-sub">
                  {plan.proposed} 个有试算价，{plan.models.length - plan.proposed} 个需手动定价。
                </p>
              </div>
              <Label tone={issues.length ? 'orange' : 'green'}>
                {issues.length ? issues.length + ' 处需处理' : '检查通过'}
              </Label>
            </div>
            {issues.length > 0 ? (
              <Hint tone="orange">
                {issues.slice(0, 8).join(' ／ ')}
                {issues.length > 8 ? '…' : ''}。可返回调整前缀或排除冲突项。
              </Hint>
            ) : null}
            <Rows key="plan" data={plan} />
            {issues.length === 0 && (
              <label className="dm-check">
                <input type="checkbox" checked={confirmed} onChange={(e) => ack(e.currentTarget.checked)} />
                已核对地址、线路和试算价。确认仅创建停用渠道与未发布草稿，不导入凭据。
              </label>
            )}
          </>
        ) : (
          <>
            <div className="dm-controls">
              <Field label="来源分组">
                {options.length ? (
                  <Select
                    label="来源分组"
                    value={currentGroup || group || options[0]}
                    options={Object.fromEntries(options.map((k) => [k, k]))}
                    onChange={(v) => {
                      choose(v)
                      exclude(none)
                      fail('')
                    }}
                  />
                ) : (
                  <span>{draft?.group || '请检查分组'}</span>
                )}
              </Field>
              <Field label="名称前缀（选填）" hint="应用于本站渠道和对外模型，上游名保持原样。">
                <input
                  className="input"
                  aria-label="名称前缀"
                  value={prefix}
                  maxLength={24}
                  placeholder="例如 lab-"
                  onChange={(e) => {
                    rename(e.currentTarget.value)
                    fail('')
                  }}
                />
              </Field>
            </div>
            {table && (
              <details
                className="live-detail dm-mapping"
                open={invalid && table.mapping.some((k) => !k) ? true : undefined}
              >
                <summary>
                  字段映射 · {table.mapping.filter(Boolean).length} / {table.heads.length} 列 ·{' '}
                  {table.rows.length} 行
                </summary>
                <div className="dm-fields">
                  {table.heads.map((head, i) => (
                    <Field key={i} label={head}>
                      <Select
                        label={'映射 ' + head}
                        options={{ '': '选择字段', ...columns }}
                        value={table.mapping[i]}
                        onChange={(value) => {
                          const mapping = table.mapping.slice()
                          mapping[i] = value as Column
                          set({ ...table, mapping })
                          exclude(none)
                          fail('')
                        }}
                      />
                    </Field>
                  ))}
                </div>
              </details>
            )}
            {invalid && <Hint tone="orange">{invalid}</Hint>}
            {draft && (
              <>
                {(draft.warnings.length > 0 || !!draft.filtered || !!draft.skipped) && (
                  <details className="live-detail">
                    <summary>
                      转换提示 {draft.warnings.length} 条 · 跳过 {draft.skipped || 0} 条 · 其他分组{' '}
                      {draft.filtered || 0} 条
                    </summary>
                    {draft.warnings.slice(0, 40).map((w, i) => (
                      <p key={i}>{w}</p>
                    ))}
                  </details>
                )}
                <Rows
                  key={'draft' + draft.group}
                  data={draft}
                  skip={skip}
                  onChange={(v) => {
                    exclude(v)
                    fail('')
                  }}
                />
                <Hint>
                  当前数据仅在本页。点击「检查冲突与价格」会将所选地址、名称、线路和试算价提交到本站，不会向上游发送请求。
                </Hint>
              </>
            )}
          </>
        )}
      </fieldset>
    </Overlay>
  )
}
