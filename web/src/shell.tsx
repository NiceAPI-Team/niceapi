import { useEffect, useState, type ReactNode } from 'react'
import {
  House,
  PanelsTopLeft,
  Box,
  MessagesSquare,
  KeyRound,
  ChartNoAxesCombined,
  Wallet,
  UsersRound,
  Gift,
  Settings2,
  FileClock,
  Puzzle,
  ArrowUpRight,
  ChevronRight,
  ChevronsUpDown,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Menu,
  X,
  Bell,
  BookOpen,
  Building2,
  ShieldCheck,
  Route,
  Activity,
  Layers3,
  Network,
  ReceiptText,
  FolderKanban,
  Globe,
  UserRound,
  type LucideIcon,
} from 'lucide-react'
import { useSite, roleStart } from './brain'
import { AccountMenu, SpaceMenu } from './actions'
import { money, roles, type State } from './data'
import { B, Avatar, Brand, ThemeBtn, IconBtn, SearchBox, Empty, Overlay, cx } from './ui'
type Nav = [string, string, LucideIcon, string?, number?]
type Group = [string, Nav[]]
export function menus(s: State): Group[] {
  const root = s.user?.role === 'admin',
    editor = s.user?.role !== 'viewer'
  if (root)
    return [
      [
        '工作台',
        [
          ['home', '运营总览', PanelsTopLeft],
          ['logs', '调用记录', ChartNoAxesCombined, '', s.hasReview ? 1 : 0],
          ['health', '服务监控', Activity],
        ],
      ],
      [
        '模型与网关',
        [
          ['channels', '上游渠道', Network],
          ['models', '模型管理', Layers3],
          ['routing', '智能路由', Route],
          ['prices', '定价中心', ReceiptText],
          ['play', '模型测试', MessagesSquare],
        ],
      ],
      [
        '用户与账务',
        [
          ['accounts', '用户管理', UsersRound],
          ['projects', '项目与预算', FolderKanban],
          ['keys', '访问密钥', KeyRound],
          ['finance', '资金管理', Wallet, '', s.depositQueue],
          ['plans', '套餐管理', Box],
          ['rewards', '奖励与邀请', Gift],
        ],
      ],
      [
        '系统',
        [
          ['plugins', '插件中心', Puzzle],
          ['audit', '审计日志', FileClock],
          ['settings', '平台设置', Settings2],
        ],
      ],
    ]
  const work: Nav[] = [
    ['home', '工作台', House],
    ['models', '模型广场', Box],
  ]
  if (editor) work.push(['play', '模型体验', MessagesSquare])
  work.push(['keys', '访问密钥', KeyRound], ['logs', '用量明细', ChartNoAxesCombined])
  const prepaid = s.projects.find((p) => p.id === s.project)?.rules.prepaid
  const acct: Nav[] = [['wallet', prepaid ? '钱包与套餐' : '预算与用量', Wallet]]
  if (editor && (s.rewards?.daily || s.rewards?.referrals || s.rewards?.account.balance))
    acct.push(['rewards', '奖励与邀请', Gift])
  acct.push(['profile', '个人设置', Settings2])
  return [
    ['工作空间', work],
    ['我的账户', acct],
  ]
}
function messages(s: State) {
  const rows: { title: string; detail: string; view: string }[] = []
  if (s.profile.review && s.hasReview)
    rows.push({ title: '有待核对的请求', detail: '查看预留金额和上游实际用量。', view: 'logs' })
  if (s.depositQueue)
    rows.push({
      title: s.depositQueue + ' 笔充值待审批',
      detail: '请核对入账依据和实际金额。',
      view: 'finance',
    })
  const soon = s.keys.filter(
    (k) =>
      k.enabled &&
      !k.revoked &&
      k.expires &&
      k.expires > s.clock &&
      k.expires - s.clock <= s.profile.expiryDays * 86400000,
  )
  if (soon.length)
    rows.push({
      title: soon.length + ' 枚密钥即将到期',
      detail: '提前轮换密钥，避免影响调用。',
      view: 'keys',
    })
  for (const p of s.projects) {
    if (
      p.subscription?.active &&
      p.subscription.ends > s.clock &&
      p.subscription.ends - s.clock <= s.profile.planDays * 86400000
    )
      rows.push({
        title: p.name + ' 套餐即将到期',
        detail:
          p.subscription.name +
          ' 将于 ' +
          new Date(p.subscription.ends).toLocaleDateString('zh-CN') +
          ' 到期',
        view: s.user?.role === 'admin' ? 'plans' : 'wallet',
      })
    if (p.budget && ((p.usage.spent + p.usage.held) / p.budget) * 100 >= s.profile.budgetAlert)
      rows.push({
        title: p.name + ' 接近月预算',
        detail: '已用 ' + money(p.usage.spent) + '，预留 ' + money(p.usage.held),
        view: s.user?.role === 'admin' ? 'projects' : 'wallet',
      })
    if (p.rules.prepaid && p.wallet && p.wallet.available <= Number(s.profile.balanceAlert) * 1e9)
      rows.push({
        title: p.name + ' 余额提醒',
        detail: '可用余额 ' + money(p.wallet.available),
        view: s.user?.role === 'admin' ? 'finance' : 'wallet',
      })
  }
  return rows
}
export function Shell({ children }: { children: ReactNode }) {
  const {
    s,
    user,
    role,
    workspace,
    inAdmin,
    profile,
    go,
    path,
    view,
    pop,
    navOpen,
    setNav,
    slim,
    collapse,
    current: project,
    readOnly,
  } = useSite()
  const scope = role
  const groups = menus(s),
    flat = groups.flatMap((g) => g[1]),
    item = flat.find((n) => n[0] === view)
  const org = {
    org: inAdmin ? '管理后台' : project?.name || '我的工作台',
    title: roles[user!.role],
    tone: inAdmin ? 'violet' : 'sky',
  }
  const name = profile.displayName || user!.name
  const heading =
    item?.[1] ||
    (
      {
        profile: '个人设置',
        start: '接入应用',
        play: '模型测试',
        batch: '批处理',
        lab: '接口调试',
        models: '模型广场',
      } as Record<string, string>
    )[view] ||
    '概览'
  const [fold, setFold] = useState<string[]>([])
  const expand = (label: string) =>
    setFold((g) => (g.includes(label) ? g.filter((v) => v !== label) : [...g, label]))
  const fresh = messages(s).length + (s.openAlerts || 0)
  const dock = flat.filter((a) =>
    (inAdmin ? ['home', 'channels', 'routing', 'settings'] : ['home', 'models', 'play', 'wallet']).includes(
      a[0],
    ),
  )
  const mobile = matchMedia('(max-width:840px)').matches
  const choose = (id: string) => {
    if (id === view) window.scrollTo(0, 0)
    workspace(id)
  }
  useEffect(() => {
    document.title = heading + ' · ' + org.org + ' · NiceAPI'
  }, [heading, role])
  useEffect(() => {
    if (!navOpen) return
    const old = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = old
    }
  }, [navOpen])
  return (
    <div
      className={cx(
        'console',
        inAdmin ? 'ops' : 'member',
        scope === 'team' && !inAdmin && 'team',
        navOpen && 'drawer-open',
        slim && 'rail',
        profile.compact === true && 'compact',
      )}
    >
      <aside
        data-sidebar-initialized="true"
        className={cx('left-zone', inAdmin && 'sidebar')}
        aria-label={org.title + '功能'}
      >
        <nav>
          <header className="rail-top">
            <Brand only={slim && !mobile} />
            <IconBtn icon={X} label="收起导航" className="mobile-toggle" onClick={() => setNav(false)} />
          </header>
          {inAdmin ? (
            <div className="ops-stamp" title="平台管理员">
              <ShieldCheck size={16} />
              <span>平台管理</span>
            </div>
          ) : (
            <SpaceMenu>
              <span className="icon-tile">
                {scope === 'team' ? <Building2 size={18} /> : <UserRound size={18} />}
              </span>
              <span>
                <b>{project?.name || org.org}</b>
                <small>
                  {readOnly ? '只读权限' : project?.rules.prepaid ? '预付费项目' : '按量计费项目'}
                </small>
              </span>
              <ChevronsUpDown size={15} />
            </SpaceMenu>
          )}
          <section className="rail-main">
            {groups.map(([label, items]) => (
              <div className="rail-group" role="group" key={label}>
                {inAdmin ? (
                  <button
                    className="nav-section"
                    onClick={() => expand(label)}
                    aria-expanded={!fold.includes(label)}
                  >
                    {label}
                    <ChevronDown size={13} />
                  </button>
                ) : (
                  <h3>{label}</h3>
                )}
                {(!fold.includes(label) || slim) && (
                  <ul>
                    {items.map(([id, title, I, , count]) => (
                      <li key={id}>
                        <a
                          href={'#/' + roleStart(role, id)}
                          title={title}
                          aria-label={title}
                          aria-current={view === id ? 'page' : undefined}
                          onClick={(e) => {
                            if (!e.ctrlKey && !e.metaKey) {
                              e.preventDefault()
                              choose(id)
                            }
                          }}
                        >
                          <I size={inAdmin ? 16 : 18} />
                          <span>{title}</span>
                          {!!count && <em>{count}</em>}
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </section>
          <footer className="rail-footer">
            <button title="开发文档" onClick={() => go('docs')}>
              <BookOpen size={17} />
              <span>开发文档</span>
              <ArrowUpRight size={14} />
            </button>
            <AccountMenu label="账户菜单" className="who" top>
              <Avatar name={name} tone={org.tone} />
              <span>
                <b>{name}</b>
                <small>{org.title}</small>
              </span>
              <ChevronsUpDown size={15} />
            </AccountMenu>
          </footer>
        </nav>
      </aside>
      <div className="canvas">
        <header className="deskbar">
          <div className="row gap-3 min-w-0">
            <IconBtn
              label={slim ? '展开侧栏' : '收起侧栏'}
              icon={slim ? PanelLeftOpen : PanelLeftClose}
              onClick={() => collapse(!slim)}
              className="rail-btn"
            />
            <IconBtn icon={Menu} label="打开导航" className="mobile-toggle" onClick={() => setNav(true)} />
            <div className="crumbs">
              <span>{inAdmin ? '管理后台' : scope === 'team' ? project?.name || org.org : org.org}</span>
              <ChevronRight size={14} />
              <b>{heading}</b>
            </div>
          </div>
          <div className="bar-actions">
            {s.demo && (
              <button className="demo-notice" onClick={() => pop('login')}>
                本机演示
              </button>
            )}
            <button className="search-trigger" aria-label="搜索功能和设置" onClick={() => pop('search')}>
              <Search size={16} />
              <span>搜索{inAdmin ? '功能和设置' : '工作区'}</span>
              <kbd>Ctrl K</kbd>
            </button>
            <div className="bar-sep" />
            <IconBtn label="返回网站首页" className="site-return" icon={Globe} onClick={() => go('')} />
            <ThemeBtn />
            <IconBtn icon={Bell} label="消息通知" onClick={() => pop('inbox')}>
              {fresh > 0 && <i />}
            </IconBtn>
            <AccountMenu label="打开账户菜单" className="small-who" right>
              <Avatar size={29} name={name} tone={org.tone} />
            </AccountMenu>
          </div>
        </header>
        <main key={path} className="desk-content">
          {children}
        </main>
        <nav className="phone-dock">
          {dock.map(([id, , I]) => (
            <button key={id} onClick={() => choose(id)} aria-current={view === id ? 'page' : undefined}>
              <I size={19} />
              {
                (
                  {
                    home: inAdmin ? '总览' : '工作台',
                    models: '模型',
                    play: '体验',
                    wallet: scope === 'team' ? '账单' : project?.rules.prepaid ? '钱包' : '预算',
                    channels: '渠道',
                    routing: '路由',
                    settings: '设置',
                  } as Record<string, string>
                )[id]
              }
            </button>
          ))}
          <AccountMenu className="mobile-account" label="我的" top right>
            <UserRound size={19} />
            我的
          </AccountMenu>
        </nav>
      </div>
      {navOpen && <button className="nav-scrim" aria-label="关闭侧栏" onClick={() => setNav(false)} />}
    </div>
  )
}

export function SearchPanel() {
  const { s, workspace, pop } = useSite(),
    [query, set] = useState('')
  const q = query.toLowerCase().trim()
  const pages = menus(s)
    .flatMap(([_, items]) => items)
    .filter(([key, title]) => (key + title).toLowerCase().includes(q))
  const models = s.models.filter((m) => q && (m.id + m.vendor).toLowerCase().includes(q))
  return (
    <Overlay title="搜索功能和设置" width={540}>
      <SearchBox auto value={query} onChange={set} placeholder="输入功能、模型名或厂商…" />
      <div className="nice-list">
        {pages.map(([id, title, Icon]) => (
          <button className="live-row" onClick={() => workspace(id)} key={id}>
            <Icon size={17} />
            <b>{title}</b>
            <ChevronRight size={15} />
          </button>
        ))}
        {models.map((m) => (
          <button className="live-row" key={m.id} onClick={() => pop('model', m.id)}>
            <Box size={17} />
            <b>{m.name}</b>
            <small>{m.vendor}</small>
          </button>
        ))}
        {!pages.length && !models.length && <Empty title="没有符合条件的功能" />}
      </div>
    </Overlay>
  )
}
export function Inbox() {
  const { s, workspace, pop, inAdmin } = useSite(),
    rows = messages(s)
  return (
    <Overlay title="消息通知" sheet>
      {inAdmin && (
        <div className="live-row">
          <Bell size={18} />
          <div>
            <b>运营告警{s.openAlerts ? ' · ' + s.openAlerts + ' 条待处理' : ''}</b>
            <small>认领事件，设置静默，追踪自动恢复。</small>
          </div>
          <B size="sm" variant="border" onClick={() => pop('alerts')}>
            告警中心
          </B>
        </div>
      )}
      {rows.length ? (
        rows.map((r, i) => (
          <div className="live-row" key={i}>
            <Bell size={18} />
            <div>
              <b>{r.title}</b>
              <small>{r.detail}</small>
            </div>
            <B size="sm" variant="border" onClick={() => workspace(r.view)}>
              查看
            </B>
          </div>
        ))
      ) : (
        <Empty icon={Bell} title="暂无新提醒" detail="新的预算、密钥或账务提醒会出现在这里。" />
      )}
    </Overlay>
  )
}
