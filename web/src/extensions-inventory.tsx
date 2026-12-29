import { useState, useRef } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight, CloudDownload, Plus } from 'lucide-react'
import { api, useSite, useAction, useLoad } from './brain'
import { stamp, type Channel } from './data'
import { Input, LoadState } from './common'
import { B, CopyButton, Empty, Field, Hint, IconBtn, Label, Overlay, Row, SearchBox, Select } from './ui'
type Check = { at: number; latency?: number; items?: number; error?: string }
type Catalog = {
  channel: string
  version: number
  minutes: number
  next?: number
  checked?: number
  revision: number
  latency?: number
  failures: number
  history: Check[]
  error?: string
  models: string[]
  added: string[]
  removed: string[]
  missing: string[]
}

import { failureText } from './extensions-providers'
function CheckHistory({ items }: { items: Check[] }) {
  const [point, pick] = useState<number>()
  const current = items.find((r) => r.at === point) || items.at(-1)
  if (!current) return null
  const max = Math.max(1, ...items.map((e) => e.latency || 0))
  const title = (e: Check) =>
    stamp(e.at, true) + ' · ' + (e.error ? '失败' : (e.latency ?? 0) + ' ms · ' + e.items + ' 个模型')
  return (
    <div className="ec-history">
      <div>
        <strong>目录检查记录</strong>
        <span>最近 {items.length} 次</span>
      </div>
      <div className="ec-bars" role="group" aria-label="检查响应时间" onPointerLeave={() => pick(undefined)}>
        {items.map((r, i) => (
          <button
            key={r.at + '-' + i}
            type="button"
            onFocus={() => pick(r.at)}
            onPointerEnter={() => pick(r.at)}
            onClick={() => pick(r.at)}
            data-failed={!!r.error}
            aria-label={title(r)}
            aria-pressed={r.at === current.at}
            title={title(r)}
          >
            <i style={{ height: r.error ? '95%' : Math.max(10, ((r.latency || 0) * 100) / max) + '%' }} />
          </button>
        ))}
      </div>
      <p>
        {title(current)}
        {current.error ? ' · ' + failureText(current.error) : ''}
      </p>
    </div>
  )
}
export function Inventory() {
  const { s, popup } = useSite(),
    c = s.channels.find((x) => x.id === popup?.id)
  if (!c) return null
  return (
    <Overlay title="上游模型目录" subtitle={c.name} sheet width={630}>
      <InventoryBody c={c} />
    </Overlay>
  )
}
function InventoryBody({ c }: { c: Channel }) {
  const { s, epoch, pop } = useSite(),
    { data, error, reload } = useLoad<Catalog>('inventory?channel=' + c.id, epoch),
    { busy, run } = useAction()
  const [query, set] = useState('')
  const [scope, tab] = useState('all')
  const [page, go] = useState(0)
  const [deployment, editDeployment] = useState('')
  const azure = !!c.limits.profile?.startsWith('azure')
  const first = useRef<HTMLDivElement>(null)
  const browse = (next: number) => {
    go(next)
    first.current?.scrollIntoView({ block: 'start' })
  }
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

  const related = new Map<string, string[]>()
  for (const model of s.models)
    for (const lane of model.lanes || []) {
      if (lane.channel !== c.id) continue
      const list = related.get(lane.upstream) || []
      if (!list.includes(model.id)) list.push(model.id)
      related.set(lane.upstream, list)
    }
  const added = new Set(data.added),
    removed = new Set(data.removed),
    missing = new Set(data.missing)
  const rows: Record<string, string[]> = {
    all: data.models,
    unlinked: data.models.filter((n) => !related.has(n)),
    added: data.added,
    removed: data.removed,
    missing: data.missing,
    linked: data.models.filter((n) => related.has(n)),
  }
  const names: Record<string, string> = {
    all: '上游全部',
    unlinked: '未接入',
    added: '新增',
    removed: '移除',
    missing: '线路缺失',
    linked: '已接入',
  }
  if (azure) {
    delete names.linked
    delete names.missing
    delete names.unlinked
  }
  const needle = query.trim().toLowerCase()
  const list = rows[scope].filter(
    (n) =>
      !needle ||
      n.toLowerCase().includes(needle) ||
      related.get(n)?.some((m) => m.toLowerCase().includes(needle)),
  )
  const per = 30,
    max = Math.max(0, Math.ceil(list.length / per) - 1),
    current = Math.min(page, max)
  const latest = data.history.filter((e) => e.items != null).at(-1)
  const modified = added.size + removed.size
  return (
    <div className="stack">
      <Row
        name={
          data.checked
            ? data.error
              ? '最近一次检查失败'
              : data.models.length + ' 个上游模型'
            : '尚未拉取目录'
        }
        desc={
          data.checked
            ? stamp(data.checked, true) +
              ' · ' +
              (data.error ? '连续失败 ' + data.failures + ' 次' : data.latency + ' ms')
            : '仅拉取模型目录，不发送对话内容，不会自动发布或修改价格。'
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
      {azure && (
        <div className="stack">
          <Hint>
            Azure 的目录列出模型，不包含实际部署清单。在下方填写当前资源的部署名，下一步可以修改对外模型名。
          </Hint>
          <Input
            label="Azure 部署名"
            placeholder="在 Azure 中创建的 Deployment 名称"
            maxLength={160}
            v={deployment}
            change={editDeployment}
          />
          <B
            icon={Plus}
            variant="border"
            disabled={!/^[A-Za-z0-9._-]+$/.test(deployment.trim()) || deployment.includes('..')}
            onClick={() =>
              pop('editModel', undefined, JSON.stringify({ channel: c.id, name: deployment.trim() }))
            }
          >
            按部署名接入
          </B>
          {!!related.size && (
            <div className="ec-picks">
              {[...related.entries()].flatMap(([name, ids]) =>
                ids.map((id) => (
                  <B key={id} size="sm" variant="border" onClick={() => pop('editModel', id)}>
                    {name} → {id}
                  </B>
                )),
              )}
            </div>
          )}
        </div>
      )}
      {data.error && (
        <Hint tone="orange">
          {failureText(data.error)}
          {latest ? ' 下方显示 ' + stamp(latest.at, true) + ' 的成功快照。' : ' 尚无成功记录。'}
        </Hint>
      )}
      {data.history.length > 1 && <CheckHistory items={data.history} />}
      <Field
        label="周期检查"
        hint={
          data.minutes
            ? c.enabled && data.next
              ? '下次检查 ' + stamp(data.next, true)
              : '渠道暂停期间不自动检查。'
            : undefined
        }
      >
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

      {missing.size > 0 && (
        <Hint tone="orange">
          当前有 {missing.size} 条线路使用的模型未出现在目录中。请查看「线路缺失」，核对上游授权与映射。
        </Hint>
      )}
      {modified > 0 && (
        <Row
          name={'新增 ' + added.size + ' · 移除 ' + removed.size}
          desc="确认后将用本次成功快照作为后续比较基准，保留现有模型配置。"
          side={
            <B
              variant="border"
              size="sm"
              disabled={busy || !!data.error}
              onClick={() => configure(data.minutes, true)}
            >
              确认变动
            </B>
          }
        />
      )}
      {data.checked && (
        <>
          <div ref={first} className="ec-catalog-filter" role="group" aria-label="目录分类">
            {Object.entries(names).map(([key, title]) => (
              <button
                type="button"
                aria-pressed={key === scope}
                key={key}
                onClick={() => {
                  tab(key)
                  go(0)
                }}
              >
                {title} <span>{rows[key].length}</span>
              </button>
            ))}
          </div>
          <SearchBox
            value={query}
            onChange={(v) => {
              set(v)
              go(0)
            }}
            placeholder="筛选上游模型或关联名称"
          />
          {list.length ? (
            <div>
              {list.slice(current * per, (current + 1) * per).map((name) => {
                const linked = azure ? [] : related.get(name) || []
                const unavailable = removed.has(name) || missing.has(name)
                return (
                  <div className="ec-upstream" key={name}>
                    <div>
                      <strong>{name}</strong>
                      {linked.length > 0 && <small>关联 {linked.join('、')}</small>}
                    </div>
                    {added.has(name) && <Label tone="green">新增</Label>}
                    {unavailable && <Label tone="orange">{missing.has(name) ? '缺失' : '已移除'}</Label>}
                    <CopyButton text={name} desc={'复制上游模型 ' + name} />
                    {linked.length > 0 ? (
                      <B
                        size="sm"
                        variant="border"
                        end={ArrowRight}
                        onClick={() => pop('editModel', linked[0])}
                      >
                        配置
                      </B>
                    ) : (
                      !azure &&
                      !unavailable && (
                        <B
                          size="sm"
                          variant="soft"
                          icon={Plus}
                          onClick={() => pop('editModel', undefined, JSON.stringify({ channel: c.id, name }))}
                        >
                          接入
                        </B>
                      )
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <Empty title={query ? '没有匹配的模型' : '此分类下暂无模型'} />
          )}
          {max > 0 && (
            <div className="ec-pages">
              <span>
                {list.length} 条结果 · 第 {current + 1} / {max + 1} 页
              </span>
              <IconBtn
                icon={ChevronLeft}
                label="上一页模型"
                onClick={() => browse(current - 1)}
                disabled={current === 0}
              />
              <IconBtn
                icon={ChevronRight}
                label="下一页模型"
                onClick={() => browse(current + 1)}
                disabled={current === max}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}
