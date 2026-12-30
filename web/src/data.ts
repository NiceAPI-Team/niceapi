export type Role = 'self' | 'team' | 'admin'
export type AccountRole = 'admin' | 'member' | 'viewer'
export type User = {
  delegation?: { id: string; name: string; permissions: string[]; expires: number | null }
  id: string
  name: string
  role: AccountRole
  project: string | null
  created: number
  enabled?: boolean
}
export type Session = {
  user: User | null
  setup: boolean
  demo: boolean
  version: string
  zone: string
  csrf?: string
  statusPage?: boolean
}
export type SiteInfo = {
  bulletins?: import('./site-feed').BulletinFeed
  clock?: number
  name: string
  notice: string
  intro: string
  models: RawModel[]
}
export type Profile = {
  version: number
  displayName: string
  theme: string
  motion: boolean
  compact: boolean
  favorites: string[]
  project: string
  start: string
  budgetAlert: number
  expiryDays: number
  balanceAlert: string
  review: boolean
  planDays: number
  range: string
  avatar: string
  shortcuts: string[]
  hiddenNav: string[]
}
export type Schedule = {
  zone: string
  days: number[]
  periods: string[]
  offDates: string[]
  peak: Rate
}
export type PriceWindow = 'peak' | 'off_peak'
export type Agreement = { version: number; label: string; bps: number; expires: number | null }
export type Rate = {
  conditions?: import('./condition-data').Branch[]
  agreement?: Agreement | null
  serviceBps?: Record<string, number>
  extraTiers?: (Rate & { above: number })[]
  extra?: Partial<Record<import('./rate-options').Extra, string>>
  fees?: Partial<Record<import('./rate-options').Fee, string>> & { toolLimit?: number }
  batch?: { bps: number; cache: 'input' | 'normal' }
  schedule?: Schedule
  mode: 'tokens' | 'free' | 'request' | 'variants' | 'metered'
  input?: string
  output?: string
  read?: string
  write?: string
  write1h?: string
  each?: string
  tier?: Rate & { above: number }
  unit?: 'image' | 'second' | 'audioSecond' | 'character'
  step?: number
  minQuantity?: number
  maxQuantity?: number
  basis?: number
  values?: Record<string, string>
}
export type Constraints = { context?: number; output?: number; exclude?: string[]; messagesViaChat?: boolean }
export type Lane = {
  channel: string
  upstream: string
  priority: number
  weight: number
  cost?: Rate | null
  dialect?: string
  constraints: Constraints
}
export type Tuning = {
  maxLatency?: number
  minSpeed?: number
  maxError?: number
  minSamples?: number
  window?: number
  explore?: number
  firstContentMs?: number
  emptyReply?: 'stop' | 'retry'
  allowPreference?: boolean
  learnOutput?: boolean
  sessionMinutes?: number
  sessionSlack?: number
  allowCount?: boolean
  allowCompact?: boolean
  continuationHours?: number
  vectorSize?: number
  fallback?: string
}
export type ModelCard = {
  tools?: boolean
  vision?: boolean
  version: number
  vendor: string
  description: string
  logo: string
  tags: string[]
  featured: boolean
  updated: number
}
export type RawModel = {
  endpoints?: string[]
  blocked?: string[]
  card?: ModelCard
  available?: boolean
  contextLimit?: number | null
  name: string
  kind: string
  rate: Rate
  enabled: boolean
  maxOutput: number
  nativeCount?: boolean
  priceId: number
  routingPreferences: string[]
  policy?: string
  attempts?: number
  lanes?: Lane[]
  version?: number
  tuning?: Tuning
}
export type Model = RawModel & {
  applied: Rate
  priceWindow?: PriceWindow
  id: string
  logo: string
  vendor: string
  type: string
  input: number
  context: string
  info: string
}
export type Channel = {
  id: string
  name: string
  provider: string
  url: string
  parallel: number
  timeout: number
  limits: { rpm: number; tpm: number; profile?: string; quotaProject?: string }
  enabled: boolean
  configured: boolean
  version: number
  created: number
}
export type Metric = {
  samples: number
  errorRate: number
  ttft: number | null
  tps: number | null
  response: number | null
}
export type Health = {
  state: string
  failures: number
  inFlight: number
  models: Record<string, Metric>
  rpm: number
  tpm: number
  until: number
}
export type Windows = Partial<Record<'day' | 'week' | 'month' | 'lifetime', number>>
export type Protection = {
  channels: string[]
  networks: string[]
  stateless: boolean
  batches: boolean
  documents?: boolean
  secrets: string
  contact: string
}
export type Capacity = {
  tpm?: number
  networks?: string[]
  calls?: Windows
  zone?: string
  hours?: { days: number[]; start: string; end: string }[]
}
type CountUsage = { used: number; remaining: number; limit: number }
export type CapacityUsage = {
  open: boolean
  tpm?: CountUsage
  calls?: Partial<Record<keyof Windows, CountUsage>>
}
export type Project = {
  capacityUsage?: CapacityUsage
  id: string
  name: string
  enabled: boolean
  budget: number | null
  created: number
  version: number
  usage: { spent: number; held: number }
  balance: number
  held: number
  subscription: null | Subscription
  wallet: Wallet | null
  walletVersion: number
  allowance?: {
    remaining: number | null
    paused: boolean
    wallet: boolean
    constraint?: { scope: string; period?: string; reset_ms?: number } | null
    limits: { scope: string; period: string; remaining: string }[]
  }
  rules: {
    models: string[]
    prepaid: boolean
    billing: string
    windows: Windows
    perKey: Windows
    capacity?: Capacity | null
    parallel: number
    rpm: number
    expires: number | null
    protection: Protection | null
  }
}
export function credit(p: Project | undefined) {
  const monthly = p?.budget == null ? null : Math.max(0, p.budget - p.usage.spent - p.usage.held)
  const wallet = p?.rules.prepaid ? p.wallet?.available : null
  const remaining = p?.allowance
    ? p.allowance.remaining
    : wallet == null
      ? monthly
      : Math.min(wallet, monthly ?? wallet)
  const c = p?.allowance?.constraint
  const periods: Record<string, string> = {
    day: '今日',
    week: '本周',
    month: '本月',
    lifetime: '累计',
    year: '本年',
  }
  const labels: Record<string, string> = {
    inactive: '项目已停用或过期',
    expired: '套餐已暂停或到期',
    project: (periods[c?.period || ''] || '项目') + '预算',
    wallet: '钱包余额',
    subscription: '套餐限额',
    plan: '套餐余量',
    plan_wallet: '套餐与钱包',
  }
  const reason = c ? labels[c.scope] || '项目额度' : '未设项目限额'
  const paused = p?.allowance?.paused
  const monthlyText =
    monthly == null ? '本月已用 ' + money(p?.usage.spent) : '本月预算剩余 ' + money(monthly, 2)
  return {
    monthly,
    wallet,
    remaining,
    reason,
    paused,
    summary:
      wallet != null && c?.scope !== 'wallet'
        ? '钱包可用 ' + money(wallet, 2) + ' · ' + (c?.scope === 'project' ? reason + '限制' : reason)
        : monthlyText,
  }
}
export type Key = {
  capacity?: Capacity | null
  capacityUsage?: CapacityUsage
  id: string
  name: string
  prefix: string
  project: string
  created: number
  version: number
  enabled: boolean
  models: string[]
  revoked: number | null
  lastUsed: number | null
  expires: number | null
  period: string
  budget: number | null
  spent: number
  held: number
  windows: Windows
  modelCaps: Record<string, number>
  graceUntil?: number
  graceUses?: number
  rpm: number
  parallel: number
}
export type Wallet = { available: number; balance: number; held: number; version: number }
export type Movement = {
  id: number
  actor?: string
  amount: number
  at: number
  balance: number
  kind: string
  note?: string
  ref: string
}
export type Terms = {
  cycle: string
  hours: number
  length: number
  unit: string
  overage: string
  quota: number
  price: number | null
  windows: Windows
}
export type Plan = { id: string; name: string; enabled: boolean; version: number; terms: Terms }
export type Subscription = {
  id: string
  paused?: boolean
  starts: number
  ends: number
  fallback: string
  active: boolean
  end: number
  start: number
  available: number
  terms: Terms
  name: string
  spent: number
  held: number
  version: number
}
export type WalletData = {
  provider?: 'live' | 'test' | null
  hasOrders: boolean
  active: boolean
  project: string
  wallet: Wallet | null
  current: Subscription | null
  plans: Plan[]
  movements: Movement[]
  policy: { billing: string; checkout: boolean; plans: boolean; requests: boolean; version: number }
}
export type Rewards = {
  account: { balance: number; earned: number; version: number }
  bonus: number
  daily: number
  eligible: boolean
  gift: number
  history: { id: number; kind: string; amount: number; at: number; day: string; balance: number }[]
  invited: { name: string; created: number; status: string; bonus: number }[]
  limit: number
  referrals: boolean
  signed: boolean
  today: string
}
export type Brief = {
  id: string
  charged: number
  hold: number
  input: number
  model: string
  output: number
  project: string
  started: number
  status: string
  ttft: number | null
}
export type Log = Brief & {
  cached: number
  channel?: string
  channelName?: string
  cost?: number
  elapsed: number
  ended: number
  endpoint: string
  error?: string
  http: number
  key: string
  keyName: string
  outcome: string
  price: number
  provider?: string
  stream: boolean
  upstream?: string
  returned?: string
  reserved: number
}
export type Totals = { charged: number; requests: number; tokens: number; latency: number | null }
export type Desk = {
  models: (Totals & { model: string })[]
  monthly: { spent: number; held: number }
  today: Totals & { successes: number; held: number }
  series: (Totals & { date: string; day: number })[]
  recent: Brief[]
}
export type SiteSettings = {
  name: string
  intro: string
  notice: string
  published: boolean
  version: number
  models: string[]
}
export type RawState = {
  reminders?: import('./site-reminders').MemberReminders
  bulletins?: import('./site-feed').BulletinFeed
  clock: number
  date: string
  zone: string
  demo: boolean
  viewerId: string
  user: User
  profile: Profile
  projects: Project[]
  keys: Key[]
  models: RawModel[]
  rewards: Rewards
  hasReview: boolean
  hasRequests: boolean
  desk: Desk
  maxBody: number
  database?: { engine: string; relays: number; control: boolean; revision?: number; leaseSeconds?: number }
  channels?: Channel[]
  health?: Record<string, Health>
  users?: User[]
  openAlerts?: number
  draftCount?: number
  depositQueue?: number
  site?: SiteSettings
}
export type Settings = {
  bulletins?: import('./site-feed').BulletinFeed
  headline: string
  site: string
  notice: string
  showStatus: boolean
  enablePlugins: boolean
  publicModels: boolean
  publicPrice: boolean
}
export type State = Omit<
  RawState,
  | 'models'
  | 'user'
  | 'profile'
  | 'rewards'
  | 'desk'
  | 'users'
  | 'channels'
  | 'health'
  | 'depositQueue'
  | 'site'
