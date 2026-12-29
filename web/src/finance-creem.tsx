import { useState } from 'react'
import { ArrowUpRight, Check, Plus, Trash2 } from 'lucide-react'
import { api, useAction, useSite } from './brain'
import { Form, Input } from './common'
import { decimal, stamp } from './data'
import { B, CopyButton, Field, Hint, Label, Pair, Row, Select, Toggle } from './ui'
import { intent, nano, precise, currencies, digits, priceText, charge, portal } from './finance-tools'

type Tier = { product: string; name: string; currency: string; price: number; credit: number; bonus: number }
export type Catalog = {
  callback?: string
  enabled: boolean
  version: number
  mode: 'live' | 'test' | null
  tiers: Tier[]
}
type Draft = {
  key: string
  name: string
  product: string
  price: string
  currency: string
  credit: string
  bonus: string
}
type ReviewCase = {
  id: string
  kind: string
  amount?: number
  currency?: string
  remote: string
  created: number
  status: string
  decision?: string
}
export type CreemOrder = {
  id: string
  status: string
  recovery?: boolean
  amount: number
  credit?: number
  bonus?: number
  currency?: string
  price?: number
  paid?: number
  paidCurrency?: string
  checkoutState?: string
  hasCheckout?: boolean
  openCases?: number
  cases?: ReviewCase[]
  merchantOrder?: string
}
function minor(raw: string, currency: string) {
  const [whole, part = ''] = raw.split('.')
  const places = digits(currency)
  if (!/^(0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(raw) || part.length > places) return 0
  const amount = Number(whole) * 10 ** places + Number(part.padEnd(places, '0'))
  return amount <= 100000000 ? amount : 0
}
function draft(t?: Tier): Draft {
  return {
    key: intent(),
    product: t?.product || '',
    name: t?.name || '',
    currency: t?.currency || 'USD',
    credit: decimal(t?.credit),
    bonus: decimal(t?.bonus) || '0',
    price: t ? priceText(t.price, t.currency) : '',
  }
}
function valid(t: Draft) {
  const balance = nano(t.credit)
  const extra = t.bonus === '' || /^0(?:\.0{1,9})?$/.test(t.bonus) ? 0n : nano(t.bonus)
  return (
    balance !== null &&
    extra !== null &&
    balance + extra <= 1_000_000_000_000_000n &&
    t.name.trim() !== '' &&
    /^prod_[0-9A-Za-z_-]+$/.test(t.product) &&
    minor(t.price, t.currency) > 0
  )
}
export function CreemEditor({ catalog, project }: { catalog: Catalog; project: string }) {
  const { dismiss } = useSite()
  const { busy, run, error } = useAction()
  const [tiers, save] = useState(() => catalog.tiers.map(draft))
  const [enabled, toggle] = useState(catalog.enabled)
  const [edit, select] = useState('')
  const callback = catalog.callback || '/webhooks/creem'
  const active = tiers.find((t) => t.key === edit)
  const update = (item: Draft, changes: Partial<Draft>) =>
    save(tiers.map((t) => (t.key === item.key ? { ...t, ...changes } : t)))
  const duplicate = new Set(tiers.map((t) => t.product)).size !== tiers.length
  const missing = tiers.some((t) => !valid(t))
  return (
    <Form
      submit={catalog.mode ? '保存充值档位' : '保存草稿'}
      busy={busy}
      disabled={missing || duplicate || (enabled && !tiers.length)}
      onSubmit={() =>
        void run(
          async () => {
            await api('creem/catalog', {
              project,
              version: catalog.version,
              mode: catalog.mode,
              enabled,
              tiers: tiers.map((t) => ({
                product: t.product,
                name: t.name,
                currency: t.currency,
                price: minor(t.price, t.currency),
                credit: t.credit,
                bonus: t.bonus || '0',
              })),
            })
            dismiss()
          },
          enabled ? '充值档位已生效' : '充值档位已保存，当前未开放',
        )
      }
    >
      {catalog.mode ? (
        <Row
          name="Creem 托管收银台"
          desc={
            catalog.mode === 'live' ? '正式环境 · 到账后可用余额购买套餐' : '测试环境 · 支付成功不增加余额'
          }
          side={<Toggle on={enabled} change={toggle} label="允许 Creem 支付" />}
        />
      ) : (
        <Hint>服务器尚未启用 Creem。可先保存档位草稿，用户看不到这些商品。</Hint>
      )}
      {catalog.mode === 'live' && (
        <Hint tone="orange">
          开启前请核对 Creem 的 AI
          服务要求。当前钱包未接入图片与视频生成所需的逐次审核和额度关联，请勿用于此类业务。
        </Hint>
      )}
      <details className="live-detail">
        <summary>回调地址与接入步骤</summary>
        <div className="stack">
          <p>
            {catalog.callback
              ? '在 Creem 开发者控制台添加以下 Webhook。'
              : '将以下路径接在站点的 HTTPS 地址后，作为 Creem 的 Webhook。'}
          </p>
          <div className="fin-order-id">
            <code>{callback}</code>
            <CopyButton text={callback} desc={catalog.callback ? '复制回调地址' : '复制回调路径'} />
          </div>
          <p>订阅支付完成、退款和争议事件。</p>
          <div className="fin-order-id">
            <code>checkout.completed · refund.created · dispute.created</code>
          </div>
          <p>仅在服务端配置环境和密钥，重启后为项目开启收银台。建议先用测试商品验证。</p>
          <a
            href="https://docs.creem.io/merchant-of-record/account-reviews/ai-wrapper-compliance"
            target="_blank"
            rel="noreferrer noopener"
          >
            核对 Creem 的 AI 服务要求 ↗
          </a>
          <a
            href="https://github.com/NiceAPI-Team/niceapi/blob/main/docs/finance.md"
            target="_blank"
            rel="noreferrer noopener"
          >
            查看环境变量与核对步骤 ↗
          </a>
        </div>
      </details>
      <div className="fin-tier-list">
        {tiers.map((t, i) => (
          <div className="fin-tier" key={t.key}>
            <button
              type="button"
              className="fin-tier-top"
              onClick={() => select(edit === t.key ? '' : t.key)}
              aria-expanded={edit === t.key}
            >
              <b>{t.name || '档位 ' + (i + 1)}</b>
              <span>
                {valid(t)
                  ? charge(minor(t.price, t.currency), t.currency) +
                    ' → ' +
                    precise((nano(t.credit) || 0n) + (nano(t.bonus) || 0n))
                  : '待填写'}
              </span>
              <small>{edit === t.key ? '收起' : '编辑'}</small>
            </button>
            {active === t && (
              <div className="fin-tier-edit">
                <div className="live-fields">
                  <Input
                    label="档位名称"
                    maxLength={40}
                    v={t.name}
                    change={(name) => update(t, { name })}
                    placeholder="例如，开发者入门"
                    required
                  />
                  <Input
                    label="Creem 商品 ID"
                    maxLength={96}
                    v={t.product}
                    change={(product) => update(t, { product: product.trim() })}
                    placeholder="prod_…"
                    required
                  />
                </div>
                <div className="live-fields">
                  <Input
                    label="商品标价"
                    inputMode="decimal"
                    v={t.price}
                    change={(price) => update(t, { price })}
                    required
                    placeholder={t.currency === 'JPY' ? '1000' : '10.00'}
                  />
                  <Field label="商品币种">
                    <Select
                      label="商品币种"
                      options={currencies}
                      value={t.currency}
                      onChange={(currency) => update(t, { currency })}
                    />
                  </Field>
                </div>
                <div className="live-fields">
                  <Input
                    label="到账本金 · USD"
                    inputMode="decimal"
                    v={t.credit}
                    change={(credit) => update(t, { credit })}
                    required
                    placeholder="10.00"
                  />
                  <Input
                    label="额外赠送 · USD"
                    inputMode="decimal"
                    v={t.bonus}
                    change={(bonus) => update(t, { bonus })}
                    placeholder="0"
                  />
                </div>
                <div className="fin-tier-actions">
                  <small>
                    {valid(t)
                      ? '钱包合计增加 ' + precise((nano(t.credit) || 0n) + (nano(t.bonus) || 0n))
                      : '请填写固定价一次性商品。日元使用整数，其余标价最多两位小数。'}
                  </small>
                  <B
                    size="sm"
                    variant="dangerSoft"
                    icon={Trash2}
                    onClick={() => save(tiers.filter((x) => x.key !== t.key))}
                  >
                    移除
                  </B>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <B
        variant="border"
        disabled={tiers.length >= 12 || busy}
        icon={Plus}
        onClick={() => {
          const t = draft()
          save([...tiers, t])
          select(t.key)
        }}
      >
        添加档位
      </B>
      {duplicate && (
        <p role="alert" className="fin-error">
          同一商品在当前项目中只能使用一次。
        </p>
      )}
      {error && (
        <p role="alert" className="fin-error">
          {error}
        </p>
      )}
      <small>
        商品标价和钱包到账金额分别设置，不按汇率换算。请关闭商户折扣和自定义价格。已创建的订单沿用原档位，退款或争议进入充值审批。
      </small>
    </Form>
  )
}

export function Offers({
  catalog,
  selected,
  pick,
}: {
  catalog: Catalog
  selected?: Tier
  pick: (p: string) => void
}) {
  return (
    <>
      <div className="fin-offers" role="group" aria-label="充值档位">
        {catalog.tiers.map((t) => (
          <button
            type="button"
            key={t.product}
            aria-pressed={selected?.product === t.product}
            onClick={() => pick(t.product)}
          >
            <span>{t.name}</span>
            <b>{charge(t.price, t.currency)}</b>
            <small>到账 {precise(t.credit + t.bonus)}</small>
            {t.bonus > 0 && <Label tone="orange">含赠额 {precise(t.bonus)}</Label>}
            {selected?.product === t.product && <Check size={15} />}
          </button>
        ))}
      </div>
      {catalog.mode === 'test' ? (
        <Hint tone="orange">Creem 测试档位。请仅使用测试支付资料，支付完成不会增加项目余额。</Hint>
      ) : (
        <Hint>
          将前往 Creem 托管收银台。税费和实际付款币种以支付页面为准，钱包按所选档位固定到账，可用于购买套餐。
        </Hint>
      )}
    </>
  )
}
const issueNames: Record<string, string> = { refund: '退款', dispute: '支付争议', mismatch: '金额不符' }
function Case({ order, value, refresh }: { order: string; value: ReviewCase; refresh: () => void }) {
  const { busy, run, error } = useAction()
  return (
    <div className="fin-caution">
      <Pair k={'Creem · ' + issueNames[value.kind]} v={charge(value.amount, value.currency)} />
      <small>
        {stamp(value.created, true)} · {value.remote}
      </small>
      {value.status === 'open' ? (
        <Form
          busy={busy}
          submit="确认已核对，余额不变"
          onSubmit={(f) =>
            void run(async () => {
              await api('creem/review', { id: value.id, order, decision: f.get('decision'), confirmed: true })
              refresh()
            }, '核对记录已保存')
          }
        >
          <p>请先在商户后台核对处理结果。如需调整余额，请另走余额调整与复核流程。</p>
          <Input label="核对结论" name="decision" required maxLength={240} />
          {error && <p className="fin-error">{error}</p>}
        </Form>
      ) : (
        <p>已核对 · {value.decision}</p>
      )}
    </div>
  )
}
export function CreemReceipt({
  order,
  refresh,
  confirmed,
}: {
  order: CreemOrder
  refresh: () => void
  confirmed: boolean
}) {
  const { inAdmin, readOnly } = useSite()
  const { run, busy, error } = useAction()
  const [resume, set] = useState(''),
    [checkout, enter] = useState('')
  const canResume =
    !readOnly &&
    !order.openCases &&
    (inAdmin || !order.recovery) &&
    ['checkout', 'review'].includes(order.status)
  return (
    <>
      <Pair k="商品标价" v={charge(order.price, order.currency)} />
      {order.paid != null && <Pair k="实际支付" v={charge(order.paid, order.paidCurrency)} />}
      <Pair k="到账本金 / 赠额" v={precise(order.credit) + ' / ' + precise(order.bonus)} />
      {inAdmin && order.merchantOrder && <Pair k="Creem 订单" v={order.merchantOrder} />}
      {canResume && (
        <>
          {inAdmin && order.checkoutState === 'requested' && !order.hasCheckout && (
            <Input
              label="Creem 支付页编号"
              v={checkout}
              change={enter}
              placeholder="ch_…"
              hint="仅在创建支付页的响应丢失时，需要补填商户后台显示的编号。"
            />
          )}
          <B
            busy={busy}
            disabled={!confirmed || (!!order.recovery && !order.hasCheckout && !checkout.trim())}
            variant="border"
            onClick={() =>
              void run(async () => {
                set('')
                const result = await api<{ url?: string }>('creem/sync', {
                  id: order.id,
                  ...(checkout ? { checkout: checkout.trim() } : {}),
                  ...(order.recovery ? { confirmRecovery: confirmed, expected: order.amount } : {}),
                })
                if (result.url && portal(result.url)) set(result.url)
                refresh()
              }, '已核对原订单')
            }
          >
            {order.recovery ? '向渠道核实并入账' : '核对支付状态'}
          </B>
          {resume && (
            <B end={ArrowUpRight} onClick={() => location.assign(resume)}>
              继续原订单支付
            </B>
          )}
          {error && (
            <p role="alert" className="fin-error">
              {error}
            </p>
          )}
        </>
      )}
      {inAdmin && order.cases?.map((v) => <Case key={v.id} order={order.id} value={v} refresh={refresh} />)}
    </>
  )
}
