// Keep the public contract shared between the two gateways. Node is only
// required for regenerating the checked-in spec, never for serving it.
import { readFileSync, writeFileSync } from 'node:fs'
import { openapi } from '../src/openapi.js'
const src = readFileSync(new URL('../Cargo.toml', import.meta.url), 'utf8')
const spec = openapi()
spec.info.version = src.match(/^version\s*=\s*"([^"]+)"/m)[1]
// Rust's additional fields are applied here so the legacy Node contract
// continues to describe only the capabilities of that runtime.
const schemas = spec.components.schemas
const band = { type: 'string', enum: ['off_peak', 'peak'] }
const maybeBand = { anyOf: [band, { type: 'null' }] }
const bps = { type: 'integer', minimum: 1, maximum: 10000 }
const maybeFactor = { anyOf: [bps, { type: 'null' }] }
const dollars = schemas.EstimateResult.properties.reserve
const text = { type: 'string' }
const count = { type: 'integer', minimum: 0 }
const maybeText = { type: ['string', 'null'] }
const rate = schemas.Model.properties.pricing
const extra = {
  type: 'object',
  properties: Object.fromEntries(
    [
      'audioInput',
      'audioRead',
      'audioOutput',
      'imageInput',
      'imageRead',
      'imageOutput',
      'videoInput',
      'videoRead',
      'reasoning',
      'write30m',
      'write12h',
    ].map((k) => [k, dollars]),
  ),
}
const tier = {
  type: 'object',
  properties: {
    above: count,
    input: dollars,
    read: dollars,
    output: dollars,
    write: dollars,
    write1h: dollars,
    extra,
  },
  required: ['above', 'input', 'output'],
}
const rule = {
  type: 'object',
  properties: {
    zone: { ...text, description: '计价所用 IANA 时区' },
    days: {
      type: 'array',
      uniqueItems: true,
      minItems: 1,
      maxItems: 7,
      items: { type: 'integer', minimum: 1, maximum: 7 },
    },
    offDates: { type: 'array', maxItems: 400, items: { type: 'string', format: 'date' } },
    periods: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      items: { type: 'string', examples: ['09:00-12:00'] },
    },
    peak: { type: 'object', description: '高峰时段的单价，起始分钟包含在内，结束分钟不包含在内' },
  },
  required: ['zone', 'days', 'periods', 'peak'],
}
Object.assign(rate.properties, {
  schedule: rule,
  current_window: band,
  priceWindow: band,
  timeZone: text,
  pricedAt: count,
  effective: { type: 'object' },
  extra,
  tier,
  extraTiers: { type: 'array', items: tier, maxItems: 7 },
  fees: {
    type: 'object',
    properties: {
      perRequest: dollars,
      minimum: dollars,
      webSearch: dollars,
      webFetch: dollars,
      toolLimit: count,
    },
  },
  batch: { type: 'object', properties: { bps, cache: { enum: ['input', 'normal'] } } },
  batchApplied: { type: 'boolean' },
})
const billing = schemas.Request.properties.billing.properties
Object.assign(billing, {
  price_window: band,
  time_zone: text,
  priced_at_ms: count,
  batch_bps: bps,
  input_above: count,
})
billing.lines.items.properties.factorBps = bps
const consumption = schemas.Request.properties.usage.anyOf.find((v) => v.type === 'object')
consumption.properties.detail = {
  type: 'object',
  description: '细分用量在原有 Token 总数之内。webSearch 和 webFetch 单位为次。',
}
Object.assign(schemas.EstimateResult.properties, {
  price_window: maybeBand,
  time_zone: maybeText,
  route_reason: maybeText,
  reservation_input: { ...count, description: '预留和限流使用的保守输入量' },
  batch_bps: maybeFactor,
})
schemas.EstimateResult.properties.input_estimate = {
  ...count,
  description: '用于上下文检查的近似输入 Token 数，不用于最终扣费',
}
schemas.BatchCreate.properties.price_window = maybeBand
Object.assign(schemas.BatchPreview.properties, { price_window: maybeBand, batch_bps: maybeFactor })
for (const path of Object.values(spec.paths)) {
  const params = path.post?.parameters
  if (
    params?.some((v) => v.name === 'X-NiceAPI-Price-Version') &&
    !params.some((v) => v.name === 'X-NiceAPI-Price-Window')
  ) {
    params.push({
      name: 'X-NiceAPI-Price-Window',
      in: 'header',
      required: false,
      schema: band,
      description: '与预估的计价时段不一致时阻止转发。',
    })
  }
}
const out = new URL('../gateway/openapi.json', import.meta.url)
const body = JSON.stringify(spec) + '\n'
if (process.argv.includes('--check')) {
  if (readFileSync(out, 'utf8').trimEnd() !== body.trimEnd())
    throw new Error('OpenAPI changed. Run node scripts/rust-openapi.mjs')
} else {
  writeFileSync(out, body)
}
