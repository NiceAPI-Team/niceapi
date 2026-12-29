import { useEffect, useRef, useState } from 'react'
import { Ban, Check, Copy, Download, Plus, Ticket, ShieldCheck, RefreshCw } from 'lucide-react'
import { api, useAction, useLoad, useSite } from './brain'
import { Form, Input, LoadState } from './common'
import { options, stamp } from './data'
import { B, Empty, Field, Hint, Label, Overlay, Pair, SearchBox, Select, cx } from './ui'
import { Table } from './access'
import { Pages, intent, nano, precise, useSearch } from './finance-tools'

const names = { available: '可使用', claimed: '已兑换', revoked: '已作废', expired: '已过期' }
type Status = keyof typeof names
type Code = {
  id: string
  prefix: string
  amount: number
  project?: string
  target?: string
  created: number
  expires: number
  claimed?: number
  claimant?: string
  revoked?: number
  batch?: string
  label?: string
  status: Status
}
type Batch = {
  id: string
  label: string
  project?: string
  amount: number
  count: number
  claimed: number
  available: number
  expires: number
  created: number
  actor: string
}
type Vouchers = {
  rows: Code[]
  counts: { status: Status; n: number }[]
  batches: Batch[]
  more: boolean
}
type Result = {
  batch: string
  codes: { id: string; token: string }[]
  expires: number
  repeated?: boolean
}
type Removal = {
  expectedCount: number
  expectedNano: string
  ids?: string[]
  batch?: string
  name: string
}
const batchName = (b: Batch) => (b.label || '未命名批次') + ' · ' + b.id.slice(-7)
const projectName = (names: Record<string, string>, id?: string) => (id ? names[id] || id : '不限项目')
const cleanSearch = (text: string) => text.replace(/nv_[a-zA-Z0-9_-]{7,}/gi, (token) => token.slice(0, 9))

