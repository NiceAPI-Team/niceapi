import { useState } from 'react'
import { ArrowRight, ChevronRight, Settings2, ShieldCheck } from 'lucide-react'
import { api, useAction, useLoad, useSite } from './brain'
import { Form, Input, LoadState } from './common'
import { decimal, options, stamp } from './data'
import { B, Box, Empty, Field, Hint, Label, Overlay, Pair, SearchBox, Seg, Select } from './ui'
import { Table } from './access'
import { Pages, Reference, intent, nano, precise, useSearch } from './finance-tools'

type Rule = {
  threshold: number | null
  version: number
  pending?: { name: string; proposer: string; threshold: number | null; at: number }
}
type Meta = { viewer: string; policy: Rule; admins: number }
type Adjustment = {
  actor: string
  id: string
  project: string
  amount: number
  available: number
  version: number
  direction: 'credit' | 'debit'
  status: keyof typeof statusNames
  created: number
  updated: number
  note: string
  hasReference: boolean
  decision?: string
  requester: string
  reviewer?: string
}
type Data = Meta & { rows: Adjustment[]; pending: number; more: boolean }
const statusNames = { pending: '待复核', settled: '已入账', cancelled: '已撤销', declined: '已拒绝' }
const policyText = (min: number | null) => (min ? '单笔满 ' + precise(min) + ' 需双人复核' : '未启用双人复核')
const signed = (item: Adjustment) => (item.direction === 'credit' ? item.amount : -item.amount)

function BalanceChange({ available, delta }: { available: number; delta: number }) {
  return (
    <div className="fin-change">
      <div>
        <small>当前可用</small>
        <b>{precise(available)}</b>
      </div>
      <ArrowRight size={19} />
      <div>
        <small>入账后可用</small>
        <b>{precise(BigInt(available) + BigInt(delta))}</b>
      </div>
    </div>
  )
}

export function Adjust() {
  const { epoch, current, dismiss, note } = useSite()
  const { data, error, reload } = useLoad<Meta>('finance/adjustments?meta=1', epoch)
  const { busy, run, error: failed } = useAction()
  const [key] = useState(intent)
  const [direction, select] = useState('credit'),
    [amount, change] = useState(''),
    [basis, setBasis] = useState(''),
    [reference, setRef] = useState('')
  const [check, review] = useState<{
    project: string
    version: number
    policyVersion: number
    available: number
    approval: boolean
  } | null>(null)
  const value = nano(amount)
  const delta = Number(value || 0n) * (direction === 'credit' ? 1 : -1)
  const own = current?.wallet
  const min = data?.policy.threshold
  const approval = !!min && Math.abs(delta) >= min
  const insufficient = own && (own.available + delta < 0 || own.balance + delta > 1e15)
  if (!own || !current)
    return (
      <Overlay title="调整余额">
        <Hint>请先启用项目钱包。</Hint>
      </Overlay>
    )
  return (
    <Overlay
      title={check ? '核对余额调整' : '调整余额'}
      subtitle={current.name}
      width={530}
      back={check && !busy ? () => review(null) : undefined}
      close={() => {
        if (!busy) dismiss()
      }}
    >
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : check ? (
        <Form
          submit={
            check.approval ? '提交复核' : '确认' + (delta > 0 ? '增加 ' : '扣减 ') + precise(Math.abs(delta))
          }
          busy={busy}
          secondary={
            <B variant="border" disabled={busy} onClick={() => review(null)}>
              返回修改
            </B>
          }
          onSubmit={() =>
            void run(async () => {
              const response = await api<{ status: Adjustment['status']; repeated: boolean }>('adjust', {
                project: check.project,
                version: check.version,
                policyVersion: check.policyVersion,
                amount,
                direction,
                intent: key,
                note: basis,
                reference,
              })
              dismiss()
              note(
                (response.repeated ? '已找到原单 · ' : '') +
                  (response.status === 'pending'
                    ? '已提交，请另一位管理员复核'
                    : statusNames[response.status]),
              )
            })
          }
        >
          <Pair k="项目" v={current.name} />
          <Pair
            k="调整金额"
            v={
              <b className={delta > 0 ? 'fin-in' : 'fin-out'}>
                {delta > 0 ? '+' : ''}
                {precise(delta)}
              </b>
            }
          />
          <BalanceChange available={check.available} delta={delta} />
          <Pair k="调整依据" v={basis} />
          {reference && <Pair k="外部流水号" v={reference} />}
          <Hint tone={check.approval ? 'blue' : 'orange'}>
            {check.approval
              ? '本次达到双人复核金额。另一位管理员确认后余额才会变更。'
              : '确认后立即入账，操作将记入审计日志。'}
          </Hint>
          {failed && (
            <p className="fin-error" role="alert">
              {failed} 连接中断时可直接重试同一笔调整。
            </p>
          )}
        </Form>
      ) : (
        <Form
          disabled={!value || !!insufficient || !basis.trim() || (approval && data.admins < 2)}
          submit="核对调整"
          onSubmit={() =>
            review({
              project: current.id,
              version: own.version,
              policyVersion: data.policy.version,
              available: own.available,
              approval,
            })
          }
        >
          <Seg
            name="调整方向"
            value={direction}
            options={{ credit: '增加余额', debit: '扣减余额' }}
            onChange={select}
          />
          <Input
            label="调整金额 · USD"
            inputMode="decimal"
            v={amount}
            change={change}
            placeholder="0.00"
            required
            hint={
              amount && !value
                ? '请输入大于 0 的金额，最多 9 位小数，上限为 100 万美元。'
                : policyText(min ?? null)
            }
          />
          {value ? (
            <BalanceChange available={own.available} delta={delta} />
          ) : (
            <Pair k="当前可用" v={precise(own.available)} />
          )}
          {insufficient && (
            <p className="fin-error">{delta < 0 ? '扣减不能超过可用余额。' : '入账后将超过钱包上限。'}</p>
          )}
          {approval && data.admins < 2 && <Hint tone="orange">需要另一位在用管理员才能提交复核。</Hint>}
          <Input
            label="调整依据"
            v={basis}
            change={setBasis}
            placeholder="简述原因，便于核对"
            maxLength={240}
            required
          />
          <Reference value={reference} change={setRef} />
        </Form>
      )}
    </Overlay>
  )
}

