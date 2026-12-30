import { lazy, useState } from 'react'
import type { Balance } from './extensions-balances'
import {
  Activity,
  ArrowUpRight,
  Boxes,
  Check,
  CloudDownload,
  Folder,
  Gauge,
  LayoutGrid,
  Network,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Wallet,
  X,
} from 'lucide-react'
import { useSite, useLoad } from './brain'
import { number, stamp, type Channel, type Model } from './data'
import { Table } from './access'
import { Status } from './summary'
import {
  B,
  Box,
  CopyButton,
  Empty,
  Hint,
  IconBtn,
  Label,
  Logo,
  Overlay,
  PageTitle,
  SearchBox,
  Select,
} from './ui'

import { providers, TemplateList, TemplateInfo, findTemplate } from './extensions-providers'
import { manualModels, profileHint } from './extensions-cloud'
import { type Action, BatchEditor, Discover } from './extensions-batch'

type CatalogInfo = {
  checked?: number
  minutes?: number
  due?: number
  error?: string
  latency?: number
  items?: number
  removed?: number
  added?: number
  failures?: number
}
const BalancePanel = lazy(() => import('./extensions-balances'))
type Summary = {
  labels: Record<string, string>
  inventory: Record<string, CatalogInfo>
  balances?: Record<string, Balance>
}
function warning(b?: Balance) {
  if (b?.issue) return '余额查询失败'
  if (b?.last?.usable === false) return '账户不可用'
  if (b?.low) return '余额提醒'
  if (b?.threshold && b.low === null) return '核对余额门槛'
  if (b?.last?.entries.every((e) => e.remaining !== null && Number(e.remaining) <= 0)) return '余额不足'
  return ''
}

