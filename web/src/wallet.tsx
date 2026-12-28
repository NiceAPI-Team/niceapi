import { useState, useEffect } from 'react'
import { Plus, Coins, Wallet as WalletIcon, Settings2, ArrowUpRight, Gift, Ticket } from 'lucide-react'
import { useSite, useAction, useLoad, api } from './brain'
import { DownloadCSV, periods } from './insights'
import {
  credit,
  money,
  decimal,
  stamp,
  options,
  type Movement,
  type WalletData,
  type Plan,
  type Terms,
} from './data'
import { Input, Form, LoadState } from './common'
import {
  PageTitle,
  Overlay,
  B,
  Field,
  Row,
  Box,
  Hint,
  Pair,
  Meter,
  Label,
  Empty,
  Toggle,
  Select,
  Seg,
  LinkBtn,
} from './ui'
import { Ribbon } from './visual'
import { Table } from './access'
type Checkout = { url?: string; id: string; status: string }
type Deposit = {
  method: 'manual' | 'test' | 'stripe'
  id: string
  applicant: string
  applicantName: string
  project: string
  amount: number
  created: number
  note: string
  decision?: string
  status: string
}
const movements: Record<string, string> = {
  credit: '余额增加',
  debit: '余额扣减',
  usage: '模型调用',
  refund: '调用退款',
  settled: '充值入账',
  deposit: '余额充值',
  reward: '奖励转入',
  voucher: '兑换入账',
  purchase: '购买套餐',
  charge: '模型调用',
  redeem: '兑换入账',
  payment: '在线充值',
  adjust: '余额调整',
}
const decisions: Record<string, string> = {
  settled: '已入账',
  pending: '待审核',
  declined: '已拒绝',
  cancelled: '已撤销',
  checkout: '待支付',
  expired: '已失效',
  review: '待核对',
  test: '测试完成',
}
const cycles: Record<string, string> = {
  term: '有效期内',
  day: '每日',
  week: '每周',
  month: '每月',
  hours: '自定义小时',
}
const billModes: Record<string, string> = {
  auto: '优先抵扣套餐',
  prefer_wallet: '优先使用余额',
  wallet: '仅使用余额',
  plan: '仅使用套餐',
}
const describe = (t: Terms) =>
  t.length +
  (t.unit === 'months' ? ' 个月' : ' 天') +
  ' · ' +
  (t.cycle === 'hours' ? '每 ' + t.hours + ' 小时' : cycles[t.cycle]) +
  ' ' +
  money(t.quota)