function Policy({ data, close }: { data: Meta; close: () => void }) {
  const { busy, run, error } = useAction()
  const { version, threshold, pending } = data.policy
  const [mode, set] = useState('on'),
    [amount, change] = useState(decimal(threshold))
  const target = mode === 'on' ? nano(amount) : null
  const action = (action: string) =>
    void run(
      async () => {
        await api('finance/policy', {
          version,
          action,
          ...(action === 'propose' ? { threshold: mode === 'on' ? amount : null } : {}),
        })
        close()
      },
      action === 'discard'
        ? '变更已撤销'
        : action === 'propose' && threshold
          ? '已提交变更，等待另一位管理员确认'
          : '复核设置已更新',
    )
  const mine = pending?.proposer === data.viewer
  return (
    <Overlay
      title="双人复核"
      subtitle="适用于全站项目"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="stack">
        <Pair k="当前策略" v={policyText(threshold)} />
        <Hint>
          达到门槛的手动增减款，需要另一位管理员确认。管理员也不能批准自己达到门槛的线下充值申请。在线支付和兑换码按原流程入账。
        </Hint>
        {pending ? (
          <div className="stack">
            <Pair k="变更提议" v={pending.threshold ? policyText(pending.threshold) : '关闭双人复核'} />
            <Pair k="发起人" v={pending.name + ' · ' + stamp(pending.at, true)} />
            {mine && <Hint>请另一位管理员在这里确认变更。确认前继续执行原策略。</Hint>}
            <div className="fin-actions">
              {!mine && (
                <B busy={busy} onClick={() => action('approve')}>
                  批准策略变更
                </B>
              )}
              <B variant="border" disabled={busy} onClick={() => action('discard')}>
                {mine ? '撤回提议' : '拒绝变更'}
              </B>
            </div>
          </div>
        ) : (
          <Form
            busy={busy}
            submit={threshold ? '提交变更申请' : '启用双人复核'}
            disabled={mode === 'on' && (!target || Number(target) === threshold || data.admins < 2)}
            onSubmit={() => action('propose')}
          >
            {!!threshold && (
              <Seg
                value={mode}
                onChange={set}
                options={{ on: '修改门槛', off: '关闭复核' }}
                name="变更方式"
              />
            )}
            {mode === 'on' && (
              <Input
                label="单笔门槛 · USD"
                required
                inputMode="decimal"
                placeholder="例如 100"
                v={amount}
                change={change}
                hint={data.admins < 2 ? '至少需要两位在用管理员。' : '含门槛金额本身。'}
              />
            )}
            {!!threshold && (
              <Hint tone="orange">调整或关闭复核要由另一位管理员确认。已提交的调整仍须逐笔处理。</Hint>
            )}
          </Form>
        )}
        {error && (
          <p role="alert" className="fin-error">
            {error}
          </p>
        )}
      </div>
    </Overlay>
  )
}

