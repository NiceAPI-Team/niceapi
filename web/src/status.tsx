import { useState, useEffect, lazy, Suspense } from 'react'
import { RefreshCw, Radio, ArrowUpRight, Activity, Plus, Trash2, Rss } from 'lucide-react'
import { api, useLoad, useAction, useSite } from './brain'
import { options, stamp } from './data'
import {
  B,
  Box,
  Hint,
  Label,
  Row,
  Overlay,
  CopyButton,
  art,
  Select,
  Field,
  Toggle,
  IconBtn,
  Empty,
} from './ui'
import { Input, LoadState, Form } from './common'
import { Choices } from './access'

import { ExternalLine, type PublicObservation } from './status-external-view'
import type { ExternalConfig } from './status-external'

const ExternalSettings = lazy(() => import('./status-external'))

type Update = { stage: string; at: number; message: string }
type Notice = {
  id: string
  title: string
  kind: string
  stage: string
  end: number
  start: number
  severity: string
  updates: Update[]
}
type Published = Notice & { labels: string[]; ongoing: boolean }
type Summary = {
  label: string
  status: string
  success: number | null
  history: (number | null)[]
  recent: number | null
  ttft_p90_ms: number | null
  external?: PublicObservation
}
type Service = { model: string; label: string }
type Config = {
  version: number
  external?: ExternalConfig
  enabled: boolean
  services: Service[]
  support: string
  timing: boolean
  title: string
  intro: string
  notices: Notice[]
}
type Page = Pick<Config, 'support' | 'timing' | 'title' | 'intro'> & {
  generated: number
  zone: string
  dates: string[]
  status: string
  notices: Published[]
  services: Summary[]
  sample_minimum: number
}
type Preview = { revision: string; enabled: boolean; snapshot: Page }
const states: Record<string, string> = {
  operational: '运行正常',
  maintenance: '维护中',
  unknown: '样本不足',
  unavailable: '不可用',
  degraded: '服务波动',
  investigating: '调查中',
  identified: '已定位',
  monitoring: '观察中',
  resolved: '已解决',
  scheduled: '计划维护',
  maintaining: '正在维护',
  cancelled: '已取消',
  published: '已发布',
}
const kinds = { notice: '服务公告', incident: '故障通报', maintenance: '维护计划' }
const tone = (status: string) =>
  ['operational', 'resolved'].includes(status)
    ? 'green'
    : status === 'unavailable'
      ? 'red'
      : status === 'unknown'
        ? 'muted'
        : ['degraded', 'investigating', 'identified'].includes(status)
          ? 'orange'
          : 'blue'
