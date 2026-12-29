import { useState } from 'react'
import {
  ArrowRight,
  Check,
  Copy,
  FileStack,
  Layers3,
  Plus,
  RotateCcw,
  Trash2,
  LockKeyhole,
  Folders,
  Settings2,
} from 'lucide-react'
import { useSite, api, useAction } from './brain'
import { B, Box, Empty, Overlay, Field, Hint, IconBtn, Label, SearchBox, Pair, cx, Logo } from './ui'
import { Input, Form } from './common'
import { stamp } from './data'
import type { Overview, Policy } from './identity-hub'
type Plan = {
  id: string
  name: string
  version: number
  models: string[]
  rpm: number
  parallel: number
  budget: string | null
  prepaid: boolean
  enabled: boolean
}
type Preview = { revision: string; projects: Plan[]; target: Policy }

function Picker({
  values,
  set,
  project = false,
}: {
  values: string[]
  set: (items: string[]) => void
  project?: boolean
}) {
  const { s } = useSite()
  const [term, query] = useState('')
  const source = project
    ? s.projects.map((p) => ({ id: p.id, label: p.name, key: p.name, icon: '' }))
    : s.models
        .filter((m) => m.enabled)
        .map((m) => ({ id: m.id, label: m.name, key: m.name + ' ' + m.vendor, icon: m.logo }))
  const items = source.filter((i) => i.key.toLowerCase().includes(term.toLowerCase().trim()))
  const off = values.filter((id) => !source.some((i) => i.id === id))
  const max = project ? 24 : 80
  const update = (id: string) => set(values.includes(id) ? values.filter((v) => v !== id) : [...values, id])
  return (
    <div className="id-pick">
      <SearchBox value={term} onChange={query} placeholder={project ? '查找项目' : '搜索模型或厂商'} />
      <div role="group" aria-label={project ? '选择目标项目' : '选择可用模型'}>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={values.includes(item.id)}
            disabled={!values.includes(item.id) && values.length >= max}
            onClick={() => update(item.id)}
          >
            {item.icon ? <Logo name={item.icon} size={18} /> : <Folders size={16} />}
            <span>{item.label}</span>
            <i>{values.includes(item.id) && <Check size={14} />}</i>
          </button>
        ))}
        {!items.length && (
          <span>
            {source.length ? '无匹配项' : project ? '暂无项目' : '先在模型管理中启用至少一款模型。'}
          </span>
        )}
      </div>
      {off.length > 0 && (
        <Hint tone="orange">
          {off.join('、')} 已停用或下架。
          <button
            className="text-action"
            type="button"
            onClick={() => set(values.filter((i) => !off.includes(i)))}
          >
            移除
          </button>
        </Hint>
      )}
      <footer>
        <span>
          已选 {values.length} / {max}
        </span>
        <button type="button" disabled={values.length === 0} onClick={() => set([])}>
          清空
        </button>
      </footer>
    </div>
  )
}
function Editor({
  value,
  copy,
  blocked,
  cancel,
  choose,
}: {
  value?: Policy
  copy?: Policy
  blocked: boolean
  cancel: () => void
  choose: (id: string) => void
}) {
  const { busy, run, error } = useAction()
  const { workspace } = useSite()
  const source = value || copy
  const [models, select] = useState(source?.models || [])
  const [remove, ask] = useState(false)
  const locked = blocked && !!value
  const submit = (f: FormData) =>
    run(
      async () => {
        const policy = await api<Policy>('identity/policies/save', {
          id: value?.id,
          version: value?.version || 0,
          name: f.get('name'),
          budget: f.get('budget'),
          rpm: Number(f.get('rpm')),
          parallel: Number(f.get('parallel')),
          models,
        })
        choose(policy.id)
      },
      value ? '已更新模板，现有项目保持原配置。' : '已创建模板',
    )
  const archive = () =>
    run(async () => {
      if (!value) return
      await api('identity/policies/archive', { id: value.id, version: value.version })
      choose('')
    }, '模板已移除')
  if (value && locked)
    return (
      <div className="stack live-pad pt-0">
        <div className="id-live-limit">
          <span>{value.name}</span>
          <b>
            {'$' + value.budget}
            <small> / 月</small>
          </b>
          <small>
            {value.parallel} 并发 · {value.rpm} RPM
          </small>
        </div>
        <Pair k="可用模型" v={value.models.length + ' 款'} />
        <div className="id-chips">
          {value.models.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </div>
        <Hint>当前注册正在使用这个版本。若需调整，先复制模板再切换注册设置。</Hint>
        <B variant="border" icon={Settings2} onClick={() => workspace('accounts/gate')}>
          查看注册设置
        </B>
      </div>
    )
  return (
    <div className="live-pad pt-0">
      <Form
        busy={busy}
        submit={value ? '保存新版本' : '创建模板'}
        disabled={!models.length}
        onSubmit={submit}
        secondary={
          !value ? (
            <B variant="ghost" onClick={cancel}>
              取消
            </B>
          ) : undefined
        }
      >
        <div className="live-fields">
          <Input
            label="模板名称"
            required
            maxLength={40}
            name="name"
            defaultValue={copy ? copy.name + ' 副本' : value?.name || ''}
            placeholder="例如 开发体验"
          />
          <Input
            label="每月消费上限 · USD"
            required
            inputMode="decimal"
            name="budget"
            defaultValue={source?.budget || '5'}
            hint="填 0 时仅能使用免费模型。"
          />
          <Input
            label="每分钟请求数"
            name="rpm"
            type="number"
            required
            min={1}
            max={1000000}
            defaultValue={source?.rpm || 30}
          />
          <Input
            label="并发上限"
            name="parallel"
            type="number"
            required
            min={1}
            max={5000}
            defaultValue={source?.parallel || 2}
          />
        </div>
        <Field label="允许的模型" hint="至少选择一款。新增模型不会自动加入授权范围。">
          <Picker values={models} set={select} />
        </Field>
        {value && (
          <div className="id-inline">
            <button type="button" disabled={busy} onClick={() => ask(true)}>
              <Trash2 size={14} />
              移除模板
            </button>
            <small>
              v{value.version} · {stamp(value.updated, true)}
            </small>
          </div>
        )}
        {error && <Hint tone="red">{error}</Hint>}
      </Form>
      {remove && (
        <Overlay
          title="移除此模板？"
          close={() => ask(false)}
          foot={
            <>
              <B variant="ghost" onClick={() => ask(false)}>
                取消
              </B>
              <B variant="danger" busy={busy} onClick={archive}>
                确认移除
              </B>
            </>
          }
        >
          <p>已应用此模板的项目会保留各自的设置。</p>
        </Overlay>
      )}
    </div>
  )
}

function Rollout({ card, close }: { card: Policy; close: () => void }) {
  const { run, error, busy, fail } = useAction()
  const [projects, select] = useState<string[]>([])
  const [preview, view] = useState<Preview>()
  const args = { id: card.id, version: card.version, projects }
  const inspect = () =>
    run(async () => view(await api<Preview>('identity/policies/preview', args)), '', false)
  const apply = () =>
    run(async () => {
      await api('identity/policies/apply', { ...args, revision: preview?.revision })
      close()
    }, '模板已应用，30 分钟内可整批撤回。')
  const back = () => {
    view(undefined)
    fail('')
  }
  return (
    <Overlay
      title={preview ? '核对项目变更' : '选择目标项目'}
      width={740}
      subtitle={card.name + ' · v' + card.version + ' · ' + projects.length + ' 个项目'}
      close={close}
      back={preview ? back : undefined}
      step={preview ? 'check' : 'pick'}
      foot={
        <>
          <B variant="ghost" disabled={busy} onClick={close}>
            取消
          </B>
          {preview ? (
            <B icon={Check} busy={busy} onClick={apply}>
              应用到 {projects.length} 个项目
            </B>
          ) : (
            <B end={ArrowRight} busy={busy} disabled={!projects.length} onClick={inspect}>
              预览变更
            </B>
          )}
        </>
      }
    >
      <div className="stack">
        <Hint>只覆盖月预算、速率、并发和可用模型。项目钱包、附加预算、有效期、账号和安全规则均保留。</Hint>
        {preview ? (
          <>
            <div className="id-impact">
              {preview.projects.map((p) => {
                const add = p.models.length ? card.models.filter((m) => !p.models.includes(m)) : []
                const remove = p.models.filter((m) => !card.models.includes(m))
                const delta = (a: string, b: string) =>
                  a === b ? (
                    <span>{a}</span>
                  ) : (
                    <>
                      <del>{a}</del> → <strong>{b}</strong>
                    </>
                  )
                return (
                  <article key={p.id}>
                    <div>
                      <strong>{p.name}</strong>
                      <Label tone={p.prepaid ? 'green' : 'muted'}>{p.prepaid ? '预付费' : '预算制'}</Label>
                      {!p.enabled && <Label tone="orange">已暂停</Label>}
                    </div>
                    <div className="id-deltas">
                      <span>每月 {delta(p.budget == null ? '不限' : '$' + p.budget, '$' + card.budget)}</span>
                      <span>RPM {delta(String(p.rpm || '不限'), String(card.rpm))}</span>
                      <span>并发 {delta(String(p.parallel || '不限'), String(card.parallel))}</span>
                    </div>
                    {!p.models.length && <small>由全部模型收窄至 {card.models.join('、')}</small>}
                    {!!add.length && <p>新增授权 · {add.join('、')}</p>}
                    {!!remove.length && <p>取消授权 · {remove.join('、')}</p>}
                    {!!p.models.length && !add.length && !remove.length && <small>模型范围不变</small>}
                  </article>
                )
              })}
            </div>
            <Hint tone="orange">
              新授权会立即影响该项目下的用户和密钥。只保留最近一次批量变更，30
              分钟内可撤回，期间手动修改过的项目会阻止撤回。
            </Hint>
          </>
        ) : (
          <Picker project values={projects} set={select} />
        )}
        {error && <Hint tone="red">{error}</Hint>}
      </div>
    </Overlay>
  )
}
export default function PolicyPanel({ data }: { data: Overview }) {
  const { policies, gate, lastRollout } = data
  const { busy, run, error } = useAction()
  const [selected, pick] = useState(policies[0]?.id || '')
  const [make, create] = useState(!policies.length)
  const [copy, duplicate] = useState<Policy>()
  const [rollout, review] = useState<Policy>()
  const [reset, confirm] = useState(false)
  const current = make ? undefined : policies.find((p) => p.id === selected) || policies[0]
  const set = (id: string) => {
    pick(id)
    create(false)
    duplicate(undefined)
  }
  const launch = (p?: Policy) => {
    create(true)
    duplicate(p)
  }
  const undo = () =>
    run(async () => {
      await api('identity/policies/revert', { id: lastRollout?.id })
      confirm(false)
    }, '项目已恢复到上次的配置')
  return (
    <div className="stack">
      {lastRollout && (
        <div className="id-undo">
          <RotateCcw size={18} />
          <span>
            上次将「{lastRollout.name}」应用到 {lastRollout.projects.length} 个项目，可在{' '}
            {stamp(lastRollout.until, true)} 前撤回。
          </span>
          <B variant="border" size="sm" onClick={() => confirm(true)}>
            撤回变更
          </B>
        </div>
      )}
      <div className="identity-grid id-policies">
        <aside className="stack">
          <Box title="策略模板" action={<IconBtn label="新建模板" icon={Plus} onClick={() => launch()} />}>
            {policies.length ? (
              <div className="id-template-list">
                {policies.map((p) => (
                  <button
                    type="button"
                    className={cx(current?.id === p.id && 'selected')}
                    key={p.id}
                    onClick={() => set(p.id)}
                  >
                    <FileStack size={19} />
                    <span>
                      <b>{p.name}</b>
                      <small>
                        {p.models.length} 款模型 · {'$' + p.budget} / 月
                      </small>
                    </span>
                    {gate.template === p.id && <LockKeyhole size={15} />}
                  </button>
                ))}
              </div>
            ) : (
              <Empty
                icon={Layers3}
                title="从首个模板开始"
                detail="为新账号设定规则，也可以给多个项目一次应用。"
              />
            )}
          </Box>
          {current && (
            <>
              <B onClick={() => review(current)} end={ArrowRight}>
                批量应用已保存的版本
              </B>
              <Hint>每个项目保存一份独立配置。更新模板不会改动现有项目。</Hint>
            </>
          )}
        </aside>
        <Box
          title={current ? current.name : copy ? '从副本创建' : '新建策略模板'}
          sub={
            current
              ? '适用范围和预算各自保存，确认应用后才影响现有项目。'
              : '建议按使用场景区分体验、研发和内部项目。'
          }
          action={
            current && (
              <B variant="border" size="sm" icon={Copy} onClick={() => launch(current)}>
                复制模板
              </B>
            )
          }
        >
          <Editor
            key={(current?.id || copy?.id || 'new') + '-' + (current?.version || 0)}
            value={current}
            copy={copy}
            blocked={gate.template === current?.id}
            cancel={() => set(selected)}
            choose={set}
          />
        </Box>
      </div>
      {rollout && <Rollout card={rollout} close={() => review(undefined)} />}
      {reset && lastRollout && (
        <Overlay
          title="撤回上次批量应用"
          close={() => confirm(false)}
          foot={
            <>
              <B variant="ghost" onClick={() => confirm(false)}>
                取消
              </B>
              <B busy={busy} onClick={undo}>
                确认撤回
              </B>
            </>
          }
        >
          <div className="stack">
            <p>{lastRollout.projects.join('、')}</p>
            <Hint>仅恢复项目配置，期间发生的调用与扣费保持不变。</Hint>
            {error && <Hint tone="red">{error}</Hint>}
          </div>
        </Overlay>
      )}
    </div>
  )
}
