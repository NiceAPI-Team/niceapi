import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowUpRight,
  Bell,
  CheckCheck,
  ChevronRight,
  ChevronDown,
  Pin,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react'
import { api, useAction, useSite } from './brain'
import { stamp } from './data'
import { B, IconBtn, Overlay, cx } from './ui'
const MemberRows = lazy(() => import('./site-reminders').then((m) => ({ default: m.MemberRows })))

export const linkNames = { help: '帮助中心', support: '联系支持', terms: '服务协议', privacy: '隐私政策' }
export type LinkName = keyof typeof linkNames
export type SiteLinks = Partial<Record<LinkName, string>>
export type Bulletin = {
  id: string
  title: string
  text: string
  pinned: boolean
  at: number | null
  end: number | null
  seen: boolean
  closed: boolean
  action: LinkName | ''
}
export type BulletinFeed = {
  items: Bulletin[]
  links: SiteLinks
  description: string
  clock: number
  next: number | null
}
type Mark = 'read' | 'dismiss' | 'restore'
const localKey = 'niceapi.site.news'
const publicListeners = new Set<() => void>()
let cache: Record<string, string> | undefined
function loadLocal() {
  try {
    const v = JSON.parse(localStorage.getItem(localKey) || '{}')
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, string>
  } catch {
    /* Private mode can disable persistent storage. */
  }
  return {}
}
function readLocal() {
  return (cache ??= loadLocal())
}
function subscribeLocal(fn: () => void) {
  publicListeners.add(fn)
  const changed = (e: StorageEvent) => {
    if (e.key === localKey) {
      cache = loadLocal()
      fn()
    }
  }
  window.addEventListener('storage', changed)
  return () => {
    publicListeners.delete(fn)
    window.removeEventListener('storage', changed)
  }
}
function usePublic() {
  const { s } = useSite()
  const feed = s.settings.bulletins
  const flags = useSyncExternalStore(subscribeLocal, readLocal)
  const items = (feed?.items || []).map((item) => ({
    ...item,
    seen: !!flags[item.id],
    closed: flags[item.id] === 'closed',
  }))
  const mark = (action: Mark, ids: string[]) => {
    const next = { ...readLocal() }
    for (const id of ids) {
      if (action === 'read' && next[id] === 'closed') continue
      delete next[id]
      next[id] = action === 'dismiss' ? 'closed' : 'seen'
    }
    // Only opaque revision identifiers are kept on a visitor's device.
    cache = Object.fromEntries(Object.entries(next).slice(-40))
    try {
      localStorage.setItem(localKey, JSON.stringify(cache))
    } catch {
      /* in-memory fallback */
    }
    publicListeners.forEach((fn) => fn())
  }
  return { feed, items, mark }
}

