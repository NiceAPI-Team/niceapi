import { api } from './brain'
import { example } from './lab-requests'
import type { Model, State } from './data'
export type Result = {
  agreement?: import('./data').Agreement | null
  agreement_version: number
  route_available: boolean
  route_reason: string
  price_ok: boolean
  limit_ok: boolean
  budget_ok: boolean
  capacity_reason?: string | null
  reserve: string
  input_estimate: number
  price_version: number
  max_output: number
}

export const suitable = (s: State, m: Model) =>
  s.keys
    .filter(
      (k) =>
        k.project === s.project &&
        k.enabled &&
        !k.revoked &&
        (!k.expires || k.expires > (s.clock || Date.now())) &&
        (!k.models.length || k.models.includes(m.id)),
    )
    .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))
export const checkRoute = (m: Model, project: string, key: string, endpoint = m.kind, stream = false) =>
  api<Result>(
    'play/estimate',
    {
      key,
      project,
      endpoint,
      request: {
        ...example({ id: m.id, kind: m.kind, max_output_tokens: m.maxOutput }, endpoint),
        ...(stream ? { stream: true } : {}),
      },
    },
    undefined,
    { 'x-niceapi-price-version': String(m.priceId) },
  )
export const blockedBy = (result?: Result) =>
  result &&
  (!result.price_ok
    ? '价格已更新，请刷新'
    : result.capacity_reason ||
      (!result.budget_ok
        ? '可用额度不足'
        : !result.route_available
          ? result.route_reason || '没有匹配线路'
          : !result.limit_ok
            ? '超过预留上限'
            : ''))
