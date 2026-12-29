// Pure, offline browser projection. Never persist raw rows or pass them to api().
// No fetch, dynamic evaluation or spreadsheet formulas.
export type ChannelDraft = {
  ref: string
  name: string
  provider: string
  profile?: string
  url: string
  wasEnabled: boolean
  multi?: boolean
}
type LaneDraft = { ref: string; upstream: string; priority: number; weight: number }
type ModelDraft = {
  name: string
  kind: string
  lanes: LaneDraft[]
  rate?: Record<string, string | number> | null
  warning?: string
}
export type Manifest = {
  format: 'niceapi-draft-1'
  group: string
  channels: ChannelDraft[]
  models: ModelDraft[]
  warnings: string[]
  filtered?: number
  skipped?: number
}
export const columns = {
  channel: '渠道名称',
  provider: '协议或渠道类型',
  url: 'API 基础地址',
  model: '对外模型',
  upstream: '上游模型或部署名',
  kind: '模型类型',
  aliases: '别名映射表',
  weight: '权重',
  priority: '优先级',
  status: '原站状态',
  group: '原站分组',
  input: '输入单价',
  output: '输出单价',
  read: '缓存读取',
  write: '缓存写入',
  write1h: '一小时写入',
  each: '按次单价',
  id: '原站渠道编号',
  skip: '忽略此列',
}
export type Column = keyof typeof columns | ''
export type Sheet = { heads: string[]; rows: string[][]; mapping: Column[] }
const aliases: Record<keyof typeof columns, string[]> = {
  channel: ['渠道', '渠道名', '名称', 'name', 'channelname', 'channel'],
  provider: ['provider', 'type', 'channeltype', '渠道类型', '协议', '厂商'],
  url: ['url', 'baseurl', 'apiurl', '地址', '上游地址', '基础地址', '接口地址'],
  model: ['model', 'models', '模型', '模型名', '模型名称', '模型列表', 'publicmodel', 'alias'],
  upstream: ['upstream', 'upstreammodel', '上游名', '真实模型', '上游模型', 'deployment', '部署名', 'remote'],
  kind: ['kind', 'modeltype', '模型类别'],
  aliases: ['modelmapping', '映射表', '模型映射', 'aliases'],
  weight: ['weight'],
  priority: ['priority'],
  status: ['status', 'enabled', '状态', '启用'],
  group: ['group', 'groups', '分组'],
  input: ['input', 'inputprice', '输入'],
  output: ['output', 'outputprice', '输出'],
  each: ['each', 'requestprice', '次价', '按次'],
  read: ['read', 'cacheread'],
  write: ['write', 'cachewrite'],
  write1h: ['write1h', 'cachewrite1h'],
  id: ['id', 'channelid', '渠道编号'],
  skip: [],
}
export const sampleCsv =
  '\uFEFF渠道名称,协议,基础地址,对外模型,上游模型,模型类型,权重,优先级,输入单价,输出单价\r\n示例主站,openai,https://api.example.com/v1,assistant,chat-1,chat,80,2,1.2,4.8\r\n示例备站,openai,https://backup.example.com/v1,assistant,chat-backup,chat,20,1,1.2,4.8\r\n'
const flatten = (s: string) => s.toLowerCase().replace(/[\s_./-]/g, '')
const forbidden =
  /password|passwd|passphrase|pwd|privatekey|accesskey|apikey|secret|authorization|authheader|token|credential|cookie|session|authkey|密钥|秘钥|口令|令牌|密码|凭据|认证信息|^key$|^auth$|^keys$|^channelinfo$|^headeroverride$|^paramoverride$/
const sensitive =
  /(?:bearer|basic)\s+\S+|(?:authorization|cookie|secret|password|passwd|access[ _-]?key|api[ _-]?key|token|密钥|口令|密码|令牌)\s*[:=：]|private key-----|(?:^|[^a-z0-9])(?:sk-|nk_|rk-|gh[pousr]_|github_pat_|AKIA|AIza|ya29\.|xox[bp]-)[a-z0-9_.-]{8,}|eyJ[a-z0-9_-]{8,}\.[a-z0-9._-]{6,}|[a-f0-9]{40,}|(?:sk|nk|ghp|github_pat|AIza)[_-]?[a-z0-9_-]{15,}/i