> & {
  user: User | null
  profile: Profile
  rewards: Rewards | null
  desk: Desk | null
  models: Model[]
  users: User[]
  channels: Channel[]
  health: Record<string, Health>
  depositQueue: number
  site: SiteSettings
  settings: Settings
  project: string
}
export const defaultProfile: Profile = {
  version: 0,
  displayName: '',
  theme: 'system',
  motion: true,
  compact: false,
  favorites: [],
  project: '',
  start: 'home',
  budgetAlert: 80,
  expiryDays: 7,
  balanceAlert: '0',
  review: true,
  planDays: 3,
  range: '7d',
  avatar: 'iris',
  shortcuts: ['keys', 'play', 'models', 'logs'],
  hiddenNav: [],
}
export const defaultSite: SiteSettings = {
  name: '',
  intro: '',
  notice: '',
  published: false,
  version: 0,
  models: [],
}
export const brandNames: Record<string, string> = {
  openai: 'OpenAI',
  claude: 'Anthropic',
  gemini: 'Google',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  kimi: 'Moonshot',
  mistral: 'Mistral',
  flux: 'Black Forest Labs',
  grok: 'xAI',
  elevenlabs: 'ElevenLabs',
  cohere: 'Cohere',
  meta: 'Meta',
  zhipu: '智谱 AI',
  perplexity: 'Perplexity',
}

