import { useState } from 'react'
import {
  ArrowUpRight,
  Bell,
  BellOff,
  CalendarDays,
  CircleCheck,
  Clock3,
  KeyRound,
  ReceiptText,
  RotateCcw,
  Settings2,
  Wallet,
} from 'lucide-react'
import { api, useAction, useSite } from './brain'
import { stamp } from './data'
import { Input, Form } from './common'
import { B, Box, Hint, Row, Toggle, cx } from './ui'

type Prefs = { percent: number; wallet: string | null; keyDays: number; planDays: number; review: boolean }
type Item = {
  kind: 'budget' | 'plan' | 'wallet' | 'keys' | 'review'
  event: string
  urgent: boolean
  laterUntil: number | null
  delayMinutes: number
  count?: number
  percent?: number | null
  expires?: number | null
}
export type MemberReminders = {
  project: string
  enabled: boolean
  version: number
  clock: number
  wallet: boolean
  prefs: Prefs
  items: Item[]
}

const describe = (item: Item) => {
  const percent = item.percent != null ? '已用 ' + item.percent + '%' : ''
  switch (item.kind) {
    case 'budget':
      return {
        icon: Wallet,
        title: '本月预算' + percent,
        detail: '含处理中请求的预留费用。',
        action: '查看额度',
        view: 'wallet',
      }
    case 'wallet':
      return {
        icon: Wallet,
        title: item.urgent ? '钱包余额已用尽' : '钱包可用余额偏低',
        detail: '扣除预留后的可用余额已达到提醒线。',
        action: '去钱包',
        view: 'wallet',
      }
    case 'keys':
      return {
        icon: KeyRound,
        title: item.count + ' 枚访问密钥即将到期',
        detail: '最早于 ' + stamp(item.expires, true) + ' 到期，请提前轮换。',
        action: '查看密钥',
        view: 'keys',
      }
    case 'plan':
      return {
        icon: CalendarDays,
        title: item.expires ? '套餐即将到期' : '本期套餐额度' + percent,
        detail: item.expires
          ? [percent ? '本期' + percent : '', stamp(item.expires, true) + ' 到期'].filter(Boolean).join(' · ')
          : '按当前计费周期计算，包含预留费用。',
        action: '查看套餐',
        view: 'wallet',
      }
    case 'review':
      return {
        icon: ReceiptText,
        title: '有待核对的调用',
        detail: '查看请求预留和实际计费情况。',
        action: '查看记录',
        view: 'logs',
      }
  }
}
const delayLabel = (minutes: number) =>
  minutes === 1440 ? '24 小时后提醒' : minutes === 60 ? '1 小时后提醒' : minutes + ' 分钟后提醒'
const route = 'profile/reminders'

export function MemberRows({ data, personal = false }: { data: MemberReminders; personal?: boolean }) {
  const { s, workspace, reload, privatePage } = useSite()
  const { busy, run, error } = useAction()
  if (!privatePage || s.user?.role !== 'member' || s.project !== data.project) return null
  const pending = data.items.filter((v) => !v.laterUntil),
    muted = data.items.filter((v) => v.laterUntil)
  const act = (v: Item) =>
    void run(
      async () => {
        await api(route, {
          action: v.laterUntil ? 'resume' : 'later',
          project: data.project,
          version: data.version,
          event: v.event,
        })
      },
      v.laterUntil ? '已恢复提醒' : '到时再次查看工作台即可看到提醒',
    )
  const render = (item: Item) => {
    const { icon: Icon, title, detail, action, view } = describe(item)
    const later = !!item.laterUntil
    return (
      <article
        className={cx('sn-r-row', item.urgent && !later && 'sn-r-urgent', later && 'sn-r-muted')}
        key={item.event}
      >
        <span>
          <Icon size={17} />
        </span>
        <div>
          <strong>{title}</strong>
          <p>{detail}</p>
          {later && <small>暂缓至 {stamp(item.laterUntil)}</small>}
          <div className="sn-r-tools">
            <button type="button" onClick={() => workspace(view)}>
              {action}
              <ArrowUpRight size={13} />
            </button>
            {(later || item.delayMinutes > 0) && (
              <button type="button" disabled={busy} onClick={() => act(item)}>
                {later ? <RotateCcw size={13} /> : <Clock3 size={13} />}
                {later ? '恢复提醒' : delayLabel(item.delayMinutes)}
              </button>
            )}
          </div>
        </div>
      </article>
    )
  }
  return (
    <section className="sn-r-list" aria-label="项目提醒">
      <header>
        <b>项目提醒</b>
        {pending.length > 0 && <span>{pending.length}</span>}
        {!personal && (
          <B size="sm" variant="ghost" icon={Settings2} onClick={() => workspace('profile/notice')}>
            提醒设置
          </B>
        )}
      </header>
      {pending.map(render)}
      {!pending.length && (
        <div className="sn-r-empty">
          {muted.length ? <BellOff size={16} /> : <CircleCheck size={16} />}
          {muted.length
            ? '项目提醒已暂缓，可随时恢复。'
            : data.enabled
              ? '当前项目没有需要处理的提醒。'
              : '当前项目已停用或到期，额度提醒已暂停。'}
        </div>
      )}
      {muted.length > 0 && (
        <details>
          <summary>已暂缓 · {muted.length} 条</summary>
          {muted.map(render)}
        </details>
      )}
      {error && (
        <button className="text-action" type="button" onClick={() => void reload()}>
          刷新项目提醒
        </button>
      )}
    </section>
  )
}