function clean(s: string) {
  if (sensitive.test(s) || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s))
    throw Error('检测到疑似凭据或控制字符。请先在本地移除敏感内容。')
  return s.trim()
}
function asText(v: unknown, max = 160) {
  if (typeof v !== 'string' || !clean(v) || [...v].length > max || v.includes('://'))
    throw Error('文字字段无效或过长。只在基础地址列填写网址。')
  return v.trim()
}
function model(v: unknown) {
  const id = asText(v)
  if (!/^[a-z0-9_.:+@-][a-z0-9_.:+@/-]*$/i.test(id) || id.includes('..') || id.includes('//'))
    throw Error('模型名需使用英文字母、数字或常用分隔符。')
  return id
}
function validUrl(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > 500 ||
    !/^https?:\/\/[^/]/i.test(clean(value)) ||
    /[?#%\\\s]/.test(value)
  )
    throw Error('请填写完整的 HTTP(S) 基础地址，不含账号、查询串或片段。')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw Error('基础地址格式不正确。')
  }
  if (
    url.username ||
    url.password ||
    url.pathname.split('/').some((v) => v.length > 64) ||
    /\/(chat\/completions|completions|embeddings|messages|responses|models)\/?$/i.test(url.pathname)
  )
    throw Error('基础地址不能包含凭据或具体接口后缀。')
  return url
}
function exact(v: unknown, keys: string[]): asserts v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !keys.includes(k)))
    throw Error('清单含额外字段或结构不正确。请勿上传原始配置。')
}
function parseJSON(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    throw Error('JSON 结构无效。请检查引号、逗号和文件编码。')
  }
}
function uint(v: unknown, min: number, max: number) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN
  if (!Number.isSafeInteger(n) || n < min || n > max) throw Error(`数值需为 ${min} 到 ${max} 之间的整数。`)
  return n
}
function amount(value: unknown) {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^(?:0|[1-9]\d{0,6})(\.\d{1,6})?$/.test(String(value)) ||
    Number(value) > 1000000
  )
    throw Error('请使用 0 到 1000000 之间的美元单价，最多六位小数。')
  return String(value).includes('.') ? String(value).replace(/0+$/, '').replace(/\.$/, '') : String(value)
}
function validateRate(rate: unknown) {
  if (rate == null) return
  const keys = ['input', 'output', 'read', 'write', 'write1h']
  exact(rate, ['mode', ...keys, 'each'])
  if (rate.mode === 'request') {
    exact(rate, ['mode', 'each'])
    if (amount(rate.each) === '0') throw Error('按次价格应大于零。')
  } else if (rate.mode === 'tokens') {
    exact(rate, ['mode', ...keys])
    const values = keys
      .filter((k) => k === 'input' || k === 'output' || Object.hasOwn(rate, k))
      .map((k) => amount(rate[k]))
    if (values.every((v) => v === '0')) throw Error('免费模型请留空价格，并在核对时明确选择免费。')
  } else throw Error('仅支持按次或按量试算。')
}

