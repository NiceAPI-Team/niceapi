import { useEffect, useState } from 'react'
import { Insights, Refunds, DownloadCSV, periods } from './insights'
import { SlidersHorizontal, RefreshCw, ChevronLeft, ChevronRight, ReceiptText } from 'lucide-react'
import { useSite, api, useAction, useLoad } from './brain'
import { Ledger, Status } from './summary'
import { Input, Form, LoadState } from './common'
import { extras, fees } from './rate-options'
import { evidenceName, evidenceDetail, type Evidence } from './condition-data'
import { money, number, options, stamp, decimal, type Log, type Rate } from './data'
import {
  PageTitle,
  B,
  Box,
  Seg,
  Empty,
  Pair,
  Label,
  Overlay,
  SearchBox,
  Select,
  CopyButton,
  Hint,
} from './ui'
type Line = Evidence & {
  observed?: number
  basis?: number
  factorBps?: number
  amount: number
  quantity: number
  kind: string
  unit: string
  spec?: string
}
type Attempt = {
  upstreamRequestId?: string
  requestRules?: { version: number; matched: number; fields: string[] }
  channel: string
  status: string
  reason: string
  provider: string
  elapsed: number
  ttft: number | null
  tps: number | null
  error?: string
}
import { tierText } from './rate-options'
type RecordDetail = Log & {
  funding?: { charged: { subscription: number; wallet: number; budget: number } }
  trail?: Attempt[]
  receipt?: {
    priceWindow?: string
    threshold?: number
    factorBps?: number
    agreement?: import('./data').Agreement
    savings?: number
    serviceTier?: string
    serviceBps?: number
    timeZone?: string
    pricedAt?: number
    lines?: Line[]
    credits?: { amount: number; at: number; note?: string }[]
    tier?: boolean
    uncovered?: number
  }
  rate: Rate & { quantity?: number; mode: string }
  note?: string
}
const kinds: Record<string, string> = {
  ...extras,
  ...fees,
  minimum: '最低消费补差',
  input: '普通输入',
  output: '输出',
  read: '缓存读取',
  write: '缓存写入',
  write1h: '一小时缓存写入',
  free: '免费',
  request: '按次',
  image: '按张',
  second: '按秒',
  character: '文本字符',
  audioSecond: '音频秒数',
}
const failures: Record<string, string> = {
  measurement_missing: '未收到可靠的媒体用量，等待人工核对',
  empty_response: '上游返回空结果，未扣费',
  content_filtered: '上游拦截，未扣费',
  ambiguous_usage: '多模态缓存用量需核对',
  missing_usage: '上游未报告完整用量',
  first_content_timeout: '首字超时',
  upstream_limited: '上游限流',
  bad_upstream: '上游响应不完整',
  cancelled: '客户端已中止',
  no_route: '未找到可用线路',
  timeout: '上游超时',
  upstream_unavailable: '上游不可用',
  restart_unknown: '服务重启后等待核对',
}
export function Logs() {
  const { s, inAdmin, target, epoch, view } = useSite()
  const [tab, show] = useState(view === 'usage' ? 'insights' : 'logs'),
    [range, period] = useState(target ? 'all' : s.profile.range in periods ? s.profile.range : '7d')
  const [from, since] = useState(s.date),
    [to, until] = useState(s.date),
    [charge, basis] = useState(''),
    [tick, refresh] = useState(0)
  const [search, type] = useState(''),
    [status, filter] = useState(target === 'review' ? 'review' : ''),
    [key, pick] = useState(target.startsWith('k_') ? target : ''),
    [model, choose] = useState(''),
    [project, scope] = useState('')
  const [cursor, page] = useState<{ id: string; started: number }[]>([])
  const [query, change] = useState('')
  useEffect(() => {
    const t = setTimeout(() => {
      change(search)
      page([])
    }, 250)
    return () => clearTimeout(t)
  }, [search])
  const [expanded, toggle] = useState(false)
  const count = [search, key, status, model, project, charge].filter(Boolean).length
  const params = new URLSearchParams({ search: query, project, key, status, model, range, from, to, charge })
  const version = tick + epoch
  const prev = cursor.at(-1)
  const { data, error, reload } = useLoad<{ rows: Log[]; more: boolean }>(
    tab === 'logs'
      ? 'logs?limit=25&' + params + (prev ? '&before=' + prev.started + '&beforeId=' + prev.id : '')
      : null,
    version,
  )
  const last = data?.rows.at(-1)
  return (
    <>
      <PageTitle
        title={inAdmin ? '调用记录' : '用量明细'}
        sub={
          tab === 'logs'
            ? '逐笔核对用量和费用，点击任一行查看计价明细。'
            : tab === 'insights'
              ? '对比用量、费用与服务质量。选择下方指标切换趋势。'
              : '查看退款去向与对应调用。支持按退款或调用时间对账。'
        }
        action={
          <>
            <B variant="ghost" icon={RefreshCw} onClick={() => refresh((v) => v + 1)}>
              刷新
            </B>
            {tab !== 'refunds' && (
              <DownloadCSV
                path="logs"
                filter={params.toString()}
                title={tab === 'insights' ? '导出明细' : '导出 CSV'}
              />
            )}
          </>
        }
      />
      <div className="usage-tabs">
        <div className="live-tabs">
          <Seg
            name="用量视图"
            options={{ logs: '逐笔明细', insights: '用量分析', refunds: '退款记录' }}
            value={tab}
            onChange={show}
          />
        </div>
        <div className="live-inline">
          <Select
            label="统计周期"
            value={range}
            options={periods}
            onChange={(v) => {
              period(v)
              page([])
            }}
          />
          {range === 'custom' && (
            <>
              <input
                type="date"
                aria-label="开始日期"
                className="input"
                value={from}
                max={to}
                onChange={(e) => {
                  since(e.target.value)
                  page([])
                }}
              />
              <span>至</span>
              <input
                type="date"
                aria-label="结束日期"
                className="input"
                min={from}
                value={to}
                onChange={(e) => {
                  until(e.target.value)
                  page([])
                }}
              />
            </>
          )}
        </div>
        <button
          className="usage-filter-toggle"
          aria-expanded={expanded}
          aria-controls="request-filters"
          onClick={() => toggle(!expanded)}
        >
          <SlidersHorizontal size={15} />
          {expanded ? '收起' : '筛选'}
          {count ? ' · ' + count : ''}
        </button>
      </div>
      <div id="request-filters" className={'live-filters usage-filters' + (expanded ? ' visible' : '')}>
        <SearchBox value={search} onChange={type} placeholder="请求 ID、模型、密钥名称" />
        <Select
          label="调用状态"
          value={status}
          options={{
            '': '全部状态',
            ok: '成功',
            pending: '处理中',
            failed: '失败',
            review: '待核对',
            partial: '输出中断',
            cancelled: '已取消',
            confirmed: '已核对',
            released: '已释放',
          }}
          onChange={(v) => {
            filter(v)
            page([])
          }}
        />
        <Select
          label="费用筛选"
          value={charge}
          options={{
            '': '全部费用',
            charged: '有扣费',
            held: '有预留',
            refunded: '已退款',
            uncovered: '平台承担',
            error: '异常请求',
          }}
          onChange={(v) => {
            basis(v)
            page([])
          }}
        />
        {inAdmin && (
          <Select
            label="筛选项目"
            value={project}
            options={{ '': '全部项目', ...options(s.projects) }}
            onChange={(v) => {
              scope(v)
              pick('')
              page([])
            }}
          />
        )}
        <Select
          label="筛选模型"
          value={model}
          options={{ '': '全部模型', ...options(s.models) }}
          onChange={(v) => {
            choose(v)
            page([])
          }}
        />
        <Select
          label="访问密钥"
          value={key}
          options={{
            '': '全部密钥',
            ...Object.fromEntries(
              s.keys
                .filter((k) => !project || project === k.project)
                .map((k) => [k.id, k.name + ' · ' + k.prefix.slice(-5)]),
            ),
          }}
          onChange={(v) => {
            pick(v)
            page([])
          }}
        />
        {!!count && (
          <B
            size="sm"
            variant="ghost"
            onClick={() => {
              type('')
              pick('')
              filter('')
              choose('')
              scope('')
              basis('')
              page([])
            }}
          >
            清除筛选
          </B>
        )}
      </div>
      {tab === 'insights' ? (
        <Insights query={params.toString()} key={'a' + params} version={version} />
      ) : tab === 'refunds' ? (
        <Refunds key={'r' + params} query={params.toString()} version={version} />
      ) : (
        <Box>
          {data ? (
            <>
              <Ledger rows={data.rows} />
              <div className="row justify-between live-pad">
                <small>
                  本页 {data.rows.length} 笔 · 实付{' '}
                  {money(
                    data.rows.reduce((n, r) => n + r.charged, 0),
                    6,
                  )}
                </small>
                <div className="row gap-2">
                  <B
                    size="sm"
                    variant="border"
                    icon={ChevronLeft}
                    disabled={!cursor.length}
                    onClick={() => page(cursor.slice(0, -1))}
                  >
                    上一页
                  </B>
                  <B
                    size="sm"
                    variant="border"
                    end={ChevronRight}
                    disabled={!last || !data.more}
                    onClick={() => last && page([...cursor, last])}
                  >
                    下一页
                  </B>
                </div>
              </div>
            </>
          ) : (
            <LoadState error={error} retry={reload} />
          )}
        </Box>
      )}
    </>
  )
}
export function Receipt() {
  const { popup, s, inAdmin, epoch } = useSite()
  const { data: r, error, reload } = useLoad<RecordDetail>('logs/' + popup?.id, epoch)
  const [mode, action] = useState(''),
    { busy, run } = useAction()
  const observed =
    r?.rate?.unit === 'audioSecond'
      ? 'audioSeconds'
      : r?.rate?.unit === 'character'
        ? 'characters'
        : r?.rate?.unit === 'image'
          ? 'images'
          : null
  const unitLabel =
    observed === 'audioSeconds' ? '音频时长 · 秒' : observed === 'characters' ? '输入字符数' : '有效图片张数'
  const submit = (d: FormData) =>
    run(
      async () => {
        if (!r) return
        const usage = Object.fromEntries(
          ['input', 'output', 'read', 'write', 'write1h'].map((k) => [k, Number(d.get(k))]),
        )
        await api('logs/' + r.id + (mode === 'refund' ? '/refund' : '/review'), {
          note: d.get('note'),
          action: mode,
          amount: d.get('amount'),
          expected: r.charged,
          usage: observed ? { detail: { [observed]: Number(d.get('measured')) } } : usage,
        })
        action('')
        reload()
      },
      mode === 'refund' ? '退款已入账' : '核对完成',
    )
  return (
    <Overlay title="调用明细" sheet width={542} subtitle={r ? stamp(r.started, true) : undefined}>
      {!r ? (
        <LoadState error={error} retry={reload} />
      ) : (
        <div className="stack">
          <div className="live-block">
            <div className="row justify-between">
              <b>{r.model}</b>
              <Status value={r.status} />
            </div>
            <Pair
              k="请求 ID"
              v={
                <span className="live-inline live-code">
                  {r.id}
                  <CopyButton text={r.id} />
                </span>
              }
            />
            <Pair k="调用来源" v={r.keyName + ' · ' + r.endpoint + (r.stream ? ' / 流式' : '')} />
            <Pair
              k="首字 / 总耗时"
              v={
                (r.ttft == null ? '—' : r.ttft + ' ms') +
                ' / ' +
                (r.elapsed == null ? '—' : number(r.elapsed) + ' ms')
              }
            />
          </div>
          {r.error && (
            <Hint tone="orange">
              {failures[r.error] || r.error}
              {r.status === 'review' ? '。金额暂时预留，核对前不会按估算值扣款。' : ''}
            </Hint>
          )}
          <div className="row justify-between">
            <h3>费用组成</h3>
            <Label>
              价表 #{r.price}
              {r.receipt?.priceWindow === 'peak' ? ' · 高峰价' : r.receipt?.priceWindow ? ' · 低峰价' : ''}
              {r.receipt?.threshold
                ? ' · 超过 ' + number(r.receipt.threshold)
                : r.receipt?.tier
                  ? ' · 长上下文'
                  : ''}
              {r.receipt?.factorBps ? ' · 批处理' : ''}
            </Label>
          </div>
          {r.receipt?.agreement && (
            <Pair
              k="项目协议价"
              v={
                r.receipt.agreement.label +
                ' · 收取 ' +
                r.receipt.agreement.bps / 100 +
                '% · 已省 ' +
                money(r.receipt.savings, 9)
              }
            />
          )}
          {r.receipt?.serviceTier && (
            <Pair
              k="上游服务档位"
              v={tierText(r.receipt.serviceTier) + ' · ' + (r.receipt.serviceBps ?? 10000) / 100 + '%'}
            />
          )}
          {r.receipt?.pricedAt && (
            <Pair
              k="锁价时间"
              v={
                new Date(r.receipt.pricedAt).toLocaleString('zh-CN', {
                  timeZone: r.receipt.timeZone,
                  hour12: false,
                }) +
                ' · ' +
                r.receipt.timeZone
              }
            />
          )}
          {r.receipt?.lines?.map((l, i) => (
            <Pair
              key={i}
              k={
                <span>
                  {evidenceName(l) || kinds[l.kind] || l.kind} {l.spec}
                  <small className={l.kind === 'condition' ? 'rule-evidence' : 'live-clip'}>
                    {l.observed != null && l.observed !== l.quantity
                      ? '实际 ' + number(l.observed) + '，计费 '
                      : ''}
                    {l.kind === 'condition'
                      ? evidenceDetail(l)
                      : l.kind === 'minimum'
                        ? '最低 $' + l.unit
                        : number(l.quantity) + ' × $' + l.unit}
                    {l.basis && l.basis > 1 ? ' / ' + number(l.basis) : ''}
                    {[
                      'input',
                      'output',
                      'write',
                      'read',
                      'write1h',
                      'progressive',
                      ...Object.keys(extras),
                    ].includes(l.kind)
                      ? ' / 百万 tokens'
                      : ''}
                    {l.factorBps ? ' × ' + l.factorBps / 100 + '%' : ''}
                  </small>
                </span>
              }
              v={l.kind === 'condition' && l.unit === '0' ? '已匹配' : money(l.amount, 9)}
            />
          ))}
          {!!r.receipt?.uncovered && (
            <Pair k="超出预留上限，平台承担" v={'−' + money(r.receipt.uncovered, 9)} />
          )}
          {r.receipt?.credits?.map((x, i) => (
            <Pair k={'退款 · ' + stamp(x.at)} key={i} v={'−' + money(x.amount, 9)} />
          ))}
          <Pair k="初始预留" v={money(r.reserved, 9)} />
          {r.hold > 0 && <Pair k="当前预留" v={money(r.hold, 9)} />}
          <Pair k="实付金额" v={<b>{money(r.charged, 9)} USD</b>} />
          {r.funding && r.charged > 0 && (
            <Pair
              k="费用来源"
              v={[
                ['套餐', r.funding.charged.subscription],
                ['钱包', r.funding.charged.wallet],
                ['项目预算', r.funding.charged.budget],
              ]
                .filter(([, v]) => Number(v) > 0)
                .map(([name, v]) => name + ' ' + money(Number(v), 9))
                .join(' · ')}
            />
          )}
          <Pair k="输入 / 输出" v={number(r.input) + ' / ' + number(r.output) + ' tokens'} />
          {inAdmin && (
            <>
              <h3>线路选择</h3>
              {r.trail?.length ? (
                r.trail.map((t, i) => (
                  <div className="live-block" key={i}>
                    <div className="row justify-between">
                      <b>
                        {i + 1}. {s.channels.find((c) => c.id === t.channel)?.name || t.channel}
                      </b>
                      <Status value={t.status} />
                    </div>
                    <p>
                      {t.reason}
                      {t.error ? ' · ' + (failures[t.error] || t.error) : ''}
                    </p>
                    <small>
                      耗时 {t.elapsed} ms · 首字 {t.ttft ?? '—'} ms · {t.tps ?? '—'} tokens/s
                    </small>
                    {t.requestRules && t.requestRules.matched > 0 && (
                      <p>
                        请求规则 v{t.requestRules.version} · 命中 {t.requestRules.matched} 项
                        {t.requestRules.fields?.length ? ' · ' + t.requestRules.fields.join('、') : ''}
                      </p>
                    )}
                    {t.upstreamRequestId && (
                      <Pair
                        k="上游请求 ID"
                        v={
                          <span className="row gap-1">
                            <code>{t.upstreamRequestId}</code>
                            <CopyButton text={t.upstreamRequestId} desc="复制上游请求 ID" />
                          </span>
                        }
                      />
                    )}
                  </div>
                ))
              ) : (
                <Empty title="没有上游尝试" />
              )}
              <Pair k="上游采购成本" v={money(r.cost, 9)} />
              {r.note && <Hint>{r.note}</Hint>}
              {mode ? (
                <Form
                  onSubmit={submit}
                  busy={busy}
                  secondary={
                    <B variant="border" onClick={() => action('')}>
                      取消
                    </B>
                  }
                  submit={mode === 'refund' ? '确认退款' : mode === 'release' ? '确认释放' : '确认结算'}
                >
                  {mode === 'refund' ? (
                    <Input
                      label="退款金额 · USD"
                      name="amount"
                      required
                      defaultValue={decimal(r.charged)}
                      inputMode="decimal"
                    />
                  ) : mode === 'confirm' && observed ? (
                    <>
                      <Input
                        label={unitLabel}
                        type="number"
                        name="measured"
                        required
                        min={1}
                        max={observed === 'audioSeconds' ? 86400 : r.rate.quantity}
                        step={1}
                      />
                      <Hint>
                        请根据上游原始用量填写，系统会按请求时的价格与取整规则结算，不超过本次预留。
                      </Hint>
                    </>
                  ) : mode === 'confirm' ? (
                    <div className="live-fields">
                      {['input', 'output', 'read', 'write', 'write1h'].map((k) => (
                        <Input
                          key={k}
                          name={k}
                          label={kinds[k]}
                          type="number"
                          defaultValue={0}
                          min={0}
                          required
                        />
                      ))}
                    </div>
                  ) : (
                    <Hint tone="orange">确认上游没有产生费用后再释放全部预留金额。</Hint>
                  )}
                  <Input label="处理依据" name="note" required maxLength={260} />
                </Form>
              ) : r.status === 'review' ? (
                <div className="row gap-2">
                  <B variant="border" onClick={() => action('release')}>
                    释放预留
                  </B>
                  <B icon={ReceiptText} onClick={() => action('confirm')}>
                    录入实际用量
                  </B>
                </div>
              ) : (
                r.charged > 0 && (
                  <B variant="border" onClick={() => action('refund')}>
                    发起退款
                  </B>
                )
              )}
            </>
          )}
        </div>
      )}
    </Overlay>
  )
}