export default function ReminderSettings({ data }: { data: MemberReminders }) {
  const { s, current, reload } = useSite()
  const { run, busy, error } = useAction()
  const [draft, change] = useState<Prefs | null>(null)
  const [base, remember] = useState(data.prefs)
  const initial = data.prefs
  const form = draft || initial
  const dirty = draft && JSON.stringify(form) !== JSON.stringify(initial)
  const edit = (part: Partial<Prefs>) => {
    if (!draft) remember(data.prefs)
    change({ ...form, ...part })
  }
  if (s.user?.role !== 'member' || s.project !== data.project) return null
  const save = () =>
    void run(async () => {
      await api(route, { action: 'save', version: data.version, project: data.project, prefs: form })
      change(null)
    }, '本项目的提醒已更新')
  const stale = !!dirty && JSON.stringify(base) !== JSON.stringify(initial)
  return (
    <>
      <Box title="站内提醒" sub="只影响你在当前项目中的提醒。不会发送邮件、短信或外部推送。">
        <div className="live-pad pt-0">
          <Form
            submit="保存提醒设置"
            busy={busy}
            disabled={!dirty || stale}
            onSubmit={save}
            secondary={
              draft && (
                <B variant="border" disabled={busy} onClick={() => change(null)}>
                  放弃修改
                </B>
              )
            }
          >
            <div className="sn-r-scope">
              <Bell size={17} />
              <strong>{current?.name || '当前项目'}</strong>
              <small>在工作台和消息面板按需更新</small>
            </div>
            <div className="live-fields">
              <Input
                label="预算或套餐已用 · %"
                disabled={busy}
                v={Number.isNaN(form.percent) ? '' : form.percent}
                type="number"
                min={0}
                max={100}
                required
                hint="按月预算和本期套餐分别计算，含预留。填 0 关闭。"
                change={(v) => edit({ percent: v === '' ? Number.NaN : Number(v) })}
              />
              <Input
                label="钱包可用余额不高于 · USD"
                disabled={busy || !data.wallet}
                v={data.wallet ? (form.wallet ?? '') : ''}
                placeholder={data.wallet ? '留空关闭' : '当前项目未启用钱包'}
                inputMode="decimal"
                maxLength={17}
                hint={
                  data.wallet
                    ? '钱包承担费用时提醒。填 0 则仅在余额用尽时提醒。'
                    : '未启用预付费钱包，不会把空余额当成欠费。'
                }
                change={(v) => edit({ wallet: v.trim() || null })}
              />
              <Input
                label="套餐到期前 · 天"
                type="number"
                disabled={busy}
                v={Number.isNaN(form.planDays) ? '' : form.planDays}
                min={0}
                max={100}
                required
                hint="按实际结束时间提醒。已续期不重复提示。"
                change={(v) => edit({ planDays: v === '' ? Number.NaN : Number(v) })}
              />
              <Input
                label="密钥到期前 · 天"
                type="number"
                disabled={busy}
                v={Number.isNaN(form.keyDays) ? '' : form.keyDays}
                min={0}
                max={100}
                required
                hint="多枚密钥合并为一条。停用或已撤销的密钥不提醒。"
                change={(v) => edit({ keyDays: v === '' ? Number.NaN : Number(v) })}
              />
            </div>
            <small className="sn-r-note">
              提前天数可设为 1 至 100 天，填 0 关闭。临近到期时会缩短暂缓时长。
            </small>
            <Row
              name="有待核对的调用"
              desc="用量缺失或输出中断时，提醒查看对应记录。"
              side={
                <Toggle
                  label="有待核对的调用"
                  on={form.review}
                  change={(review) => !busy && edit({ review })}
                />
              }
            />
            {stale && <Hint tone="orange">提醒设置已在别处更改。请先放弃本次修改，再按最新设置调整。</Hint>}
            {error && (
              <button className="text-action" type="button" onClick={() => void reload()}>
                重新读取提醒设置
              </button>
            )}
          </Form>
        </div>
      </Box>
      <div className="box sn-r-box">
        <MemberRows data={data} personal />
      </div>
    </>
  )
}
