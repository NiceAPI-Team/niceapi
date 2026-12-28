import { useState } from 'react'
import {
  Bell,
  Plus,
  RefreshCw,
  ShieldCheck,
  Network,
  ArrowUpRight,
  CloudDownload,
  Settings2,
} from 'lucide-react'
import { useSite, useAction, useLoad, api } from './brain'
import { Input, Form, LoadState } from './common'
import { number, stamp, options, type Channel } from './data'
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
  Toggle,
  IconBtn,
  LinkBtn,
} from './ui'
import { Table } from './access'
import { MonitorList } from './monitor'
import { Status } from './summary'
const providers: Record<string, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
}
type Catalog = {
  channel: string
  version: number
  minutes: number
  next?: number
  checked?: number
  revision: number
  latency?: number
  error?: string
  models: string[]
  added: string[]
  removed: string[]
  missing: string[]
}
export function Channels() {
  const { s, pop, workspace } = useSite()
  const [q, set] = useState(''),
    [vendor, pick] = useState(''),
    [status, filter] = useState('')
  const list = s.channels.filter(
    (c) =>
      (!vendor || vendor === c.provider) &&
      (!status || status === (c.enabled ? 'on' : 'off')) &&
      (c.name + ' ' + c.url).toLowerCase().includes(q.toLowerCase()),
  )
  return (
    <>
      <PageTitle
        title="上游渠道"
        sub="一个上游地址只配置一次。模型别名、渠道组合和采购价在模型管理里统一维护。"
        action={
          <>
            <B variant="border" icon={Network} onClick={() => workspace('health')}>
              服务监控
            </B>
            <B icon={Plus} onClick={() => pop('channel')}>
              新增渠道
            </B>
          </>
        }
      />
      <div className="live-filters">
        <SearchBox value={q} onChange={set} placeholder="搜索渠道或上游地址" />
        <Select label="上游协议" options={{ '': '全部协议', ...providers }} value={vendor} onChange={pick} />
        <Select
          label="渠道状态"
          options={{ '': '全部状态', on: '已启用', off: '已暂停' }}
          value={status}
          onChange={filter}
        />
      </div>
      <Box>
        {list.length ? (
          <Table columns={['渠道', '上游协议', '健康度', '并发', '模型', '超时', '操作']}>
            {list.map((c) => {
              const h = s.health[c.id],
                models = s.models.filter((m) => m.lanes?.some((l) => l.channel === c.id))
              return (
                <tr key={c.id}>
                  <td>
                    <div className="row gap-3">
                      <span className="icon-tile">
                        <Network size={17} />
                      </span>
                      <div>
                        <strong>{c.name}</strong>
                        <small className="live-clip" style={{ maxWidth: 230 }} title={c.url}>
                          {c.url}
                        </small>
                      </div>
                    </div>
                  </td>
                  <td>{providers[c.provider]}</td>
                  <td>
                    <Status value={!c.enabled ? 'disabled' : h?.state || 'unknown'} />
                  </td>
                  <td>
                    {h?.inFlight || 0} / {c.parallel}
                  </td>
                  <td>{models.length} 个</td>
                  <td>{c.timeout} s</td>
                  <td>
                    <div className="row gap-2 justify-end">
                      <IconBtn
                        icon={Plus}
                        label={'添加同服务商账号 ' + c.name}
                        onClick={() => pop('pool', c.id)}
                      />
                      <B
                        variant="ghost"
                        size="sm"
                        icon={CloudDownload}
                        onClick={() => pop('inventory', c.id)}
                      >
                        拉取目录
                      </B>
                      <B size="sm" variant="border" onClick={() => pop('channel', c.id)}>
                        配置
                      </B>
                    </div>
                  </td>
                </tr>
              )
            })}
          </Table>
        ) : (
          <Empty
            icon={Network}
            title="暂无匹配的渠道"
            action={
              <B icon={Plus} onClick={() => pop('channel')}>
                新增渠道
              </B>
            }
          />
        )}
      </Box>
      {s.demo && (
        <div className="mt-4">
          <Hint>演示环境只允许连接内置上游。可用已有渠道测试拉取目录、增删模型和切换策略。</Hint>
        </div>
      )}
    </>
  )
}
export function ChannelForm() {
  const { s, popup, dismiss, pop } = useSite(),
    old = s.channels.find((v) => v.id === popup?.id)
  const [provider, choose] = useState(old?.provider || 'openai'),
    [url, setUrl] = useState(old?.url || (s.demo ? s.channels[0]?.url : '') || ''),
    [enabled, toggle] = useState(old?.enabled ?? true)
  const [noKey, skip] = useState(s.demo),
    [archiving, ask] = useState(false)
  const { busy, run } = useAction()
  const changed = !old || old.url !== url.trim() || provider !== old.provider || !old.configured
  const examples: Record<string, string> = {
    openai: 'https://api.openai.com/v1',
    anthropic: 'https://api.anthropic.com/v1',
    gemini: 'https://generativelanguage.googleapis.com/v1beta',
  }
  const related = s.models.filter((m) => m.lanes?.some((l) => l.channel === old?.id))
  return (
    <Overlay title={old ? '配置渠道' : '新增渠道'} sheet width={540}>
      <Form
        busy={busy}
        submit={old ? '保存配置' : '创建并查看目录'}
        onSubmit={(d) =>
          run(
            async () => {
              const payload = {
                name: d.get('name'),
                url: url.trim(),
                provider,
                apiKey: noKey ? '' : d.get('apiKey') || '',
                noKey: noKey && (!old || changed || !s.demo),
                enabled,
                version: old?.version || 0,
                timeout: Number(d.get('timeout')),
                parallel: Number(d.get('parallel')),
                limits: { rpm: Number(d.get('rpm')), tpm: Number(d.get('tpm')) },
              }
              const result = await api<{ id: string }>(old ? 'channels/' + old.id : 'channels', payload)
              if (old) dismiss()
              else pop('inventory', result.id)
            },
            old ? '渠道配置已保存' : '渠道已创建',
          )
        }
      >
        <Input
          name="name"
          label="渠道名称"
          required
          defaultValue={old?.name}
          maxLength={96}
          placeholder="例如 国内主线路"
        />
        <Field label="上游协议">
          <Select
            label="上游协议"
            value={provider}
            onChange={(p) => {
              choose(p)
              if (url === examples[provider]) setUrl(examples[p])
            }}
            options={s.demo ? { openai: providers.openai } : providers}
          />
        </Field>
        {s.demo ? (
          <Field label="模拟上游">
            <Select
              label="模拟上游"
              value={url}
              onChange={setUrl}
              options={Object.fromEntries(s.channels.map((c) => [c.url, c.url]))}
            />
          </Field>
        ) : (
          <>
            <Input
              label="API 基础地址"
              type="url"
              v={url}
              change={setUrl}
              maxLength={500}
              required
              placeholder={examples[provider]}
              tip={
                <button className="text-action" type="button" onClick={() => setUrl(examples[provider])}>
                  填入官方地址
                </button>
              }
              hint="包含 API 版本路径，无需填写具体接口。更改地址时需重新提供密钥。"
            />
            <Row
              name="上游无需认证"
              desc="仅用于明确允许匿名调用的服务。"
              side={<Toggle label="上游无需认证" on={noKey} change={skip} />}
            />
            {!noKey && (
              <Input
                name="apiKey"
                label="上游 API 密钥"
                type="password"
                autoComplete="new-password"
                required={changed}
                maxLength={8192}
                placeholder={changed ? '填写上游密钥' : '留空保留原密钥'}
                hint="凭据加密储存，保存后无法回显。"
              />
            )}
          </>
        )}
        <Row
          name="启用渠道"
          desc={old && related.length ? '影响 ' + related.length + ' 个关联模型。' : '启用后才会参与调度。'}
          side={<Toggle label="启用渠道" on={enabled} change={toggle} />}
        />
        <div className="live-fields">
          <Input
            name="parallel"
            type="number"
            label="并发上限"
            min={1}
            max={512}
            required
            defaultValue={old?.parallel || 32}
          />
          <Input
            name="timeout"
            type="number"
            label="请求超时 · 秒"
            min={2}
            max={600}
            required
            defaultValue={old?.timeout || 90}
          />
          <Input
            name="rpm"
            type="number"
            label="每分钟请求数"
            min={0}
            max={1000000}
            defaultValue={old?.limits.rpm || 0}
          />
          <Input
            name="tpm"
            type="number"
            label="每分钟 tokens"
            min={0}
            max={1000000000}
            defaultValue={old?.limits.tpm || 0}
          />
        </div>
        <Hint>速率填 0 表示不单独限制。控制首字等待和生成速度，请前往智能路由。</Hint>
        {old && (
          <details className="live-detail">
            <summary>维护与归档</summary>
            <div className="stack">
              <Row
                icon={RefreshCw}
                name="重置线路健康度"
                desc="清除冷却与近期样本，不改变历史账单。"
                side={
                  <B
                    size="sm"
                    variant="border"
                    onClick={() =>
                      run(async () => {
                        await api('channels/' + old.id + '/reset', {})
                      }, '已重置健康度')
                    }
                  >
                    重置
                  </B>
                }
              />
              {!!related.length ? (
                <p>先在关联模型中移除此渠道才能归档。涉及 {related.map((m) => m.id).join('、')}。</p>
              ) : archiving ? (
                <>
                  <Hint tone="orange">归档后将清除密钥。历史请求会保留。</Hint>
                  <B
                    variant="danger"
                    onClick={() =>
                      run(async () => {
                        await api('channels/' + old.id + '/archive', { version: old.version })
                        dismiss()
                      }, '渠道已归档')
                    }
                  >
                    确认归档
                  </B>
                </>
              ) : (
                <B variant="dangerSoft" onClick={() => ask(true)}>
                  归档渠道
                </B>
              )}
            </div>
          </details>
        )}
      </Form>
    </Overlay>
  )
}
export function Inventory() {
  const { s, popup } = useSite(),
    c = s.channels.find((x) => x.id === popup?.id)
  if (!c) return null
  return (
    <Overlay title="上游模型目录" subtitle={c.name} sheet width={570}>
      <InventoryBody c={c} />
    </Overlay>
  )
}
function InventoryBody({ c }: { c: Channel }) {
  const { s, epoch, pop } = useSite(),
    { data, error, reload } = useLoad<Catalog>('inventory?channel=' + c.id, epoch),
    { busy, run } = useAction()
  const [query, set] = useState('')
  if (!data) return <LoadState error={error} retry={reload} />
  const configure = (minutes: number, ack = false) =>
    run(
      async () => {
        await api('inventory/configure', {
          channel: c.id,
          minutes,
          ack,
          revision: data.revision,
          version: c.version,
        })
        reload()
      },
      ack ? '目录变动已确认' : '目录检查间隔已保存',
      false,
    )
  const seen = new Set(
    s.models.flatMap((m) => m.lanes?.filter((l) => l.channel === c.id).map((l) => l.upstream) || []),
  )
  const rows = data.models.filter((n) => n.toLowerCase().includes(query.toLowerCase()))
  return (
    <div className="stack">
      <Hint>仅请求上游模型列表，不发送对话内容，也不会自动发布或调整价格。</Hint>
      <Row
        name={data.checked ? data.models.length + ' 个模型' : '尚未拉取'}
        desc={
          data.checked
            ? stamp(data.checked, true) + ' · ' + (data.error ? '拉取失败' : data.latency + ' ms')
            : '只读取已保存的上游配置。'
        }
        side={
          <B
            size="sm"
            icon={CloudDownload}
            busy={busy}
            onClick={() =>
              run(
                async () => {
                  try {
                    await api('channels/' + c.id + '/discover', { version: c.version })
                  } finally {
                    reload()
                  }
                },
                '目录已更新',
                false,
              )
            }
          >
            立即拉取
          </B>
        }
      />
      <Field label="周期检查">
        <Select
          label="周期检查"
          disabled={busy}
          options={{
            '0': '仅手动',
            '10': '每 10 分钟',
            '30': '每 30 分钟',
            '60': '每小时',
            '360': '每 6 小时',
            '1440': '每天',
          }}
          value={String(data.minutes)}
          onChange={(v) => configure(Number(v))}
        />
      </Field>
      {data.missing.length > 0 && (
        <Hint tone="orange">当前线路引用了上游目录中没有的模型。请核对 {data.missing.join('、')}。</Hint>
      )}
      {!!(data.added.length + data.removed.length) && (
        <Row
          name={'新增 ' + data.added.length + ' · 移除 ' + data.removed.length}
          side={
            <B variant="border" size="sm" onClick={() => configure(data.minutes, true)}>
              确认变动
            </B>
          }
          desc={data.removed.slice(0, 10).join('、')}
        />
      )}
      <SearchBox value={query} onChange={set} placeholder="筛选上游模型" />
      <div>
        {rows.slice(0, 120).map((name) => (
          <div className="live-row" key={name}>
            <div>
              <b>{name}</b>
            </div>
            {data.added.includes(name) && <Label tone="green">新增</Label>}
            {seen.has(name) ? (
              <Label>已关联</Label>
            ) : (
              <B
                size="sm"
                variant="soft"
                icon={Plus}
                onClick={() => pop('editModel', undefined, JSON.stringify({ channel: c.id, name }))}
              >
                接入
              </B>
            )}
          </div>
        ))}
      </div>
      {rows.length > 120 && <small>显示前 120 个结果，请输入名称缩小范围。</small>}
    </div>
  )
}
export function Health() {
  const { s, pop, reload, note, workspace } = useSite(),
    [model, pick] = useState('')
  const list = s.channels.filter(
    (c) => !model || s.models.find((m) => m.name === model)?.lanes?.some((l) => l.channel === c.id),
  )
  return (
    <>
      <PageTitle
        title="服务监控"
        sub="近 15 分钟 · 首字耗时取 P90，生成速度取中位数。样本过少时可手动验证上游目录。"
        action={
          <>
            <B variant="border" icon={Bell} onClick={() => pop('alerts')}>
              告警中心{s.openAlerts ? ' · ' + s.openAlerts : ''}
            </B>
            <B
              variant="border"
              icon={RefreshCw}
              onClick={() => void reload().catch(() => note('刷新失败', true))}
            >
              刷新
            </B>
            <B icon={ArrowUpRight} onClick={() => workspace('routing')}>
              预演选路
            </B>
          </>
        }
      />
      <div className="live-filters">
        <Select
          label="筛选模型"
          value={model}
          options={{ '': '全部模型', ...options(s.models) }}
          onChange={pick}
        />
      </div>
      <div className="content-stack">
        <MonitorList />
        {list.map((c) => {
          const h = s.health[c.id]
          const models = s.models.filter(
            (m) => (!model || model === m.id) && m.lanes?.some((l) => l.channel === c.id),
          )
          return (
            <Box
              key={c.id}
              title={
                <div className="row gap-2">
                  {c.name}
                  <Status value={!c.enabled ? 'disabled' : h?.state || 'unknown'} />
                </div>
              }
              sub={
                '并发 ' +
                (h?.inFlight || 0) +
                ' / ' +
                c.parallel +
                ' · 每分钟 ' +
                number(h?.rpm || 0) +
                ' 次，' +
                number(h?.tpm || 0) +
                ' tokens'
              }
              action={
                <>
                  <LinkBtn onClick={() => pop('inventory', c.id)}>检查目录</LinkBtn>
                  <IconBtn icon={Settings2} label={'配置 ' + c.name} onClick={() => pop('channel', c.id)} />
                </>
              }
            >
              {models.length ? (
                <Table columns={['模型', '样本数', '首字耗时', '生成速度', '失败率', '策略']}>
                  {models.map((m) => {
                    const stats = h?.models[m.id]
                    return (
                      <tr key={m.id}>
                        <td>
                          <div className="row gap-2">
                            <Logo name={m.logo} size={20} />
                            <strong>{m.id}</strong>
                          </div>
                        </td>
                        <td>{stats?.samples || 0}</td>
                        <td>{stats?.ttft == null ? '—' : stats.ttft + ' ms'}</td>
                        <td>{stats?.tps == null ? '—' : stats.tps + ' t/s'}</td>
                        <td>{stats?.samples ? stats.errorRate.toFixed(1) + '%' : '—'}</td>
                        <td>
                          <B
                            variant="ghost"
                            size="sm"
                            onClick={() => workspace('routing/' + encodeURIComponent(m.name))}
                          >
                            查看策略
                          </B>
                        </td>
                      </tr>
                    )
                  })}
                </Table>
              ) : (
                <Empty title="尚未关联模型" />
              )}
            </Box>
          )
        })}
        {!list.length && (
          <Box>
            <Empty
              icon={ShieldCheck}
              title="暂无可监控的渠道"
              action={<B onClick={() => pop('channel')}>新增渠道</B>}
            />
          </Box>
        )}
      </div>
    </>
  )
}
