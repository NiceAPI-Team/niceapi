import { createRoot } from 'react-dom/client'
import { I18nProvider } from 'react-aria-components/I18nProvider'
import { Provider, useSite } from './brain'
import { Component, lazy, Suspense, type ComponentType, type ReactNode } from 'react'
import { Home, PublicHeader, SiteFooter } from './public'
import { B, Empty, Toasts, art } from './ui'

// Route modules are discovered by esbuild and embedded in the same binary.
// Public visitors never need to fetch the console and operations pages.
function screens<M extends object>(load: () => Promise<M>) {
  return <K extends keyof M>(name: K) =>
    lazy(async () => ({ default: (await load())[name] as Extract<M[K], ComponentType> }))
}
class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (this.state.failed)
      return (
        <Empty
          title="此页面未能加载"
          detail="网络中断或站点已更新。刷新后重试。"
          action={<B onClick={() => location.reload()}>刷新页面</B>}
        />
      )
    return (
      <Suspense
        fallback={
          <div className="route-pending" role="status">
            <img src={art.mark} alt="" />
            正在加载…
          </div>
        }
      >
        {this.props.children}
      </Suspense>
    )
  }
}
const Shell = lazy(() => import('./shell').then((m) => ({ default: m.Shell })))
const shellViews = screens(() => import('./shell'))
const Inbox = shellViews('Inbox')
const SearchPanel = screens(() => import('./command'))('Command')
const sharedViews = screens(() => import('./common'))
const Login = sharedViews('Login')
const Info = sharedViews('Info')
const Tour = sharedViews('Tour')
const Docs = sharedViews('Docs')
const PublicPlugins = sharedViews('PublicPlugins')
const ModelDetail = sharedViews('ModelDetail')
const labViews = screens(() => import('./lab'))
const Lab = labViews('Lab')
const batchesViews = screens(() => import('./batches'))
const Batches = batchesViews('Batches')
const DocumentSearch = screens(() => import('./library'))('DocumentSearch')
const quotaViews = screens(() => import('./quota'))
const Quota = quotaViews('Quota')
const summaryViews = screens(() => import('./summary'))
const WorkHome = summaryViews('WorkHome')
const OpsHome = summaryViews('OpsHome')
const accessViews = screens(() => import('./access'))
const Accounts = accessViews('Accounts')
const AccountForm = accessViews('AccountForm')
const Projects = accessViews('Projects')
const ProjectForm = accessViews('ProjectForm')
const Keys = accessViews('Keys')
const KeyForm = accessViews('KeyForm')
const KeyAction = accessViews('KeyAction')
const playViews = screens(() => import('./play'))
const Play = playViews('Play')
const ledgerViews = screens(() => import('./ledger'))
const Logs = ledgerViews('Logs')
const Receipt = ledgerViews('Receipt')
const walletViews = screens(() => import('./wallet'))
const Wallet = walletViews('Wallet')
const Fund = walletViews('Fund')
const Balance = walletViews('Balance')
const Adjust = walletViews('Adjust')
const Billing = walletViews('Billing')
const Plans = walletViews('Plans')
const PlanForm = walletViews('PlanForm')
const PurchasePlan = walletViews('PurchasePlan')
const Assign = walletViews('Assign')
const Deposit = walletViews('Deposit')
const rewardsViews = screens(() => import('./rewards'))
const IssueCode = rewardsViews('IssueCode')
const Voucher = screens(() => import('./finance-vouchers'))('Voucher')
const Rewards = rewardsViews('Rewards')
const Transfer = rewardsViews('Transfer')
const JoinPage = rewardsViews('JoinPage')
const channelsViews = screens(() => import('./channels'))
const Channels = channelsViews('Channels')
const ChannelForm = channelsViews('ChannelForm')
const Inventory = channelsViews('Inventory')
const Health = channelsViews('Health')
const pricesViews = screens(() => import('./prices'))
const Prices = pricesViews('Prices')
const Versions = pricesViews('Versions')
const calendarViews = screens(() => import('./calendar'))
const PriceForm = calendarViews('PriceForm')
const Agreements = lazy(() => import('./agreements'))
const Authorization = lazy(() => import('./identity-permissions'))
const Simulator = screens(() => import('./simulator'))('Simulator')
const Calendar = calendarViews('Calendar')
const ReleaseDetail = calendarViews('ReleaseDetail')
const alertsViews = screens(() => import('./alerts'))
const Alerts = alertsViews('Alerts')
const importsViews = screens(() => import('./imports'))
const Imports = importsViews('Imports')
const catalogViews = screens(() => import('./catalog'))
const Catalog = catalogViews('Catalog')
const OAuthReturn = screens(() => import('./identity-oauth'))('OAuthReturn')
const GithubReturn = screens(() => import('./identity-github'))('GithubReturn')
const Market = screens(() => import('./market'))('Market')
const ModelCardForm = screens(() => import('./model-card'))('ModelCardForm')
const EditModel = catalogViews('EditModel')
const routingViews = screens(() => import('./routing'))
const Routing = routingViews('Routing')
const profileViews = screens(() => import('./profile'))
const ProfilePage = profileViews('ProfilePage')
const systemViews = screens(() => import('./system'))
const SettingsPage = systemViews('SettingsPage')
const Audit = systemViews('Audit')
const Plugins = systemViews('Plugins')
const statusViews = screens(() => import('./status'))
const PublicStatus = statusViews('PublicStatus')
const monitorViews = screens(() => import('./monitor'))
const Pool = monitorViews('Pool')
const Probe = monitorViews('Probe')
function Pane() {
  const { view, inAdmin, s, workspace, target } = useSite()
  switch (view) {
    case 'home':
      return inAdmin ? <OpsHome /> : <WorkHome />
    case 'permissions':
      if (inAdmin) return <Authorization />
      break
    case 'duties':
      if (!inAdmin && s.user?.delegation) return <Authorization key={target} />
      break
    case 'profile':
      return <ProfilePage />
    case 'start':
      return <Docs key={target} />
    case 'lab':
      return <Lab key={s.project + target} />
    case 'batch':
      if (target === 'library') return <DocumentSearch key={s.project} />
      return <Batches key={s.project} />
    case 'play':
      return <Play key={s.project + view + target} />
    case 'logs':
    case 'usage':
    case 'trace':
      return <Logs key={view + target} />
    case 'plugins':
      if (inAdmin) return <Plugins />
      break
    case 'settings':
      if (inAdmin) return <SettingsPage />
      break
    case 'audit':
      if (inAdmin) return <Audit />
      break
    case 'channels':
      if (inAdmin) return <Channels />
      break
    case 'health':
      if (inAdmin) return <Health />
      break
    case 'accounts':
      if (inAdmin) return <Accounts />
      break
    case 'projects':
      if (inAdmin) return <Projects />
      break
    case 'keys':
      return <Keys />
    case 'wallet':
      return <Wallet />
    case 'rewards':
      return <Rewards />
    case 'finance':
      if (inAdmin) return <Wallet />
      break
    case 'plans':
      if (inAdmin) return <Plans />
      break
    case 'models':
      return inAdmin ? <Catalog /> : <Market key={s.project} />
    case 'prices':
      if (inAdmin) return <Prices key={s.user?.id} />
      break
    case 'routing':
      if (inAdmin) return <Routing />
      break
  }
  return <Empty title="页面不可用" action={<B onClick={() => workspace()}>返回概览</B>} />
}
function Public() {
  const { base } = useSite()
  if (!base || base === 'login') return <Home />
  return (
    <main className="public-page">
      <div className="wrap">
        {base === 'oauth' ? (
          <OAuthReturn />
        ) : base === 'github' ? (
          <GithubReturn />
        ) : ['join', 'enroll'].includes(base) ? (
          <JoinPage />
        ) : base === 'status' ? (
          <PublicStatus />
        ) : base === 'quota' ? (
          <Quota />
        ) : base === 'docs' ? (
          <Docs />
        ) : base === 'plugins' ? (
          <PublicPlugins />
        ) : base === 'models' ? (
          <Market outside />
        ) : (
          <Empty title="页面不可用" />
        )}
      </div>
    </main>
  )
}
function Layers() {
  const { popup } = useSite()
  if (!popup) return null
  switch (popup.kind) {
    case 'login':
      return <Login />
    case 'receipt':
      return <Receipt />
    case 'fund':
      return <Fund />
    case 'invite':
      return <IssueCode />
    case 'voucher':
      return <Voucher />
    case 'transfer':
      return <Transfer />
    case 'balance':
      return <Balance />
    case 'adjust':
      return <Adjust />
    case 'billing':
      return <Billing />
    case 'deposit':
      return <Deposit />
    case 'plan':
      return <PlanForm />
    case 'purchase':
      return <PurchasePlan />
    case 'assign':
    case 'stopPlan':
      return <Assign />
    case 'alerts':
      return <Alerts />
    case 'imports':
      return <Imports />
    case 'editModel':
      return <EditModel />
    case 'calendar':
      return <Calendar />
    case 'release':
      return <ReleaseDetail />
    case 'agreements':
      return <Agreements />
    case 'simulator':
      return <Simulator />
    case 'price':
      return <PriceForm />
    case 'versions':
      return <Versions />
    case 'pool':
      return <Pool />
    case 'probe':
    case 'probeRun':
    case 'probePause':
    case 'probeHistory':
      return <Probe />
    case 'channel':
      return <ChannelForm />
    case 'inventory':
      return <Inventory />
    case 'account':
      return <AccountForm />
    case 'project':
      return <ProjectForm />
    case 'key':
      return <KeyForm />
    case 'rotate':
    case 'revoke':
    case 'retire':
      return <KeyAction />
    case 'search':
      return <SearchPanel />
    case 'inbox':
      return <Inbox />
    case 'tour':
      return <Tour />
    case 'modelCard':
      return <ModelCardForm />
    case 'model':
      return <ModelDetail />
    default:
      return <Info />
  }
}
function App() {
  const { popup, privatePage, role, ready, failure, user, isAdmin, base, s } = useSite()
  if (!ready)
    return (
      <div className="splash">
        <img alt="NiceAPI" src={art.mark} />
        {failure ? (
          <Empty
            title="暂时无法加载"
            detail={failure}
            action={<B onClick={() => location.reload()}>重试</B>}
          />
        ) : (
          <div className="live-loading" role="status">
            <i />
            正在加载…
          </div>
        )}
      </div>
    )
  return (
    <>
      {privatePage && role && user && s.desk && isAdmin === (base === 'admin') ? (
        <PageBoundary key={user.id}>
          <Shell>
            <PageBoundary>
              <Pane />
            </PageBoundary>
          </Shell>
        </PageBoundary>
      ) : (
        <>
          <PublicHeader />
          <PageBoundary>
            <Public key={base} />
          </PageBoundary>
          <SiteFooter />
        </>
      )}
      <PageBoundary>
        <Layers key={popup?.kind + ':' + popup?.id} />
      </PageBoundary>
      <Toasts />
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <I18nProvider locale="zh-CN">
    <Provider>
      <App />
    </Provider>
  </I18nProvider>,
)
