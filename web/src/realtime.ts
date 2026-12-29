import type { Channel, Project } from './data'

export const realtimeChannel = (channel: Channel) =>
  channel.provider === 'openai' && channel.configured && !channel.limits?.profile && !channel.limits?.tpm

export function realtimeAddress(model: string, origin: string) {
  const url = new URL('/v1/realtime', origin)
  url.username = url.password = ''
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  url.protocol = local && url.protocol === 'http:' ? 'ws:' : 'wss:'
  url.searchParams.set('model', model)
  return url.href
}

export function realtimeRestriction(project?: Project) {
  const protection = project?.rules.protection
  if (protection?.stateless) return '当前项目要求无状态调用'
  if ([protection?.contact, protection?.secrets].some((v) => v && v !== 'off'))
    return '当前项目已启用文本保护'
  if (project?.rules.capacity?.tpm) return '当前项目设置了每分钟 token 上限'
  return ''
}
