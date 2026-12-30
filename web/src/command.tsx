import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  BadgePercent,
  ArrowUp,
  Bell,
  Boxes,
  Calculator,
  Cable,
  Columns2,
  Copy,
  FileInput,
  KeyRound,
  Moon,
  Search,
  Sun,
  Terminal,
  UserRound,
  X,
  CornerDownLeft,
  BookOpen,
  type LucideIcon,
} from 'lucide-react'
import { useSite } from './brain'
import { B, Empty, IconBtn, Logo, Overlay, cx } from './ui'
import { menus } from './shell'
import { baseURL } from './connect'
const tags: Record<string, string> = {
  logs: '用量 收据 消费 请求 查询 日志 导出 账单 异常 error cost usage',
  keys: 'api key token 令牌 到期 周期 限制 批量 轮换',
  wallet: '账户 余额 账单 订阅 套餐 订单 充值 付款 兑换码 payment',
  models: '模型列表 比较 选择 收藏 供应商 价格 能力 配置 调用名',
  play: '聊天 对话 比较 提示词 历史 测试 studio chat',
  rewards: '邀请码 签到 分享 拉新 邀请返利',
  settings: '网站 公告 运行 诊断 状态页 系统 安全 注册 帮助',
  plugins: '扩展 参数 规则 内容过滤 开关',
  channels: '渠道 密钥池 限流 服务商 上游 接入 provider',
  prices: '价格 计费 调价 版本 成本 缓存 特价',
  projects: '分组 预算 配额 请求频率 限制 保护',
  routing: '路由 速度 延迟 切换 性能 策略',
  finance: '调整 对账 付款 审核 充值 兑换码 钱包',
  health: '事件 状态 监控 探测 告警',
  profile: '姓名 偏好 暗色 主题 设备 密码 双重验证 MFA 登录 账号 个人中心',
}
const normalize = (v: string) => v.toLowerCase().normalize('NFKC').replace(/\s+/g, '')
type Action = {
  icon?: LucideIcon
  logo?: string
  label: string
  group: string
  extra?: string
  run: () => unknown
  keywords?: string
  rank?: number
}
export function Command() {
  const { s, workspace, pop, dismiss, copy, readOnly, inAdmin, toggleTheme, dark } = useSite()
  const [query, setQuery] = useState(''),
    [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null),
    field = useRef<HTMLInputElement>(null)
  const terms = query.trim().split(/\s+/).filter(Boolean).map(normalize)
  const tools: Action[] = []
  const add = (icon: LucideIcon, label: string, run: () => unknown, keywords = '') =>
    tools.push({ icon, label, run, keywords, group: '快捷操作' })
  if (!readOnly) {
    add(
      Copy,
      '复制接口根地址',
      async () => {
        if (await copy(baseURL(), '已复制根地址')) dismiss()
      },
      'URL base url 调用地址',
    )
    add(KeyRound, '新建访问密钥', () => pop('key'), '令牌 api key token')
    if (inAdmin) {
      add(BadgePercent, '项目协议价', () => pop('agreements'), '项目折扣 分组 调价')
      add(Calculator, '价格试算', () => pop('simulator'), '成本 估算 模拟器 计费')
      add(FileInput, '迁入模型', () => pop('imports'), 'csv json 导入 new api 批量')
      add(Bell, '查看运营告警', () => pop('alerts'), '认领 故障')
    }
    add(Cable, '应用接入与配置示例', () => workspace('start'), 'SDK VS Code 请求 接口 API 复制')
    add(Terminal, '接口调试', () => workspace('lab'), '响应 原生 文件 调试台 测试')
    add(Boxes, '批处理', () => workspace('batch'), '批量任务 batch jsonl')
    add(BookOpen, '文档检索', () => workspace('batch/library'), '资料库 知识库 文件 搜索 vector stores files')
  }
  if (inAdmin) add(UserRound, '个人设置', () => workspace('profile'), tags.profile)
  add(
    dark ? Sun : Moon,
    dark ? '切换到浅色' : '切换到深色',
    () => {
      toggleTheme()
      dismiss()
    },
    '暗色 明亮 夜间 日间 主题 theme',
  )
  add(Bell, '消息通知', () => pop('inbox'), '公告 未读')
  if (readOnly) add(BookOpen, '接入指南', () => workspace('start'), '指南 文档')
  const pages: Action[] = menus(s).flatMap(([group, items]) =>
    items.map(([key, label, icon]) => ({
      icon,
      label,
      group,
      run: () => workspace(key),
      keywords: [key, tags[key]].join(' '),
    })),
  )
  const options: Action[] = [...tools, ...pages]
  if (terms.length) {
    for (const m of s.models) {
      if (!inAdmin && !m.enabled) continue
      const keywords = [m.name, m.vendor, ...(m.card?.tags || [])].join(' ')
      options.push({
        logo: m.logo,
        group: '模型',
        label: m.id,
        extra: m.vendor,
        keywords,
        run: () => pop('model', m.id),
      })
      if (!readOnly && m.enabled) {
        options.push({
          icon: Copy,
          label: '复制模型名 ' + m.id,
          group: '模型操作',
          keywords,
          run: async () => {
            if (await copy(m.id, '已复制模型名')) dismiss()
          },
        })
        if (m.available !== false)
          options.push({
            icon: Columns2,
            label: (m.kind === 'chat' ? '对话 · ' : m.kind === 'realtime' ? '本机接入 · ' : '调试 · ') + m.id,
            group: '模型操作',
            keywords,
            run: () => workspace((m.kind === 'chat' ? 'play/' : 'lab/') + encodeURIComponent(m.id)),
          })
      }
    }
  }
  const items = options
    .filter((item) => {
      const label = normalize(item.label),
        desc = normalize(item.keywords || '')
      item.rank = terms.reduce(
        (n, w) =>
          n + (label === w ? 10 : label.startsWith(w) ? 5 : label.includes(w) ? 3 : desc.includes(w) ? 1 : 0),
        0,
      )
      return terms.every((w) => label.includes(w) || desc.includes(w))
    })
    .sort((a, b) => (b.rank || 0) - (a.rank || 0))
    .slice(0, 60)
  const active = Math.min(index, Math.max(items.length - 1, 0))
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query])
  const update = (v: string) => {
    setQuery(v)
    setIndex(0)
  }
  const footer = (
    <div className="command-guide">
      <span>
        <kbd>
          <ArrowUp size={13} />
        </kbd>
        <kbd>
          <ArrowDown size={13} />
        </kbd>{' '}
        选择
      </span>
      <span>
        <kbd>Enter</kbd> 打开
      </span>
      <span>
        <kbd>Esc</kbd> 关闭
      </span>
    </div>
  )
  return (
    <Overlay title="搜索功能和设置" width={590} className="command-dialog" foot={footer}>
      <div className="command-search">
        <Search size={19} />
        <input
          ref={field}
          autoFocus
          value={query}
          onChange={(e) => update(e.target.value)}
          placeholder="搜索功能、模型，或直接输入操作名称"
          aria-label="搜索功能、模型或操作"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-activedescendant={items.length ? 'command-' + active : undefined}
          aria-controls="nice-results"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !items.length) return
            if (e.key === 'Enter') {
              e.preventDefault()
              items[active].run()
            }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              setIndex((active + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length)
            }
          }}
        />
        {query && (
          <IconBtn
            label="清空搜索"
            icon={X}
            onClick={() => {
              update('')
              field.current?.focus()
            }}
          />
        )}
      </div>
      <div className="commands" ref={list} id="nice-results" role="listbox" aria-label="搜索结果">
        {items.map(({ label, group, icon: Icon, logo, run, extra }, i) => (
          <button
            key={group + label}
            tabIndex={-1}
            onPointerMove={(e) => {
              if (e.pointerType === 'mouse') setIndex(i)
            }}
            onMouseDown={(e) => e.preventDefault()}
            onClick={run}
            type="button"
            role="option"
            aria-selected={i === active}
            id={'command-' + i}
            className={cx('command-option', i === active && 'active')}
          >
            <span>{Icon ? <Icon size={16} /> : <Logo name={logo || ''} size={17} />}</span>
            <b>{label}</b>
            <small>{extra || group}</small>
            {i === active && <CornerDownLeft size={14} />}
          </button>
        ))}
      </div>
      {!items.length && (
        <Empty
          title="没有匹配项"
          detail="可以试试「账单」「接口」或模型名"
          action={
            <B
              variant="soft"
              onClick={() => {
                update('')
                field.current?.focus()
              }}
            >
              查看全部操作
            </B>
          }
        />
      )}
    </Overlay>
  )
}
