import { useEffect, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  BadgeDollarSign,
  Boxes,
  ChevronRight,
  FileClock,
  Gift,
  Globe2,
  LibraryBig,
  Network,
  ReceiptText,
  Route,
  Server,
  ShieldCheck,
  UsersRound,
  Waypoints,
  Wallet,
  RefreshCw,
  Search,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react'
import { api, useAction, useLoad, useSite } from './brain'
import { stamp, options, type Protection, type Project } from './data'
import {
  B,
  Box,
  PageTitle,
  Hint,
  Label,
  Row,
  Overlay,
  Pair,
  Select,
  Field,
  Toggle,
  Empty,
  SearchBox,
  IconBtn,
  art,
} from './ui'
import { Input, LoadState, Form } from './common'
import { Choices, ProtectionEditor, Table, rulesDefault } from './access'
import { StatusSettings } from './status'

const links: [string, string, LucideIcon, string][] = [
  ['site', '首页与公告', Globe2, '网站 标语 展示 模型'],
  ['status', '服务状态页', Activity, '公告 维护 可用性 对外 订阅'],
  ['business', '运营设置', SlidersHorizontal, '价格 资金 账户 账单 充值 邀请 套餐 兑换码 奖励'],
  ['runtime', '运行信息', Server, '接口 安全 请求 时区 引擎'],
]
function SiteConfig() {
  const { s, go, syncSite } = useSite(),
    { busy, run } = useAction(),
    c = s.site
  const [enabled, enable] = useState(c.published),
    [models, set] = useState(c.models),
    [intro, change] = useState(c.intro),
    [name, rename] = useState(c.name),
    [notice, update] = useState(c.notice)
  const visible = s.models.filter((m) => m.enabled)
  return (
    <Box title="公开首页" sub="这些信息对未登录的访客可见。">
      <div className="live-pad pt-0">
        <Form
          onSubmit={() =>
            run(async () => {
              await api('homepage', { version: c.version, name, notice, intro, models, published: enabled })
              await syncSite()
            }, '首页设置已保存')
          }
          busy={busy}
          submit="保存首页"
          secondary={
            <B variant="border" end={ArrowUpRight} onClick={() => go('')}>
              查看网站
            </B>
          }
        >
          <Row
            name="展示站点内容"
            desc="关闭后恢复默认首页，隐藏自定义公告和公开模型列表。"
            side={<Toggle label="展示站点内容" on={enabled} change={enable} />}
          />
          <div className="live-fields">
            <Input label="站点名称" v={name} change={rename} maxLength={36} placeholder="NiceAPI" />
            <Input
              label="首页主标题"
              v={intro}
              change={change}
              maxLength={140}
              placeholder="让每一次调用，都更好"
            />
          </div>
          <Input
            label="公告内容"
            v={notice}
            change={update}
            maxLength={260}
            placeholder="点击主标题上方的通知即可查看全文"
          />
          <div className="brand-banner">
            <img src={art.weave} alt="" />
            <small>{name || 'NiceAPI'}</small>
            <b>{intro || '让每一次调用，都更好'}</b>
            {notice && <p>{notice}</p>}
          </div>
          <Field label="访客可见的模型" hint="展示调用名、能力与销售价，最多 36 个。不会展示上游或采购成本。">
            <Choices
              label="公开模型"
              selected={models}
              change={set}
              all="不公开"
              options={options(visible)}
            />
          </Field>
          {models.some((id) => !visible.some((m) => m.id === id)) && (
            <Hint tone="orange">
              部分模型已经暂停。
              <button
                className="route-link"
                type="button"
                onClick={() => set(models.filter((id) => visible.some((m) => m.id === id)))}
              >
                移除失效项
              </button>
            </Hint>
          )}
        </Form>
      </div>
    </Box>
  )
}
function Business() {
  const { pop, workspace } = useSite()
  const items: [string, string, LucideIcon, () => void][] = [
    ['资金与扣费', '充值申请、扣费顺序、自助购买套餐', Wallet, () => pop('billing')],
    ['销售价与采购价', '统一管理模型价格、回放和历史版本', BadgeDollarSign, () => workspace('prices')],
    ['套餐与订阅', '配置额度、有效期、刷新与超额处理', Boxes, () => workspace('plans')],
    ['奖励与邀请', '管理注册激励、签到和邀请审核', Gift, () => workspace('rewards')],
    ['用户与权限', '管理账号角色和项目归属', UsersRound, () => workspace('accounts')],
    ['项目安全', '输入保护、来源限制、渠道授权', ShieldCheck, () => workspace('plugins')],
  ]
  return (
    <Box title="运营设置" sub="每项配置都在对应的业务页面维护。">
      <div className="live-list">
        {items.map(([name, desc, Icon, fn]) => (
          <button className="live-row" key={name} onClick={fn}>
            <Icon size={19} />
            <div>
              <b>{name}</b>
              <small>{desc}</small>
            </div>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </Box>
  )
}
function Runtime() {
  const { session, s, workspace } = useSite()
  return (
    <div className="stack">
      <Box title="服务实例" action={<Label tone="green">Rust {session.version}</Label>}>
        <div className="settings-list">
          <Pair k="当前模式" v={s.demo ? '本机演示 · 重启后重置' : '持久化实例'} />
          <Pair k="统计时区" v={s.zone} />
          <Pair k="请求体上限" v={(s.maxBody / 1048576).toFixed(1) + ' MiB'} />
          <Pair k="API 地址" v={<code>{location.origin}/v1</code>} />
          <Pair k="存储" v={s.demo ? 'SQLite · 内存' : 'SQLite · WAL'} />
          <Hint>站点地址、监听端口、可信代理和主密钥由实例部署配置管理。修改这些设置后需重启服务。</Hint>
        </div>
      </Box>
      <Box title="管理安全">
        <div className="settings-list">
          <Row
            name="登录安全"
            desc="两步验证、密码与设备管理"
            side={
              <B size="sm" variant="border" onClick={() => workspace('profile')}>
                个人设置
              </B>
            }
          />
          <Row
            name="配置变更"
            desc="查看操作者、时间与变更详情"
            side={
              <B size="sm" variant="border" onClick={() => workspace('audit')}>
                审计日志
              </B>
            }
          />
        </div>
      </Box>
    </div>
  )
}
export function SettingsPage() {
  const { s, workspace, target } = useSite(),
    [query, set] = useState('')
  const tabs = links.filter(([, title, , tags]) => (title + tags).includes(query.trim()))
  const view = tabs.find(([id]) => id === target)?.[0] || tabs[0]?.[0]
  return (
    <>
      <PageTitle title="平台设置" sub="配置公开网站与服务公告，查看平台运行信息。" />
      <div className="settings-grid">
        <nav className="box settings-nav">
          <SearchBox value={query} onChange={set} placeholder="搜索设置" />
          <div>
            {tabs.map(([id, title, Icon]) => (
              <button
                key={id}
                aria-current={view === id ? 'page' : undefined}
                onClick={() => workspace('settings/' + id)}
              >
                <Icon size={16} />
                <span>{title}</span>
              </button>
            ))}
          </div>
        </nav>
        <div className="min-w-0">
          {view === 'site' ? (
            <SiteConfig key={s.site.version} />
          ) : view === 'status' ? (
            <StatusSettings />
          ) : view === 'business' ? (
            <Business />
          ) : view === 'runtime' ? (
            <Runtime />
          ) : (
            <Empty title="找不到这个设置" />
          )}
        </div>
      </div>
    </>
  )
}

type Example = { example: string; blocked: boolean; output: string | null }
function Safeguards({ project: p, close }: { project: Project; close: () => void }) {
  const { run, busy } = useAction(),
    [rules, set] = useState<Protection>({ ...rulesDefault, ...p.rules.protection })
  const [sample, show] = useState<Example[]>([])
  const test = () => run(async () => show(await api<Example[]>('protection/preview', rules)), '', false)
  return (
    <Overlay
      title="项目安全规则"
      subtitle={p.name + ' · 所有项目密钥都将应用相同的保护规则'}
      sheet
      width={550}
      close={close}
    >
      <Form
        busy={busy}
        submit="保存项目规则"
        secondary={
          <B icon={Search} variant="border" onClick={test}>
            预演脱敏
          </B>
        }
        onSubmit={() =>
          run(async () => {
            await api('projects/' + p.id, { name: p.name, version: p.version, protection: rules })
            close()
          }, '项目规则已保存')
        }
      >
        <ProtectionEditor
          p={rules}
          change={(v) => {
            set(v)
            show([])
          }}
        />
        {sample.length > 0 && (
          <div className="live-block">
            <b>示例文本 · 不发送至上游</b>
            {sample.map((v) => (
              <div className="live-row" key={v.example}>
                <div>
                  <small>{v.example}</small>
                  <b>{v.blocked ? '拦截' : v.output}</b>
                </div>
                <Label tone={v.blocked ? 'orange' : v.example === v.output ? 'muted' : 'green'}>
                  {v.blocked ? '拒绝' : v.example === v.output ? '放行' : '已替换'}
                </Label>
              </div>
            ))}
          </div>
        )}
      </Form>
    </Overlay>
  )
}
type Plugin = [string, string, string, LucideIcon, string, string, () => void]
export function Plugins() {
  const { s, current: p, switchProject, workspace } = useSite(),
    [query, set] = useState(''),
    [filter, choose] = useState(''),
    [editing, edit] = useState(false)
  const protection = p?.rules.protection || rulesDefault,
    active = (v: boolean) => (v ? '已启用' : '未启用')
  const config = () => edit(true)
  const cards: Plugin[] = [
    [
      '输入保护',
      '识别文本中疑似密钥、邮箱和电话号码，选择自动脱敏或拦截。',
      '项目安全',
      ShieldCheck,
      active(protection.secrets !== 'off' || protection.contact !== 'off'),
      '配置与预演',
      config,
    ],
    [
      '来源与上游授权',
      '按 IP 或 CIDR 限制调用来源，让这个项目只使用选中的渠道。',
      '项目安全',
      Network,
      active(!!protection.channels.length || !!protection.networks.length),
      '配置',
      config,
    ],
    [
      '异步批处理',
      '批量导入 JSONL，先预估整批费用。支持中止、下载结果和导出未发送项。',
      '项目安全',
      FileClock,
      active(protection.batches),
      '配置',
      config,
    ],
    [
      '无状态模式',
      '阻止服务端保存和多轮续接请求，适用于对会话留存敏感的应用。',
      '项目安全',
      Waypoints,
      active(protection.stateless),
      '配置',
      config,
    ],
    [
      '自动选线',
      '参考近期首字延迟、生成速度和错误率，在可用上游之间切换。',
      '网关',
      Route,
      '按模型',
      '路由预演',
      () => workspace('routing'),
    ],
    [
      '模型目录同步',
      '按渠道检查上游模型的增减，上架和价格由管理员确认。',
      '网关',
      LibraryBig,
      '按渠道',
      '检查目录',
      () => workspace('channels'),
    ],
    [
      '账单回放',
      '改价前用历史账单预演费用变化，查看受影响样本与缺失用量。',
      '运营',
      ReceiptText,
      '内置',
      '前往定价',
      () => workspace('prices'),
    ],
    [
      '状态与公告',
      '向访客展示服务可用性、维护计划和故障进展，支持 Atom 订阅。',
      '运营',
      Activity,
      '可配置',
      '管理状态页',
      () => workspace('settings/status'),
    ],
    [
      '邀请奖励',
      '设置每日签到奖励、邀请额度与审核规则，跟踪奖励入账。',
      '运营',
      Gift,
      '可配置',
      '管理激励',
      () => workspace('rewards'),
    ],
    [
      '审计追踪',
      '按操作人、动作或对象筛选配置变动，排查权限和账务问题。',
      '运营',
      FileClock,
      '内置',
      '查看记录',
      () => workspace('audit'),
    ],
  ]
  const visible = cards.filter(
    ([name, desc, cat]) =>
      (name + desc).toLowerCase().includes(query.toLowerCase()) && (!filter || cat === filter),
  )
  return (
    <>
      <PageTitle
        title="插件中心"
        sub="内置扩展按项目、渠道或全站生效。项目安全规则只影响右侧选中的项目。"
        action={
          <Select label="配置项目" value={s.project} onChange={switchProject} options={options(s.projects)} />
        }
      />
      <div className="live-filters">
        <SearchBox value={query} onChange={set} placeholder="搜索内置扩展" />
        <Select
          label="插件分类"
          options={{ '': '全部类别', 项目安全: '项目安全', 网关: '网关', 运营: '运营' }}
          value={filter}
          onChange={choose}
        />
      </div>
      <div className="live-grid">
        {visible.map(([name, desc, cat, Icon, state, button, action]) => (
          <section key={name} className="box extension">
            <div className="row justify-between">
              <span className={'ext-icon ext-' + cat}>
                <Icon size={21} />
              </span>
              <Label tone={state === '已启用' ? 'green' : state === '未启用' ? 'muted' : 'blue'}>
                {state}
              </Label>
            </div>
            <h2>{name}</h2>
            <p>{desc}</p>
            <div className="row justify-between gap-1">
              <small>{cat === '项目安全' ? p?.name : cat}</small>
              <B size="sm" variant="border" end={ArrowUpRight} onClick={action}>
                {button}
              </B>
            </div>
          </section>
        ))}
      </div>
      {!visible.length && <Empty title="没有匹配的扩展" />}
      {editing && p && <Safeguards key={p.id + ':' + p.version} project={p} close={() => edit(false)} />}
    </>
  )
}

type Event = { id: number; at: number; actor: string; action: string; subject: string; detail: unknown }
type AuditData = { rows: Event[]; more: boolean }
const names: Record<string, string> = {
  user: '用户',
  project: '项目',
  key: '密钥',
  channel: '渠道',
  model: '模型',
  inventory: '目录',
  session: '会话',
  site: '首页',
  profile: '偏好',
  security: '安全',
  status: '状态页',
  price: '价格',
  plan: '套餐',
  wallet: '钱包',
  subscription: '订阅',
  reward: '激励',
  deposit: '充值',
  setup: '初始化',
  voucher: '兑换码',
  invitation: '邀请',
  review: '核对',
  refund: '退款',
  create: '创建',
  rotate: '轮换',
  update: '更新',
  publish: '发布',
  settings: '设置',
  logout: '退出',
  login: '登录',
  configure: '配置',
  reset: '重置',
  revoke: '撤销',
  archive: '归档',
  post: '公告',
  approve: '批准',
  reject: '拒绝',
  issue: '签发',
  adjust: '调账',
  password: '修改密码',
  confirm: '确认',
  discover: '拉取',
}
const translate = (id: string) =>
  id
    .split('.')
    .map((part) => names[part] || part)
    .join(' · ')
export function Audit() {
  const { epoch } = useSite(),
    [query, set] = useState(''),
    [search, find] = useState(''),
    [cursor, setCursor] = useState<number[]>([]),
    [selected, show] = useState<Event | null>(null)
  useEffect(() => {
    const h = setTimeout(() => {
      find(query.trim())
      setCursor([])
    }, 240)
    return () => clearTimeout(h)
  }, [query])
  const { data, error, reload } = useLoad<AuditData>(
    'audit?q=' + encodeURIComponent(search) + (cursor.length ? '&before=' + cursor.at(-1) : ''),
    epoch,
  )
  return (
    <>
      <PageTitle
        title="审计日志"
        sub="查看管理操作与账号变更。每页最多显示 100 条记录。"
        action={<IconBtn label="刷新日志" icon={RefreshCw} onClick={reload} />}
      />
      <div className="live-filters">
        <SearchBox value={query} onChange={set} placeholder="搜索操作者、动作代码或对象 ID" />
      </div>
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : (
        <>
          <Box>
            {data.rows.length ? (
              <Table columns={['时间', '操作者', '动作', '对象', '']}>
                {data.rows.map((row) => (
                  <tr key={row.id}>
                    <td>{stamp(row.at, true)}</td>
                    <td>{row.actor}</td>
                    <td>
                      {translate(row.action)}
                      <small>{row.action}</small>
                    </td>
                    <td>{row.subject}</td>
                    <td>
                      <B size="sm" variant="border" onClick={() => show(row)}>
                        详情
                      </B>
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty title="没有匹配的操作" />
            )}
          </Box>
          <div className="live-submit">
            <B
              size="sm"
              variant="border"
              disabled={!cursor.length}
              onClick={() => setCursor(cursor.slice(0, -1))}
            >
              上一页
            </B>
            <B
              size="sm"
              variant="border"
              disabled={!data.more}
              onClick={() => setCursor([...cursor, data.rows.at(-1)!.id])}
            >
              下一页
            </B>
          </div>
        </>
      )}
      {selected && (
        <Overlay
          title={translate(selected.action)}
          subtitle={selected.action + ' · #' + selected.id}
          close={() => show(null)}
        >
          <div className="stack">
            <Pair k="时间" v={stamp(selected.at, true)} />
            <Pair k="操作者" v={selected.actor} />
            <Pair k="对象" v={selected.subject} />
            <pre className="code-wrap live-pad">{JSON.stringify(selected.detail, null, 2)}</pre>
          </div>
        </Overlay>
      )}
    </>
  )
}
