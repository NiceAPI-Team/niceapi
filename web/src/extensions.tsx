import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import {
  PackageOpen,
  ArrowRight,
  ChevronUp,
  ChevronDown,
  History,
  ShieldCheck,
  TextCursorInput,
  Box as Cube,
  MessagesSquare,
  Thermometer,
  SlidersHorizontal,
  ShieldOff,
  LockKeyhole,
  FlaskConical,
  Plus,
  Undo2,
  Trash2,
  Check,
  Zap,
  X,
  ArrowUpRight,
  ListChecks,
  type LucideIcon,
} from 'lucide-react'
import { useLoad, useAction, useSite, api } from './brain'
import { stamp, options, type Model } from './data'
import {
  B,
  Box,
  Hint,
  Empty,
  Field,
  Label,
  IconBtn,
  Overlay,
  PageTitle,
  Row,
  Select,
  Seg,
  Toggle,
} from './ui'
import { LoadState, Input } from './common'
import { tilt } from './visual'

const endpoints: Record<string, string> = {
  chat: 'Chat Completions',
  messages: 'Messages',
  responses: 'Responses',
  generate: 'Gemini',
  completion: 'Completions',
  countMessages: 'Messages 计数',
  countResponses: 'Responses 计数',
  compactResponses: 'Responses 上下文压缩',
  countGenerate: 'Gemini 计数',
}
type Kind =
  | 'temperature'
  | 'topP'
  | 'temperatureLimit'
  | 'messageLimit'
  | 'outputLimit'
  | 'textOnly'
  | 'noTools'
  | 'secrets'
  | 'stateless'