// Schedule one refresh at a visibility boundary, with no polling or background
// timers on sites without any scheduled event. Reconcile on returning to a tab.
function useSchedule(feed: BulletinFeed | undefined, refresh: () => Promise<unknown>) {
  const run = useRef(refresh)
  run.current = refresh
  const clock = feed?.clock,
    next = feed?.next
  useEffect(() => {
    let timer = 0,
      active = true,
      working = false
    const born = Date.now()
    const at = next && clock ? born + Math.max(25, next - clock + 75) : 0
    const arm = (wait: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(check, Math.min(wait, 2_000_000_000))
    }
    function check() {
      if (!active || document.hidden || working) return
      if (at && Date.now() < at && Date.now() - born < 60_000) {
        arm(at - Date.now())
        return
      }
      if (!at && Date.now() - born < 60_000) return
      window.clearTimeout(timer)
      working = true
      void run
        .current()
        .catch(() => {
          if (active && at) arm(30_000)
        })
        .finally(() => {
          working = false
        })
    }
    if (at) arm(Math.max(25, at - born))
    document.addEventListener('visibilitychange', check)
    return () => {
      active = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [clock, next])
}
export function externalLink(value?: string) {
  if (!value) return
  try {
    const u = new URL(value)
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.search ||
      !u.hostname.includes('.') ||
      /^\d+(\.\d+){3}$/.test(u.hostname) ||
      u.hostname.includes(':') ||
      /\.(localhost|local|internal|home\.arpa|lan)$/.test(u.hostname)
    )
      return
    return u
  } catch {
    return
  }
}
export function SiteLink({
  kind,
  links,
  domain = false,
}: {
  kind: LinkName
  links: SiteLinks
  domain?: boolean
}) {
  const url = externalLink(links[kind])
  if (!url) return null
  return (
    <a
      href={url.href}
      className="sn-link"
      target="_blank"
      rel="noopener noreferrer nofollow"
      referrerPolicy="no-referrer"
      title={url.host + ' · 在新窗口打开'}
    >
      {linkNames[kind]}
      {domain && <small>{url.host}</small>}
      <ArrowUpRight size={14} />
    </a>
  )
}

function useNews() {
  const { s, setBulletins } = useSite()
  const feed = s.bulletins
  const { busy, run } = useAction()
  const load = async (data?: { action: Mark; ids: string[] }) => {
    const updated = await api<BulletinFeed>('site/news', data)
    setBulletins(s.viewerId, updated)
  }
  const mark = (action: Mark, ids: string[]) =>
    void run(
      async () => {
        try {
          await load({ action, ids })
        } catch (e) {
          await load().catch(() => {})
          throw e
        }
      },
      '',
      false,
    )
  return { feed, mark, busy, load }
}
export function useBulletinCount() {
  const { s, privatePage } = useSite()
  const { feed, load } = useNews()
  useSchedule(feed, load)
  const pending =
    privatePage && s.user?.role === 'member' && s.reminders?.project === s.project
      ? s.reminders.items.filter((v) => !v.laterUntil).length
      : 0
  return pending + (feed?.items.filter((row) => !row.seen && !row.closed).length ?? 0)
}

type PanelProps = {
  items: Bulletin[]
  links: SiteLinks
  mark: (a: Mark, ids: string[]) => void
  busy?: boolean
  openId?: string
}
function NewsPanel({ items, links, mark, busy = false, openId }: PanelProps) {
  const [chosen, select] = useState(openId || '')
  const [archived, show] = useState(false)
  const visible = items.filter((row) => !row.closed),
    archivedCount = items.length - visible.length
  const unread = visible.filter((row) => !row.seen)
  return (
    <section className="sn-panel" aria-label="站点公告">
      <div className="sn-panel-top">
        <b>站点公告</b>
        {unread.length > 0 && <span>{unread.length} 条未读</span>}
        {unread.length > 0 && (
          <B
            size="sm"
            variant="ghost"
            icon={CheckCheck}
            disabled={busy}
            onClick={() =>
              mark(
                'read',
                unread.map((v) => v.id),
              )
            }
          >
            全部已读
          </B>
        )}
      </div>
      {(archived ? items : visible).map((row) => {
        const expanded = chosen === row.id
        const title = row.id.startsWith('legacy_') ? row.text : row.title
        return (
          <article key={row.id} className={cx('sn-story', expanded && 'sn-open', row.closed && 'sn-muted')}>
            <div className="sn-story-row">
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => {
                  select(expanded ? '' : row.id)
                  if (!expanded && !row.seen) mark('read', [row.id])
                }}
              >
                {row.pinned ? <Pin size={15} /> : <Bell size={15} />}
                <span>
                  <strong>
                    {title}
                    {!row.seen && <i aria-label="未读" />}
                  </strong>
                  <small>
                    {row.pinned ? '置顶 · ' : ''}
                    {row.at ? stamp(row.at) : '站点公告'}
                    {row.end ? ' · ' + stamp(row.end) + ' 到期' : ''}
                  </small>
                </span>
                <ChevronDown size={15} />
              </button>
              <IconBtn
                icon={row.closed ? RotateCcw : X}
                size={15}
                label={(row.closed ? '重新显示' : '收起公告') + ' · ' + row.title}
                disabled={busy}
                onClick={() => {
                  mark(row.closed ? 'restore' : 'dismiss', [row.id])
                  if (expanded) select('')
                }}
              />
            </div>
            {expanded && (
              <div className="sn-story-body">
                <p>{row.text}</p>
                {row.action && <SiteLink kind={row.action} links={links} domain />}
              </div>
            )}
          </article>
        )
      })}
      {archivedCount > 0 && (
        <button type="button" className="sn-archived" onClick={() => show((v) => !v)}>
          {archived ? '隐藏已收起的公告' : '查看已收起的公告 · ' + archivedCount}
        </button>
      )}
    </section>
  )
}

