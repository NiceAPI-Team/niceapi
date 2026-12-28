import { createRoot } from 'react-dom/client'
import { I18nProvider } from '@heroui/react'
import { Provider, useSite } from './brain'
import { Lab } from './lab'
import { Batches } from './batches'
import { Quota } from './quota'
import { Home, PublicHeader, SiteFooter } from './public'
import { Shell, Inbox, SearchPanel } from './shell'
import { B, Empty, Toasts, art } from './ui'
import { Login, Info, Tour, Docs, PublicPlugins, ModelDetail, LoadState } from './common'
import { WorkHome, OpsHome } from './summary'
import { Accounts, AccountForm, Projects, ProjectForm, Keys, KeyForm, KeyAction } from './access'
import { Play } from './play'
import { Logs, Receipt } from './ledger'
import {
  Wallet,
  Fund,
  Balance,
  Adjust,
  Billing,
  Plans,
  PlanForm,
  PurchasePlan,
  Assign,
  Deposit,
} from './wallet'
import { IssueCode, Rewards, Transfer, JoinPage } from './rewards'
import { Channels, ChannelForm, Inventory, Health } from './channels'
import { Prices, Versions } from './prices'
import { PriceForm, Calendar, ReleaseDetail } from './calendar'
import { Alerts } from './alerts'
import { Imports } from './imports'
import { Catalog, EditModel } from './catalog'
import { Routing } from './routing'
import { ProfilePage } from './profile'
import { SettingsPage, Audit, Plugins } from './system'
import { PublicStatus } from './status'
import { Pool, Probe } from './monitor'
function Pane() {
  const { view, inAdmin, s, workspace } = useSite()
  switch (view) {
    case 'home':
      return inAdmin ? <OpsHome /> : <WorkHome />
    case 'profile':
      return <ProfilePage />
    case 'start':
      return <Docs />
    case 'lab':
      return <Lab key={s.project} />
    case 'batch':
      return <Batches key={s.project} />
    case 'play':
      return <Play />
    case 'logs':
    case 'usage':
    case 'trace':
      return <Logs />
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
      return <Catalog />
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
        {['join', 'enroll'].includes(base) ? (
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
          <>
            <div className="public-intro">
              <div>
                <small>MODELS</small>
                <h1>模型广场</h1>
                <p>选择模型，查看调用方式和价格。</p>
              </div>
            </div>
            <Catalog outside />
          </>
        ) : (
          <Empty title="页面不可用" />
        )}
      </div>
    </main>
  )
}
function Layers() {
  const { popup } = useSite()
  switch (popup?.kind) {
    case 'login':
      return <Login />
    case 'receipt':
      return <Receipt />
    case 'fund':
      return <Fund />
    case 'invite':
    case 'voucher':
      return <IssueCode />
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
        <LoadState error={failure} retry={() => location.reload()} />
      </div>
    )
  return (
    <>
      {privatePage && role && user && s.desk && isAdmin === (base === 'admin') ? (
        <Shell key={user.id}>
          <Pane />
        </Shell>
      ) : (
        <>
          <PublicHeader />
          <Public key={base} />
          <SiteFooter />
        </>
      )}
      <Layers key={popup?.kind + ':' + popup?.id} />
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
