import {
  Activity,
  FileClock,
  FolderKanban,
  Layers3,
  Network,
  ReceiptText,
  UsersRound,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import type { User } from './data'

export const endpoint = 'identity/permissions/'
export type Area = {
  id: string
  label: string
  icon: LucideIcon
  write: string
  action: string
  detail: string
  empty: string
}
export const areas: Area[] = [
  {
    id: 'finance',
    label: '充值复核',
    icon: Wallet,
    write: 'finance.review',
    action: '确认或驳回',
    detail: '仅授权项目的人工充值。排除本人和本项目，超限交管理员。',
    empty: '暂无可复核的充值申请',
  },
  {
    id: 'applications',
    label: '注册申请',
    icon: UsersRound,
    write: 'applications.review',
    action: '通过或拒绝',
    detail: '仅限待审申请，按既定模板开通，不可赠送余额。',
    empty: '暂无待审注册申请',
  },
  {
    id: 'alerts',
    label: '服务告警',
    icon: Activity,
    write: 'alerts.claim',
    action: '认领与退回',
    detail: '查看未恢复事件，仅可退回自己认领的告警。',
    empty: '当前没有未恢复的告警',
  },
  {
    id: 'channels',
    label: '渠道健康',
    icon: Network,
    write: 'channels.switch',
    action: '暂停或启用',
    detail: '仅查看名称、厂商和运行状态。隐藏上游地址与密钥。',
    empty: '暂无可用的渠道记录',
  },
  {
    id: 'models',
    label: '模型服务',
    icon: Layers3,
    write: 'models.switch',
    action: '暂停或启用',
    detail: '查看模型、计费类型和状态，不开放价格与线路编辑。',
    empty: '尚未配置模型',
  },
  {
    id: 'pricing',
    label: '调价计划',
    icon: ReceiptText,
    write: 'pricing.cancel',
    action: '撤回计划',
    detail: '核对计划中的售价变动，仅可撤回他人的待生效计划。',
    empty: '暂无待生效的调价计划',
  },
  {
    id: 'projects',
    label: '项目概况',
    icon: FolderKanban,
    write: '',
    action: '',
    detail: '仅授权项目的状态、活跃密钥数与最近调用，不含余额。',
    empty: '当前范围内没有项目',
  },
  {
    id: 'audit',
    label: '审计摘要',
    icon: FileClock,
    write: '',
    action: '',
    detail: '近 24 小时的事件频次，隐藏操作者、对象和详细内容。',
    empty: '近 24 小时没有审计事件',
  },
]
export const allowed = (permissions: string[]) => areas.filter((a) => permissions.includes(a.id + '.read'))
export const writes = (permissions: string[]) => areas.some((a) => a.write && permissions.includes(a.write))
export const scoped = (permissions: string[]) =>
  permissions.includes('projects.read') || permissions.includes('finance.read')
export type StaffRole = { id: string; name: string; permissions: string[]; cap: string | null }
export type Grant = {
  id: string
  role: string
  user: string
  expires: number | null
  issued: number
  issuer: string
  all: boolean
  projects: string[]
}
export type StaffEvent = {
  at: number
  actor: string
  subject: string
  action: string
  detail: { reason?: string; roleName?: string; name?: string; action?: string }
}
export type Overview = {
  version: number
  roles: StaffRole[]
  grants: Grant[]
  roleLimit: number
  projectLimit: number
  previous: { role: string; name: string; before: StaffRole | null; at: number } | null
  events: StaffEvent[]
  time: number
  twoFactor: boolean
}
export type RequestChange = {
  path: string
  payload: Record<string, unknown>
  title: string
  submit: string
  explain: string
  keys?: string[]
  focus?: string
}
export type Editing = { user: User; grant?: Grant; role?: string }
export const labels: Record<string, string> = {
  'permissions.roles.save': '保存角色',
  'permissions.roles.remove': '删除角色',
  'permissions.roles.undo': '撤销角色变更',
  'permissions.assign': '分配角色',
  'permissions.revoke': '撤销授权',
  'permissions.invalidate': '安全变更撤销授权',
  'permissions.act.models': '模型启停',
  'permissions.act.channels': '渠道启停',
  'permissions.act.pricing': '撤回调价',
  'permissions.act.finance': '充值复核',
  'permissions.act.applications': '注册审批',
  'permissions.act.alerts': '处理告警',
}
export const verbs: Record<string, string> = {
  settled: '确认到账',
  declined: '驳回申请',
  approve: '通过申请',
  reject: '拒绝申请',
  pause: '暂停',
  enable: '启用',
  ack: '认领',
  resume: '退回',
  cancel: '撤回计划',
}