export function InboxBulletins() {
  const { popup, s, privatePage } = useSite()
  const { feed, mark, busy, load } = useNews()
  const refresh = useRef(load)
  refresh.current = load
  useEffect(() => {
    void refresh.current().catch(() => {})
  }, [])
  const support = feed?.links
  return (
    <>
      {privatePage && s.reminders && (
        <Suspense fallback={null}>
          <MemberRows data={s.reminders} />
        </Suspense>
      )}
      {!!feed?.items.length && (
        <NewsPanel items={feed.items} links={feed.links} busy={busy} mark={mark} openId={popup?.id} />
      )}
      {(support?.help || support?.support) && (
        <div className="sn-support">
          <SiteLink kind="help" links={support} />
          <SiteLink kind="support" links={support} />
        </div>
      )}
    </>
  )
}
export function PinnedBulletin() {
  const { pop } = useSite()
  const { feed, mark, busy } = useNews()
  const row = feed?.items.find((v) => v.pinned && !v.closed && !v.seen)
  if (!row) return null
  return (
    <section className="sn-pinned" aria-label="置顶公告">
      <button
        type="button"
        onClick={() => {
          pop('inbox', row.id)
          mark('read', [row.id])
        }}
      >
        <span>
          <Pin size={15} />
        </span>
        <b>{row.id.startsWith('legacy_') ? row.text : row.title}</b>
        <small>查看公告</small>
        <ChevronRight size={15} />
      </button>
      <IconBtn icon={X} label="收起置顶公告" disabled={busy} onClick={() => mark('dismiss', [row.id])} />
    </section>
  )
}

export function PublicTeaser() {
  const { s, pop } = useSite()
  const { items, feed, mark } = usePublic()
  const [open, show] = useState('')
  const row = items.find((v) => !v.closed)
  const title = row ? (row.id.startsWith('legacy_') ? row.text : row.title) : !feed ? s.settings.notice : ''
  return (
    <>
      <button
        className="announcement sn-teaser"
        type="button"
        onClick={() => {
          if (!row) {
            pop(title ? 'notice' : 'tour')
            return
          }
          show(row.id)
          if (!row.seen) mark('read', [row.id])
        }}
      >
        <span className="mini-spark">
          <Sparkles size={13} />
        </span>
        <span>{title || '智能路由，自动优选更快的线路'}</span>
        {row && items.filter((i) => !i.closed).length > 1 && (
          <small>+{items.filter((i) => !i.closed).length - 1}</small>
        )}
        <ChevronRight size={14} />
      </button>
      {open && feed && (
        <Overlay title="公告中心" close={() => show('')} width={590}>
          <NewsPanel items={items} links={feed.links} mark={mark} openId={open} />
        </Overlay>
      )}
    </>
  )
}

export function PublicLinks() {
  const { syncSite } = useSite()
  const { items, feed, mark } = usePublic()
  const [open, show] = useState(false)
  useSchedule(feed, syncSite)
  if (!feed) return null
  const links = Object.keys(linkNames) as LinkName[]
  return (
    <>
      {items.length > 0 && (
        <button type="button" onClick={() => show(true)}>
          站点公告
        </button>
      )}
      {links.map((kind) => (
        <SiteLink key={kind} kind={kind} links={feed.links} />
      ))}
      {open && (
        <Overlay title="公告中心" close={() => show(false)} width={590}>
          <NewsPanel items={items} links={feed.links} mark={mark} />
        </Overlay>
      )}
    </>
  )
}
export function usePublicDescription() {
  return useSite().s.settings.bulletins?.description
}
