import { useState } from 'react'
import type { ModelDraft } from './imports'
import { realtimeChannel } from './realtime'
import {
  fixedModel,
  profileAllows,
  manualModels,
  application,
  chatWire,
  profileHint,
  upstreamLabel,
} from './extensions-cloud'
import { FileInput, Plus, Trash2, History, Coins, Route, ArrowUpRight, BadgeInfo } from 'lucide-react'
import { useSite } from './brain'
import { Input } from './common'
import {
  PageTitle,
  B,
  Box,
  Hint,
  Overlay,
  Row,
  Select,
  Label,
  Empty,
  Field,
  Logo,
  SearchBox,
  IconBtn,
  Toggle,
  CopyButton,
} from './ui'
import { options, kinds, policies, type Channel, type Lane, type Rate, type Tuning } from './data'
import { Table, Choices } from './access'
import { Publisher, RateValue, RateEditor, defaultRate, canTokens } from './prices'

export function Catalog() {
  const { s, pop, workspace } = useSite()
  const [query, set] = useState(''),
    [k, kind] = useState(''),
    [filter, choose] = useState('')
  const choices = Object.fromEntries(s.models.map((m) => [m.kind, m.type]))
  const list = s.models.filter(
    (m) =>
      (!k || m.kind === k) &&
      [m.name, m.vendor, m.card?.description, ...(m.card?.tags || [])]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase().trim()) &&
      (!filter || m.enabled === (filter === 'on')),
  )
  return (
    <>
      <PageTitle
        title="模型管理"
        sub="用一个模型名连接多条线路。展示资料、售价和路由可以分别更新。"
        action={
          <>
            <B icon={FileInput} variant="border" onClick={() => pop('imports')}>
              {s.draftCount ? '待核对 · ' + s.draftCount : '迁入模型'}
            </B>
            <B icon={Plus} onClick={() => pop(s.channels.length ? 'editModel' : 'channel')}>
              {s.channels.length ? '接入模型' : '添加上游渠道'}
            </B>
          </>
        }
      />
      <div className="live-filters">
        <SearchBox placeholder="搜索模型或厂商" value={query} onChange={set} />
        <Select label="模型能力" value={k} options={{ '': '全部能力', ...choices }} onChange={kind} />
        <Select
          label="发布状态"
          value={filter}
          options={{ '': '全部状态', on: '已启用', off: '已暂停' }}
          onChange={choose}
        />
      </div>
      {!list.length ? (
        <Empty
          title={s.models.length ? '暂无匹配的模型' : '还没有可用的模型'}
          action={
            s.models.length ? (
              <B
                variant="border"
                onClick={() => {
                  set('')
                  choose('')
                  kind('')
                }}
              >
                重置筛选
              </B>
            ) : null
          }
        />
      ) : (
        <Box>
          <Table columns={['模型名称', '状态', '线路', '路由策略', '销售价', '管理']}>
            {list.map((m) => (
              <tr key={m.name}>
                <td>
                  <div className="row gap-3">
                    <Logo name={m.logo} />
                    <div>
                      <strong>{m.name}</strong>
                      <small>
                        {m.type} · v{m.version}
                      </small>
                    </div>
                    <CopyButton text={m.name} desc={'复制模型名 ' + m.name} />
                  </div>
                </td>
                <td>
                  <Label tone={m.enabled ? 'green' : 'muted'}>{m.enabled ? '已启用' : '已暂停'}</Label>
                </td>
                <td>
                  {m.lanes?.length} 条
                  <small>{m.attempts === 1 ? '不重试' : '最多尝试 ' + m.attempts + ' 次'}</small>
                </td>
                <td>
                  <button
                    className="route-link"
                    onClick={() => workspace('routing/' + encodeURIComponent(m.name))}
                  >
                    {policies[m.policy || 'adaptive']}
                    <ArrowUpRight size={13} />
                  </button>
                </td>
                <td>
                  <RateValue rate={m.applied} />
                  {m.kind === 'realtime' && m.applied.mode === 'request' && ' / 会话'}
                </td>
                <td>
                  <div className="row justify-end gap-1">
                    <IconBtn
                      icon={BadgeInfo}
                      label={'展示资料 ' + m.name}
                      onClick={() => pop('modelCard', m.name)}
                    />
                    <IconBtn icon={Coins} label={'调价 ' + m.name} onClick={() => pop('price', m.name)} />
                    <IconBtn
                      icon={History}
                      label={'历史 ' + m.name}
                      onClick={() => pop('versions', m.name)}
                    />
                    <B size="sm" variant="border" onClick={() => pop('editModel', m.name)}>
                      编辑
                    </B>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        </Box>
      )}
    </>
  )
}
const searchName = (kind: string) =>
  kind === 'toolsFetch' ? 'deepseek-fetch' : kind === 'toolsSearch' ? 'deepseek-search' : ''
const searchChannel = (c: Channel) =>
  c.provider === 'openai' &&
  c.configured &&
  !c.limits.profile &&
  !c.limits.quotaProject &&
  ['https://api.deepseek.com', 'https://api.deepseek.com/v1'].includes(c.url)

function LaneForm({
  lane: l,
  update,
  remove,
  index,
  kind,
  used,
}: {
  lane: Lane
  update: (v: Lane) => void
  remove: () => void
  index: number
  kind: string
  used: string[]
}) {
  const { s } = useSite(),
    c = s.channels.find((c) => c.id === l.channel)
  const patch = (v: Partial<Lane>) => update({ ...l, ...v })
  const constraints = l.constraints || {}
  const realtime = kind === 'realtime'
  const tool = searchName(kind)
  const profile = c?.limits.profile
  const app = application(profile)
  const costKind = app ? 'application' : kind
  const allowed = tool
    ? s.channels.filter(searchChannel)
    : s.channels.filter((ch) => (realtime ? realtimeChannel(ch) : profileAllows(kind, ch.limits.profile)))
  return (
    <div className="lane-form">
      <div className="row justify-between">
        <div className="row gap-2">
          <Route size={15} /> 路线 {index + 1}
          {!c?.enabled && <Label tone="orange">渠道已停用</Label>}
        </div>
        <IconBtn icon={Trash2} label={'移除路线 ' + (index + 1)} onClick={remove} />
      </div>
      <div className="live-fields">
        <Field label="上游渠道">
          <Select
            label="上游渠道"
            value={l.channel}
            onChange={(channel) => {
              const next = s.channels.find((row) => row.id === channel)?.limits.profile
              patch({
                channel,
                upstream: fixedModel(next)
                  ? fixedModel(next)
                  : (manualModels(next) || manualModels(profile)) && profile !== next
                    ? ''
                    : l.upstream,
                dialect: chatWire(next) ? 'chat' : 'native',
                constraints: realtime ? {} : { ...constraints, messagesViaChat: undefined },
              })
            }}
            options={options(allowed.filter((ch) => ch.id === l.channel || !used.includes(ch.id)))}
          />
        </Field>
        <Input
          label={profile?.startsWith('azure') ? '上游部署名（Deployment）' : upstreamLabel(profile)}
          hint={
            c?.limits?.profile?.startsWith('azure')
              ? '请填写 Azure 已创建的部署名称。目录中的模型 ID 可能与部署名不同。'
              : profileHint(profile) || undefined
          }
          required
          v={l.upstream}
          readOnly={!!tool || !!fixedModel(profile)}
          pattern={profile === 'coze' ? '[0-9]{5,32}' : undefined}
          maxLength={160}
          change={(upstream) => patch({ upstream })}
        />
        <Input
          label="优先级"
          v={l.priority}
          change={(v) => patch({ priority: Number(v) })}
          type="number"
          min={1}
          max={1000}
          hint="数字越大越优先。"
        />
        <Input
          label="权重"
          v={l.weight}
          change={(v) => patch({ weight: Number(v) })}
          type="number"
          min={0}
          max={10000}
          hint="填 0 暂停这条线路。"
        />
      </div>
      {tool ? (
        (!c || !searchChannel(c)) && <Hint tone="orange">请改用已配置密钥的 DeepSeek 官方渠道。</Hint>
      ) : realtime ? (
        (!c || !realtimeChannel(c)) && (
          <Hint tone="orange">请更换为已配置密钥且未设置 TPM 上限的标准 OpenAI 渠道。</Hint>
        )
      ) : (
        <details className="live-detail">
          <summary>兼容性与容量限制</summary>
          <div className="stack">
            {kind === 'chat' && c?.provider === 'openai' && !chatWire(profile) && (
              <Field label="上游接口">
                <Select
                  label="上游接口"
                  options={{
                    native: '原生协议',
                    chat: '转换为 Chat Completions',
                    responses: '转换为 Responses',
                  }}
                  value={l.dialect || 'native'}
                  onChange={(dialect) =>
                    patch({
                      dialect,
                      constraints: {
                        ...constraints,
                        messagesViaChat: dialect === 'responses' ? undefined : constraints.messagesViaChat,
                      },
                    })
                  }
                />
              </Field>
            )}
            {kind === 'chat' && c?.provider === 'openai' && l.dialect !== 'responses' && (
              <Row
                name="也接收 Messages 请求"
                desc={
                  app
                    ? '仅转换符合应用要求的文字消息。应用的提示词、工具和生成上限由应用控制。'
                    : '通过 Chat Completions 转换文本、用户图片和函数工具。缓存控制、思考和内置工具仍需原生线路。'
                }
                side={
                  <Toggle
                    label={'Messages 接入 ' + (index + 1)}
                    on={!!constraints.messagesViaChat}
                    change={(on) =>
                      patch({ constraints: { ...constraints, messagesViaChat: on || undefined } })
                    }
                  />
                }
              />
            )}
            {canTokens(kind) && !app && (
              <div className="live-fields">
                {(['context', 'output'] as const).map((key) => (
                  <Input
                    key={key}
                    label={key === 'context' ? '上下文上限' : '输出上限'}
                    placeholder="不限制"
                    type="number"
                    min={0}
                    max={100000000}
                    v={constraints[key] ?? ''}
                    change={(v) =>
                      patch({ constraints: { ...constraints, [key]: v === '' ? undefined : Number(v) } })
                    }
                  />
                ))}
              </div>
            )}
            <Field label="线路不支持的能力" hint="请求需要其中一项能力时，自动跳过此线路。">
              <Choices
                label="不支持"
                all="不排除"
                selected={constraints.exclude || []}
                change={(exclude) => patch({ constraints: { ...constraints, exclude } })}
                options={{
                  stream: '流式输出',
                  structured: '结构化输出',
                  tools: '工具调用',
                  vision: '图像理解',
                  audio: '音频输入',
                }}
              />
            </Field>
          </div>
        </details>
      )}
      <Row
        name="设置采购成本"
        desc={l.cost ? <RateValue rate={l.cost} /> : '用于毛利核对及成本路由'}
        side={
          <Toggle
            label={'采购成本 ' + (index + 1)}
            on={!!l.cost}
            change={(on) => patch({ cost: on ? defaultRate(costKind) : null })}
          />
        }
      />
      {l.cost &&
        (app && l.cost.mode === 'tokens' ? (
          <Hint tone="orange">
            应用渠道需要按次或免费采购。
            <button
              type="button"
              className="text-action"
              onClick={() => patch({ cost: defaultRate(costKind) })}
            >
              改为按次
            </button>
          </Hint>
        ) : (
          <RateEditor kind={costKind} value={l.cost} wholesale change={(cost) => patch({ cost })} />
        ))}
    </div>
  )
}
const newLane = (channel: string, upstream: string, profile?: string): Lane => ({
  channel,
  upstream: fixedModel(profile) || (profile === 'coze' ? '' : upstream),
  priority: 1,
  weight: 100,
  dialect: chatWire(profile) ? 'chat' : 'native',
  constraints: {},
})
export function EditModel() {
  const { s, popup } = useSite(),
    m = s.models.find((x) => x.name === popup?.id)
  const prefill = popup?.value
    ? (JSON.parse(popup.value) as { channel?: string; name?: string; draft?: ModelDraft; profile?: string })
    : null
  const draft = prefill?.draft
  const firstChannel = prefill?.channel || s.channels[0]?.id || ''
  const profileFor = (id: string) =>
    s.channels.find((c) => c.id === id)?.limits.profile ||
    (prefill?.channel === id ? prefill.profile : undefined)
  const initialProfile = profileFor(firstChannel)
  const [name, rename] = useState(
      m?.name ||
        draft?.name ||
        prefill?.name ||
        (initialProfile === 'mj' || initialProfile === 'fal-kling' ? fixedModel(initialProfile) : ''),
    ),
    [kind, setKind] = useState(
      m?.kind ||
        draft?.spec.kind ||
        (initialProfile === 'mj' ? 'mj' : initialProfile === 'fal-kling' ? 'video' : 'chat'),
    ),
    [max, setMax] = useState(m?.maxOutput || 4096)
  const [rate, setRate] = useState<Rate>(
      m?.rate ||
        (draft?.spec.rate && (draft.spec.rate.mode !== 'tokens' || canTokens(kind))
          ? draft.spec.rate
          : defaultRate(application(initialProfile) ? 'application' : kind)),
    ),
    [enabled, enable] = useState(m?.enabled ?? !draft)
  const [tuning, tune] = useState<Tuning>(m?.tuning || {})
  const [lanes, change] = useState<Lane[]>(
    m?.lanes ||
      draft?.spec.lanes.map((l) => ({ ...newLane(l.channel, l.upstream), ...l })) || [
        newLane(firstChannel, name, initialProfile),
      ],
  )
  const realtime = kind === 'realtime'
  const native = s.channels.filter(realtimeChannel)
  const tool = searchName(kind)
  const sources = s.channels.filter(searchChannel)
  const allowed = tool
    ? sources
    : realtime
      ? native
      : s.channels.filter((c) => profileAllows(kind, c.limits.profile))
  const hasApp = lanes.some((l) => application(profileFor(l.channel)))
  const appConflict =
    (hasApp && rate.mode === 'tokens') ||
    lanes.some((l) => application(profileFor(l.channel)) && l.cost?.mode === 'tokens')
  const onlyApps = lanes.length > 0 && lanes.every((l) => application(profileFor(l.channel)))
  const remaining = allowed.filter((c) => !lanes.some((l) => l.channel === c.id))
  const incompatible =
    (!!tool || realtime || kind !== 'chat') && lanes.some((l) => !allowed.some((c) => c.id === l.channel))
  const compactReady = lanes.some(
    (l) => l.dialect !== 'chat' && s.channels.some((c) => c.id === l.channel && c.provider === 'openai'),
  )
  const selectKind = (k: string) => {
    setKind(k)
    setRate(defaultRate(k))
    const fixed = searchName(k)
    if (fixed) {
      rename(fixed)
      const active =
        sources.find((c) => lanes.some((l) => l.channel === c.id)) ||
        sources.find((c) => c.enabled) ||
        sources[0]
      change(active ? [newLane(active.id, fixed)] : [])
      tune({})
      return
    }
    if (tool) {
      const candidates = k === 'realtime' ? native : s.channels
      const prior = prefill?.name || ''
      rename(prior)
      change(candidates.length ? [newLane(candidates[0].id, prior)] : [])
      tune({})
      return
    }
    if (k === 'realtime') {
      const compatible = lanes.filter((l) => native.some((c) => c.id === l.channel))
      change(compatible.map((l) => ({ ...l, cost: null, dialect: 'native', constraints: {} })))
      tune({})
      return
    }
    if (!lanes.length || lanes.some((l) => !profileAllows(k, profileFor(l.channel)))) {
      const compatible = lanes
        .filter((l) => profileAllows(k, profileFor(l.channel)))
        .map((l) => ({ ...l, cost: null, dialect: 'native' as const, constraints: {} }))
      const next = s.channels.find((c) => profileAllows(k, c.limits.profile))
      change(compatible.length ? compatible : next ? [newLane(next.id, name, next.limits.profile)] : [])
      return
    }
    change(
      lanes.map((l) => ({
        ...l,
        cost: null,
        dialect: 'native',
        constraints: { ...l.constraints, messagesViaChat: undefined },
      })),
    )
  }
  const conflict = !m && s.models.some((existing) => existing.name === name)
  return (
    <Overlay
      title={m ? '编辑模型' : draft ? '核对迁入模型' : '接入模型'}
      subtitle={m ? m.name + ' · 版本 ' + m.version : '设置一个稳定的名称供应用使用。'}
      sheet
      width={616}
    >
      <Publisher
        models={[
          {
            name,
            enabled,
            lanes,
            rate,
            kind,
            version: m?.version,
            draftAt: draft?.at,
            attempts: m?.attempts || 2,
            maxOutput: realtime || tool ? undefined : max,
            tuning,
            policy: realtime && m?.policy === 'throughput' ? 'adaptive' : m?.policy || 'adaptive',
          },
        ]}
        reason={m ? '修改模型配置' : '接入新模型'}
        disabled={
          conflict ||
          incompatible ||
          appConflict ||
          ((realtime || !!tool) && !lanes.length) ||
          (tuning.allowCompact && ['chat', 'responses'].includes(kind) && !compactReady) ||
          !name.trim() ||
          (enabled && !lanes.some((l) => l.weight > 0))
        }
      >
        {draft && (
          <Hint tone="orange">
            来自 {draft.source} 分组。请复核试算价格、通道权重和上游模型名，确认渠道启用后再对外开放。
          </Hint>
        )}
        <div className="live-fields">
          <Input
            label="调用名称"
            required
            readOnly={!!m || !!draft || !!tool}
            v={name}
            change={(v) => {
              rename(v)
              if (!m)
                change(
                  lanes.map((l) =>
                    l.upstream === name && !manualModels(profileFor(l.channel)) ? { ...l, upstream: v } : l,
                  ),
                )
            }}
            placeholder="例如 studio-chat"
            maxLength={160}
          />
          {m ? (
            <Input label="模型类型" v={kinds[m.kind]} readOnly />
          ) : (
            <Field label="模型类型">
              <Select
                label="模型类型"
                options={
                  draft ? Object.fromEntries(Object.entries(kinds).filter(([k]) => !searchName(k))) : kinds
                }
                value={kind}
                onChange={selectKind}
              />
            </Field>
          )}
        </div>
        {conflict && <Hint tone="orange">该名称已存在。如需增加备用线路，请在已有模型中编辑。</Hint>}
        {tool && (
          <Hint tone={sources.length ? 'blue' : 'orange'}>
            {sources.length
              ? '已按官方接口固定调用名称和上游 ID，可添加备用密钥所在的渠道。'
              : '请先在「上游渠道」添加 OpenAI 兼容渠道，根地址填 https://api.deepseek.com/v1 并配置密钥。'}
            {kind === 'toolsSearch'
              ? ' 单次搜索按一次请求计，结果条数不增加费用。'
              : ' 每次只提取一个公开 HTTPS 网页。'}
            空结果不收费。
          </Hint>
        )}
        {realtime && (
          <Hint tone={native.length ? 'blue' : 'orange'}>
            {native.length
              ? '仅限已配置密钥、无特殊适配和 TPM 限制的标准 OpenAI 渠道。请核对上游实时模型 ID。'
              : '没有兼容渠道。请先配置标准 OpenAI 渠道与密钥，且不要设置 TPM 上限或特殊适配。'}
            单个会话最长 120 秒，最多 8 次回复。原生传输文字与音频，不支持工具和转写。
          </Hint>
        )}
        {hasApp && (
          <Hint>
            应用自行管理提示词、输出上限与用量。请按次或免费计价。实际请求会以独立身份调用，多个请求不共享应用会话。
          </Hint>
        )}
        {!onlyApps && ['chat', 'responses', 'completion'].includes(kind) && (
          <Input
            label="最大输出 tokens"
            v={max}
            type="number"
            min={1}
            max={1000000}
            change={(v) => setMax(Number(v))}
          />
        )}
        {kind === 'embedding' && (
          <Input
            label="向量维度"
            hint="0 表示使用上游默认值。"
            v={tuning.vectorSize || 0}
            type="number"
            min={0}
            max={131072}
            change={(v) => tune({ ...tuning, vectorSize: Number(v) })}
          />
        )}
        {!onlyApps && ['chat', 'responses'].includes(kind) && (
          <details className="live-detail">
            <summary>计数、上下文压缩与多轮续接</summary>
            <Row
              name="允许原生 Token 计数"
              desc="向支持该接口的上游提交计数请求。"
              side={
                <Toggle
                  label="允许原生计数"
                  on={!!tuning.allowCount}
                  change={(allowCount) => tune({ ...tuning, allowCount })}
                />
              }
            />
            <Row
              name="原生上下文压缩"
              desc="开放 /v1/responses/compact。按当前价表预留与结算，不能强制上游限制输出。"
              side={
                <Toggle
                  label="允许上下文压缩"
                  on={!!tuning.allowCompact}
                  change={(allowCompact) => tune({ ...tuning, allowCompact })}
                />
              }
            />
            {tuning.allowCompact && (
              <Hint tone={compactReady ? 'blue' : 'orange'}>
                {compactReady
                  ? '请确认原生 Responses 线路均支持此接口，且价格一致。仅支持同步请求。'
                  : '请添加支持原生 Responses 的 OpenAI 兼容线路。'}
              </Hint>
            )}
            <Input
              label="Responses 续接标识保留时长 · 小时"
              type="number"
              min={0}
              max={720}
              v={tuning.continuationHours ?? 0}
              change={(v) => tune({ ...tuning, continuationHours: Number(v) })}
            />
          </details>
        )}
        <Row
          name="对外开放"
          desc="暂停后保留历史账单和配置。"
          side={<Toggle label="对外开放" on={enabled} change={enable} />}
        />
        <div className="row justify-between">
          <strong>上游线路</strong>
          <B
            icon={Plus}
            size="sm"
            variant="border"
            disabled={!remaining.length || lanes.length >= 32}
            onClick={() => change([...lanes, newLane(remaining[0].id, name, remaining[0].limits.profile)])}
          >
            添加线路
          </B>
        </div>
        {lanes.map((lane, i) => (
          <LaneForm
            key={lane.channel}
            lane={lane}
            kind={kind}
            index={i}
            used={lanes.map((l) => l.channel)}
            update={(v) => change(lanes.map((l, j) => (i === j ? v : l)))}
            remove={() => change(lanes.filter((_, j) => i !== j))}
          />
        ))}
        {realtime && !lanes.length && native.length > 0 ? (
          <Hint tone="orange">请点击「添加线路」选择兼容的原生渠道。</Hint>
        ) : (
          enabled &&
          !lanes.some((l) => l.weight > 0) && <Hint tone="orange">请至少启用一条线路，或先暂停模型。</Hint>
        )}
        <strong>统一销售价格</strong>
        {hasApp && rate.mode === 'tokens' ? (
          <Hint tone="orange">
            这组线路含应用渠道，无法按用量收费。
            <button type="button" className="text-action" onClick={() => setRate(defaultRate('application'))}>
              改为按次
            </button>
          </Hint>
        ) : (
          <RateEditor value={rate} change={setRate} kind={hasApp ? 'application' : kind} />
        )}
      </Publisher>
    </Overlay>
  )
}
