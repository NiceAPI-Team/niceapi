import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Input } from './common'
import { B } from './ui'

const SCALE = 1_000_000_000n

// Cumulative ledger values travel as strings. Never convert them through a float.
export function precise(raw: number | string | bigint | null | undefined) {
  if (raw == null) return '—'
  const n = BigInt(raw)
  const positive = n < 0n ? -n : n
  const dollars = (positive / SCALE).toLocaleString('en-US')
  const fraction = (positive % SCALE).toString().padStart(9, '0').replace(/0+$/, '').padEnd(2, '0')
  return (n < 0n ? '−$' : '$') + dollars + '.' + fraction
}
export function nano(raw: string) {
  if (!/^(0|[1-9][0-9]{0,6})(?:\.[0-9]{1,9})?$/.test(raw)) return null
  const [d, part = ''] = raw.split('.')
  const n = BigInt(d) * SCALE + BigInt(part.padEnd(9, '0'))
  return n > 0n && n <= 1_000_000n * SCALE ? n : null
}
// Price is stored in the smallest unit of the checkout currency. It is
// independent from the wallet credit, which always uses USD nanodollars.
export const currencies = Object.fromEntries(
  ['USD', 'EUR', 'GBP', 'CNY', 'HKD', 'CAD', 'AUD', 'JPY', 'SGD'].map((v) => [v, v]),
)
export const digits = (currency: string) => (currency === 'JPY' ? 0 : 2)
export const priceText = (amount: number, currency: string) =>
  (amount / 10 ** digits(currency)).toFixed(digits(currency))
export function charge(amount?: number, currency?: string) {
  if (amount == null || !currency) return '—'
  if (!currencies[currency]) return amount + ' ' + currency + '（最小单位）'
  return priceText(amount, currency) + ' ' + currency
}
export function portal(raw: string) {
  try {
    if (raw.length > 4096 || !raw.startsWith('https://') || /[\s\\]/.test(raw)) return false
    const u = new URL(raw)
    if (
      u.username ||
      u.password ||
      u.hash ||
      !['https://checkout.creem.io', 'https://www.creem.io', 'https://creem.io'].includes(u.origin)
    )
      return false
    return (
      /^\/(?:test\/)?(?:checkout|payment)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(u.pathname) ||
      (u.hostname === 'checkout.creem.io' && /^\/(?:test\/)?(?:ch|chk)_[A-Za-z0-9_-]+$/.test(u.pathname))
    )
  } catch {
    return false
  }
}

export function intent() {
  // crypto.randomUUID is unavailable on some self-hosted HTTP intranets.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, '0')).join(
    '',
  )
}
export function useSearch() {
  const [raw, set] = useState('')
  const [term, change] = useState('')
  useEffect(() => {
    const t = setTimeout(() => change(raw.trim()), 230)
    return () => clearTimeout(t)
  }, [raw])
  return { raw, set, term, typing: term !== raw.trim() }
}
export function Pages({
  page,
  change,
  more,
  count,
}: {
  page: number
  change: (p: number) => void
  more: boolean
  count: number
}) {
  if (page === 1 && !more) return null
  return (
    <div className="fin-pages">
      <small>
        第 {page} 页 · 本页 {count} 条
      </small>
      <B icon={ChevronLeft} variant="border" size="sm" disabled={page === 1} onClick={() => change(page - 1)}>
        上一页
      </B>
      <B end={ChevronRight} variant="border" size="sm" disabled={!more} onClick={() => change(page + 1)}>
        下一页
      </B>
    </div>
  )
}
export function Reference({ value, change }: { value?: string; change?: (v: string) => void }) {
  return (
    <Input
      name="reference"
      label="外部流水号（可选）"
      v={value}
      change={change}
      placeholder="银行或支付平台的交易编号"
      minLength={5}
      maxLength={96}
      autoComplete="off"
      hint="只保存摘要用于查重。相同编号不能再次入账。"
    />
  )
}
export const movementNames: Record<string, string> = {
  credit: '余额增加',
  debit: '余额扣减',
  usage: '模型调用',
  refund: '调用退款',
  settled: '充值入账',
  deposit: '余额充值',
  reward: '奖励转入',
  voucher: '兑换入账',
  purchase: '购买套餐',
  plan_return: '套餐退回',
  charge: '模型调用',
  redeem: '兑换入账',
  payment: '在线充值',
  adjust: '余额调整',
}
