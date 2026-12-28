import { useState } from 'react'
import { ArrowRight, FileCheck2, FileUp, KeyRound, ShieldCheck, Trash2 } from 'lucide-react'
import { api, useAction, useLoad, useSite } from './brain'
import { B, CopyButton, Field, Hint, Label, Overlay, Row, SearchBox, Seg } from './ui'
import { Table } from './access'
import { RateValue } from './prices'
import { kinds, type Rate, type Lane } from './data'

export type ModelDraft = {
  source: string
  name: string
  at: number
  spec: { kind: string; name: string; rate?: Rate | null; lanes: Lane[] }
}
type Plan = {
  source: string
  channels: { ref: string; name: string; provider: string; multi: boolean; url: string | null }[]
  models: { name: string; kind: string; rate?: Rate; lanes: unknown[] }[]
  conflicts: string[]
  blocked: string[]
  proposed: number
}
type Manifest = {
  format: string
  group: string
  channels: object[]
  models: object[]
  warnings: string[]
  filtered?: number
  skipped?: number
}
const command = 'niceapi --migrate backup.sqlite --group=default --out=review.niceapi.json'
function safeManifest(raw: string): Manifest {
  const v: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
  const fields = (x: unknown, allowed: string[]) => {
    if (!x || typeof x !== 'object' || Array.isArray(x) || Object.keys(x).some((k) => !allowed.includes(k)))
      throw Error('清单有额外字段。请在本地离线转换，勿上传原始配置。')
  }
  const d = v as Manifest
  if (d?.format !== 'niceapi-draft-1' || !Array.isArray(d.channels) || !Array.isArray(d.models))
    throw Error('仅支持脱敏后的 NiceAPI 清单。请先在本地转换。')
  fields(d, ['format', 'group', 'channels', 'models', 'warnings', 'filtered', 'skipped'])
  for (const c of d.channels) fields(c, ['ref', 'name', 'provider', 'url', 'wasEnabled', 'multi'])
  for (const m of d.models) {
    fields(m, ['name', 'kind', 'lanes', 'rate', 'warning'])
    if (!('lanes' in m) || !Array.isArray(m.lanes)) throw Error('缺少线路信息')
    for (const l of m.lanes) fields(l, ['ref', 'upstream', 'priority', 'weight'])
    if ('rate' in m && m.rate) fields(m.rate, ['mode', 'input', 'output', 'read', 'write', 'write1h', 'each'])
  }
  // Warnings stay on the device. Only send the fields required for staging.
  if (!Array.isArray(d.warnings) || !d.warnings.every((x) => typeof x === 'string')) d.warnings = []
  return d
}
function projection(draft: Manifest) {
  return {
    format: draft.format,
    group: draft.group,
    channels: draft.channels,
    models: draft.models.map((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'warning'))),
  }
}
export function Imports() {
  const { s, pop, epoch, workspace, dismiss } = useSite(),
    { run, busy, error } = useAction()
  const [stage, view] = useState(s.draftCount ? 'review' : 'new')
  const [draft, set] = useState<Manifest | null>(null),
    [prefix, rename] = useState(''),
    [plan, preview] = useState<Plan | null>(null),
    [keyword, find] = useState(''),
    [remove, ask] = useState('')
  const saved = useLoad<ModelDraft[]>('imports', epoch)
  const rows = saved.data?.filter((r) => r.name.toLowerCase().includes(keyword.toLowerCase()))
  const issues = plan ? [...plan.blocked, ...plan.conflicts] : []
  const load = (f?: File) => {
    preview(null)
    set(null)
    if (!f) return
    void run(
      async () => {
        if (f.size > 2097152 || !f.name.endsWith('.niceapi.json'))
          throw Error('请选择 2 MiB 以内的 .niceapi.json 文件')
        try {
          set(safeManifest(await f.text()))
        } catch (e) {
          if (e instanceof SyntaxError) throw Error('清单不是有效的 JSON 文件')
          throw e
        }
      },
      '',
      false,
    )
  }
  const inspect = () =>
    draft &&
    run(
      async () => preview(await api<Plan>('imports/preview', { draft: projection(draft), prefix })),
      '',
      false,
    )
  const submit = () =>
    draft &&
    plan &&
    run(async () => {
      await api('imports/stage', { draft: projection(draft), prefix })
      preview(null)
      set(null)
      rename('')
      find('')
      view('review')
    }, '已保存，所有迁入渠道保持停用')
  return (
    <Overlay title="迁入模型" subtitle="离线提取配置，在本站核对后逐个发布。" width={720} sheet>
      <div className="stack">
        <Seg
          value={stage}
          onChange={(v) => {
            view(v)
            find('')
          }}
          name="迁移步骤"
          options={{ new: '迁入清单', review: '待核对 · ' + (saved.data?.length ?? s.draftCount ?? 0) }}
        />
        {stage === 'new' ? (
          <>
            <div className="migration-flow">
              {(
                [
                  [FileCheck2, '离线转换', '原库留在本机'],
                  [ShieldCheck, '检查冲突', '核对地址与价格'],
                  [KeyRound, '确认启用', '重新配置凭据'],
                ] as const
              ).map(([Icon, title, desc], i) => (
                <div key={i}>
                  <span>
                    <Icon size={17} />
                  </span>
                  <div>
                    <b>{String(title)}</b>
                    <small>{String(desc)}</small>
                  </div>
                </div>
              ))}
            </div>
            <div className="stack">
              <strong>1. 在备份所在的电脑运行</strong>
              <p className="live-sub">
                支持 New API 的 SQLite 备份和渠道 JSON。把文件名、分组换成自己的，先检查输出内容，再选择清单。
              </p>
              <div className="code-wrap">
                <pre>{command}</pre>
                <CopyButton text={command} />
              </div>
            </div>
            {s.demo ? (
              <Hint>演示站点不接收外部配置。请在自己的 NiceAPI 实例中导入清单。</Hint>
            ) : (
              <>
                <strong>2. 选择已脱敏的清单</strong>
                <label className="migration-upload">
                  <FileUp size={22} />
                  <span>
                    {draft
                      ? draft.group +
                        ' · ' +
                        draft.channels.length +
                        ' 条渠道 · ' +
                        draft.models.length +
                        ' 个模型'
                      : '选择 .niceapi.json 文件'}
                    <small>最多 2 MiB · 不上传原始数据库或密钥</small>
                  </span>
                  <input
                    aria-label="选择迁移清单"
                    type="file"
                    accept=".json"
                    disabled={busy}
                    onChange={(e) => {
                      load(e.target.files?.[0])
                      e.target.value = ''
                    }}
                  />
                </label>
                {draft && (
                  <>
                    <Field
                      label="名称前缀（选填）"
                      hint="在渠道和模型名称前添加前缀，避免和当前站点的配置重名。"
                    >
                      <input
                        className="input"
                        placeholder="例如 lab-"
                        value={prefix}
                        maxLength={24}
                        disabled={busy}
                        onChange={(e) => {
                          rename(e.target.value)
                          preview(null)
                        }}
                      />
                    </Field>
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
                    {!plan ? (
                      <B icon={FileCheck2} busy={busy} onClick={() => void inspect()}>
                        检查冲突与价格
                      </B>
                    ) : (
                      <>
                        <Row
                          name={plan.source + ' · ' + plan.models.length + ' 个模型'}
                          desc={
                            plan.proposed +
                            ' 个有试算价，' +
                            (plan.models.length - plan.proposed) +
                            ' 个需要手动定价。'
                          }
                          side={
                            <Label tone={issues.length ? 'orange' : 'green'}>
                              {issues.length ? issues.length + ' 处需处理' : '检查通过'}
                            </Label>
                          }
                        />
                        {!!issues.length && <Hint tone="orange">{issues.slice(0, 6).join(' ／ ')}</Hint>}
                        <details className="live-detail" open>
                          <summary>待迁入渠道 · {plan.channels.length}</summary>
                          {plan.channels.map((c) => (
                            <Row
                              key={c.ref}
                              name={c.name}
                              desc={c.url || '地址未获授权'}
                              side={
                                <Label>
                                  {c.multi ? '多凭据 · ' : ''}
                                  {c.provider}
                                </Label>
                              }
                            />
                          ))}
                        </details>
                        {plan.models.length > 0 && (
                          <details className="live-detail" open>
                            <summary>模型试算 · USD / 百万 tokens 或次</summary>
                            <Table columns={['模型名称', '类型', '线路', '输入 / 输出或按次']}>
                              {plan.models.map((m) => (
                                <tr key={m.name}>
                                  <td>{m.name}</td>
                                  <td>{kinds[m.kind]}</td>
                                  <td>{m.lanes.length}</td>
                                  <td>
                                    <RateValue rate={m.rate} />
                                  </td>
                                </tr>
                              ))}
                            </Table>
                          </details>
                        )}
                        <Hint>写入后，渠道保持停用，模型保留为草稿。请核对实际售价和采购成本。</Hint>
                        <B
                          busy={busy}
                          disabled={issues.length > 0}
                          end={ArrowRight}
                          onClick={() => void submit()}
                        >
                          保存到待核对列表
                        </B>
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <Row
              name="先为上游配置凭据"
              desc="确认来源可信后，再填写密钥、启用渠道。新模型默认暂停，价格和线路核对无误后可开启。"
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
            {saved.error && <Hint tone="orange">{saved.error}</Hint>}
            {!!saved.data?.length && (
              <SearchBox value={keyword} onChange={find} placeholder="搜索待核对模型" />
            )}
            {rows?.map((r) => {
              const ready = r.spec.lanes.some(
                (l) =>
                  l.weight > 0 && s.channels.some((c) => c.id === l.channel && c.enabled && c.configured),
              )
              return (
                <div className="migration-draft" key={r.name}>
                  <Row
                    name={r.name}
                    desc={
                      <>
                        {r.source} · {kinds[r.spec.kind]} · {r.spec.lanes.length} 条线路 ·{' '}
                        <RateValue rate={r.spec.rate} />
                      </>
                    }
                    side={
                      <Label tone={ready ? 'green' : 'orange'}>{ready ? '线路可用' : '待启用线路'}</Label>
                    }
                  />
                  <div className="row gap-2 justify-end">
                    {remove === r.name ? (
                      <>
                        <B size="sm" variant="ghost" onClick={() => ask('')}>
                          取消
                        </B>
                        <B
                          busy={busy}
                          size="sm"
                          variant="danger"
                          onClick={() =>
                            void run(async () => {
                              await api('imports/discard', { names: [r.name], at: r.at })
                              ask('')
                            }, '草稿已移除，渠道配置保留')
                          }
                        >
                          确认移除
                        </B>
                      </>
                    ) : (
                      <>
                        <B icon={Trash2} size="sm" variant="ghost" onClick={() => ask(r.name)}>
                          移除
                        </B>
                        <B
                          size="sm"
                          variant="border"
                          onClick={() => pop('editModel', undefined, JSON.stringify({ draft: r }))}
                        >
                          核对模型
                        </B>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
            {rows?.length === 0 && (
              <Hint>{keyword ? '未找到符合条件的模型。' : '暂时没有待核对的草稿。'}</Hint>
            )}
          </>
        )}
        {error && <Hint tone="orange">{error}</Hint>}
      </div>
    </Overlay>
  )
}