export const kinds: Record<string, string> = {
  chat: '对话',
  responses: 'Responses',
  realtime: '实时语音 · WebSocket',
  toolsSearch: '联网搜索 · DeepSeek',
  toolsFetch: '网页提取 · DeepSeek',
  embedding: '向量',
  completion: '文本补全',
  image: '图像生成',
  imageEdit: '图像编辑',
  speech: '语音合成',
  transcription: '音频转写',
  translation: '音频翻译',
  moderation: '内容审核',
  rerank: '重排序',
  mj: 'MJ 绘图任务',
  video: '视频生成',
}
export const policies: Record<string, string> = {
  adaptive: '智能优选',
  latency: '低延迟优先',
  throughput: '生成速度优先',
  economy: '经济优先',
  balanced: '均衡负载',
  weighted: '按权重分流',
  sticky: '会话保持',
  cost: '最低采购成本',
}
export const periods: Record<string, string> = { day: '每天', week: '每周', month: '每月', lifetime: '累计' }
export const roles: Record<string, string> = { admin: '平台管理员', member: '项目成员', viewer: '只读成员' }
export const statuses: Record<string, string> = {
  ok: '成功',
  failed: '失败',
  partial: '输出中断',
  review: '待核对',
  cancelled: '已取消',
  pending: '处理中',
  queued: '排队中',
  confirmed: '已核对',
  resolved: '已恢复',
  released: '已释放',
  healthy: '健康',
  unknown: '待采样',
  cooling: '冷却中',
  probe: '待探测',
  degraded: '不稳定',
  approved: '已通过',
  rejected: '已拒绝',
  disabled: '已停用',
  running: '运行中',
  succeeded: '已完成',
}
export const number = (n: number) => Number(n || 0).toLocaleString('zh-CN')
export const short = (n: number) =>
  n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n)