function Receipt({ result, done }: { result: Result; done: () => void }) {
  const { note } = useSite()
  const [saved, setSaved] = useState(false),
    [warning, warn] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const codes = result.codes.map((v) => v.token).join('\n')
  const guard = !saved && !!codes
  useEffect(() => {
    if (!guard) return
    function remind(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', remind)
    return () => window.removeEventListener('beforeunload', remind)
  }, [guard])
  const finish = () => (guard ? warn(true) : done())
  const mark = () => {
    setSaved(true)
    warn(false)
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([codes + '\n'], { type: 'text/plain;charset=utf-8' }))
    const a = document.createElement('a')
    a.download = 'niceapi-' + result.batch + '.txt'
    a.href = url
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
    mark()
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes)
      note('已复制 ' + result.codes.length + ' 个兑换码')
      mark()
    } catch {
      field.current?.focus()
      field.current?.select()
      note('请手动复制选中的内容，或用下载按钮保存。', true)
    }
  }
  return (
    <Overlay
      title={codes ? '已生成 ' + result.codes.length + ' 个兑换码' : '这批兑换码已生成'}
      width={660}
      close={finish}
    >
      <div className="stack">
        <Pair k="批次编号" v={result.batch} />
        <Pair k="有效期至" v={stamp(result.expires, true)} />
        {codes ? (
          <>
            <Hint tone="orange">原文只展示这一次。请妥善保存，避免把兑换码发到公开渠道。</Hint>
            <textarea
              ref={field}
              aria-label="本次生成的兑换码"
              readOnly
              spellCheck={false}
              className="entry fin-secrets"
              rows={Math.min(8, Math.max(2, result.codes.length))}
              value={codes}
              wrap="off"
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="fin-actions">
              <B icon={Download} onClick={download}>
                下载 TXT
              </B>
              <B variant="border" icon={Copy} onClick={copy}>
                复制全部
              </B>
              <B variant="ghost" onClick={finish}>
                查看批次
              </B>
            </div>
            {warning && (
              <div className="fin-caution" role="alert">
                <p>离开后将无法再次查看原文。确定已保存吗？</p>
                <div className="fin-actions">
                  <B variant="dangerSoft" size="sm" onClick={done}>
                    仍然离开
                  </B>
                  <B variant="border" size="sm" onClick={() => warn(false)}>
                    继续保存
                  </B>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <Hint tone="orange">
              上次提交已成功，重试未增加数量。原文无法重新显示。若未保存，可以先作废这批未使用的兑换码，再重新生成。
            </Hint>
            <B onClick={done}>查看批次</B>
          </>
        )}
      </div>
    </Overlay>
  )
}

function Issue({ back, show }: { back: () => void; show: (r: Result) => void }) {
  const { s, dismiss } = useSite()
  const wallets = s.projects.filter((p) => p.rules.prepaid)
  const [project, select] = useState(
    wallets.some((p) => p.id === s.project) ? s.project : wallets[0]?.id || '',
  )
  const [amount, change] = useState(''),
    [count, size] = useState('1'),
    [days, setDays] = useState('30')
  const [id] = useState(intent)
  const { busy, run, error } = useAction()
  const amountNano = nano(amount)
  const valid =
    !!amountNano &&
    Number.isInteger(+count) &&
    +count >= 1 &&
    +count <= 100 &&
    Number.isInteger(+days) &&
    +days >= 1 &&
    +days <= 365
  return (
    <Overlay
      title="发行兑换码"
      width={560}
      back={busy ? undefined : back}
      close={() => {
        if (!busy) dismiss()
      }}
    >
      <Form
        busy={busy}
        disabled={!valid}
        submit={'确认发行 ' + (valid ? count + ' 个' : '')}
        onSubmit={(form) =>
          void run(
            async () => {
              const label = String(form.get('label') || '').trim()
              const result = await api<Result>('vouchers', {
                project: project || null,
                count: +count,
                amount,
                days: +days,
                intent: id,
                ...(label ? { label } : {}),
              })
              show(result)
            },
            '',
            false,
          )
        }
      >
        <Input
          name="label"
          label="批次名称（可选）"
          maxLength={60}
          placeholder="例如，开发者体验活动"
          disabled={busy}
        />
        <Field label="可兑换项目">
          <Select
            label="可兑换项目"
            options={{ ...options(wallets), '': '任意预付费项目' }}
            value={project}
            onChange={select}
            disabled={busy}
          />
        </Field>
        <Input
          label="单张金额 · USD"
          v={amount}
          change={change}
          inputMode="decimal"
          placeholder="0.00"
          required
          disabled={busy}
          hint={amount && !amountNano ? '金额须大于 0，不超过 100 万美元，最多 9 位小数。' : undefined}
        />
        <div className="live-fields">
          <Input
            label="数量"
            type="number"
            min={1}
            max={100}
            required
            v={count}
            change={size}
            disabled={busy}
          />
          <Input
            label="有效期 · 天"
            type="number"
            min={1}
            max={365}
            required
            v={days}
            change={setDays}
            disabled={busy}
          />
        </div>
        <div className="fin-sum">
          <span>全部兑换后合计入账</span>
          <strong>{valid && amountNano ? precise(amountNano * BigInt(+count)) : '—'}</strong>
        </div>
        <Hint>一次最多发行 100 个。生成后请立即下载，离开后只能查看编号和使用情况。</Hint>
        {error && (
          <p className="fin-error" role="alert">
            {error} 如连接中断，请在这里重试以免重复发行。
          </p>
        )}
      </Form>
    </Overlay>
  )
}

function Revoke({ remove, back, done }: { remove: Removal; back: () => void; done: () => void }) {
  const { busy, run, error } = useAction()
  const [key] = useState(intent)
  const { dismiss } = useSite()
  return (
    <Overlay
      title="确认作废兑换码"
      back={busy ? undefined : back}
      close={() => {
        if (!busy) dismiss()
      }}
    >
      <Form
        busy={busy}
        submit="确认作废"
        onSubmit={(f) =>
          void run(
            async () => {
              await api('finance/void', {
                batch: remove.batch,
                ids: remove.ids,
                expectedCount: remove.expectedCount,
                expectedNano: remove.expectedNano,
                reason: f.get('reason'),
                intent: key,
              })
              done()
            },
            '已作废 ' + remove.expectedCount + ' 个兑换码',
            false,
          )
        }
      >
        <Pair k="作废范围" v={remove.name} />
        <Pair k="未使用数量" v={remove.expectedCount + ' 个'} />
        <Pair k="合计面额" v={precise(remove.expectedNano)} />
        <Hint tone="orange">
          {remove.batch
            ? '将作废整个批次中所有仍可使用的兑换码，包括其他页的记录。'
            : '将作废已勾选的兑换码。'}
          已兑换的余额不受影响，此操作无法撤销。
        </Hint>
        <Input label="作废原因" name="reason" maxLength={160} required />
        {error && (
          <p className="fin-error" role="alert">
            {error} 若期间有兑换，请返回重新勾选。
          </p>
        )}
      </Form>
    </Overlay>
  )
}

export function Voucher() {
  const { s, epoch } = useSite()
  const projects = options(s.projects)
  const [project, choose] = useState(''),
    [status, setStatus] = useState(''),
    [batch, setBatch] = useState('')
  const [page, turn] = useState(1),
    [ticked, tick] = useState<string[]>([])
  const [issue, create] = useState(false),
    [result, receive] = useState<Result>(),
    [remove, revoke] = useState<Removal>()
  const query = useSearch()
  const url = new URLSearchParams({ project, status, batch, page: String(page), q: query.term })
  const { data, error, reload } = useLoad<Vouchers>(
    !result && !issue ? 'finance/vouchers?' + url : null,
    epoch,
  )
  const reset = (p = 1) => {
    turn(p)
    tick([])
  }
  const clear = () => {
    query.set('')
    choose('')
    setBatch('')
    setStatus('')
    reset()
  }
  const view = (key: string) => {
    clear()
    setBatch(key)
    receive(undefined)
    create(false)
    reload()
  }
  if (result) return <Receipt result={result} done={() => view(result.batch)} />
  if (issue) return <Issue back={() => create(false)} show={receive} />
  if (remove)
    return (
      <Revoke
        remove={remove}
        back={() => {
          revoke(undefined)
          reset(page)
          reload()
        }}
        done={() => {
          revoke(undefined)
          reset()
          reload()
        }}
      />
    )
  const selection = data?.rows.filter((c) => c.status === 'available' && ticked.includes(c.id)) || []
  const available = data?.rows.filter((c) => c.status === 'available') || []
  const all = available.length > 0 && selection.length === available.length
  const eligible = data?.batches.find((b) => b.id === batch)
  const batches = Object.fromEntries((data?.batches || []).map((b) => [b.id, batchName(b)]))
  const count = (state: string) =>
    data?.counts.reduce((n, c) => n + (!state || state === c.status ? c.n : 0), 0)
  const subtotal = selection.reduce((sum, c) => sum + BigInt(c.amount), 0n).toString()
  return (
    <Overlay title="兑换码" subtitle="发行记录与兑换情况" width={1060} className="fin-vouchers">
      <div className="fin-toolbar">
        <SearchBox
          value={query.raw}
          onChange={(v) => {
            query.set(cleanSearch(v))
            reset()
          }}
          placeholder="搜索前缀、批次或兑换人"
        />
        <Select
          label="可兑换项目"
          value={project}
          onChange={(v) => {
            choose(v)
            setBatch('')
            reset()
          }}
          options={{ '': '全部项目', '*': '不限项目', ...projects }}
        />
        <Select
          label="批次筛选"
          value={batch}
          onChange={(v) => {
            setBatch(v)
            reset()
          }}
          options={{ '': '全部批次', ...batches, legacy: '早期单独发行' }}
        />
        <B icon={Plus} onClick={() => create(true)}>
          发行兑换码
        </B>
      </div>
      <div className="fin-metrics" role="group" aria-label="按兑换状态筛选">
        {Object.entries({ '': '全部', ...names }).map(([k, v]) => (
          <button
            key={k}
            type="button"
            aria-pressed={status === k}
            onClick={() => {
              setStatus(k)
              reset()
            }}
          >
            <span>{v}</span>
            <b>{count(k)?.toLocaleString() ?? '—'}</b>
          </button>
        ))}
      </div>
      {eligible && (
        <div className="fin-batch">
          <ShieldCheck size={20} />
          <div>
            <b>{batchName(eligible)}</b>
            <small>
              {eligible.actor} · {stamp(eligible.created, true)} 发行 · 已兑换 {eligible.claimed} /{' '}
              {eligible.count}
            </small>
          </div>
          <B
            variant="dangerSoft"
            size="sm"
            disabled={!eligible.available || query.typing}
            onClick={() =>
              revoke({
                name: batchName(eligible),
                batch: eligible.id,
                expectedCount: eligible.available,
                expectedNano: String(BigInt(eligible.amount) * BigInt(eligible.available)),
              })
            }
          >
            作废整批未用（{eligible.available}）
          </B>
        </div>
      )}
      <div className="fin-pick">
        <button
          className="fin-check"
          type="button"
          disabled={!available.length || query.typing}
          onClick={() => tick(all ? [] : available.map((v) => v.id))}
          aria-pressed={all}
        >
          <span>{all ? <Check size={13} /> : selection.length ? '−' : ''}</span>本页可用
        </button>
        {selection.length > 0 ? (
          <>
            <small>
              已选 {selection.length} 个 · {precise(subtotal)}
            </small>
            <B
              variant="dangerSoft"
              icon={Ban}
              size="sm"
              disabled={query.typing}
              onClick={() =>
                revoke({
                  name: '本页勾选',
                  ids: selection.map((c) => c.id),
                  expectedCount: selection.length,
                  expectedNano: subtotal,
                })
              }
            >
              作废所选
            </B>
          </>
        ) : (
          <small>选择仍可使用的兑换码，可批量作废</small>
        )}
        <B
          variant="ghost"
          size="sm"
          icon={RefreshCw}
          onClick={() => {
            reset(page)
            reload()
          }}
        >
          刷新
        </B>
      </div>
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : (
        <>
          {data.rows.length ? (
            <Table columns={['兑换码前缀', '批次', '适用项目', '面额', '状态', '兑换人 / 到期时间']}>
              {data.rows.map((c) => (
                <tr key={c.id} className={cx(ticked.includes(c.id) && 'fin-active')}>
                  <td>
                    <label className="fin-code">
                      <input
                        type="checkbox"
                        aria-label={'选择 ' + c.prefix}
                        disabled={c.status !== 'available' || query.typing}
                        checked={ticked.includes(c.id)}
                        onChange={(e) =>
                          tick(e.target.checked ? [...ticked, c.id] : ticked.filter((x) => x !== c.id))
                        }
                      />
                      <code>{c.prefix}…</code>
                    </label>
                  </td>
                  <td>
                    {c.batch ? (
                      <button
                        type="button"
                        className="fin-link"
                        title={c.batch}
                        onClick={() => view(c.batch!)}
                      >
                        {c.label || c.batch.slice(-7)}
                      </button>
                    ) : (
                      '单独发行'
                    )}
                  </td>
                  <td>
                    <span className="fin-clip">{projectName(projects, c.project)}</span>
                  </td>
                  <td>{precise(c.amount)}</td>
                  <td>
                    <Label
                      tone={c.status === 'claimed' ? 'green' : c.status === 'available' ? 'blue' : 'muted'}
                    >
                      {names[c.status]}
                    </Label>
                  </td>
                  <td>
                    {c.claimed ? (
                      <div className="fin-cell">
                        <b>
                          {c.claimant} · {projectName(projects, c.target)}
                        </b>
                        <small>{stamp(c.claimed, true)} 兑换</small>
                      </div>
                    ) : c.revoked ? (
                      stamp(c.revoked, true) + ' 作废'
                    ) : (
                      stamp(c.expires, true)
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty
              icon={Ticket}
              title="没有符合条件的兑换码"
              action={
                project || batch || query.term || status ? (
                  <B variant="border" onClick={clear}>
                    清除筛选
                  </B>
                ) : undefined
              }
            />
          )}
          <Pages page={page} more={data.more} count={data.rows.length} change={reset} />
        </>
      )}
    </Overlay>
  )
}
