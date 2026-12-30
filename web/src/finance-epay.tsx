import { useState } from 'react'
import { Plus, Trash2, Check } from 'lucide-react'
import { api, useAction, useSite } from './brain'
import { Form, Input } from './common'
import { decimal } from './data'
import { B, CopyButton, Hint, Label, Pair, Row, Toggle, Seg } from './ui'
import { intent, nano, precise, priceText } from './finance-tools'

const labels: Record<string, string> = { wxpay: '微信支付', alipay: '支付宝', qqpay: 'QQ 钱包' }
type Tier = { price: number; credit: number; bonus: number }
export type EPayCatalog = {
  version: number
  mode?: 'test' | 'live'
  enabled: boolean
  gateway?: string
  callback?: string
  methods: string[]
  tiers: Tier[]
}
type Draft = { id: string; price: string; credit: string; bonus: string }
function edit(t?: Tier): Draft {
  return {
    id: intent(),
    price: t ? priceText(t.price, 'CNY') : '',
    credit: decimal(t?.credit),
    bonus: decimal(t?.bonus) || '0',
  }
}
function fen(raw: string) {
  const [whole, fraction = ''] = raw.split('.')
  if (!/^(0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(raw)) return 0
  const n = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return n <= 100000000 ? n : 0
}
function total(t: Draft) {
  const a = nano(t.credit),
    b = !t.bonus || /^0(?:\.0{1,9})?$/.test(t.bonus) ? 0n : nano(t.bonus)
  if (!a || b == null || !fen(t.price) || a + b > 1000000n * 1000000000n) return null
  return a + b
}
export function EPayEditor({ catalog, project }: { catalog: EPayCatalog; project: string }) {
  const { dismiss } = useSite()
  const { run, busy, error } = useAction()
  const [enabled, toggle] = useState(catalog.enabled)
  const [methods, select] = useState(catalog.methods)
  const [tiers, set] = useState(() => catalog.tiers.map(edit))
  const duplicate = new Set(tiers.map((t) => fen(t.price))).size !== tiers.length
  const update = (id: string, patch: Partial<Draft>) =>
    set(tiers.map((t) => (t.id === id ? { ...t, ...patch } : t)))
  return (
    <Form
      busy={busy}
      submit={catalog.mode ? '保存易支付设置' : '保存草稿'}
      disabled={duplicate || tiers.some((t) => !total(t)) || (enabled && (!methods.length || !tiers.length))}
      onSubmit={() =>
        void run(async () => {
          await api('epay/catalog', {
            project,
            enabled,
            methods,
            version: catalog.version,
            mode: catalog.mode,
            gateway: catalog.gateway,
            tiers: tiers.map((t) => ({ price: fen(t.price), credit: t.credit, bonus: t.bonus || '0' })),
          })
          dismiss()
        }, '已保存易支付设置')
      }
    >
      {catalog.mode ? (
        <Row
          name="易支付 V2"
          desc={(catalog.mode === 'live' ? '正式收款' : '测试订单不入账') + ' · ' + catalog.gateway}
          side={<Toggle label="允许易支付" on={enabled} change={toggle} />}
        />
      ) : (
        <Hint>尚未配置商户。可先保存草稿，部署时在服务器填写易支付 V2 的平台地址、商户号和签名密钥。</Hint>
      )}
      <details className="live-detail">
        <summary>接入说明和回调地址</summary>
        <div className="stack">
          <p>
            仅支持 RSA 签名的 V2
            网关。商户私钥保存在服务器，前台只会看到已签名的订单链接。请先用测试商户确认渠道可用。
          </p>
          <div className="fin-order-id">
            <code>{catalog.callback || '/webhooks/epay'}</code>
            <CopyButton text={catalog.callback || '/webhooks/epay'} />
          </div>
          <small>
            按实际开通的收款方式勾选。人民币标价和 USD 到账额度独立设定，已下单的价格不会随档位改动。
          </small>
        </div>
      </details>
      <div className="epay-methods">
        {Object.entries(labels).map(([k, label]) => (
          <label className="row" key={k}>
            <input
              type="checkbox"
              checked={methods.includes(k)}
              onChange={(e) => select(e.target.checked ? [...methods, k] : methods.filter((v) => v !== k))}
            />
            {label}
          </label>
        ))}
      </div>
      <div className="fin-tier-list">
        {tiers.map((t, i) => (
          <div className="fin-tier" key={t.id}>
            <div className="epay-tier">
              <Input
                label="售价 · CNY"
                placeholder="70.00"
                required
                v={t.price}
                inputMode="decimal"
                change={(price) => update(t.id, { price })}
              />
              <Input
                label="本金 · USD"
                placeholder="10"
                required
                v={t.credit}
                inputMode="decimal"
                change={(credit) => update(t.id, { credit })}
              />
              <Input
                label="赠额 · USD"
                placeholder="0"
                v={t.bonus}
                inputMode="decimal"
                change={(bonus) => update(t.id, { bonus })}
              />
              <div className="fin-tier-actions">
                <small>
                  {total(t)
                    ? '钱包合计增加 ' + precise(total(t)!)
                    : '第 ' + (i + 1) + ' 档 · 售价、到账本金需大于零，售价最多两位小数'}
                </small>
                <B
                  size="sm"
                  variant="dangerSoft"
                  icon={Trash2}
                  onClick={() => set(tiers.filter((v) => v.id !== t.id))}
                >
                  移除
                </B>
              </div>
            </div>
          </div>
        ))}
      </div>
      <B
        size="sm"
        icon={Plus}
        variant="soft"
        disabled={tiers.length >= 12 || busy}
        onClick={() => set([...tiers, edit()])}
      >
        添加档位
      </B>
      {duplicate && (
        <p role="alert" className="fin-error">
          各档人民币标价不能重复
        </p>
      )}
      {error && (
        <p role="alert" className="fin-error">
          {error}
        </p>
      )}
    </Form>
  )
}

export function EPayOffers({
  catalog,
  selected,
  pick,
  method,
  select,
}: {
  catalog: EPayCatalog
  selected?: Tier
  pick: (s: string) => void
  method: string
  select: (s: string) => void
}) {
  return (
    <>
      <Seg
        name="支付渠道"
        options={Object.fromEntries(catalog.methods.map((k) => [k, labels[k]]))}
        value={method}
        onChange={select}
      />
      <div className="fin-offers" role="group" aria-label="人民币充值档位">
        {catalog.tiers.map((t) => (
          <button
            key={t.price}
            type="button"
            aria-pressed={selected?.price === t.price}
            onClick={() => pick(String(t.price))}
          >
            <span>支付人民币</span>
            <b>¥{priceText(t.price, 'CNY')}</b>
            <small>到账 {precise(t.credit + t.bonus)}</small>
            {t.bonus > 0 && <Label tone="orange">含赠额 {precise(t.bonus)}</Label>}
            {selected?.price === t.price && <Check size={15} />}
          </button>
        ))}
      </div>
      {catalog.mode === 'test' ? (
        <Hint tone="orange">测试订单不增加余额。请仅使用测试支付资料。</Hint>
      ) : (
        <Hint>将前往 {catalog.gateway}。付款后可在充值记录中同步订单，避免重复支付。</Hint>
      )}
    </>
  )
}
export type EPayInfo = {
  id: string
  project: string
  updated: number
  amount: number
  status: string
  payType?: string
  price?: number
  bonus?: number
  epayIssue?: string
  epayRefund?: number
  openCases?: number
  recovery?: boolean
}
const issues: Record<string, string> = { refunded: '已退款', partial_refund: '部分退款', frozen: '已冻结' }
export function EPayReceipt({ order, refresh }: { order: EPayInfo; refresh: () => void }) {
  const { inAdmin, readOnly } = useSite()
  const { busy, run, error } = useAction()
  const check = order.status === 'review' || !!order.openCases
  return (
    <>
      <Pair k={labels[order.payType || ''] || '人民币标价'} v={'¥' + priceText(order.price || 0, 'CNY')} />
      {!!order.bonus && <Pair k="其中赠额" v={precise(order.bonus)} />}
      {order.epayIssue && (
        <Pair
          k="平台结果"
          v={
            (issues[order.epayIssue] || '需核对') +
            (order.epayRefund ? ' · ¥' + priceText(order.epayRefund, 'CNY') : '')
          }
        />
      )}
      {check && (
        <Hint tone="orange">
          {inAdmin
            ? '请核对原支付流水和已有钱包记录。此处只记录结论，如需补扣款，请另行发起余额调整。'
            : '该订单正在核对中，请保留原订单号，避免重复付款。'}
        </Hint>
      )}
      {!readOnly && (order.status === 'checkout' || (inAdmin && order.status === 'settled')) && (
        <B
          variant="soft"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await api('epay/sync', { id: order.id })
              refresh()
            }, '已核对支付平台状态')
          }
        >
          同步支付状态
        </B>
      )}
      {inAdmin && !readOnly && check && (
        <Form
          busy={busy}
          submit="已核对，保持余额不变"
          onSubmit={(d) =>
            void run(async () => {
              await api('epay/review', {
                id: order.id,
                amount: order.amount,
                project: order.project,
                updated: order.updated,
                decision: d.get('decision'),
              })
              refresh()
            }, '已记录核对结论')
          }
        >
          <Input name="decision" label="核对结论" required maxLength={200} />
        </Form>
      )}
      {error && (
        <p role="alert" className="fin-error">
          {error}
        </p>
      )}
    </>
  )
}