export const stamp = (ts?: number | null, full = false) =>
  ts
    ? new Date(ts).toLocaleString('zh-CN', {
        year: full ? 'numeric' : undefined,
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: full ? '2-digit' : undefined,
        hour12: false,
      })
    : '—'
export const day = (ts = Date.now()) => {
  const d = new Date(ts)
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
export const decimal = (n?: number | null) =>
  n == null ? '' : (n / 1e9).toFixed(9).replace(/0+$/, '').replace(/\.$/, '')
export const money = (n?: number | null, digits = 4) =>
  n == null
    ? '—'
    : (n < 0 ? '−' : '') +
      '$' +
      (Math.abs(n) / 1e9).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: Math.max(2, n !== 0 && Math.abs(n) < 1000000 ? 9 : digits),
      })
export const fmt = (amount: number | string) =>
  '$' + Number(amount).toLocaleString('en-US', { maximumFractionDigits: 10 })
// For per-unit display only. Quotes and settlement both use the gateway's integer calculator.
export const agreementAmount = (rate: Rate, amount: string | number = 0) =>
  Number(amount) * ((rate.agreement?.bps || 10000) / 10000)
export const unitName = (r: Rate) =>
  r.unit === 'character' ? '百万字符' : r.unit === 'audioSecond' ? '分钟' : r.unit === 'second' ? '秒' : '张'
export const qtyName = (r: Rate) =>
  r.unit === 'character' ? '字符' : r.unit === 'audioSecond' ? '秒' : r.unit === 'second' ? '秒' : '张'
export const unitDescription = (r: Rate) =>
  fmt(agreementAmount(r, r.each)) +
  ' / ' +
  unitName(r) +
  (r.unit !== 'image'
    ? ' · ' + (r.minQuantity || 1) + qtyName(r) + '起，每 ' + (r.step || 1) + qtyName(r) + ' 进位'
    : '')
