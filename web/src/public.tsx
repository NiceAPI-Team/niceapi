import { lazy, Suspense, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Menu,
  X,
  Code2,
  BookOpen,
  UsersRound,
  Check,
  Terminal,
  MonitorCog,
} from 'lucide-react'
import { useSite } from './brain'
import { PublicLinks, PublicTeaser, usePublicDescription } from './site-feed'

import { fmt, type Model, type Role } from './data'
import { ModelActions } from './connect'
import { B, Brand, IconBtn, ThemeBtn, Avatar, cx, Logo, Seg, LinkBtn, art } from './ui'
import { Panorama, Crystal, tilt } from './visual'
const AccountMenu = lazy(() => import('./actions').then((m) => ({ default: m.AccountMenu })))
export const publicNav: Record<string, string> = {
  '': '首页',
  models: '模型广场',
  plugins: '插件中心',
  docs: '开发文档',
  status: '服务状态',
}
export function PublicHeader() {
  const { go, s, role, base, pop, access, workspace, navOpen, setNav, session } = useSite()
  const pages = Object.entries(publicNav).filter(([k]) =>
    k === 'status'
      ? s.settings.showStatus
      : k === 'plugins'
        ? s.settings.enablePlugins
        : k === 'models'
          ? s.settings.publicModels
          : true,
  )
  return (
    <header className="site-nav">
      <div className="wrap public-row">
        <Brand />
        <nav className={cx('site-links', navOpen && 'mobile-open')} aria-label="网站导航">
          {pages.map(([path, title]) => (
            <a
              key={path}
              aria-current={path === base ? 'page' : undefined}
              href={'#/' + path}
              onClick={(e) => {
                e.preventDefault()
                go(path)
              }}
            >
              {title}
            </a>
          ))}
        </nav>
        <div className="top-tools">
          <ThemeBtn />
          <span className="sep" />
          {role ? (
            <>
              <Suspense fallback={<Avatar name={s.user?.name || 'N'} size={32} />}>
                <AccountMenu className="account-pill" label="账户菜单" right>
                  <Avatar name={s.user?.name || 'N'} tone={role === 'admin' ? 'violet' : 'sky'} size={32} />
                </AccountMenu>
              </Suspense>
              <B size="md" end={ArrowUpRight} onClick={() => workspace()}>
                {role === 'admin' ? '管理后台' : '工作台'}
              </B>
            </>
          ) : (
            <>
              <B variant="ghost" onClick={() => pop('login')}>
                {session.setup ? '初始化' : '登录'}
              </B>
              <B end={ArrowUpRight} onClick={() => access('home')}>
                {session.demo ? '体验工作台' : '进入控制台'}
              </B>
            </>
          )}
          <IconBtn
            label={navOpen ? '收起导航' : '展开导航'}
            icon={navOpen ? X : Menu}
            className="mobile-toggle"
            onClick={() => setNav(!navOpen)}
          />
        </div>
      </div>
    </header>
  )
}
export function SiteFooter() {
  const { go, s, pop } = useSite()
  return (
    <footer className="site-foot">
      <div className="wrap">
        <Brand />
        <span>
          © {new Date().getFullYear()} {s.settings.site}
        </span>
        <div className="foot-links">
          <button onClick={() => go('docs')}>开发文档</button>
          <button onClick={() => go('quota')}>密钥用量</button>
          {s.settings.showStatus && <button onClick={() => go('status')}>服务状态</button>}
          <PublicLinks />
          <button onClick={() => pop('about')}>关于本站</button>
        </div>
      </div>
    </footer>
  )
}
export function ModelTile({ m }: { m: Model }) {
  const { pop, s, role } = useSite()
  const r = m.applied
  const price = s.settings.publicPrice || role
  return (
    <article className="catalog-card">
      <button
        type="button"
        className="catalog-open"
        onClick={() => pop('model', m.id)}
        title={m.name + ' · 查看详情'}
        aria-label={'查看模型详情 ' + m.name}
      >
        <span className="catalog-id">
          <Logo name={m.logo} size={34} />
          <span>
            <strong>{m.name}</strong>
            <small>
              {m.vendor} <i /> {m.type}
              {m.available === false
                ? ' · 暂不可用'
                : m.priceWindow === 'peak'
                  ? ' · 高峰价'
                  : m.priceWindow
                    ? ' · 低峰价'
                    : ''}
            </small>
          </span>
        </span>
        <span className="catalog-rates">
          {!price ? (
            <span>登录查看价格</span>
          ) : r.mode === 'tokens' ? (
            <>
              <span>
                输入 <b>{fmt(r.input || 0)}</b>
              </span>
              <span>
                输出 <b>{fmt(r.output || 0)}</b>
              </span>
              <small>/ 百万 tokens</small>
            </>
          ) : r.mode === 'free' ? (
            <>
              <span className="free-rate">
                <Check size={13} />
                免费
              </span>
              <small>{m.context}</small>
            </>
          ) : r.mode === 'request' ? (
            <span>
              {m.kind === 'realtime' ? '每个会话' : '每次'} <b>{fmt(r.each || 0)}</b>
            </span>
          ) : (
            <span>
              每{r.unit === 'second' ? '秒' : '张'} <b>{fmt(m.input)}</b> 起
            </span>
          )}
        </span>
      </button>
      <ModelActions model={m} />
    </article>
  )
}
export function Home() {
  const { go, access, pop, s, role } = useSite()
  const description = usePublicDescription()
  const available = s.models.filter((m) => m.enabled && m.available !== false),
    featured = available.slice(0, 4)
  const [scene, choose] = useState<Role>('self')
  const info = {
    self: {
      title: '从一次调用开始',
      icon: Code2,
      text: '先在线试用和比较回答，再选择模型、生成密钥，复制配置到你的应用。',
      links: ['跨模型对比', '创建专属密钥', '按笔查账'],
      cta: '体验个人工作台',
    },
    team: {
      title: '让项目各有预算',
      icon: UsersRound,
      text: '把调用、密钥和费用归到具体项目，为不同成员分配权限，一起管理用量。',
      links: ['独立项目额度', '精细成员授权', '团队统一账单'],
      cta: '进入团队空间',
    },
    admin: {
      title: '先看影响，再改策略',
      icon: MonitorCog,
      text: '查看每条线路的延迟与生成速度，预演故障切换，定价前先核对近期用量。',
      links: ['智能线路调度', '定价影响预览', '敏感信息保护'],
      cta: '体验管理后台',
    },
  }[scene]
  return (
    <main className="landing">
      <section className="front-hero">
        <div className="hero-message wrap">
          <PublicTeaser />
          <h1 className={cx(s.settings.headline.length > 18 && 'sn-head-long')}>
            {['一个接口，连接主流大模型', '让每一次调用，都更好'].includes(String(s.settings.headline)) ? (
              <>
                让每一次调用，
                <span>
                  都<em>更好</em>
                  <i />
                </span>
              </>
            ) : (
              <>
                {String(s.settings.headline)}
                <i />
              </>
            )}
          </h1>
          <p className={description ? 'sn-description' : undefined}>
            {description || (
              <>
                {featured.length
                  ? `本站提供 ${available.length} 个可用模型。`
                  : '一个接口，连接多种 AI 服务。'}
                <wbr />
                从一次在线体验开始，用量和费用随时可查。
              </>
            )}
          </p>
          <div className="cta-row">
            <B size="lg" end={ArrowRight} onClick={() => access('home')}>
              {role ? '进入' + (role === 'admin' ? '管理后台' : '工作台') : '开始使用'}
            </B>
            <B variant="border" size="lg" icon={BookOpen} onClick={() => go('docs')}>
              接入指南
            </B>
          </div>
        </div>
        <Panorama />
      </section>
      {s.settings.publicModels && featured.length > 0 ? (
        <section className="wrap popular">
          <div className="block-head">
            <h2>可用模型</h2>
            <LinkBtn onClick={() => go('models')}>全部模型</LinkBtn>
          </div>
          <div className="model-strip" data-count={featured.length}>
            {featured.map((m) => (
              <ModelTile m={m} key={m.id} />
            ))}
          </div>
        </section>
      ) : null}
      <section className="wrap scene-show">
        <div className="block-head">
          <h2>适合你的工作方式</h2>
          <Seg
            name="工作场景"
            value={scene}
            options={{ self: '个人开发', team: '团队协作', admin: '平台运营' }}
            onChange={choose}
          />
        </div>
        <div className="scene-panel" key={scene}>
          <div>
            <span className="icon-tile">
              <info.icon size={21} />
            </span>
            <h3>{info.title}</h3>
            <p>{info.text}</p>
            <div className="list-check">
              {info.links.map((t) => (
                <span key={t}>
                  <Check size={14} />
                  {t}
                </span>
              ))}
            </div>
            <B end={ArrowRight} onClick={() => access('home', scene)}>
              {s.demo ? info.cta : role ? '前往控制台' : '开始使用'}
            </B>
          </div>
          <div className="scene-graphic" {...tilt()}>
            <img src={art[scene === 'admin' ? 'white-trace' : 'weave']} alt="" />
            {scene === 'self' ? (
              <div className="scene-code">
                <b>
                  <Terminal size={17} /> Python
                </b>
                <code>
                  <span>from</span> openai <span>import</span> OpenAI
                  <br />
                  <br />
                  client = OpenAI(
                  <br />
                  　base_url=<i>"{location.origin}/v1"</i>
                  <br />)<br />
                  client.chat.completions.create(
                  <br />
                  　model=<i>"{featured[0]?.id || 'model'}"</i>,<br />
                  　messages=messages
                  <br />)
                </code>
              </div>
            ) : scene === 'team' ? (
              <div className="scene-projects">
                {[
                  { id: 'web', name: '官网智能助手', used: 58, budget: 100 },
                  { id: 'docs', name: '内容生产', used: 47, budget: 100 },
                  { id: 'lab', name: '产品实验室', used: 33, budget: 100 },
                ].map((p) => (
                  <div key={p.id}>
                    <b>{p.name}</b>
                    <small>{Math.round((p.used / p.budget) * 100)}%</small>
                    <div className="meter">
                      <i style={{ width: Math.min(100, (p.used / p.budget) * 100) + '%' }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <button onClick={() => pop('tour')} className="scene-logo">
                <Crystal />
              </button>
            )}
          </div>
        </div>
      </section>
      <section className="wrap site-prompt">
        <div className="invite-pane">
          <img alt="" src={art.ribbon} />
          <div>
            <h2>下一个想法，用 {s.settings.site} 试试。</h2>
            <p>选一个模型，把第一条请求跑起来。</p>
          </div>
          <B onClick={() => access(role ? 'home' : 'start')} size="lg" variant="border" end={ArrowUpRight}>
            开始使用
          </B>
        </div>
      </section>
    </main>
  )
}