type Definition = {
  name: string
  icon: LucideIcon
  desc: string
  range?: [number, number, number, number]
  unit?: string
}
const kinds: Record<Kind, Definition> = {
  temperature: {
    name: '默认温度',
    icon: Thermometer,
    desc: '仅在客户端未指定时补入 temperature。数值越低，回答通常越稳定。',
    range: [0, 2, 0.1, 0.4],
  },
  topP: {
    name: '默认核采样',
    icon: SlidersHorizontal,
    desc: '仅在未指定时补入 top_p。Messages 同时存在温度时保留温度。',
    range: [0.001, 1, 0.001, 0.9],
  },
  temperatureLimit: {
    name: '温度上限',
    icon: ShieldCheck,
    desc: '温度超过上限时拒绝请求，包括规则刚刚补入的默认值。',
    range: [0, 2, 0.1, 0.8],
  },
  messageLimit: {
    name: '消息数上限',
    icon: MessagesSquare,
    desc: '限制这次提交的消息数，不推断上游保存的历史。',
    range: [1, 4096, 1, 24],
    unit: '条',
  },
  outputLimit: {
    name: '输出上限',
    icon: ListChecks,
    desc: '超过上限时在预留费用前拒绝。未填写输出长度时按模型最大输出检查。',
    range: [1, 1000000, 1, 2048],
    unit: 'tokens',
  },
  textOnly: {
    name: '仅文本输入',
    icon: TextCursorInput,
    desc: '拒绝文本生成接口中的图片、音频及常见文件引用。',
  },
  noTools: { name: '禁用工具', icon: ShieldOff, desc: '拒绝工具定义、工具选择和工具调用记录。' },
  secrets: {
    name: '密钥保护',
    icon: LockKeyhole,
    desc: '拦截疑似密钥和无法检查的附件、上游历史。不会记录输入文本。',
  },
  stateless: {
    name: '禁用会话续接',
    icon: Cube,
    desc: '拒绝存储请求和上游历史引用。客户端仍可在请求中提交上下文。',
  },
}
const starters: [string, string, Kind[], LucideIcon][] = [
  ['稳定问答', '补齐缺失的温度，限制单次消息条数。', ['temperature', 'messageLimit'], MessagesSquare],
  ['隐私优先', '拦截疑似密钥，禁用上游会话续接。', ['secrets', 'stateless'], LockKeyhole],
  ['纯文本助手', '仅接收文本，关闭工具和工具记录。', ['textOnly', 'noTools'], TextCursorInput],
]
const PackLibrary = lazy(() => import('./extension-packs').then((m) => ({ default: m.PackLibrary })))
export type Rule = {
  package?: { id: string; name: string; version: number }
  name: string
  kind: Kind
  value: number | null
  enabled: boolean
  projects: string[]
  models: string[]
  endpoints: string[]
}
type Revision = { at?: number; version: number; actor: string; reason: string; from?: number }
type Snapshot = { live: Revision & { rules: Rule[] }; versions: (Revision & { count: number })[] }
type SampleResult = {
  ok: boolean
  message?: string
  rule?: string | null
  code?: string
  output: number
  redactions: Record<string, number>
  trace?: {
    matched: number
    fields: string[]
    steps: { name: string; kind: Kind; effect: 'set' | 'pass' | 'kept' }[]
    skipped: string[]
  }
}
type Notice = { type: 'shadowed' | 'threshold'; rule: string; other: string }
function RevisionChanges({ before, after }: { before: Rule[]; after: Rule[] }) {
  const { s } = useSite()
  const title = (r: Rule) => kinds[r.kind].name + (r.value === null ? '' : ' ' + r.value)
  const scope = (r: Rule) =>
    [
      r.projects.map((p) => s.projects.find((v) => v.id === p)?.name || p).join('、') || '全部项目',
      r.models.join('、') || '全部生成模型',
      r.endpoints.map((e) => endpoints[e]).join('、') || '全部适用接口',
    ].join(' · ')
  const sameSet = (left: string[], right: string[]) =>
    left.length === right.length && left.every((v) => right.includes(v))
  const oldOrder = before.map((r) => r.name).filter((name) => after.some((n) => n.name === name))
  const newOrder = after.map((r) => r.name).filter((name) => before.some((n) => n.name === name))
  const removed = before.filter((r) => !after.some((n) => n.name === r.name))
  const changed = after
    .map((r) => {
      const old = before.find((n) => n.name === r.name)
      let what = old ? '调整' : '新增'
      const lines: string[] = []
      if (!old) lines.push(title(r) + ' · ' + (r.enabled ? '启用' : '暂停'), scope(r))
      else {
        if (old.enabled !== r.enabled) {
          what = r.enabled ? '启用' : '暂停'
          lines.push(r.enabled ? '暂停 → 启用' : '启用 → 暂停')
        }
        if (old.kind !== r.kind || old.value !== r.value) lines.push(title(old) + ' → ' + title(r))
        if (
          !sameSet(old.projects, r.projects) ||
          !sameSet(old.models, r.models) ||
          !sameSet(old.endpoints, r.endpoints)
        )
          lines.push(scope(old) + ' → ' + scope(r))
        if (oldOrder.indexOf(r.name) !== newOrder.indexOf(r.name))
          lines.push('位置 ' + (before.indexOf(old) + 1) + ' → ' + (after.indexOf(r) + 1))
      }
      return { r, lines, what }
    })
    .filter((x) => x.lines.length)
  return (
    <>
      {changed.map(({ r, what, lines }) => (
        <div className="ex-change" key={r.name}>
          <div>
            <strong>{r.name}</strong>
            {lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
          <Label tone={what === '新增' || what === '启用' ? 'green' : what === '调整' ? 'blue' : 'orange'}>
            {what}
          </Label>
        </div>
      ))}
      {removed.map((r) => (
        <div className="ex-change" key={r.name}>
          <div>
            <strong>{r.name}</strong>
            <p>
              {title(r)} · {scope(r)}
            </p>
          </div>
          <Label tone="red">移除</Label>
        </div>
      ))}
      {!!(after.length - changed.length) && <p>另有 {after.length - changed.length} 条规则保持不变。</p>}
    </>
  )
}
type Preview = {
  rules: Rule[]
  review: string
  changed: boolean
  sample?: SampleResult
  baseline?: SampleResult
  notices: Notice[]
}

const kindList = Object.entries(kinds) as [Kind, Definition][]
const support = (kind: Kind) =>
  Object.fromEntries(
    Object.entries(endpoints).filter(([e]) => {
      if (['temperature', 'topP', 'temperatureLimit', 'outputLimit'].includes(kind) && e.startsWith('count'))
        return false
      return !(kind === 'messageLimit' && e === 'completion')
    }),
  )
function blank(kind: Kind, project: string, current: Rule[]): Rule {
  const def = kinds[kind]
  let name = def.name
  let index = 2
  while (current.some((r) => r.name === name)) name = def.name + ' ' + index++
  return {
    kind,
    name,
    value: def.range?.[3] ?? null,
    enabled: true,
    projects: project ? [project] : [],
    models: [],
    endpoints: [],
  }
}
function available(m: Model): Record<string, string> {
  const ids =
    m.kind === 'completion'
      ? ['completion']
      : m.kind === 'responses'
        ? ['responses']
        : ['chat', 'messages', 'responses', 'generate']
  if (m.tuning?.allowCompact || m.endpoints?.includes('compactResponses')) ids.push('compactResponses')
  if (m.nativeCount && m.kind !== 'completion')
    ids.push(
      ...(m.kind === 'responses' ? ['countResponses'] : ['countMessages', 'countResponses', 'countGenerate']),
    )
  return Object.fromEntries(ids.map((k) => [k, endpoints[k]]))
}
function demoBody(ep: string, model: string) {
  const message = { role: 'user', content: '请把今天的会议整理为三条行动建议。' }
  const body =
    ep === 'countMessages'
      ? { model, messages: [message] }
      : ep === 'responses' || ep === 'countResponses' || ep === 'compactResponses'
        ? { model, input: message.content, ...(ep === 'responses' ? { max_output_tokens: 96 } : {}) }
        : ep === 'completion'
          ? { model, prompt: message.content, max_tokens: 96 }
          : ep === 'generate' || ep === 'countGenerate'
            ? {
                contents: [{ role: 'user', parts: [{ text: message.content }] }],
                ...(ep === 'generate' ? { generationConfig: { maxOutputTokens: 96 } } : {}),
              }
            : { model, messages: [message], max_tokens: 96 }
  return JSON.stringify(body, null, 2)
}
function Signature() {
  return (
    <svg viewBox="0 0 430 128" preserveAspectRatio="none" aria-hidden="true" className="ex-signature">
      {Array.from({ length: 26 }, (_, i) => (
        <path
          fill="none"
          key={i}
          d={`M-20 ${104 - i * 1.4} C60 ${38 + i * 2.7} 115 ${12 + i * 5.8} 217 65 S344 ${122 - i * 5.1} 455 ${10 + i * 3.8}`}
          stroke={i === 8 ? '#ff9748' : 'currentColor'}
          opacity={i === 8 ? 1 : 0.27 + i / 90}
          strokeWidth={i === 8 ? 1.8 : 0.8}
        />
      ))}
      <circle cx="297" cy="57" r="4.3" fill="#ff9848" />
      <path d="M217 47Q217 65 235 65Q217 65 217 83Q217 65 199 65Q217 65 217 47" fill="currentColor" />
    </svg>
  )
}
function Scope({
  label,
  all,
  values,
  selected,
  onChange,
}: {
  label: string
  all: string
  values: Record<string, string>
  selected: string[]
  onChange: (next: string[]) => void
}) {
  const choices = Object.fromEntries(Object.entries(values).filter(([k]) => !selected.includes(k)))
  return (
    <Field
      label={label}
      tip={
        selected.length > 0 ? (
          <button type="button" className="text-action" onClick={() => onChange([])}>
            恢复全部
          </button>
        ) : undefined
      }
    >
      <Select
        label={label}
        options={{ '': selected.length ? '继续添加' : all, ...choices }}
        value=""
        disabled={!Object.keys(choices).length || selected.length >= 32}
        onChange={(v) => v && onChange([...selected, v])}
      />
      {selected.length > 0 && (
        <div className="ex-scopes">
          {selected.map((k) => (
            <button
              key={k}
              type="button"
              aria-label={'移除 ' + (values[k] || k)}
              onClick={() => onChange(selected.filter((x) => x !== k))}
            >
              {values[k] || k}
              <X size={13} />
            </button>
          ))}
        </div>
      )}
    </Field>
  )
}
function RuleEditor({
  r,
  patch,
  remove,
}: {
  r: Rule
  patch: (v: Partial<Rule>) => void
  remove: () => void
}) {
  const { s } = useSite(),
    def = kinds[r.kind]
  const [deleting, confirm] = useState(false)
  return (
    <Box
      title={def.name}
      action={<Toggle label="启用当前规则" on={r.enabled} change={(enabled) => patch({ enabled })} />}
      extra="ex-editor"
    >
      <div className="live-pad stack pt-0">
        <p>{def.desc}</p>
        <div className={def.range ? 'ex-editor-inputs' : ''}>
          <Input label="规则名称" v={r.name} maxLength={36} change={(name) => patch({ name })} />
          {def.range && (
            <Input
              label={'参数值' + (def.unit ? ' · ' + def.unit : '')}
              type="number"
              min={def.range[0]}
              max={def.range[1]}
              step={def.range[2]}
              v={r.value ?? ''}
              change={(v) => patch({ value: v === '' ? null : Number(v) })}
            />
          )}
        </div>
        {r.package ? (
          <div className="pack-scope">
            <span>
              {r.package.name} · v{r.package.version} · {s.projects.find((p) => p.id === r.projects[0])?.name}
            </span>
            <B size="sm" variant="border" onClick={() => patch({ package: undefined })}>
              解除关联
            </B>
          </div>
        ) : (
          <Scope
            label="应用项目"
            all="全部项目"
            values={options(s.projects)}
            selected={r.projects}
            onChange={(projects) => patch({ projects })}
          />
        )}
        <Scope
          label="应用模型"
          all="全部生成模型"
          values={options(s.models.filter((m) => ['chat', 'responses', 'completion'].includes(m.kind)))}
          selected={r.models}
          onChange={(models) => patch({ models })}
        />
        <Scope
          label="接口范围"
          all="全部适用接口"
          values={support(r.kind)}
          selected={r.endpoints}
          onChange={(endpoints) => patch({ endpoints })}
        />
        {r.kind === 'temperature' &&
          Number(r.value) > 1 &&
          (!r.endpoints.length || r.endpoints.includes('messages')) && (
            <Hint tone="orange">Messages 的温度最大为 1，请降低温度或缩小接口范围。</Hint>
          )}
        {!r.projects.length && r.enabled && (
          <Hint tone="orange">此范围覆盖所有项目，包括后续新建项目。模型和接口仍按上方选择匹配。</Hint>
        )}
        <div className="ex-delete">
          {deleting ? (
            <>
              <span>移出草稿？</span>
              <B size="sm" variant="ghost" onClick={() => confirm(false)}>
                取消
              </B>
              <B
                size="sm"
                variant="dangerSoft"
                onClick={() => {
                  confirm(false)
                  remove()
                }}
              >
                确认移出
              </B>
            </>
          ) : (
            <B size="sm" variant="ghost" icon={Trash2} onClick={() => confirm(true)}>
              移除此规则
            </B>
          )}
        </div>
      </div>
    </Box>
  )
}
function RuleReview({
  live,
  version,
  rules,
  target,
  done,
  close,
}: {
  version: number
  live: Rule[]
  rules: Rule[]
  target?: number
  done: () => void
  close: () => void
}) {
  const { s } = useSite(),
    { run, busy, error } = useAction()
  const first = rules.find((r) => r.enabled) || rules[0]
  const list = s.models.filter((m) => ['chat', 'responses', 'completion'].includes(m.kind))
  const start =
    list.find((m) => m.enabled && first?.models.includes(m.id)) ||
    list.find((m) => m.enabled && m.kind === 'chat') ||
    list.find((m) => m.enabled) ||
    list[0]
  const [project, choose] = useState(first?.projects[0] || s.project)
  const [model, change] = useState(start?.id || '')
  const m = list.find((m) => m.id === model) || list[0]
  const possible = m ? available(m) : {}
  const startEP =
    first?.endpoints.find((k) => Object.hasOwn(possible, k)) || Object.keys(possible)[0] || 'chat'
  const [ep, interfaceTo] = useState(startEP)
  const [source, edit] = useState(demoBody(startEP, model)),
    [reason, note] = useState(target === undefined ? '' : '恢复到 v' + target)
  const [review, fill] = useState<Preview>(),
    [ack, confirm] = useState(false)
  const [step, setStep] = useState<'sample' | 'commit'>('sample')
  const next = target === undefined ? { version, rules } : { version, target }
  const input = (raw: string) => {
    edit(raw)
    fill(undefined)
    confirm(false)
  }
  const check = () =>
    run(
      async () => {
        let body: unknown
        if (model) {
          try {
            body = JSON.parse(source)
          } catch {
            throw Error('请检查样例 JSON 的引号、逗号和括号。')
          }
        }
        fill(
          await api<Preview>('extensions/preview', {
            ...next,
            sample: model ? { model, project, endpoint: ep, body } : null,
          }),
        )
      },
      '',
      false,
    )
  const commit = () =>
    run(
      async () => {
        await api(target === undefined ? 'extensions/publish' : 'extensions/rollback', {
          ...next,
          review: review?.review,
          reason,
        })
        done()
      },
      target === undefined ? '新规则已发布' : '已恢复为新版本',
      false,
    )
  const test = review?.sample
  const needsAck =
    !!review &&
    (!test?.ok ||
      !test.trace?.matched ||
      review.notices.length > 0 ||
      live.some((r) => r.enabled && !review.rules.some((n) => n.enabled && n.name === r.name)) ||
      test.trace?.matched !== review.rules.filter((r) => r.enabled).length ||
      review.rules.some((r) => r.enabled && !r.projects.length))
  return (
    <Overlay
      title={target === undefined ? '预演与发布' : '恢复版本 v' + target}
      subtitle={
        '当前 v' +
        version +
        ' · ' +
        (step === 'sample' ? '检查样例，不发给上游，不扣费。' : '发布后从下一次受理请求开始生效。')
      }
      width={step === 'sample' ? 930 : 630}
      step={step}
      close={close}
      back={step === 'commit' ? () => setStep('sample') : undefined}
      foot={
        <>
          {step === 'sample' ? (
            <>
              <B icon={FlaskConical} busy={busy} onClick={check} variant={review ? 'border' : 'primary'}>
                {model ? '运行预演' : '校验配置'}
              </B>
              <B disabled={!review?.changed || busy} end={ArrowRight} onClick={() => setStep('commit')}>
                核对变更
              </B>
            </>
          ) : (
            <>
              <B variant="ghost" disabled={busy} onClick={() => setStep('sample')}>
                返回预演
              </B>
              <B onClick={commit} busy={busy} disabled={!reason.trim() || (needsAck && !ack)}>
                发布 v{version + 1}
              </B>
            </>
          )}
        </>
      }
    >
      {error && <Hint tone="orange">{error}</Hint>}
      {step === 'sample' ? (
        <div className="ex-review">
          <div className="stack">
            {model ? (
              <>
                <div className="live-fields">
                  <Field label="模拟项目">
                    <Select
                      disabled={busy}
                      label="模拟项目"
                      value={project}
                      options={options(s.projects)}
                      onChange={(p) => {
                        choose(p)
                        input(source)
                      }}
                    />
                  </Field>
                  <Field label="模拟模型">
                    <Select
                      disabled={busy}
                      label="模拟模型"
                      value={model}
                      options={options(list)}
                      onChange={(v) => {
                        const c = list.find((m) => m.id === v)!
                        const e = Object.keys(available(c))[0]
                        change(v)
                        interfaceTo(e)
                        input(demoBody(e, v))
                      }}
                    />
                  </Field>
                </div>
                <Field label="模拟接口">
                  <Select
                    label="模拟接口"
                    value={ep}
                    options={possible}
                    disabled={busy}
                    onChange={(e) => {
                      interfaceTo(e)
                      input(demoBody(e, model))
                    }}
                  />
                </Field>
                <Field
                  label="本次输入 · JSON"
                  tip={
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => input(demoBody(ep, model))}
                      className="text-action"
                    >
                      恢复示例
                    </button>
                  }
                >
                  <textarea
                    className="entry ex-json"
                    aria-label="本次输入"
                    value={source}
                    disabled={busy}
                    spellCheck={false}
                    onChange={(e) => input(e.target.value)}
                  />
                </Field>
                <p>仅使用虚构样例。样例会提交到本站校验，服务器不会将正文写入审计或版本记录。</p>
              </>
            ) : (
              <Hint>尚无可预演的生成模型。当前只检查规则配置。</Hint>
            )}
          </div>
          <section className="ex-result">
            {!review ? (
              <div className="ex-wait">
                <FlaskConical size={28} />
                <strong>等待{model ? '样例预演' : '配置校验'}</strong>
                <p>查看规则命中顺序和参数改动，再决定是否发布。</p>
              </div>
            ) : (
              <div className="stack">
                <div className="row justify-between">
                  <strong>预演结果</strong>
                  <Label tone={test?.ok ? 'green' : test ? 'orange' : 'blue'}>
                    {test?.ok ? '样例通过' : test ? '样例被拦截' : '配置有效'}
                  </Label>
                </div>
                {review.baseline && test && (
                  <p className="ex-baseline">
                    线上 v{version} {review.baseline.ok ? '通过' : '拦截'}{' '}
                    {review.baseline.trace ? '· ' + review.baseline.trace.matched + ' 条命中' : ''} → 本次
                    {test.ok ? '通过' : '拦截'}
                  </p>
                )}
                {test?.trace && (
                  <>
                    <div className="ex-result-stats">
                      <div>
                        <b>{test.trace.matched}</b> 条命中
                      </div>
                      <div>
                        <b>{test.trace.fields.length}</b> 个参数补入
                      </div>
                    </div>
                    {test.trace.steps.map((step) => (
                      <div className="ex-step" key={step.name}>
                        <Check size={15} />
                        <span>
                          {step.name}
                          {step.effect === 'set' && (
                            <code>
                              {step.kind === 'temperature'
                                ? 'temperature'
                                : ep === 'generate'
                                  ? 'topP'
                                  : 'top_p'}{' '}
                              = {review.rules.find((r) => r.name === step.name)?.value}
                            </code>
                          )}
                        </span>
                        <small>{{ set: '已补入', kept: '保留原值', pass: '通过' }[step.effect]}</small>
                      </div>
                    ))}
                    {!!test.trace.skipped.length && <p>未匹配或停用 · {test.trace.skipped.join('、')}</p>}
                    {test.output > 0 && <p>本次输出上限 {test.output.toLocaleString()} tokens</p>}
                  </>
                )}
                {test?.ok && Object.keys(test.redactions).length > 0 && (
                  <Hint>
                    项目保护已脱敏 {Object.values(test.redactions).reduce((total, n) => total + n, 0)}{' '}
                    处内容。
                  </Hint>
                )}
                {test && !test.ok && (
                  <Hint tone="orange">
                    {test.rule ? '「' + test.rule + '」拦截 · ' : ''}
                    {test.message}
                  </Hint>
                )}
                {!!review.notices.length && (
                  <Hint tone="orange">
                    {review.notices.map((n) => (
                      <div key={n.rule}>
                        {n.type === 'shadowed'
                          ? '「' + n.rule + '」已被前面的「' + n.other + '」完全覆盖。'
                          : '「' + n.rule + '」可能超过「' + n.other + '」的限制。'}
                      </div>
                    ))}
                  </Hint>
                )}
                {!review.changed && <Hint>与已发布配置相同，无需再次发布。</Hint>}
                <p>预演检查规则、项目输入保护和请求结构，不会探测线路或检查真实密钥额度。</p>
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="stack">
          <div className="ex-summary">
            <b>
              v{version} → v{version + 1}
            </b>
            <span>
              {review?.rules.filter((r) => r.enabled).length} 条启用 ·{' '}
              {review?.rules.filter((r) => !r.enabled).length} 条暂停
            </span>
          </div>
          {review && <RevisionChanges before={live} after={review.rules} />}
          {!!review?.notices.length && (
            <Hint tone="orange">预演提示 {review.notices.length} 处规则重叠或冲突，请确认符合预期。</Hint>
          )}
          {!review?.rules.length && <Hint tone="orange">本次将清空全部请求规则，项目输入保护仍然生效。</Hint>}
          {needsAck && (
            <Row
              name="已核对生效范围"
              desc="涉及全局范围、停用规则、重叠规则或未覆盖的样例。请核对后再发布。"
              side={<Toggle label="已核对生效范围" on={ack} change={confirm} />}
            />
          )}
          <Input
            label="变更说明"
            v={reason}
            change={note}
            maxLength={120}
            placeholder="将记录在版本历史和审计日志中"
          />
        </div>
      )}
    </Overlay>
  )
}

function Workbench({ data, refresh }: { data: Snapshot; refresh: () => void }) {
  const { s, note } = useSite()
  const [rules, save] = useState(data.live.rules)
  const [selection, select] = useState(0)
  const [modal, overlay] = useState('')
  const [target, restore] = useState<number>()
  const [project, pick] = useState('')
  const targetProject = project || s.project
  const current = s.projects.find((p) => p.id === targetProject)
  const dirty = JSON.stringify(rules) !== JSON.stringify(data.live.rules)
  useEffect(() => {
    if (!dirty) return
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  const active = rules.filter((r) => r.enabled).length
  const r = rules[selection]
  const add = (ids: Kind[]) => {
    if (ids.length + rules.length > 32) return note('一个版本最多 32 条规则', true)
    save([...rules, ...ids.map((k) => blank(k, targetProject, rules))])
    select(rules.length)
    overlay('')
  }
  const move = (i: number) => {
    const next = rules.slice()
    next.splice(i, 0, next.splice(selection, 1)[0])
    save(next)
    select(i)
  }
  const preview = (v?: number) => {
    restore(v)
    overlay('preview')
  }
  const optionsList = kindList.map(([k, d]) => (
    <button type="button" key={k} className="ex-kind" onClick={() => add([k])}>
      <span>
        <d.icon size={18} />
      </span>
      <div>
        <strong>{d.name}</strong>
        <p>{d.desc}</p>
      </div>
      <Plus size={15} />
    </button>
  ))
  const field = (
    <Field label="新规则默认项目">
      <Select label="新规则默认项目" value={targetProject} onChange={pick} options={options(s.projects)} />
    </Field>
  )
  return (
    <div className="ex-workbench">
      <div className="ex-hero" {...tilt()}>
        <Signature />
        <div>
          <div className="ex-eyebrow">
            <span></span>线上版本 v{data.live.version} {dirty && <em>未发布的修改</em>}
          </div>
          <h2>
            {rules.length
              ? dirty
                ? '草稿 · 预计启用 ' + active + ' 条规则'
                : active + ' 条规则已启用'
              : dirty
                ? '草稿 · 移除全部规则'
                : '让每次请求都符合预期'}
          </h2>
          <p>
            {rules.length
              ? '先补齐缺失参数，再检查限制。未发布的修改不会改变线上请求。'
              : dirty
                ? '发布后将清空请求规则，项目本身的输入保护保持生效。'
                : '选一个起点，用样例核对效果。规则只处理文本生成和对应的计数接口。'}
          </p>
        </div>
        <div className="ex-controls">
          <B variant="border" icon={PackageOpen} onClick={() => overlay('packs')}>
            规则包库
          </B>
          <B variant="border" icon={History} onClick={() => overlay('history')}>
            版本历史
          </B>
          {rules.length > 0 || dirty ? (
            <B icon={FlaskConical} onClick={() => preview()}>
              预演与发布
            </B>
          ) : (
            <B icon={Plus} onClick={() => overlay('new')}>
              新建规则
            </B>
          )}
        </div>
      </div>
      {!rules.length ? (
        <div className="ex-onboard">
          <div className="ex-header">
            <div>
              <h2>从常用组合开始</h2>
              <p>可在草稿中单独修改规则和适用范围。</p>
            </div>
            {field}
          </div>
          <div className="ex-starters">
            {starters.map(([name, desc, ids, Icon], i) => (
              <button className={'ex-starter ex-p' + i} type="button" key={name} onClick={() => add(ids)}>
                <span className="ex-starter-icon">
                  <Icon size={22} />
                </span>
                <h3>{name}</h3>
                <p>{desc}</p>
                <footer>
                  <span>{ids.length} 条规则</span>
                  <span>
                    使用组合 <ArrowRight size={15} />
                  </span>
                </footer>
              </button>
            ))}
          </div>
          <div className="ex-header">
            <div>
              <h2>单项规则</h2>
              <p>点击加入{current?.name ? '「' + current.name + '」' : ''}的配置草稿。</p>
            </div>
          </div>
          <div className="ex-catalog">{optionsList}</div>
        </div>
      ) : (
        <div className="ex-columns">
          <Box
            title="执行规则"
            extra="ex-steps"
            sub="同一字段由第一条匹配的默认规则补入。"
            action={
              <B variant="border" size="sm" icon={Plus} onClick={() => overlay('new')}>
                添加规则
              </B>
            }
          >
            <div className="ex-list">
              {rules.map((item, i) => {
                const def = kinds[item.kind]
                return (
                  <button
                    type="button"
                    key={i}
                    aria-pressed={i === selection}
                    onClick={() => select(i)}
                    className="ex-step-row"
                  >
                    <span>
                      <def.icon size={18} />
                    </span>
                    <div>
                      <strong>{item.name || '未命名规则'}</strong>
                      <p>
                        {item.projects.length === 1
                          ? s.projects.find((p) => p.id === item.projects[0])?.name
                          : item.projects.length
                            ? item.projects.length + ' 个项目'
                            : '全部项目'}{' '}
                        · {item.models.length ? item.models.length + ' 款模型' : '全部生成模型'}
                      </p>
                    </div>
                    <Label tone={item.enabled ? 'green' : 'muted'}>{item.enabled ? '启用' : '暂停'}</Label>
                  </button>
                )
              })}
            </div>
            <div className="ex-order">
              <span>
                顺序 {selection + 1} / {rules.length}
              </span>
              <IconBtn
                size={16}
                label="上移当前规则"
                icon={ChevronUp}
                disabled={selection === 0}
                onClick={() => move(selection - 1)}
              />
              <IconBtn
                size={16}
                label="下移当前规则"
                icon={ChevronDown}
                disabled={selection === rules.length - 1}
                onClick={() => move(selection + 1)}
              />
            </div>
          </Box>
          {r && (
            <RuleEditor
              key={selection + ':' + r.kind}
              r={r}
              patch={(v) => save(rules.map((row, i) => (i === selection ? { ...row, ...v } : row)))}
              remove={() => {
                save(rules.filter((_, i) => i !== selection))
                select(Math.max(0, selection - 1))
              }}
            />
          )}
        </div>
      )}
      <div className="ex-foot">
        <span>
          <Zap size={14} />
          内置规则不执行外部脚本。预演不会向模型发起请求。
        </span>
        {dirty && (
          <B variant="ghost" icon={Undo2} onClick={() => overlay('reset')}>
            放弃草稿
          </B>
        )}
      </div>
      {modal === 'packs' && (
        <Suspense fallback={<p role="status">正在载入规则包…</p>}>
          <PackLibrary
            rules={rules}
            version={data.live.version}
            kinds={kinds}
            projects={options(s.projects)}
            initial={targetProject}
            apply={(next, i, project) => {
              save(next)
              select(i)
              pick(project)
              overlay('')
              note('已更新本地草稿，预演并发布后生效')
            }}
            close={() => overlay('')}
          />
        </Suspense>
      )}
      {modal === 'new' && (
        <Overlay
          title="添加请求规则"
          subtitle="优先选用本项目范围，随后可以精确到模型和接口。"
          width={780}
          close={() => overlay('')}
        >
          <div className="stack">
            {field}
            <div className="ex-catalog ex-two">{optionsList}</div>
          </div>
        </Overlay>
      )}
      {modal === 'reset' && (
        <Overlay
          title="放弃未发布的修改？"
          close={() => overlay('')}
          foot={
            <>
              <B variant="ghost" onClick={() => overlay('')}>
                取消
              </B>
              <B
                variant="danger"
                onClick={() => {
                  save(data.live.rules)
                  select(0)
                  overlay('')
                }}
              >
                放弃修改
              </B>
            </>
          }
        >
          <p>将恢复至当前线上版本 v{data.live.version}。</p>
        </Overlay>
      )}
      {modal === 'preview' && (
        <RuleReview
          live={data.live.rules}
          rules={rules}
          target={target}
          version={data.live.version}
          close={() => overlay('')}
          done={() => {
            overlay('')
            refresh()
          }}
        />
      )}
      {modal === 'history' && (
        <Overlay
          title="版本历史"
          subtitle="保留最近 10 个历史版本。恢复配置会创建新版本。"
          close={() => overlay('')}
          width={610}
        >
          <div className="stack">
            <div className="ex-change">
              <div>
                <strong>
                  v{data.live.version} · {data.live.reason}
                </strong>
                <p>
                  {data.live.actor} {stamp(data.live.at, true)}
                </p>
              </div>
              <Label tone="green">线上</Label>
            </div>
            {data.versions.length ? (
              data.versions.map((v) => (
                <div key={v.version} className="ex-change">
                  <div>
                    <strong>
                      v{v.version} · {v.reason}
                    </strong>
                    <p>
                      {v.count} 条规则 · {v.actor} {stamp(v.at, true)}
                    </p>
                  </div>
                  <B variant="border" end={ArrowUpRight} size="sm" onClick={() => preview(v.version)}>
                    预演恢复
                  </B>
                </div>
              ))
            ) : (
              <Empty title="暂无历史版本" detail="首次发布后可在这里恢复初始配置。" />
            )}
          </div>
        </Overlay>
      )}
    </div>
  )
}
export function ExtensionPage({ children, selector }: { children: ReactNode; selector: ReactNode }) {
  const { epoch } = useSite()
  const [tab, change] = useState<'rules' | 'modules'>('rules')
  const { data, error, reload } = useLoad<Snapshot>('extensions', epoch)
  return (
    <>
      <PageTitle
        title="插件中心"
        sub={
          tab === 'rules'
            ? '统一管理默认参数和使用限制，不必逐个调整客户端。'
            : '按项目配置安全策略，或直接打开网关与运营工具。'
        }
        action={
          <Seg
            name="插件类型"
            value={tab}
            options={{ rules: '请求规则', modules: '内置能力' }}
            onChange={change}
          />
        }
      />
      <div hidden={tab !== 'rules'}>
        {data ? (
          <Workbench key={data.live.version} data={data} refresh={reload} />
        ) : (
          <LoadState error={error} retry={reload} />
        )}
      </div>
      {tab === 'modules' && (
        <>
          <div className="ex-module-project">
            <span>配置项目</span>
            {selector}
          </div>
          {children}
        </>
      )}
    </>
  )
}
