// Parse public Kuma heartbeat JSON locally. Only selected IDs and three bounded
// numeric fields can enter the NiceAPI preview request. Never surface raw parse errors.
export type Sample = { status: number; at: number; ratio: number | null }
export type Samples = Record<string, Sample | null>
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function instant(raw: unknown, now: number) {
  if (typeof raw !== 'string' || raw.length > 40) return
  const parts = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(\.\d{1,9})?(Z|[+-]\d\d:\d\d)?$/.exec(raw)
  if (!parts) return
  const day = new Date(parts[1] + 'T00:00:00Z')
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== parts[1]) return
  const at = Date.parse(parts[1] + 'T' + parts[2] + (parts[3] || '') + (parts[4] || 'Z'))
  if (at >= 946684800000 && at <= now + 60000 && !parts[2].startsWith('24:')) return at
}

function sample(list: unknown, value: unknown, now: number): Sample | null {
  if (!Array.isArray(list) || list.length > 200) return null
  const ratio = typeof value === 'number' && value >= 0 && value <= 1 ? value : null
  let latest: Sample | null = null
  for (const beat of list) {
    if (!object(beat)) return null
    const at = instant(beat.time, now)
    const status = beat.status
    if (!at || typeof status !== 'number' || ![0, 1, 2, 3].includes(status)) return null
    if (!latest || at >= latest.at) latest = { at, status, ratio }
  }
  return latest
}

export function extractSamples(text: string, now: number): Samples {
  const bad = () => new Error('请选择含 heartbeatList 和 uptimeList 的 Uptime Kuma 公开心跳 JSON 文件。')
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw bad()
  }
  if (!object(data) || !object(data.heartbeatList) || !object(data.uptimeList)) throw bad()
  const ids = Object.keys(data.heartbeatList)
  if (!ids.length || ids.length > 256 || ids.some((id) => !/^[1-9]\d{0,9}$/.test(id))) throw bad()
  const out: Samples = {}
  for (const id of ids) out[id] = sample(data.heartbeatList[id], data.uptimeList[id + '_24'], now)
  return out
}