export const kinds = [
  'chat',
  'responses',
  'embedding',
  'completion',
  'image',
  'imageEdit',
  'moderation',
  'speech',
  'rerank',
  'transcription',
  'translation',
  'video',
]
export function validated(raw: unknown): Manifest {
  exact(raw, ['format', 'group', 'channels', 'models', 'warnings', 'filtered', 'skipped'])
  if (raw.format !== 'niceapi-draft-1' || !Array.isArray(raw.channels) || !Array.isArray(raw.models))
    throw Error('请使用脱敏后的 NiceAPI 清单。')
  if (!raw.channels.length || raw.channels.length > 200 || raw.models.length > 500)
    throw Error('每批需有 1 至 200 条渠道，最多 500 个模型。')
  asText(raw.group, 64)
  const ids = new Set<string>(),
    names = new Set<string>()
  for (const c of raw.channels) {
    exact(c, ['ref', 'name', 'provider', 'profile', 'url', 'wasEnabled', 'multi'])
    if (typeof c.ref !== 'string' || !/^[1-9]\d{0,19}$/.test(c.ref) || ids.has(c.ref))
      throw Error('渠道编号无效或重复。')
    ids.add(c.ref)
    const name = asText(c.name, 96).toLowerCase()
    if (names.has(name)) throw Error('存在同名渠道。')
    names.add(name)
    if (!['openai', 'anthropic', 'gemini'].includes(asText(c.provider))) throw Error('不支持此上游协议。')
    if (
      c.profile !== undefined &&
      (!['', 'azure', 'azure-entra', 'openrouter', 'ollama'].includes(String(c.profile)) ||
        typeof c.profile !== 'string')
    )
      throw Error('不支持此渠道接入模式。')
    if ([c.multi, c.wasEnabled].some((v) => v !== undefined && typeof v !== 'boolean'))
      throw Error('渠道状态需要布尔值。')
    validUrl(c.url)
  }
  names.clear()
  for (const row of raw.models) {
    exact(row, ['name', 'kind', 'rate', 'warning', 'lanes'])
    const name = model(row.name)
    if (names.has(name)) throw Error('存在同名模型。')
    names.add(name)
    if (!kinds.includes(asText(row.kind))) throw Error('不支持此模型类型。')
    validateRate(row.rate)
    if (row.warning !== undefined) asText(row.warning, 512)
    if (!Array.isArray(row.lanes) || !row.lanes.length || row.lanes.length > 32)
      throw Error('单个模型需要 1 至 32 条线路。')
    const seen = new Set<string>()
    for (const lane of row.lanes) {
      exact(lane, ['ref', 'upstream', 'priority', 'weight'])
      if (typeof lane.ref !== 'string' || !ids.has(lane.ref) || seen.has(lane.ref))
        throw Error('引用了缺失或重复的渠道。')
      seen.add(lane.ref)
      model(lane.upstream)
      uint(lane.priority === undefined ? 1 : lane.priority, 1, 1000)
      uint(lane.weight === undefined ? 0 : lane.weight, 0, 10000)
    }
  }
  for (const v of [raw.filtered, raw.skipped]) if (v !== undefined) uint(v, 0, 5000)
  const warnings = raw.warnings === undefined ? [] : raw.warnings
  if (!Array.isArray(warnings) || warnings.length > 20000) throw Error('转换提示格式无效。')
  for (const w of warnings) asText(w, 2048)
  return { ...raw, warnings } as Manifest
}
export function projection(v: Manifest) {
  const d = validated(v)
  return {
    format: d.format,
    group: d.group,
    channels: d.channels,
    models: d.models.map((m) => ({ name: m.name, kind: m.kind, lanes: m.lanes, rate: m.rate })),
  }
}
export function validatePrefix(value: string, d: Manifest) {
  clean(value)
  if (value && !/^[a-z0-9][a-z0-9_-]{0,23}$/i.test(value))
    throw Error('前缀以字母或数字开头，允许 _ 和 -，最多 24 位。')
  for (const c of d.channels) asText(value + c.name, 96)
  for (const m of d.models) model(value + m.name)
}