function useWallet() {
  const { s, epoch } = useSite()
  return useLoad<WalletData>('wallet?project=' + encodeURIComponent(s.project), epoch)
}
export function Wallet() {
  const { s, inAdmin, readOnly, pop, current, switchProject, workspace, target } = useSite()
  const { data: w, error, reload } = useWallet()
  const [tab, select] = useState(
    (inAdmin && s.depositQueue) || target.startsWith('nco_') ? 'deposits' : 'history',
  )
  useEffect(() => {
    if (/^nco_[a-zA-Z0-9_-]{8,64}$/.test(target)) {
      select('deposits')
      pop('deposit', target)
    }
  }, [target, pop])
  if (!w) return <LoadState error={error} retry={reload} />
  const currentPlan = w.current,
    active = currentPlan?.active,
    cap = credit(current)
  return (
    <>
      <PageTitle
        title={inAdmin ? '资金管理' : current?.rules.prepaid ? '钱包与套餐' : '预算与用量'}
        sub={current?.name + ' · ' + (w.active ? billModes[w.policy.billing] : '项目预算计费')}
        action={
          inAdmin ? (
            <>
              <Select
                label="结算项目"
                options={options(s.projects)}
                value={s.project}
                onChange={switchProject}
              />
              <B icon={Settings2} variant="border" onClick={() => pop('billing')}>
                扣费设置
              </B>
              <B icon={Ticket} onClick={() => pop('voucher')}>
                兑换码
              </B>
            </>
          ) : (
            !readOnly &&
            s.rewards?.eligible && (
              <B icon={Gift} variant="border" onClick={() => workspace('rewards')}>
                我的奖励
              </B>
            )
          )
        }
      />
      <div className="content-stack">
        <div className="home-top">
          <Ribbon onStar={() => pop('balance')}>
            <div className="wallet-caption">{cap.paused ? '暂不可用' : '项目可用额度'}</div>
            <button className="cash-total" onClick={() => pop('balance')}>
              {cap.remaining == null ? '未设上限' : money(cap.remaining, 2)}
              {cap.remaining != null && <small>USD</small>}
            </button>
            <p>{cap.summary}</p>
            <div className="wallet-actions">
              {!readOnly && w.active && (
                <button onClick={() => pop(inAdmin ? 'adjust' : 'fund')}>
                  <Plus size={15} />
                  {inAdmin ? '调整余额' : '充值'}
                </button>
              )}
              <button onClick={() => workspace('logs')}>
                用量明细 <ArrowUpRight size={15} />
              </button>
            </div>
          </Ribbon>
          <Box
            title="当前套餐"
            action={
              inAdmin ? (
                <LinkBtn onClick={() => workspace('plans')}>管理套餐</LinkBtn>
              ) : (
                <Label tone={active ? 'green' : 'muted'}>{active ? '生效中' : '暂无套餐'}</Label>
              )
            }
          >
            <div className="live-pad stack">
              {active ? (
                <>
                  <div className="row justify-between">
                    <b>{currentPlan.name}</b>
                    <small>{stamp(currentPlan.ends, true)} 到期</small>
                  </div>
                  <Meter v={100 * (1 - currentPlan.available / Math.max(currentPlan.terms.quota, 1))} />
                  <Pair
                    k="周期可用"
                    v={money(currentPlan.available) + ' / ' + money(currentPlan.terms.quota)}
                  />
                  <Pair k="本周期结束" v={stamp(currentPlan.end, true)} />
                </>
              ) : (
                <>
                  <p>
                    {currentPlan?.paused
                      ? '套餐到期，项目调用已暂停。'
                      : w.active
                        ? '当前按实际用量从项目余额扣费。'
                        : '当前项目按预算控制调用，没有启用预付费钱包。'}
                  </p>
                  {inAdmin ? (
                    <B variant="border" onClick={() => pop('assign')}>
                      分配套餐
                    </B>
                  ) : (
                    !!w.plans.length &&
                    !readOnly &&
                    w.active && (
                      <B variant="soft" onClick={() => select('plans')}>
                        浏览可用套餐
                      </B>
                    )
                  )}
                </>
              )}
            </div>
          </Box>
        </div>
        <div className="live-tabs">
          <Seg
            name="钱包视图"
            value={tab}
            onChange={select}
            options={{
              history: current?.rules.prepaid || w.movements.length ? '收支明细' : '预算明细',
              ...(inAdmin || w.policy.requests || w.policy.checkout || w.hasOrders
                ? {
                    deposits: inAdmin
                      ? '充值审批' + (s.depositQueue ? ' · ' + s.depositQueue : '')
                      : w.policy.checkout
                        ? '充值记录'
                        : '充值申请',
                  }
                : {}),
              ...(w.plans.length && w.active ? { plans: '可用套餐' } : {}),
              timeline: '订阅记录',
            }}
          />
        </div>
        {tab === 'history' ? (
          w.wallet && (w.active || w.movements.length > 0) ? (
            <Statement key={s.project} />
          ) : (
            <Box>
              <Pair k="本月已用" v={money(current?.usage.spent, 9)} />
              <Pair k="请求预留" v={money(current?.usage.held, 9)} />
              <Pair k="剩余月预算" v={cap.monthly == null ? '不限' : money(cap.monthly, 9)} />
              <Empty
                title={cap.paused ? '当前暂不可用' : '项目按预算计费'}
                detail="按调用查看费用与用量。"
                action={
                  <B variant="border" onClick={() => workspace('logs')}>
                    用量明细
                  </B>
                }
              />
            </Box>
          )
        ) : tab === 'deposits' ? (
          <Deposits />
        ) : tab === 'timeline' ? (
          <Timeline />
        ) : (
          <PlanCards plans={w.plans} buy />
        )}
      </div>
    </>
  )
}
type StatementData = {
  rows: Movement[]
  more: boolean
  totals: { incoming: number; outgoing: number; net: number; n: number }
}
function Statement() {
  const { s, epoch, pop, inAdmin } = useSite()
  const [range, set] = useState('all'),
    [kind, choose] = useState(''),
    [pages, turn] = useState<number[]>([])
  const filter = new URLSearchParams({ project: s.project, range, kind })
  const { data, error, reload } = useLoad<StatementData>(
    'movements?' + filter + (pages.length ? '&before=' + pages.at(-1) : ''),
    epoch,
  )
  const { custom: _custom, ...ranges } = periods
  return (
    <Box
      title="收支明细"
      sub={
        data
          ? data.totals.n +
            ' 笔 · 收入 ' +
            money(data.totals.incoming, 6) +
            ' · 支出 ' +
            money(data.totals.outgoing, 6)
          : ''
      }
      action={
        <div className="live-inline">
          <Select
            label="流水周期"
            options={ranges}
            value={range}
            onChange={(r) => {
              set(r)
              turn([])
            }}
          />
          <Select
            label="流水类型"
            options={{
              '': '全部类型',
              usage: '模型调用',
              refund: '调用退款',
              deposit: '余额充值',
              voucher: '兑换入账',
              purchase: '购买套餐',
              reward: '奖励转入',
              credit: '余额增加',
              debit: '余额扣减',
            }}
            value={kind}
            onChange={(k) => {
              choose(k)
              turn([])
            }}
          />
          <DownloadCSV path="movements" filter={filter.toString()} />
        </div>
      }
    >
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : !data.rows.length ? (
        <Empty icon={WalletIcon} title="暂无余额变动" />
      ) : (
        <>
          <Table
            layout="movement"
            columns={['发生时间', '类型', ...(inAdmin ? ['说明'] : []), '金额', '结余', '关联记录']}
          >
            {data.rows.map((x) => (
              <tr key={x.id}>
                <td>{stamp(x.at, true)}</td>
                <td>{movements[x.kind] || x.kind}</td>
                {inAdmin && (
                  <td className="movement-note">
                    <span className="live-clip" style={{ maxWidth: '26ch' }} title={x.note}>
                      {x.note || '—'}
                    </span>
                  </td>
                )}
                <td className={x.amount > 0 ? 'good' : ''}>
                  {x.amount > 0 ? '+' : ''}
                  {money(x.amount, 9)}
                </td>
                <td data-hint="结余">{money(x.balance, 6)}</td>
                <td>
                  {x.ref.startsWith('req_') ? (
                    <B size="sm" variant="ghost" onClick={() => pop('receipt', x.ref)}>
                      调用明细
                    </B>
                  ) : x.kind === 'deposit' ? (
                    <B size="sm" variant="ghost" onClick={() => pop('deposit', x.ref)}>
                      充值记录
                    </B>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </Table>
          {(data.more || pages.length > 0) && (
            <div className="row gap-2 justify-end live-pad">
              <B variant="border" size="sm" disabled={!pages.length} onClick={() => turn(pages.slice(0, -1))}>
                上一页
              </B>
              <small>第 {pages.length + 1} 页</small>
              <B
                variant="border"
                size="sm"
                disabled={!data.more}
                onClick={() => turn([...pages, data.rows.at(-1)!.id])}
              >
                下一页
              </B>
            </div>
          )}
        </>
      )}
    </Box>
  )
}
export function Balance() {
  const { current } = useSite(),
    cap = credit(current),
    w = current?.rules.prepaid ? current.wallet : null
  return (
    <Overlay title="可用额度明细" subtitle={current?.name}>
      <div className="stack">
        <Pair k="项目可用额度" v={cap.remaining == null ? '未设上限' : money(cap.remaining, 9)} />
        <Pair k="当前限制" v={cap.reason} />
        {current?.subscription?.active && <Pair k="套餐剩余" v={money(current.subscription.available, 9)} />}
        {w && (
          <>
            <Pair k="项目余额" v={money(w.balance, 9)} />
            <Pair k="已预留" v={money(w.held, 9)} />
            <Pair k="可用余额" v={money(w.available, 9)} />
          </>
        )}
        <Pair k="月度预算" v={current?.budget == null ? '未设上限' : money(current?.budget, 9)} />
        <Pair k="本月已用" v={money(current?.usage.spent, 9)} />
        <Pair k="本月预留" v={money(current?.usage.held, 9)} />
        {cap.monthly != null && <Pair k="本月预算剩余" v={money(cap.monthly, 9)} />}
        {current?.allowance?.constraint?.reset_ms && (
          <Pair k="限制重置" v={stamp(current.allowance.constraint.reset_ms, true)} />
        )}
        {w && cap.wallet != null && cap.remaining != null && cap.wallet > cap.remaining && (
          <Hint tone="orange">当前受{cap.reason}限制，充值不会提高该上限。</Hint>
        )}
        <Hint>
          可用额度按项目预算、套餐和可用余额共同计算，单把密钥或模型还可能有额外限制。调用前先预留，按实际用量结算后释放差额。
        </Hint>
      </div>
    </Overlay>
  )
}
export function Fund() {
  const { s, dismiss, pop } = useSite(),
    { data, error, reload } = useWallet(),
    [method, select] = useState('')
  const [intent] = useState(() => crypto.randomUUID()),
    { busy, run } = useAction()
  const m = method || (data?.policy.requests ? 'manual' : data?.policy.checkout ? 'online' : 'voucher')
  const title =
    m === 'manual'
      ? '提交充值申请'
      : m === 'online'
        ? data?.provider === 'test'
          ? '前往测试支付'
          : '前往 Stripe 支付'
        : '确认兑换'
  return (
    <Overlay title="为项目充值" subtitle={s.projects.find((p) => p.id === s.project)?.name}>
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : (
        <Form
          busy={busy}
          submit={title}
          onSubmit={(d) =>
            run(
              async () => {
                const body = { ...Object.fromEntries(d), project: s.project, intent }
                if (m === 'online') {
                  const order = await api<Checkout>('checkout/start', { ...body, provider: data.provider })
                  if (order.url && new URL(order.url).origin === 'https://checkout.stripe.com')
                    location.assign(order.url)
                  else pop('deposit', order.id)
                  return
                }
                await api(m === 'manual' ? 'deposits' : 'redeem', body)
                dismiss()
              },
              m === 'manual' ? '充值申请已提交，等待管理员核对' : m === 'online' ? '' : '兑换成功',
            )
          }
        >
          {(data.policy.requests || data.policy.checkout) && (
            <Seg
              name="充值方式"
              options={{
                ...(data.policy.requests ? { manual: '充值申请' } : {}),
                ...(data.policy.checkout ? { online: '在线支付' } : {}),
                voucher: '兑换码',
              }}
              value={m}
              onChange={select}
            />
          )}
          {m !== 'voucher' ? (
            <>
              <Input
                label="充值金额 · USD"
                required
                name="amount"
                type="number"
                min={1}
                max={10000}
                step="0.01"
                placeholder="1 – 10,000"
              />
              {m === 'online' ? (
                <Hint tone={data.provider === 'test' ? 'orange' : 'blue'}>
                  {data.provider === 'test'
                    ? '当前处于测试模式。请只使用测试支付资料，成功后不会变更项目余额。'
                    : '将打开 Stripe 托管的支付页面。返回后请在充值记录中核对原订单，避免重复付款。'}
                </Hint>
              ) : (
                <>
                  <Input
                    label="到账依据"
                    name="note"
                    required
                    maxLength={240}
                    placeholder="填写约定的转账备注或订单编号"
                  />
                  <Hint>提交申请不会发起支付。请在完成约定的线下付款后提交，核对通过后余额才会更新。</Hint>
                </>
              )}
            </>
          ) : (
            <Input label="兑换码" required name="token" autoComplete="off" placeholder="nv_…" />
          )}
          {s.demo && <Hint tone="orange">本机演示不会产生实际交易，请不要填写真实凭据信息。</Hint>}
        </Form>
      )}
    </Overlay>
  )
}
function Deposits() {
  const { s, epoch, inAdmin, pop } = useSite(),
    { data: orders, error, reload } = useLoad<Deposit[]>('deposits', epoch)
  const [status, choose] = useState(inAdmin ? 'open' : '')
  const list = orders?.filter(
    (d) => !status || d.status === status || (status === 'open' && ['pending', 'review'].includes(d.status)),
  )
  return (
    <Box
      title={inAdmin ? '全站充值申请' : '我的充值申请'}
      action={
        <Select
          label="申请状态"
          value={status}
          options={{ '': '全部申请', ...(inAdmin ? { open: '待处理' } : {}), ...decisions }}
          onChange={choose}
        />
      }
    >
      {!list ? (
        <LoadState error={error} retry={reload} />
      ) : list.length ? (
        <Table columns={['申请人', '项目', '申请时间', '金额', '状态', '操作']}>
          {list.map((d) => (
            <tr key={d.id}>
              <td>{d.applicantName}</td>
              <td>{s.projects.find((p) => p.id === d.project)?.name}</td>
              <td>{stamp(d.created, true)}</td>
              <td>{money(d.amount)}</td>
              <td>
                <Label tone={d.status === 'settled' ? 'green' : d.status === 'pending' ? 'orange' : 'muted'}>
                  {decisions[d.status]}
                </Label>
              </td>
              <td>
                <B size="sm" variant="ghost" onClick={() => pop('deposit', d.id)}>
                  {inAdmin && d.status === 'pending' ? '核对' : '查看'}
                </B>
              </td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty title="暂无符合条件的申请" />
      )}
    </Box>
  )
}
export function Deposit() {
  const { s, popup, dismiss, inAdmin } = useSite(),
    { data, error, reload } = useLoad<Deposit[]>('deposits')
  const order = data?.find((v) => v.id === popup?.id),
    [status, select] = useState(inAdmin ? 'settled' : 'cancelled'),
    { busy, run } = useAction()
  return (
    <Overlay title="充值申请">
      {order ? (
        <div className="stack">
          <Pair k="申请人" v={order.applicantName} />
          <Pair k="入账项目" v={s.projects.find((p) => p.id === order.project)?.name} />
          <Pair k="申请金额" v={money(order.amount)} />
          <Pair k="当前状态" v={decisions[order.status]} />
          {order.method === 'manual' ? (
            <div className="live-block">
              <b>到账依据</b>
              <p>{order.note}</p>
            </div>
          ) : (
            <>
              <Pair k="支付渠道" v={order.method === 'test' ? 'Stripe 测试环境' : 'Stripe'} />
              <Pair k="订单号" v={order.id} />
              {['checkout', 'review'].includes(order.status) && (
                <SyncPayment order={order} refresh={reload} />
              )}
            </>
          )}
          {order.decision && <p>{order.decision}</p>}
          {order.status === 'pending' && (
            <Form
              busy={busy}
              submit={status === 'settled' ? '确认入账' : status === 'declined' ? '拒绝申请' : '撤销申请'}
              onSubmit={(f) =>
                run(async () => {
                  await api('deposits/decide', {
                    id: order.id,
                    project: order.project,
                    expected: order.amount,
                    status,
                    decision: f.get('decision'),
                  })
                  dismiss()
                }, '申请状态已更新')
              }
            >
              {inAdmin && (
                <>
                  <Field label="审批决定">
                    <Select
                      label="审批决定"
                      value={status}
                      onChange={select}
                      options={{ settled: '核对通过，入账', declined: '拒绝申请' }}
                    />
                  </Field>
                  <Input label="核对说明" name="decision" required maxLength={240} />
                </>
              )}
            </Form>
          )}
        </div>
      ) : data ? (
        <Empty title="未找到该订单" detail="请核对登录账号和充值记录。" />
      ) : (
        <LoadState error={error} retry={reload} />
      )}
    </Overlay>
  )
}
function SyncPayment({ order, refresh }: { order: Deposit; refresh: () => void }) {
  const { busy, run } = useAction(),
    [resume, set] = useState('')
  return (
    <>
      <Hint>支付结果以服务端核对为准。状态未更新时请先查询原订单，避免重复支付。</Hint>
      <B
        busy={busy}
        variant="border"
        onClick={() =>
          void run(async () => {
            set('')
            const info = await api<Checkout>('checkout/sync', { id: order.id })
            if (info.url && new URL(info.url).origin === 'https://checkout.stripe.com') set(info.url)
            refresh()
          }, '已核对支付状态')
        }
      >
        核对支付状态
      </B>
      {resume && (
        <B end={ArrowUpRight} onClick={() => location.assign(resume)}>
          继续原订单支付
        </B>
      )}
    </>
  )
}
export function Adjust() {
  const { current, dismiss } = useSite(),
    { busy, run } = useAction(),
    [direction, select] = useState('credit')
  if (!current?.wallet)
    return (
      <Overlay title="调整余额">
        <Hint>请先启用项目钱包。</Hint>
      </Overlay>
    )
  const version = current.wallet.version
  return (
    <Overlay title="调整余额" subtitle={current.name}>
      <Form
        submit="确认调整"
        busy={busy}
        onSubmit={(f) =>
          run(async () => {
            await api('adjust', { ...Object.fromEntries(f), project: current.id, version, direction })
            dismiss()
          }, '余额已调整')
        }
      >
        <Pair k="当前可用" v={money(current.wallet?.available, 9)} />
        <Seg
          name="调整方向"
          value={direction}
          options={{ credit: '增加余额', debit: '扣减余额' }}
          onChange={select}
        />
        <Input name="amount" label="调整金额 · USD" required inputMode="decimal" />
        <Input label="调整依据" name="note" maxLength={240} required />
      </Form>
    </Overlay>
  )
}
export function Billing() {
  const { current, pop } = useSite(),
    { data, error, reload } = useWallet()
  return (
    <Overlay title="扣费设置" subtitle={current?.name}>
      {data?.active ? (
        <BillingForm data={data} />
      ) : data ? (
        <Empty title="尚未启用预付费" action={<B onClick={() => pop('project', current?.id)}>配置项目</B>} />
      ) : (
        <LoadState error={error} retry={reload} />
      )}
    </Overlay>
  )
}
function BillingForm({ data }: { data: WalletData }) {
  const { dismiss } = useSite(),
    [p, set] = useState(data.policy),
    { busy, run } = useAction()
  return (
    <Form
      busy={busy}
      onSubmit={() =>
        run(async () => {
          await api('commerce', { ...p, provider: data.provider, project: data.project })
          dismiss()
        }, '扣费政策已生效')
      }
    >
      <Field label="扣费顺序" hint="是否允许超额后使用钱包，同时受套餐规则约束。">
        <Select
          label="扣费顺序"
          value={p.billing}
          options={billModes}
          onChange={(billing) => set({ ...p, billing })}
        />
      </Field>
      <Row
        name="允许充值申请"
        desc="成员提交凭据，管理员核对后入账。"
        side={<Toggle label="允许充值申请" on={p.requests} change={(requests) => set({ ...p, requests })} />}
      />
      {data.provider ? (
        <Row
          name="Stripe 托管支付"
          desc={
            data.provider === 'test' ? '测试环境，完成支付后不入账。' : '正式环境，收到支付确认后自动入账。'
          }
          side={
            <Toggle label="允许在线支付" on={p.checkout} change={(checkout) => set({ ...p, checkout })} />
          }
        />
      ) : (
        <details className="live-detail">
          <summary>在线支付未配置</summary>
          <p>
            需要在服务器上配置 HTTPS 站点、Stripe 环境、服务端密钥和 Webhook 签名密钥。重启后在此为项目开启。
          </p>
        </details>
      )}
      <Row
        name="开放套餐自助购买"
        desc="用项目余额购买已上架的套餐。"
        side={<Toggle label="开放套餐自助购买" on={p.plans} change={(plans) => set({ ...p, plans })} />}
      />
    </Form>
  )
}
function Timeline() {
  const { s, epoch, inAdmin, pop } = useSite()
  const { data, error, reload } = useLoad<{
    items: {
      id: string
      starts: number
      ends: number
      cancelled?: number
      snapshot: { name: string; terms: Terms }
    }[]
  }>('subscriptions?project=' + s.project, epoch)
  return (
    <Box
      title="订阅记录"
      action={
        inAdmin && (
          <B size="sm" variant="border" onClick={() => pop('assign')}>
            分配套餐
          </B>
        )
      }
    >
      {data ? (
        data.items.length ? (
          <Table columns={['套餐', '开始', '结束', '状态']}>
            {data.items.map((x) => (
              <tr key={x.id}>
                <td>
                  {x.snapshot.name}
                  <small>{describe(x.snapshot.terms)}</small>
                </td>
                <td>{stamp(x.starts, true)}</td>
                <td>{stamp(x.ends, true)}</td>
                <td>
                  {x.cancelled
                    ? '已停止'
                    : s.clock >= x.ends
                      ? '已结束'
                      : x.starts > s.clock
                        ? '待生效'
                        : '生效中'}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty title="暂无订阅" />
        )
      ) : (
        <LoadState error={error} retry={reload} />
      )}
    </Box>
  )
}
function PlanCards({ plans, buy = false }: { plans: Plan[]; buy?: boolean }) {
  const { pop, readOnly } = useSite()
  if (!plans.length)
    return (
      <Box>
        <Empty title="暂无可用套餐" />
      </Box>
    )
  return (
    <div className="live-grid">
      {plans.map((p) => (
        <Box key={p.id}>
          <div className="stack">
            <div className="row justify-between">
              <span className="icon-tile">
                <Coins size={19} />
              </span>
              <Label tone={p.enabled ? 'green' : 'muted'}>
                {p.enabled ? (p.terms.price ? '可购买' : '仅分配') : '已下架'}
              </Label>
            </div>
            <h3>{p.name}</h3>
            <p>{describe(p.terms)}</p>
            <Pair k="超出额度" v={p.terms.overage === 'wallet' ? '使用钱包' : '停止调用'} />
            <Pair k="价格" v={p.terms.price ? money(p.terms.price) : '—'} />
            {!readOnly && (
              <B variant={buy ? 'primary' : 'border'} onClick={() => pop(buy ? 'purchase' : 'plan', p.id)}>
                {buy ? '预览购买' : '编辑套餐'}
              </B>
            )}
          </div>
        </Box>
      ))}
    </div>
  )
}
export function Plans() {
  const { s, epoch, pop, current, switchProject } = useSite(),
    { data, loadError, reload } = usePlans(epoch)
  return (
    <>
      <PageTitle
        title="套餐管理"
        sub="按有效期或周期发放额度。已经开通的套餐保留购买时的条款。"
        action={
          <B icon={Plus} onClick={() => pop('plan')}>
            新建套餐
          </B>
        }
      />
      <div className="content-stack">
        {data ? <PlanCards plans={data} /> : <LoadState error={loadError} retry={reload} />}
        <div className="live-filters">
          <Select
            label="查看项目订阅"
            options={options(s.projects)}
            value={s.project}
            onChange={switchProject}
          />
          {current?.subscription?.active && (
            <B variant="dangerSoft" onClick={() => pop('stopPlan')}>
              停止当前与后续订阅
            </B>
          )}
        </div>
        <Timeline />
      </div>
    </>
  )
}
function usePlans(epoch: number) {
  const { data, error, reload } = useLoad<Plan[]>('plans', epoch)
  return { data, loadError: error, reload }
}
export function PlanForm() {
  const { popup } = useSite(),
    { data, error, reload } = useLoad<Plan[]>(popup?.id ? 'plans' : null)
  return (
    <Overlay title={popup?.id ? '编辑套餐' : '新建套餐'} width={520}>
      {!popup?.id || data ? (
        <EditPlan old={data?.find((p) => p.id === popup?.id)} />
      ) : (
        <LoadState error={error} retry={reload} />
      )}
    </Overlay>
  )
}
function EditPlan({ old: p }: { old?: Plan }) {
  const { dismiss } = useSite(),
    { run, busy } = useAction()
  const t = p?.terms,
    [unit, choose] = useState(t?.unit || 'months'),
    [cycle, set] = useState(t?.cycle || 'term'),
    [overage, pick] = useState(t?.overage || 'stop'),
    [enabled, on] = useState(p?.enabled ?? true)
  return (
    <Form
      busy={busy}
      onSubmit={(d) =>
        run(async () => {
          await api(p ? 'plans/' + p.id : 'plans', {
            ...Object.fromEntries(d),
            version: p?.version || 0,
            unit,
            cycle,
            overage,
            enabled,
            length: Number(d.get('length')),
            hours: Number(d.get('hours')) || 0,
          })
          dismiss()
        }, '套餐已保存')
      }
    >
      <Input name="name" label="套餐名称" required defaultValue={p?.name} maxLength={96} />
      <div className="live-fields">
        <Input
          label="有效时长"
          type="number"
          min={1}
          max={unit === 'months' ? 120 : 3650}
          defaultValue={t?.length || 1}
          name="length"
          required
        />
        <Field label="单位">
          <Select
            options={{ months: '自然月', days: '天' }}
            value={unit}
            onChange={choose}
            label="有效期单位"
          />
        </Field>
        <Field label="额度重置周期">
          <Select options={cycles} value={cycle} onChange={set} label="额度重置周期" />
        </Field>
        {cycle === 'hours' && (
          <Input
            name="hours"
            type="number"
            min={1}
            max={8760}
            label="每隔几小时"
            defaultValue={t?.hours || 24}
          />
        )}
        <Input
          name="quota"
          label="周期额度 · USD"
          inputMode="decimal"
          required
          defaultValue={decimal(t?.quota)}
        />
      </div>
      <Input
        name="price"
        label="自助购买价格 · USD"
        inputMode="decimal"
        placeholder="留空时仅由管理员分配"
        defaultValue={decimal(t?.price)}
      />
      <Field label="超出额度">
        <Select
          label="超出额度"
          options={{ wallet: '使用钱包', stop: '停止调用' }}
          value={overage}
          onChange={pick}
        />
      </Field>
      <Row name="上架套餐" side={<Toggle label="上架套餐" on={enabled} change={on} />} />
    </Form>
  )
}
type Preview = { name: string; starts: number; ends: number; queued: boolean; terms: Terms }
type Purchase = { terms: Preview; amount: number; available: number }
export function PurchasePlan() {
  const { s, popup, dismiss } = useSite(),
    { data: w, error, reload } = useWallet(),
    [intent] = useState(() => crypto.randomUUID())
  const { busy, run } = useAction(),
    [preview, set] = useState<Purchase | null>(null)
  const p = w?.plans.find((v) => v.id === popup?.id)
  return (
    <Overlay title={'购买套餐 · ' + (p?.name || '')} width={486}>
      {p ? (
        <Form
          busy={busy}
          disabled={!!preview && preview.available < preview.amount}
          submit={preview ? '确认扣款' : '核对订单'}
          onSubmit={() =>
            run(
              async () => {
                if (!preview) {
                  set(
                    await api<Purchase>('purchase/preview', {
                      project: s.project,
                      plan: p.id,
                      planVersion: p.version,
                    }),
                  )
                  return
                }
                await api('purchase/confirm', { ...preview, confirmed: true, intent })
                dismiss()
              },
              preview ? '套餐已购买' : '',
              !!preview,
            )
          }
        >
          <p>{describe(p.terms)}</p>
          <Pair k="项目可用余额" v={money(w?.wallet?.available)} />
          <Pair k="购买价格" v={money(p.terms.price)} />
          {preview && (
            <>
              <Pair k="生效时间" v={stamp(preview.terms.starts, true)} />
              <Pair k="到期时间" v={stamp(preview.terms.ends, true)} />
              <Hint>
                {preview.available < preview.amount
                  ? '余额不足，请先充值。'
                  : preview.terms.queued
                    ? '新套餐将在已有套餐结束后生效。'
                    : '确认后将从项目余额中扣款。'}
              </Hint>
            </>
          )}
        </Form>
      ) : (
        <LoadState error={error} retry={reload} />
      )}
    </Overlay>
  )
}
export function Assign() {
  const { s, current, popup, dismiss } = useSite(),
    { data, error, reload } = useLoad<Plan[]>('plans'),
    { busy, run } = useAction()
  const stop = popup?.kind === 'stopPlan',
    [selected, set] = useState(''),
    [fallback, pick] = useState(current?.subscription?.fallback || 'base'),
    [preview, show] = useState<Preview | null>(null)
  const plans = data?.filter((p) => p.enabled) || [],
    plan = plans.find((p) => p.id === selected) || plans[0]
  const req = {
    project: s.project,
    version: current?.subscription?.version || 0,
    plan: plan?.id,
    planVersion: plan?.version,
    fallback,
  }
  return (
    <Overlay title={stop ? '停止项目订阅' : '分配套餐'} subtitle={current?.name}>
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : !plan && !stop ? (
        <Empty title="没有已上架的套餐" />
      ) : (
        <Form
          submit={stop ? '确认停止' : preview ? '确认分配' : '预览生效时间'}
          busy={busy}
          onSubmit={(d) =>
            run(
              async () => {
                if (!stop && !preview) {
                  show(await api<Preview>('subscriptions/preview', req))
                  return
                }
                await api(stop ? 'subscriptions/stop' : 'subscriptions/assign', {
                  ...req,
                  note: d.get('note'),
                })
                dismiss()
              },
              stop ? '订阅已停止' : preview ? '已分配套餐' : '',
              stop || !!preview,
            )
          }
        >
          {stop ? (
            <Hint tone="orange">当前与排队中的套餐都会立即停止，历史结算不变。</Hint>
          ) : (
            <>
              <Field label="套餐">
                <Select
                  label="套餐"
                  options={options(plans)}
                  value={plan.id}
                  onChange={(v) => {
                    show(null)
                    set(v)
                  }}
                />
              </Field>
              <p>{describe(plan.terms)}</p>
            </>
          )}
          <Field label="订阅到期后">
            <Select
              label="订阅到期后"
              options={{ base: '回到项目计费', pause: '暂停项目调用' }}
              value={fallback}
              onChange={(v) => {
                show(null)
                pick(v)
              }}
            />
          </Field>
          {preview && (
            <Hint>
              {preview.queued ? '排队生效' : '立即生效'} · {stamp(preview.starts, true)} 至{' '}
              {stamp(preview.ends, true)}
            </Hint>
          )}
          <Input label="操作原因" name="note" required maxLength={240} />
        </Form>
      )}
    </Overlay>
  )
}