function UsageMeter({ n, cap }: { n?: number; cap: number }) {
  const value = n ?? 0
  return (
    <span className="ec-meter">
      <span>
        {n == null ? '—' : number(n)}
        <small> / {cap ? number(cap) : '不限'}</small>
      </span>
      {cap > 0 && (
        <span className="ec-track">
          <i
            className={value >= cap ? 'at-limit' : ''}
            style={{ width: Math.min(100, (value * 100) / cap) + '%' }}
          />
        </span>
      )}
    </span>
  )
}
function ChannelDetail({
  channel: c,
  models,
  catalog,
  close,
}: {
  channel: Channel
  models: Model[]
  catalog?: CatalogInfo
  close: () => void
}) {
  const { s, pop, workspace } = useSite(),
    h = s.health[c.id]
  const tpl = findTemplate(c.provider, c.url, c.limits.profile)
  const manual = manualModels(c.limits.profile)
  return (
    <Overlay
      title={c.name}
      subtitle={
        ((c.limits.profile && tpl?.name) || providers[c.provider]) + ' · 请求超时 ' + c.timeout + ' 秒'
      }
      width={830}
      close={close}
      foot={
        <>
          <B
            variant="border"
            icon={manual ? Plus : CloudDownload}
            onClick={() => {
              close()
              if (manual)
                pop('editModel', undefined, JSON.stringify({ channel: c.id, profile: c.limits.profile }))
              else pop('inventory', c.id)
            }}
          >
            {manual ? '接入模型' : '拉取目录'}
          </B>
          <B
            onClick={() => {
              close()
              pop('channel', c.id)
            }}
          >
            配置渠道
          </B>
        </>
      }
    >
      <div className="stack">
        {tpl && <TemplateInfo tpl={tpl} />}
        <div className="ec-url">
          <code>{c.url}</code>
          <CopyButton text={c.url} desc="复制渠道地址" />
        </div>
        <div className="ec-meters">
          <div>
            <p>并发使用</p>
            <UsageMeter n={h?.inFlight} cap={c.parallel} />
          </div>
          <div>
            <p>每分钟请求数</p>
            <UsageMeter n={h?.rpm} cap={c.limits.rpm} />
          </div>
          <div>
            <p>每分钟 tokens</p>
            <UsageMeter n={h?.tpm} cap={c.limits.tpm} />
          </div>
        </div>
        <div className="row gap-2 flex-wrap">
          <Status value={!c.enabled ? 'disabled' : h?.state || 'unknown'} />
          {h && <span>连续失败 {h.failures} 次</span>}
          {h?.state === 'cooling' && h.until > 0 && (
            <Label tone="orange">冷却至 {stamp(h.until, true)}</Label>
          )}
          {!c.configured && <Label tone="orange">待配置凭据</Label>}
        </div>
        {catalog?.checked && (
          <div className="ec-detail-check">
            <span>上游目录 · {stamp(catalog.checked, true)}</span>
            <span>
              {catalog.error
                ? '连续失败 ' + catalog.failures + ' 次'
                : (catalog.items ?? 0) + ' 个模型 · ' + catalog.latency + ' ms'}
            </span>
            {catalog.minutes && catalog.due && c.enabled ? (
              <small>下次检查 {stamp(catalog.due, true)}</small>
            ) : null}
          </div>
        )}
        <Box title="关联模型" sub="近 15 分钟的调用样本。首字耗时取 P90，生成速度取中位数。">
          {models.length ? (
            <Table columns={['模型 / 上游名称', '样本', '首字耗时', '生成速度', '失败率', '操作']}>
              {models.map((m) => {
                const metric = h?.models?.[m.id]
                const lanes = m.lanes?.filter((l) => l.channel === c.id) || []
                const aliases = lanes.map((l) => l.upstream).filter((n) => n !== m.id)
                return (
                  <tr key={m.id}>
                    <td>
                      <strong>{m.id}</strong>
                      {!!aliases.length && <small>{aliases.join('、')}</small>}
                      {!m.enabled ? (
                        <Label>模型已暂停</Label>
                      ) : (
                        !lanes.some((l) => l.weight > 0) && <Label>权重为零</Label>
                      )}
                    </td>
                    <td>{metric?.samples ? number(metric.samples) : '暂无'}</td>
                    <td>
                      {metric?.ttft != null ? (
                        metric.ttft + ' ms'
                      ) : metric?.response != null ? (
                        <span title="未记录首字，显示完整响应耗时">
                          {metric.response} ms <small>完整响应</small>
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{metric?.tps == null ? '—' : metric.tps + ' t/s'}</td>
                    <td>
                      {metric?.samples ? (
                        <span className={metric.errorRate > 0 ? 'ec-error' : ''}>
                          {metric.errorRate.toFixed(1)}%
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <B
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          close()
                          workspace('routing/' + encodeURIComponent(m.id))
                        }}
                      >
                        查看策略
                      </B>
                    </td>
                  </tr>
                )
              })}
            </Table>
          ) : (
            <Empty
              icon={Boxes}
              title="尚未关联模型"
              detail={manual ? profileHint(c.limits.profile) : '可先拉取上游目录，再绑定公开模型。'}
            />
          )}
        </Box>
      </div>
    </Overlay>
  )
}

export function Channels() {
  const { s, epoch, pop, workspace, reload, note, popup } = useSite()
  const {
    data,
    error,
    reload: refresh,
  } = useLoad<Summary>('extensions/channels', epoch * 2 + Number(popup?.kind === 'inventory'))
  const labels = data?.labels || {}
  const [q, set] = useState(''),
    [vendor, pick] = useState(''),
    [group, choose] = useState(''),
    [status, filter] = useState('')
  const [selected, select] = useState<string[]>([]),
    [modal, open] = useState<Action | 'templates' | 'discover' | ''>('')
  const [detail, view] = useState('')
  const [balanceId, inspect] = useState<string | null>(null)
  const balances = data?.balances || {}
  const balanceWarning = (c: Channel) =>
    balances[c.id]?.version === c.version ? warning(balances[c.id]) : ''
  const warnings = s.channels.filter(balanceWarning).length
  const groups = [...new Set(s.channels.map((c) => labels[c.id]).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, 'zh'),
  )
  const byChannel = new Map<string, Model[]>()
  for (const model of s.models)
    for (const id of new Set(model.lanes?.map((l) => l.channel))) {
      const rows = byChannel.get(id) || []
      rows.push(model)
      byChannel.set(id, rows)
    }
  const count = (id: string) => byChannel.get(id)?.length || 0
  const problem = (c: Channel) =>
    c.enabled &&
    (!c.configured ||
      ['cooling', 'degraded', 'failed', 'probe'].includes(s.health[c.id]?.state) ||
      !!balanceWarning(c) ||
      !!data?.inventory[c.id]?.error ||
      !!data?.inventory[c.id]?.removed)
  const states = [
    { id: '', name: '全部渠道', icon: Network, match: () => true },
    { id: 'on', name: '已启用', icon: Check, match: (c: Channel) => c.enabled },
    { id: 'alert', name: '需关注', icon: Activity, match: problem },
    { id: 'empty', name: '未关联模型', icon: Boxes, match: (c: Channel) => !count(c.id) },
    { id: 'off', name: '已暂停', icon: Pause, match: (c: Channel) => !c.enabled },
  ]
  const search = q.trim().toLowerCase()
  const list = s.channels.filter(
    (c) =>
      (!vendor || vendor === c.provider) &&
      (!group || (group === 'none' ? !labels[c.id] : '@' + labels[c.id] === group)) &&
      states.find((k) => k.id === status)?.match(c) &&
      (!search ||
        [
          c.name,
          c.url,
          c.limits.profile,
          findTemplate(c.provider, c.url, c.limits.profile)?.name,
          labels[c.id],
          ...(byChannel.get(c.id) || []).map((m) => m.id),
        ]
          .join(' ')
          .toLowerCase()
          .includes(search)),
  )
  const checked = list.filter((c) => selected.includes(c.id))
  const discoverable = checked.filter((c) => !manualModels(c.limits.profile))
  const all = list.length > 0 && checked.length === list.length
  const change = (f: (value: string) => void, v: string) => {
    f(v)
    select([])
  }
  const toggle = (c: Channel) => {
    if (!selected.includes(c.id) && checked.length >= 100) return note('一次最多选择 100 条渠道', true)
    select(selected.includes(c.id) ? selected.filter((id) => id !== c.id) : [...selected, c.id])
  }
  const current = s.channels.find((c) => c.id === detail)
  const close = () => open('')
  return (
    <>
      <PageTitle
        title="上游渠道"
        sub="管理接入地址和容量。点击健康度查看线路负载与模型表现。"
        action={
          <>
            <B variant="border" icon={Activity} onClick={() => workspace('health')}>
              服务监控
            </B>
            <B variant="border" icon={LayoutGrid} onClick={() => open('templates')}>
              接入模板
            </B>
            <B icon={Plus} onClick={() => pop('channel')}>
              新增渠道
            </B>
          </>
        }
      />
      <div className="ec-states">
        {states.map(({ id, name, icon: Icon, match }) => (
          <button
            type="button"
            key={id}
            data-state={id}
            onClick={() => change(filter, id === status ? '' : id)}
            aria-pressed={id === status}
          >
            <span>
              <Icon size={17} />
            </span>
            <div>
              <small>{name}</small>
              <b>{s.channels.filter(match).length}</b>
            </div>
          </button>
        ))}
      </div>
      <div className="live-filters ec-filter">
        <SearchBox value={q} onChange={(v) => change(set, v)} placeholder="搜索渠道、地址、模型或分组" />
        <Select
          value={vendor}
          label="上游协议"
          onChange={(v) => change(pick, v)}
          options={{ '': '全部协议', ...providers }}
        />
        <Select
          value={group}
          label="渠道分组"
          onChange={(v) => change(choose, v)}
          options={{ '': '全部分组', none: '未分组', ...Object.fromEntries(groups.map((g) => ['@' + g, g])) }}
        />
        <B variant="border" icon={Wallet} onClick={() => inspect('')} disabled={!data} className="vb-open">
          上游余额{warnings > 0 && <span>{warnings}</span>}
        </B>
        <IconBtn
          size={17}
          icon={RefreshCw}
          label="刷新渠道"
          onClick={() => void reload().catch(() => note('刷新失败', true))}
        />
      </div>
      {error && <Hint tone="orange">暂时无法载入分组、余额和目录状态，请刷新渠道。</Hint>}
      <Box extra="ec-board">
        {checked.length > 0 && (
          <div className="ec-bulk">
            <span>已选 {checked.length} 条</span>
            <B variant="ghost" size="sm" icon={Folder} onClick={() => open('label')}>
              设置分组
            </B>
            <B variant="ghost" size="sm" icon={Gauge} onClick={() => open('limits')}>
              调整限额
            </B>
            <B
              variant="ghost"
              size="sm"
              icon={CloudDownload}
              disabled={!discoverable.length}
              onClick={() => open('discover')}
            >
              检查目录{discoverable.length < checked.length ? ' · ' + discoverable.length : ''}
            </B>
            <B
              variant="ghost"
              size="sm"
              disabled={!checked.some((c) => !c.enabled)}
              icon={Play}
              onClick={() => open('resume')}
            >
              启用
            </B>
            <B
              variant="dangerSoft"
              size="sm"
              disabled={!checked.some((c) => c.enabled)}
              icon={Pause}
              onClick={() => open('pause')}
            >
              暂停
            </B>
            <IconBtn icon={X} size={16} label="取消选择" onClick={() => select([])} />
          </div>
        )}
        {list.length ? (
          <div className="live-table ec-table">
            <table>
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label={list.length > 100 ? '选择前 100 条' : '选择当前全部'}
                      checked={all}
                      ref={(e) => {
                        if (e) e.indeterminate = checked.length > 0 && !all
                      }}
                      onChange={() =>
                        select(all || checked.length === 100 ? [] : list.slice(0, 100).map((c) => c.id))
                      }
                    />
                  </th>
                  <th>渠道 / 基础地址</th>
                  <th>协议 / 分组</th>
                  <th>健康度</th>
                  <th>并发</th>
                  <th>模型</th>
                  <th>超时</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.map((c) => {
                  const h = s.health[c.id],
                    catalog = data?.inventory[c.id],
                    tpl = findTemplate(c.provider, c.url, c.limits.profile)
                  return (
                    <tr key={c.id} data-selected={selected.includes(c.id)}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selected.includes(c.id)}
                          onChange={() => toggle(c)}
                          aria-label={'选择渠道 ' + c.name}
                        />
                      </td>
                      <td>
                        <button className="ec-title" type="button" onClick={() => view(c.id)}>
                          <span className="icon-tile">
                            {tpl?.logo ? <Logo name={tpl.logo} size={20} /> : <Network size={17} />}
                          </span>
                          <span>
                            <strong title={c.name}>{c.name}</strong>
                            <small title={c.url}>{c.url}</small>
                          </span>
                        </button>
                      </td>
                      <td>
                        {(c.limits.profile && tpl?.name) || providers[c.provider]}
                        {labels[c.id] && (
                          <small className="live-clip" title={labels[c.id]}>
                            {labels[c.id]}
                          </small>
                        )}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="ec-health"
                          aria-label={'查看健康度 ' + c.name}
                          onClick={() => view(c.id)}
                        >
                          {!c.configured && c.enabled ? (
                            <Label tone="orange">待配置</Label>
                          ) : (
                            <Status value={!c.enabled ? 'disabled' : h?.state || 'unknown'} />
                          )}
                          <ArrowUpRight size={13} />
                        </button>
                        {balanceWarning(c) && (
                          <button
                            className="ec-drift"
                            type="button"
                            data-warning="true"
                            onClick={() => inspect(c.id)}
                          >
                            {balanceWarning(c)}
                          </button>
                        )}
                      </td>
                      <td>
                        <UsageMeter n={h?.inFlight} cap={c.parallel} />
                      </td>
                      <td>
                        {count(c.id)} 个
                        {catalog && (catalog.error || catalog.removed || catalog.added) ? (
                          <button
                            className="ec-drift"
                            type="button"
                            data-warning={!!(catalog.removed || catalog.error)}
                            onClick={() => pop('inventory', c.id)}
                          >
                            {catalog.error
                              ? '目录异常'
                              : '目录 +' + (catalog.added || 0) + ' / −' + (catalog.removed || 0)}
                          </button>
                        ) : null}
                      </td>
                      <td>{c.timeout} s</td>
                      <td>
                        <div className="row gap-2 justify-end">
                          {c.limits.profile !== 'ollama' &&
                            c.limits.profile !== 'vertex-sa' &&
                            c.limits.profile !== 'dify' && (
                              <IconBtn
                                icon={Plus}
                                label={'添加同服务商账号 ' + c.name}
                                onClick={() => pop('pool', c.id)}
                              />
                            )}
                          <B
                            variant="ghost"
                            size="sm"
                            icon={manualModels(c.limits.profile) ? Plus : CloudDownload}
                            onClick={() =>
                              manualModels(c.limits.profile)
                                ? pop(
                                    'editModel',
                                    undefined,
                                    JSON.stringify({ channel: c.id, profile: c.limits.profile }),
                                  )
                                : pop('inventory', c.id)
                            }
                          >
                            {manualModels(c.limits.profile) ? '接入模型' : '拉取目录'}
                          </B>
                          <B size="sm" variant="border" onClick={() => pop('channel', c.id)}>
                            配置
                          </B>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            icon={Network}
            title="暂无匹配的渠道"
            action={
              !s.channels.length ? (
                <B icon={Plus} onClick={() => pop('channel')}>
                  新增渠道
                </B>
              ) : (
                <B
                  variant="border"
                  onClick={() => {
                    set('')
                    pick('')
                    choose('')
                    filter('')
                    select([])
                  }}
                >
                  清空筛选
                </B>
              )
            }
          />
        )}
      </Box>
      {s.demo && (
        <div className="mt-4">
          <Hint>演示环境只允许连接内置上游。已有渠道支持检查目录、批量调整限额和测试切换策略。</Hint>
        </div>
      )}
      {current && (
        <ChannelDetail
          catalog={data?.inventory[current.id]}
          channel={current}
          models={byChannel.get(current.id) || []}
          close={() => view('')}
        />
      )}
      {balanceId !== null && (
        <BalancePanel
          rows={s.channels}
          values={balances}
          picked={balanceId ? [balanceId] : checked.map((c) => c.id)}
          initial={balanceId || checked[0]?.id || ''}
          refresh={refresh}
          close={() => inspect(null)}
          templates={() => {
            inspect(null)
            open('templates')
          }}
        />
      )}
      {modal === 'templates' ? (
        <TemplateList close={close} />
      ) : modal === 'discover' ? (
        <Discover refresh={refresh} rows={discoverable} close={close} />
      ) : (
        modal && (
          <BatchEditor
            action={modal}
            rows={checked}
            groups={groups}
            done={() => {
              close()
              select([])
              if (modal === 'label') choose('')
            }}
            close={close}
          />
        )
      )}
    </>
  )
}