function parseTable(raw: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let line: string[] = [],
    value = '',
    quoted = false,
    after = false
  const push = () => {
    if (line.length >= 24 || value.length > 32768) throw Error('单行最多 24 列，单元格最多 32768 字符。')
    line.push(clean(value))
    value = ''
    after = false
  }
  for (let i = 0; i <= raw.length; i++) {
    const c = raw[i] ?? '\n'
    if (quoted) {
      if (c !== '"') value += c
      else if (raw[i + 1] === '"') {
        value += '"'
        i++
      } else {
        quoted = false
        after = true
      }
    } else if (c === delimiter) push()
    else if (c === '\n' || c === '\r') {
      push()
      if (line.some(Boolean)) rows.push(line)
      if (rows.length > 5001) throw Error('最多读取 5000 行。')
      line = []
      if (c === '\r' && raw[i + 1] === '\n') i++
    } else if (!value && !after && c === '"') {
      quoted = true
    } else if (c === '"' || after) throw Error(`第 ${rows.length + 1} 行引号不匹配。`)
    else value += c
  }
  if (quoted) throw Error('文件末尾仍有未闭合的双引号。')
  return rows
}
function table(heads: string[], rows: string[][]): Sheet {
  if (!heads?.length || heads.length > 24 || !rows.length || rows.length > 5000)
    throw Error('需要列标题和 1 至 5000 行数据，最多 24 列。')
  const keys = heads.map(flatten)
  if (keys.some((k) => !k || forbidden.test(k)) || new Set(keys).size !== heads.length)
    throw Error('列名缺失、重复或含敏感字段。请先移除整列账号和凭据。')
  for (const h of heads) asText(h, 64)
  for (const [i, row] of rows.entries()) {
    if (row.length !== heads.length) throw Error(`第 ${i + 2} 行列数不匹配。含逗号的单元格需用双引号包裹。`)
    for (const cell of row) {
      clean(cell)
      if (cell.length > 32768 || cell.startsWith('=')) throw Error(`第 ${i + 2} 行含公式或单元格过长。`)
      if (cell.includes('://')) validUrl(cell)
    }
  }
  const mapping = keys.map(
    (k) =>
      (Object.keys(columns) as (keyof typeof columns)[]).find(
        (f) => aliases[f].includes(k) || flatten(columns[f]) === k,
      ) || '',
  )
  return { heads, rows, mapping }
}
function jsonTable(data: unknown): Sheet {
  if (!Array.isArray(data) && data && typeof data === 'object') {
    exact(data, ['data', 'items', 'channels'])
    if (Object.keys(data).length !== 1) throw Error('仅支持单个已脱敏的渠道数组。')
    if (data.data !== undefined) {
      exact(data.data, ['items'])
      data = data.data.items
    } else data = data.items ?? data.channels
  }
  if (!Array.isArray(data) || !data.length || data.length > 5000)
    throw Error('请使用脱敏渠道数组、表格或 NiceAPI 清单。')
  const heads = new Set<string>()
  for (const row of data) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('需要一组字段一致的记录。')
    for (const h of Object.keys(row)) heads.add(h)
    if (heads.size > 24) throw Error('导入字段过多。请先删除不需要的列。')
  }
  const names = [...heads]
  return table(
    names,
    data.map((row) =>
      names.map((h) => {
        const v = Object.hasOwn(row, h) ? row[h] : null
        if (v == null) return ''
        if (['string', 'number', 'boolean'].includes(typeof v)) return clean(String(v))
        if (flatten(h) === 'models' && Array.isArray(v)) return v.map(model).join(',')
        if (flatten(h) === 'modelmapping' && !Array.isArray(v)) {
          parseAliases(v)
          return JSON.stringify(v)
        }
        throw Error('不接收嵌套配置。请先整理成脱敏的平面字段。')
      }),
    ),
  )
}
export function parseLocal(file: string, raw: string): Sheet | Manifest {
  const body = raw.replace(/^\uFEFF/, '')
  if (!body || body.includes('\uFFFD') || new TextEncoder().encode(body).length > 2097152)
    throw Error('请选择 2 MiB 以内的 UTF-8 文件。')
  if (/^\s*(?:https?|file):\/\//i.test(body)) throw Error('不支持从网址拉取清单。')
  if (/\.json$/i.test(file)) {
    const data = parseJSON(body)
    if (/\.niceapi\.json$/i.test(file) || (data && typeof data === 'object' && 'format' in data))
      return validated(data)
    return jsonTable(data)
  }
  if (!/\.(?:csv|tsv)$/i.test(file)) throw Error('仅支持 CSV、TSV 或 JSON 文件。')
  const [heads, ...rows] = parseTable(body, /\.tsv$/i.test(file) ? '\t' : ',')
  return table(heads, rows)
}

function parseAliases(raw: unknown) {
  const v = typeof raw === 'string' ? parseJSON(raw) : raw
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > 500)
    throw Error('别名映射需为最多 500 项的名称字典。')
  if (Object.keys(v).some((k) => forbidden.test(flatten(k)))) throw Error('映射表包含敏感字段。')
  return new Map(Object.entries(v).map(([k, value]) => [model(k), model(value)]))
}
function resolveAlias(name: string, aliases: Map<string, string>) {
  const seen = new Set<string>()
  while (aliases.has(name)) {
    if (seen.has(name)) throw Error('别名映射存在循环。')
    seen.add(name)
    name = aliases.get(name)!
  }
  return name
}
type Profile = [string, string?, string?]
// Numeric provider codes follow the projected New API channels table.
const services: Record<string, Profile> = {
  1: ['openai', 'https://api.openai.com/v1'],
  3: ['openai', '', 'azure'],
  4: ['openai', 'http://127.0.0.1:11434/v1', 'ollama'],
  14: ['anthropic', 'https://api.anthropic.com/v1'],
  20: ['openai', 'https://openrouter.ai/api/v1', 'openrouter'],
  24: ['gemini', 'https://generativelanguage.googleapis.com/v1beta'],
  25: ['openai', 'https://api.moonshot.cn/v1'],
  40: ['openai', 'https://api.siliconflow.cn/v1'],
  42: ['openai', 'https://api.mistral.ai/v1'],
  43: ['openai', 'https://api.deepseek.com/v1'],
  62: ['openai'],
  63: ['openai'],
}
const codes: Record<string, string> = {
  openai: '1',
  azure: '3',
  ollama: '4',
  anthropic: '14',
  claude: '14',
  openrouter: '20',
  gemini: '24',
  moonshot: '25',
  siliconflow: '40',
  mistral: '42',
  deepseek: '43',
  vllm: '62',
  sglang: '63',
}
type Values = Partial<Record<keyof typeof columns, string>>
function rowValues(sheet: Sheet, row: string[]): Values {
  const v: Values = {}
  for (const [i, k] of sheet.mapping.entries()) if (k && k !== 'skip' && row[i]) v[k] = row[i]
  return v
}
const groupsFor = (value?: string) => [...new Set((value || 'default').split(',').map((v) => asText(v, 64)))]
export function groups(sheet: Sheet) {
  const i = sheet.mapping.indexOf('group')
  if (i < 0) return ['default']
  const found = new Set<string>()
  for (const row of sheet.rows) {
    for (const g of groupsFor(row[i])) found.add(g)
    if (found.size > 200) throw Error('分组超过 200 个，请先按分组拆分表格。')
  }
  return [...found]
}
function provider(v: Values) {
  const code = flatten(v.provider || '')
  const type = Object.hasOwn(codes, code) ? codes[code] : code
  if (!Object.hasOwn(services, type))
    throw Error('暂不支持该协议。请明确填写 openai、anthropic、gemini 或支持的厂商类型。')
  const [provider, base, profile] = services[type]
  const url = validUrl(v.url || base)
  if (url.pathname === '/')
    url.pathname =
      profile === 'azure'
        ? '/openai/v1'
        : profile === 'openrouter'
          ? '/api/v1'
          : provider === 'gemini'
            ? '/v1beta'
            : '/v1'
  return { provider, url: url.href.replace(/\/+$/, ''), ...(profile ? { profile } : {}) }
}
function pricing(v: Values) {
  const rates: Record<string, string> = {}
  for (const k of ['each', 'input', 'output', 'read', 'write', 'write1h'] as const)
    if (v[k]) rates[k] = amount(v[k])
  if (!Object.keys(rates).length) return null
  const rate = { mode: rates.each ? 'request' : 'tokens', ...rates }
  validateRate(rate)
  return rate
}
function enabled(v: Values, legacy: boolean) {
  if (!v.status) return !legacy
  if (['true', 'on', 'enabled', '1', '启用', '是'].includes(v.status.toLowerCase())) return true
  if (['false', 'off', 'disabled', '0', '2', '3', '否', '停用', '禁用'].includes(v.status.toLowerCase()))
    return false
  throw Error('状态无效，请用启用、停用、1 或 0。')
}
export function assemble(sheet: Sheet, group: string): Manifest {
  const mapping = sheet.mapping.filter((v) => v !== 'skip')
  if (mapping.some((k) => !k)) throw Error('仍有未识别列。请选择含义或明确忽略。')
  if (new Set(mapping).size !== mapping.length) throw Error('多个列映射到同一字段，请重新选择。')
  if (!mapping.includes('channel') || !mapping.includes('provider') || !mapping.includes('model'))
    throw Error('需要渠道名称、协议或渠道类型、对外模型三列。')
  const channels = new Map<string, ChannelDraft>()
  const modelRows = new Map<string, ModelDraft>()
  const priorities = new Set<number>()
  const sourceIds = new Map<string, string>()
  const sourceNames = new Map<string, string>()
  const warnings = new Set<string>()
  let filtered = 0
  for (const [i, line] of sheet.rows.entries()) {
    const v = rowValues(sheet, line)
    try {
      if (!groupsFor(v.group).includes(group)) {
        filtered++
        continue
      }
      const legacy = /^\d+$/.test(v.provider || '')
      const name = asText(v.channel, 96),
        key = name.toLowerCase()
      const prior = channels.get(key)
      if (v.id) {
        uint(v.id, 1, Number.MAX_SAFE_INTEGER)
        if (
          (sourceIds.has(v.id) && sourceIds.get(v.id) !== key) ||
          (sourceNames.has(key) && sourceNames.get(key) !== v.id)
        )
          throw Error('渠道编号和名称无法一一对应。')
        sourceIds.set(v.id, key)
        sourceNames.set(key, v.id)
      }
      const channel: ChannelDraft = {
        name,
        ref: prior?.ref || String(channels.size + 1),
        ...provider(v),
        wasEnabled: enabled(v, legacy),
      }
      if (!v.url) warnings.add('部分渠道未填地址，已使用厂商默认地址，请核对服务区域。')
      if (prior && JSON.stringify(prior) !== JSON.stringify(channel))
        throw Error('同一渠道的协议、基础地址或启用状态不一致。')
      channels.set(key, channel)
      if (channels.size > 200) throw Error('每批最多 200 条渠道。')
      const aliases = v.aliases ? parseAliases(v.aliases) : new Map<string, string>()
      const names = (v.model || '').split(',').map((v) => model(v.trim()))
      if (v.upstream && (names.length !== 1 || aliases.size))
        throw Error('多个对外模型请分别填写上游名或使用别名映射表。')
      const weight = uint(v.weight || (legacy ? 0 : 100), 0, 10000)
      const priority = uint(v.priority || 0, 0, Number.MAX_SAFE_INTEGER)
      priorities.add(priority)
      if (!channel.wasEnabled || !weight) warnings.add('停用渠道或零权重线路不会参与调度，请在发布前核对。')
      if (legacy && !v.status) warnings.add('原站状态缺失，相关线路将按停用处理。')
      if (legacy && !v.weight) warnings.add('原站权重缺失，相关线路权重按 0 处理。')
      if (!v.kind) warnings.add('未填写类型的模型默认为对话，请核对向量、图像等非对话模型。')
      const kind = v.kind || 'chat'
      if (!kinds.includes(kind)) throw Error('模型类型无效。')
      const rate = pricing(v)
      if (rate?.mode === 'tokens' && !['chat', 'embedding', 'responses', 'completion'].includes(kind))
        throw Error('此模型类型请填写按次单价或留空待核对。')
      for (const id of names) {
        const upstream = v.upstream ? model(v.upstream) : resolveAlias(id, aliases)
        const current: ModelDraft = modelRows.get(id) || { name: id, kind, rate, lanes: [] }
        if (current.kind !== kind || JSON.stringify(current.rate) !== JSON.stringify(rate))
          throw Error('同名模型的类型或价格不一致，请统一后再试。')
        if (current.lanes.some((l) => l.ref === channel.ref)) throw Error('同一模型重复引用同一渠道。')
        if (current.lanes.length >= 32) throw Error('每个模型最多 32 条线路。')
        current.lanes.push({ ref: channel.ref, upstream, priority, weight: channel.wasEnabled ? weight : 0 })
        modelRows.set(id, current)
        if (modelRows.size > 500) throw Error('每批最多 500 个模型。')
      }
    } catch (e) {
      throw Error(`第 ${i + 2} 行 · ${e instanceof Error ? e.message : '无法处理'}`)
    }
  }
  if (!channels.size) throw Error('当前分组没有可迁入的渠道。')
  if (priorities.size > 1000) throw Error('优先级超过 1000 档。')
  const levels = new Map([...priorities].sort((a, b) => a - b).map((v, i) => [v, i + 1]))
  for (const m of modelRows.values()) for (const l of m.lanes) l.priority = levels.get(l.priority)!
  if (mapping.includes('priority')) warnings.add('已按原相对顺序重新编号优先级，数值越大越优先。')
  return validated({
    format: 'niceapi-draft-1',
    group,
    channels: [...channels.values()],
    models: [...modelRows.values()],
    warnings: [...warnings],
    filtered,
  })
}