export function unit(m: RawModel) {
  if (m.rate.mode === 'metered') return unitName(m.rate)
  return m.rate.mode === 'tokens'
    ? '百万输入 tokens'
    : m.rate.mode === 'request'
      ? m.kind === 'realtime'
        ? '会话'
        : '次'
      : m.rate.mode === 'variants'
        ? m.rate.unit === 'second'
          ? '秒起'
          : '张起'
        : '免费'
}
export const brand = (name: string) => {
  const key = name.toLowerCase()
  if (/gpt|^o[1-9]|dall-e|whisper|openai/.test(key)) return 'openai'
  if (/claude|anthropic/.test(key)) return 'claude'
  if (/kimi|moonshot/.test(key)) return 'kimi'
  if (/gemini|gemma/.test(key)) return 'gemini'
  if (/llama/.test(key)) return 'meta'
  return Object.keys(brandNames).find((k) => key.includes(k)) || 'mark'
}
const clocks = new Map<string, Intl.DateTimeFormat>()
export function localClock(zone: string, at: number) {
  let clock = clocks.get(zone)
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    if (clocks.size > 64) clocks.clear()
    clocks.set(zone, clock)
  }
  const { year, month, day, hour, minute } = Object.fromEntries(
    clock.formatToParts(at).map((x) => [x.type, x.value]),
  )
  const date = year + '-' + month + '-' + day
  return { date, time: hour + ':' + minute, day: new Date(date + 'T00:00:00Z').getUTCDay() || 7 }
}
export function windowAt(schedule: Schedule, at: number): PriceWindow | undefined {
  try {
    const { date, day, time } = localClock(schedule.zone, at)
    return schedule.days.includes(day) &&
      !schedule.offDates.includes(date) &&
      schedule.periods.some((p) => p.slice(0, 5) <= time && time < p.slice(6))
      ? 'peak'
      : 'off_peak'
  } catch {
    return undefined
  }
}
export const describe = (m: RawModel, at = Date.now()): Model => {
  const logo = m.card?.logo || brand(m.name)
  const priceWindow = m.rate.schedule && windowAt(m.rate.schedule, at)
  const base = priceWindow === 'peak' ? m.rate.schedule!.peak : m.rate
  const deal = m.rate.agreement
  const r = deal ? { ...base, agreement: deal.expires && deal.expires <= at ? null : deal } : base
  const info =
    r.mode === 'metered'
      ? unitDescription(r)
      : r.mode === 'tokens'
        ? '输入 ' +
          fmt(agreementAmount(r, r.input)) +
          '，输出 ' +
          fmt(agreementAmount(r, r.output)) +
          ' / 百万 tokens'
        : r.mode === 'request'
          ? (m.kind === 'realtime' ? '每个会话 ' : '每次调用 ') + fmt(agreementAmount(r, r.each))
          : r.mode === 'variants'
            ? Object.keys(r.values || {}).length + ' 种可用规格，按实际选择计费'
            : '免收调用费用'
  const context =
    m.kind === 'realtime'
      ? '最长 120 秒 · 8 次回复'
      : ['chat', 'responses', 'completion'].includes(m.kind)
        ? (m.contextLimit ? '上下文 ' + number(m.contextLimit) + ' · ' : '') +
          '最多输出 ' +
          number(m.maxOutput) +
          ' tokens'
        : kinds[m.kind]
  return {
    ...m,
    id: m.name,
    applied: r,
    priceWindow,
    logo,
    vendor: m.card?.vendor || brandNames[logo] || '自定义模型',
    type: kinds[m.kind] || m.kind,
    input: agreementAmount(
      r,
      r.values ? Math.min(...Object.values(r.values).map(Number)) : Number(r.input || r.each || 0),
    ),
    context,
    info,
  }
}
export function options(rows: { id: string; name: string }[]) {
  return Object.fromEntries(rows.map((r) => [r.id, r.name]))
}