const pct = (v: number | null) => (v === null ? '样本不足' : v.toFixed(2) + '%')
function Snapshot({ page: p, small = false }: { page: Page; small?: boolean }) {
  return (
    <div className="stack">
      <div className={'status-hero status-' + tone(p.status)}>
        <img alt="" src={art.weave} />
        <div className="row gap-2">
          <Activity size={19} />
          {p.title}
        </div>
        <h2>
          {p.status === 'unavailable'
            ? '部分服务不可用'
            : p.status === 'unknown'
              ? '正在收集运行数据'
              : p.status === 'operational'
                ? '所有服务运行正常'
                : states[p.status]}
        </h2>
        <p>{p.intro || '服务情况根据真实调用结果与维护公告汇总。'}</p>
        {p.services.some((v) => v.external) && <p>站外观测单独列出，不计入本站服务状态与成功率。</p>}
      </div>
      {p.notices.length > 0 && (
        <Box title="服务动态">
          <div className="settings-list">
            {p.notices.map((post, i) => (
              <details className="live-detail" key={post.id} open={post.ongoing || i === 0}>
                <summary>
                  <Label tone={tone(post.severity || post.stage)}>{states[post.stage]}</Label> {post.title}
                </summary>
                <small>
                  {post.labels.join('、') || '全部服务'}
                  {post.kind === 'maintenance'
                    ? ' · ' + stamp(post.start, true) + ' 至 ' + stamp(post.end, true)
                    : ''}
                </small>
                {post.updates.map((u, j) => (
                  <div className="timeline-item" key={j}>
                    <small>
                      {stamp(u.at, true)} · {states[u.stage]}
                    </small>
                    <p>{u.message}</p>
                  </div>
                ))}
              </details>
            ))}
          </div>
        </Box>
      )}
      <Box
        title="最近 30 天"
        sub={'按 ' + p.zone + ' 汇总。单日不足 ' + p.sample_minimum + ' 笔的日期显示为灰色。'}
      >
        <div className="settings-list">
          {p.services.map((v) => (
            <div className="status-service" key={v.label}>
              <div className="row gap-3 justify-between">
                <b>{v.label}</b>
                <Label tone={tone(v.status)}>{states[v.status]}</Label>
              </div>
              <div className="status-days">
                {v.history.map((h, i) => (
                  <span
                    key={i}
                    title={p.dates[i] + ' · ' + pct(h)}
                    className={h == null ? '' : h >= 98 ? 'ok' : h >= 50 ? 'slow' : 'down'}
                  />
                ))}
              </div>
              <div className="status-legend">
                <span>30 天成功率 {pct(v.success)}</span>
                <span>近 2 小时 {pct(v.recent)}</span>
                {p.timing && <span>首字 P90 {v.ttft_p90_ms == null ? '—' : v.ttft_p90_ms + ' ms'}</span>}
              </div>
              {v.external && <ExternalLine view={v.external} />}
            </div>
          ))}
          {!p.services.length && <Empty title="未选择公开服务" />}
        </div>
      </Box>
      <div className="status-legend">
        <span>更新于 {stamp(p.generated, true)}</span>
        {p.support && /^https:\/\//.test(p.support) && (
          <a className="route-link" href={p.support} target="_blank" rel="noreferrer">
            联系支持 <ArrowUpRight size={14} />
          </a>
        )}
        {!small && (
          <a className="route-link" href="/status.atom">
            <Rss size={15} />
            订阅动态
          </a>
        )}
      </div>
    </div>
  )
}
export function PublicStatus() {
  const { data, error, reload } = useLoad<Page>('status')
  useEffect(() => {
    const h = window.setInterval(() => {
      if (!document.hidden) reload()
    }, 60000)
    return () => clearInterval(h)
  }, [])
  return (
    <section className="status-main">
      <div className="public-intro">
        <div>
          <small>STATUS</small>
          <h1>服务状态</h1>
        </div>
        <B variant="border" icon={RefreshCw} onClick={reload}>
          刷新
        </B>
      </div>
      {data ? <Snapshot page={data} /> : <LoadState error={error} retry={reload} />}
    </section>
  )
}
type Change = { action: string } & Record<string, unknown>
function PublishStatus({
  c,
  change,
  close,
  done,
}: {
  c: Config
  change: Change
  close: () => void
  done: () => void
}) {
  const { load } = useSite(),
    { run, busy } = useAction(),
    [preview, set] = useState<Preview | null>(null),
    [error, fail] = useState('')
  useEffect(() => {
    const ctl = new AbortController()
    api<Preview>('status-page/preview', { version: c.version, change }, ctl.signal)
      .then(set)
      .catch((e) => {
        if (!ctl.signal.aborted) fail(e.message)
      })
    return () => ctl.abort()
  }, [c.version, change])
  return (
    <Overlay title="确认对外展示内容" sheet width={630} close={close}>
      {preview ? (
        <div className="stack">
          <Hint tone="orange">
            {preview.enabled
              ? '访客可以阅读下方全部内容，核对无误后再发布。'
              : '应用设置后，公开状态页及订阅将关闭。'}
            {change.action === 'external' &&
              change.mode === 'live' &&
              ' 确认后会每 5 分钟读取部署时指定的公开心跳，自动更新已关联的服务。'}
            {change.action === 'external' &&
              change.mode === 'off' &&
              ' 确认后将移除全部站外观测并停止定时读取。'}
            {change.action === 'external' &&
              change.mode === 'offline' &&
              ' 确认后仅显示本次离线快照，原有定时读取将被关闭。'}
          </Hint>
          <Snapshot page={preview.snapshot} small />
          <div className="live-submit">
            <B variant="border" onClick={close}>
              返回修改
            </B>
            <B
              busy={busy}
              onClick={() =>
                run(
                  async () => {
                    await api('status-page/publish', {
                      version: c.version,
                      change,
                      revision: preview.revision,
                      confirmed: true,
                    })
                    close()
                    done()
                    await load()
                  },
                  '状态页已更新',
                  false,
                )
              }
            >
              {preview.enabled ? '确认公开' : '保存并关闭状态页'}
            </B>
          </div>
        </div>
      ) : error ? (
        <Hint tone="orange">{error}</Hint>
      ) : (
        <LoadState />
      )}
    </Overlay>
  )
}
function StatusEditor({ config: c, done }: { config: Config; done: () => void }) {
  const { s, go } = useSite()
  const [enabled, enable] = useState(c.enabled),
    [timing, show] = useState(c.timing),
    [services, set] = useState(c.services),
    [fields, editFields] = useState({ title: c.title, intro: c.intro, support: c.support })
  const dirty =
    enabled !== c.enabled ||
    timing !== c.timing ||
    JSON.stringify(services) !== JSON.stringify(c.services) ||
    fields.title !== c.title ||
    fields.intro !== c.intro ||
    fields.support !== c.support
  const available = s.models.filter((m) => !services.some((v) => v.model === m.id))
  const [kind, select] = useState('notice'),
    [severity, mark] = useState('degraded'),
    [targets, choose] = useState<string[]>([]),
    [change, preview] = useState<Change | null>(null)
  const [editing, edit] = useState<Notice | null>(null),
    [stage, move] = useState('')
  const stages =
    editing?.kind === 'maintenance'
      ? ['scheduled', 'resolved', 'cancelled']
      : editing?.kind === 'incident'
        ? ['investigating', 'identified', 'monitoring', 'resolved']
        : ['published']
  const setNotice = (n: Notice | null) => {
    edit(n)
    move(n?.stage || '')
    choose([])
  }
  return (
    <div className="stack">
      <Box
        title="公开状态页"
        action={
          c.enabled ? (
            <B size="sm" variant="border" end={ArrowUpRight} onClick={() => go('status')}>
              访客视角
            </B>
          ) : null
        }
        sub="只展示对外服务名和汇总结果。不会展示内部路由、账单和请求详情。"
      >
        <div className="live-pad pt-0">
          <Form
            submit="预览状态页"
            onSubmit={(d) =>
              preview({ action: 'settings', enabled, timing, ...Object.fromEntries(d), services })
            }
          >
            <Row
              name="允许访客查看"
              desc={
                <div className="row gap-1">
                  /status · /status.json · /status.atom <CopyButton text={location.origin + '/status'} />
                </div>
              }
              side={<Toggle label="允许访客查看" on={enabled} change={enable} />}
            />
            <div className="live-fields">
              <Input
                label="站点名称"
                name="title"
                v={fields.title}
                change={(title) => editFields({ ...fields, title })}
                required
                maxLength={48}
              />
              <Input
                label="帮助链接"
                name="support"
                type="url"
                v={fields.support}
                change={(support) => editFields({ ...fields, support })}
                placeholder="https://"
                maxLength={320}
              />
            </div>
            <Input
              label="服务说明"
              name="intro"
              v={fields.intro}
              change={(intro) => editFields({ ...fields, intro })}
              maxLength={180}
            />
            <Row
              name="公开首字响应 P90"
              desc="至少有 10 个有效样本才展示，只显示取整后的时间。"
              side={<Toggle label="公开首字时间" on={timing} change={show} />}
            />
            <div className="row justify-between">
              <b>展示的服务</b>
              <B
                size="sm"
                variant="border"
                icon={Plus}
                disabled={!available.length || services.length >= 24}
                onClick={() => set([...services, { model: available[0].id, label: '' }])}
              >
                添加服务
              </B>
            </div>
            {services.map((v, i) => (
              <div className="row gap-3" key={v.model}>
                <div className="live-fields grow">
                  <Field label="内部模型">
                    <Select
                      label="内部模型"
                      options={options(
                        s.models.filter((m) => m.id === v.model || available.some((a) => a.id === m.id)),
                      )}
                      value={v.model}
                      onChange={(model) => set(services.map((p, j) => (i === j ? { ...p, model } : p)))}
                    />
                  </Field>
                  <Input
                    label="对外服务名"
                    v={v.label}
                    required
                    maxLength={64}
                    change={(label) => set(services.map((p, j) => (i === j ? { ...p, label } : p)))}
                  />
                </div>
                <IconBtn
                  icon={Trash2}
                  label={'删除服务 ' + v.label}
                  onClick={() => set(services.filter((_, j) => j !== i))}
                />
              </div>
            ))}
          </Form>
        </div>
      </Box>
      {c.enabled && c.external && (
        <Suspense fallback={null}>
          <ExternalSettings
            settings={c.external}
            version={c.version}
            services={c.services}
            dirty={dirty}
            preview={preview}
          />
        </Suspense>
      )}
      {c.enabled && (
        <Box title="公告与维护" sub="进展以时间线保留，故障和维护状态会反映在受影响的服务上。">
          <div className="settings-list">
            {c.notices.map((n) => (
              <div className="live-row" key={n.id}>
                <Radio size={16} />
                <div>
                  <b>{n.title}</b>
                  <small>
                    {states[n.stage]} · {stamp(n.updates[0]?.at)}
                  </small>
                </div>
                {!['resolved', 'cancelled'].includes(n.stage) && (
                  <B size="sm" variant="border" onClick={() => setNotice(n)}>
                    更新
                  </B>
                )}
                <IconBtn
                  icon={Trash2}
                  label={'撤下 ' + n.title}
                  onClick={() => preview({ action: 'remove', id: n.id })}
                />
              </div>
            ))}
          </div>
          <div className="live-pad pt-0">
            <Form
              key={editing?.id || 'new'}
              submit={editing ? '预览进展' : '预览公告'}
              secondary={
                editing ? (
                  <B variant="border" onClick={() => setNotice(null)}>
                    取消编辑
                  </B>
                ) : null
              }
              onSubmit={(d) => {
                const v = Object.fromEntries(d)
                preview(
                  editing
                    ? { action: 'update', id: editing.id, message: v.message, stage }
                    : {
                        action: 'post',
                        title: v.title,
                        message: v.message,
                        kind,
                        severity,
                        targets,
                        ...(kind === 'maintenance'
                          ? {
                              start: new Date(String(v.start)).getTime(),
                              end: new Date(String(v.end)).getTime(),
                            }
                          : {}),
                      },
                )
              }}
            >
              {editing ? (
                <>
                  <strong>{editing.title}</strong>
                  <Select
                    label="处理阶段"
                    value={stage}
                    options={Object.fromEntries(stages.map((k) => [k, states[k]]))}
                    onChange={move}
                  />
                </>
              ) : (
                <>
                  <div className="live-fields">
                    <Field label="公告类型">
                      <Select label="公告类型" options={kinds} value={kind} onChange={select} />
                    </Field>
                    <Input label="公告标题" name="title" maxLength={80} required />
                  </div>
                  {kind === 'incident' && (
                    <Field label="影响程度">
                      <Select
                        label="影响程度"
                        options={{ degraded: '服务波动', unavailable: '不可用' }}
                        value={severity}
                        onChange={mark}
                      />
                    </Field>
                  )}
                  {kind === 'maintenance' && (
                    <div className="live-fields">
                      <Input label="开始时间 · 本地" type="datetime-local" name="start" required />
                      <Input label="结束时间 · 本地" type="datetime-local" name="end" required />
                    </div>
                  )}
                  <Field label="影响范围">
                    <Choices
                      label="影响范围"
                      selected={targets}
                      change={choose}
                      options={Object.fromEntries(c.services.map((v) => [v.model, v.label]))}
                    />
                  </Field>
                </>
              )}
              <Input label={editing ? '进展说明' : '公告内容'} name="message" required maxLength={800} />
            </Form>
          </div>
        </Box>
      )}
      {change && <PublishStatus c={c} change={change} close={() => preview(null)} done={done} />}
    </div>
  )
}
export function StatusSettings() {
  const { epoch } = useSite(),
    { data, error, reload } = useLoad<Config>('status-page', epoch)
  return data ? (
    <StatusEditor config={data} done={reload} key={data.version} />
  ) : (
    <LoadState error={error} retry={reload} />
  )
}