function Review({ row, mine, close }: { row: Adjustment; mine: boolean; close: () => void }) {
  const { s } = useSite()
  const { busy, run, error } = useAction()
  const [status, select] = useState(mine ? 'cancelled' : 'settled')
  const delta = signed(row)
  const pending = row.status === 'pending'
  return (
    <Overlay
      title={pending && !mine ? '复核余额调整' : '调整详情'}
      subtitle={row.id}
      width={540}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="stack">
        <Pair k="项目" v={options(s.projects)[row.project] || row.project} />
        <Pair
          k="调整金额"
          v={
            <b className={delta > 0 ? 'fin-in' : 'fin-out'}>
              {delta > 0 ? '+' : ''}
              {precise(delta)}
            </b>
          }
        />
        {pending && <BalanceChange available={row.available} delta={delta} />}
        <Pair k="申请人" v={row.requester + ' · ' + stamp(row.created, true)} />
        <Pair k="调整依据" v={row.note} />
        <Pair k="外部流水号" v={row.hasReference ? '已登记查重摘要' : '未登记'} />
        {pending ? (
          <Form
            submit={mine ? '确认撤销' : status === 'settled' ? '确认入账' : '拒绝调整'}
            busy={busy}
            onSubmit={(f) =>
              void run(async () => {
                await api('finance/decide', {
                  id: row.id,
                  project: row.project,
                  expected: row.amount,
                  version: row.version,
                  direction: row.direction,
                  status,
                  decision: f.get('decision'),
                })
                close()
              }, '复核记录已更新')
            }
          >
            {mine ? (
              <Hint>此笔由你发起。可等待其他管理员复核，或填写原因撤销。</Hint>
            ) : (
              <Field label="复核决定">
                <Select
                  label="复核决定"
                  value={status}
                  onChange={select}
                  options={{ settled: '核对通过，入账', declined: '拒绝调整' }}
                />
              </Field>
            )}
            <Input label={mine ? '撤销原因' : '核对说明'} name="decision" required maxLength={240} />
            {error && (
              <p role="alert" className="fin-error">
                {error} 返回列表可刷新余额。
              </p>
            )}
          </Form>
        ) : (
          <>
            <Pair k="处理状态" v={statusNames[row.status] + ' · ' + stamp(row.updated, true)} />
            {row.reviewer && <Pair k="操作人" v={row.reviewer} />}
            {row.decision && <Pair k="说明" v={row.decision} />}
          </>
        )}
      </div>
    </Overlay>
  )
}

export function Approvals() {
  const { s, epoch } = useSite()
  const [project, select] = useState(''),
    [status, choose] = useState(''),
    [page, turn] = useState(1)
  const [configure, settings] = useState(false),
    [focused, focus] = useState<Adjustment>()
  const query = useSearch()
  const params = new URLSearchParams({ project, status, q: query.term, page: String(page) })
  const { data, error, reload } = useLoad<Data>('finance/adjustments?' + params, epoch)
  const names = options(s.projects)
  return (
    <Box
      title="余额调整与复核"
      sub={
        data ? policyText(data.policy.threshold) + ' · 待复核 ' + data.pending + ' 笔' : '按项目核对人工调整'
      }
      action={
        <B variant="border" icon={Settings2} onClick={() => settings(true)} disabled={!data}>
          {data?.policy.pending ? '复核策略待确认' : '复核设置'}
        </B>
      }
    >
      <div className="fin-toolbar fin-inset">
        <SearchBox
          value={query.raw}
          placeholder="搜索单号、说明或经办人"
          onChange={(v) => {
            query.set(v)
            turn(1)
          }}
        />
        <Select
          label="调整项目"
          value={project}
          options={{ '': '全部项目', ...names }}
          onChange={(v) => {
            select(v)
            turn(1)
          }}
        />
        <Select
          label="复核状态"
          value={status}
          options={{ '': '全部状态', ...statusNames }}
          onChange={(v) => {
            choose(v)
            turn(1)
          }}
        />
      </div>
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : (
        <>
          {data.rows.length ? (
            <Table columns={['项目 / 发起人', '调整金额', '依据', '提交时间', '状态', '处理']}>
              {data.rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <div className="fin-cell">
                      <b>{names[r.project] || r.project}</b>
                      <small>{r.requester}</small>
                    </div>
                  </td>
                  <td>
                    <b className={signed(r) > 0 ? 'fin-in' : 'fin-out'}>
                      {signed(r) > 0 ? '+' : ''}
                      {precise(signed(r))}
                    </b>
                  </td>
                  <td>
                    <span title={r.note} className="fin-clip">
                      {r.note}
                    </span>
                  </td>
                  <td>{stamp(r.created, true)}</td>
                  <td>
                    <Label
                      tone={r.status === 'pending' ? 'orange' : r.status === 'settled' ? 'green' : 'muted'}
                    >
                      {statusNames[r.status]}
                    </Label>
                  </td>
                  <td>
                    <B size="sm" variant="ghost" end={ChevronRight} onClick={() => focus(r)}>
                      {r.status === 'pending' && r.actor !== data.viewer ? '复核' : '查看'}
                    </B>
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty
              icon={ShieldCheck}
              title={status === 'pending' ? '暂无待复核调整' : '暂无符合条件的调整'}
              detail="在项目钱包调整余额后，可在这里查询记录。"
            />
          )}
          <Pages page={page} more={data.more} count={data.rows.length} change={turn} />
          {focused && (
            <Review
              row={focused}
              mine={focused.actor === data.viewer}
              close={() => {
                focus(undefined)
                reload()
              }}
            />
          )}
          {configure && (
            <Policy
              data={data}
              close={() => {
                settings(false)
                reload()
              }}
            />
          )}
        </>
      )}
    </Box>
  )
}
