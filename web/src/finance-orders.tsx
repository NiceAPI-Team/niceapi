import { lazy, Suspense, useState } from 'react'
import { ArrowUpRight, ClipboardList } from 'lucide-react'
import { api, useAction, useLoad, useSite } from './brain'
import { Form, Input, LoadState } from './common'
import { options, stamp } from './data'
import { B, Box, CopyButton, Empty, Field, Hint, Label, Overlay, Pair, SearchBox, Select } from './ui'
import { Table } from './access'
import { charge, intent, Pages, precise, Reference, useSearch } from './finance-tools'
import type { CreemOrder } from './finance-creem'
import type { EPayInfo } from './finance-epay'
const EPayReceipt = lazy(() => import('./finance-epay').then((m) => ({ default: m.EPayReceipt })))
const CreemReceipt = lazy(() => import('./finance-creem').then((m) => ({ default: m.CreemReceipt })))

type Checkout = { url?: string; id: string; status: string }
type Deposit = CreemOrder &
  EPayInfo & {
    method: 'manual' | 'test' | 'stripe' | 'creem' | 'creem_test' | 'epay' | 'epay_test'
    id: string
    applicant: string
    applicantName: string
    project: string
    amount: number
    created: number
    note: string
    decision?: string
    requiresOther?: boolean
    status: string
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

type Orders = { rows: Deposit[]; more: boolean }
const methods = {
  manual: '线下转账',
  test: 'Stripe 测试',
  stripe: 'Stripe',
  creem: 'Creem',
  creem_test: 'Creem 测试',
  epay: '易支付',
  epay_test: '易支付测试',
}
export function Deposits() {
  const { s, epoch, inAdmin, pop } = useSite()
  const [status, choose] = useState(inAdmin && s.depositQueue ? 'open' : ''),
    [project, select] = useState(''),
    [method, pick] = useState(''),
    [page, turn] = useState(1)
  const [range, change] = useState('all')
  const query = useSearch()
  const filter = new URLSearchParams({
    status,
    project: inAdmin ? project : s.project,
    mine: inAdmin ? '0' : '1',
    method,
    range,
    q: query.term,
    page: String(page),
  })
  const { data, error, reload } = useLoad<Orders>('finance/orders?' + filter, epoch)
  const names = options(s.projects)
  return (
    <Box
      title={inAdmin ? '全站充值申请' : '我的充值记录'}
      sub={inAdmin ? '按项目核对线下转账与支付订单' : '查看原订单、跟进支付状态或撤销未审核申请'}
      action={
        <Select
          label="申请状态"
          options={{
            '': '全部状态',
            ...(inAdmin ? { open: '待处理', recovery: '恢复待核' } : {}),
            ...decisions,
          }}
          value={status}
          onChange={(v) => {
            choose(v)
            turn(1)
          }}
        />
      }
    >
      <div className="fin-toolbar fin-inset">
        <SearchBox
          value={query.raw}
          onChange={(v) => {
            query.set(v)
            turn(1)
          }}
          placeholder={inAdmin ? '搜索订单号、申请人或备注' : '搜索订单号或备注'}
        />
        {inAdmin && (
          <Select
            label="申请项目"
            options={{ '': '全部项目', ...names }}
            value={project}
            onChange={(v) => {
              select(v)
              turn(1)
            }}
          />
        )}
        <Select
          label="充值渠道"
          value={method}
          options={{ '': '全部渠道', ...methods }}
          onChange={(v) => {
            pick(v)
            turn(1)
          }}
        />
        <Select
          label="申请时间"
          value={range}
          options={{
            all: '全部时间',
            today: '今天',
            '7d': '近 7 天',
            '30d': '近 30 天',
            month: '本月',
            previous: '上月',
          }}
          onChange={(v) => {
            change(v)
            turn(1)
          }}
        />
      </div>
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : (
        <>
          {data.rows.length ? (
            <Table
              columns={[inAdmin ? '申请人 / 项目' : '订单号', '申请时间', '渠道', '金额', '状态', '操作']}
            >
              {data.rows.map((d) => (
                <tr key={d.id}>
                  <td>
                    {inAdmin ? (
                      <div className="fin-cell">
                        <b>{d.applicantName}</b>
                        <small>{names[d.project] || d.project}</small>
                      </div>
                    ) : (
                      <span className="fin-clip" title={d.id}>
                        {d.id}
                      </span>
                    )}
                  </td>
                  <td>{stamp(d.created, true)}</td>
                  <td>{methods[d.method]}</td>
                  <td>
                    <b>{precise(d.amount)}</b>
                    {!!d.price && (
                      <small>
                        {d.paid != null
                          ? '实付 ' + charge(d.paid, d.paidCurrency)
                          : '标价 ' + charge(d.price, d.currency)}
                      </small>
                    )}
                  </td>
                  <td>
                    <Label
                      tone={
                        d.openCases
                          ? 'orange'
                          : d.status === 'settled'
                            ? 'green'
                            : ['pending', 'review'].includes(d.status)
                              ? 'orange'
                              : 'muted'
                      }
                    >
                      {d.openCases ? '待核对' : d.recovery ? '恢复待核' : decisions[d.status] || d.status}
                    </Label>
                  </td>
                  <td>
                    <B size="sm" variant="ghost" onClick={() => pop('deposit', d.id)}>
                      {inAdmin &&
                      (d.openCases || ['pending', 'review'].includes(d.status)) &&
                      !d.requiresOther
                        ? '核对'
                        : '查看'}
                    </B>
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty
              icon={ClipboardList}
              title={status === 'open' ? '暂无待处理的充值' : '暂无符合条件的充值记录'}
            />
          )}
          <Pages page={page} more={data.more} change={turn} count={data.rows.length} />
        </>
      )}
    </Box>
  )
}

export function Deposit() {
  const { s, popup, dismiss, inAdmin, epoch, readOnly } = useSite()
  const { data, error, reload } = useLoad<Orders>(
    popup?.id ? 'finance/orders?id=' + encodeURIComponent(popup.id) + (inAdmin ? '' : '&mine=1') : null,
    epoch,
  )
  const order = data?.rows[0]
  const [key] = useState(intent)
  const [checked, confirm] = useState('')
  const confirmed = !!order && (!order.recovery || (inAdmin && checked === order.id))
  const [status, select] = useState(inAdmin ? 'settled' : 'cancelled')
  const { run, busy, error: failed } = useAction()
  return (
    <Overlay
      title="充值记录"
      width={516}
      close={() => {
        if (!busy) dismiss()
      }}
    >
      {order ? (
        <div className="stack">
          <div className="fin-order-id">
            <code>{order.id}</code>
            <CopyButton text={order.id} desc="复制订单号" />
          </div>
          <Pair k="申请人" v={order.applicantName} />
          <Pair k="入账项目" v={options(s.projects)[order.project] || order.project} />
          <Pair k={order.price ? '档位合计 · USD' : '申请金额'} v={precise(order.amount)} />
          <Pair k="申请时间" v={stamp(order.created, true)} />
          <Pair
            k="当前状态"
            v={(decisions[order.status] || order.status) + (order.openCases ? ' · 待核对' : '')}
          />
          <Pair k="支付渠道" v={methods[order.method]} />
          {order.recovery && !order.openCases && !order.method.startsWith('epay') && (
            <>
              <Hint tone="orange">
                {inAdmin
                  ? '这笔订单来自已恢复的备份。请先核对商户收款、退款与旧站流水，确认没有另行补款。渠道确认支付成功后将按原单入账。'
                  : '恢复期间已暂停自动入账。如果已付款，请复制订单号交给管理员核对，请勿重复支付。'}
              </Hint>
              {inAdmin && !readOnly && (
                <label className="row">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => confirm(e.target.checked ? order.id : '')}
                  />
                  已核实原单，确认按 {precise(order.amount)} 核对入账
                </label>
              )}
            </>
          )}
          {order.method.startsWith('epay') ? (
            <Suspense fallback={<p role="status">正在加载付款详情…</p>}>
              <EPayReceipt order={order} refresh={reload} />
            </Suspense>
          ) : order.method.startsWith('creem') ? (
            <Suspense fallback={<p role="status">正在加载付款详情…</p>}>
              <CreemReceipt order={order} refresh={reload} confirmed={confirmed} />
            </Suspense>
          ) : order.method === 'manual' ? (
            <div className="live-block">
              <b>到账依据</b>
              <p>{order.note}</p>
            </div>
          ) : (
            !readOnly &&
            (inAdmin || !order.recovery) &&
            ['checkout', 'review'].includes(order.status) && (
              <SyncPayment order={order} refresh={reload} confirmed={confirmed} />
            )
          )}
          {order.decision && <Pair k="处理说明" v={order.decision} />}
          {order.status === 'pending' &&
            !readOnly &&
            (inAdmin && order.requiresOther ? (
              <Hint tone="orange">这笔申请由你发起，已达到双人复核门槛。请交由另一位管理员核对到账。</Hint>
            ) : (
              <Form
                busy={busy}
                submit={
                  status === 'settled'
                    ? '确认入账 ' + precise(order.amount)
                    : status === 'declined'
                      ? '拒绝申请'
                      : '撤销申请'
                }
                onSubmit={(f) =>
                  void run(async () => {
                    await api('deposits/decide', {
                      id: order.id,
                      project: order.project,
                      expected: order.amount,
                      status,
                      decision: f.get('decision'),
                      intent: key,
                      ...(status === 'settled' ? { reference: f.get('reference') } : {}),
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
                        disabled={busy}
                        options={{ settled: '核对通过，入账', declined: '拒绝申请' }}
                      />
                    </Field>
                    <Input label="核对说明" name="decision" required maxLength={240} />
                    {status === 'settled' && <Reference />}
                  </>
                )}
                {failed && (
                  <p role="alert" className="fin-error">
                    {failed}
                  </p>
                )}
              </Form>
            ))}
        </div>
      ) : data ? (
        <Empty title="未找到该订单" detail="请核对登录账号和充值记录。" />
      ) : (
        <LoadState error={error} retry={reload} />
      )}
    </Overlay>
  )
}
function SyncPayment({
  order,
  refresh,
  confirmed,
}: {
  order: Deposit
  refresh: () => void
  confirmed: boolean
}) {
  const { busy, run } = useAction(),
    [resume, set] = useState(''),
    [checkout, setCheckout] = useState('')
  return (
    <>
      {!order.recovery && <Hint>支付结果以服务端核对为准。状态未更新时请先查询原订单，避免重复支付。</Hint>}
      {order.recovery && !order.hasCheckout && (
        <Input
          label="Stripe 支付页编号"
          v={checkout}
          change={setCheckout}
          placeholder="cs_…"
          hint="请在商户后台核对订单号并填写原支付页编号，不会创建新支付页。"
        />
      )}
      <B
        disabled={!confirmed || (!!order.recovery && !order.hasCheckout && !checkout.trim())}
        busy={busy}
        variant="border"
        onClick={() =>
          void run(async () => {
            set('')
            const info = await api<Checkout>('checkout/sync', {
              id: order.id,
              ...(order.recovery
                ? { confirmRecovery: confirmed, expected: order.amount, checkout: checkout.trim() }
                : {}),
            })
            if (info.url && new URL(info.url).origin === 'https://checkout.stripe.com') set(info.url)
            refresh()
          }, '已核对支付状态')
        }
      >
        {order.recovery ? '向渠道核实并入账' : '核对支付状态'}
      </B>
      {resume && (
        <B end={ArrowUpRight} onClick={() => location.assign(resume)}>
          继续原订单支付
        </B>
      )}
    </>
  )
}
