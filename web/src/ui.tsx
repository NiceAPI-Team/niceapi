import { useEffect, useState, useRef, type ReactNode, type CSSProperties } from 'react'
import { Button } from '@heroui/react/button'
import { Modal } from '@heroui/react/modal'
import { Switch } from '@heroui/react/switch'
import { Tabs } from '@heroui/react/tabs'
import { Select as HeroSelect } from '@heroui/react/select'
import { Autocomplete } from '@heroui/react/autocomplete'
import { SearchField } from '@heroui/react/search-field'
import { ListBox } from '@heroui/react/list-box'
import { brandNames } from './data'
import {
  Check,
  ChevronRight,
  X,
  Copy,
  AlertTriangle,
  Search,
  CheckCircle2,
  ChevronDown,
  Info,
  Timer,
  Gauge,
  Sparkles,
  Coins,
  FolderKanban,
  KeyRound,
  Box as Cube,
  UsersRound,
  ShieldCheck,
  Wallet,
  Clock,
  Globe2,
  Layers,
  MessageSquare,
  Image as ImageIcon,
  Braces,
  Mic,
  Hash,
  SlidersHorizontal,
  UserRound,
  Loader2,
  Inbox,
  Sun,
  Moon,
  type LucideIcon,
} from 'lucide-react'
import { useSite } from './brain'

declare const __ASSETS__: Record<string, string>
export const art = __ASSETS__
export type Kids = ReactNode
export const cx = (...v: (string | boolean | null | undefined)[]) => v.filter(Boolean).join(' ')
export const vars = (values: Record<string, string | number>) => values as CSSProperties
export function Brand({ only = false }: { only?: boolean }) {
  const { dark, s, go } = useSite()
  return (
    <a
      className="brand-link"
      href="#/"
      aria-label="NiceAPI 首页"
      onClick={(e) => {
        e.preventDefault()
        go('')
      }}
    >
      {s.settings.site === 'NiceAPI' || only ? (
        <img alt="NiceAPI" src={art[only ? 'mark' : dark ? 'reverse' : 'lockup']} />
      ) : (
        <>
          <img alt="" src={art.mark} />
          <strong>{s.settings.site}</strong>
        </>
      )}
    </a>
  )
}
export function Logo({ name, size = 28 }: { name: string; size?: number }) {
  return (
    <img
      draggable={false}
      className={cx(
        'ai-logo',
        ['openai', 'grok', 'flux', 'elevenlabs', 'kimi'].includes(name) && 'mono-logo',
      )}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      src={art[name] || art.mark}
      alt=""
    />
  )
}
type ActionProps = {
  children: Kids
  onClick?: () => void
  variant?: 'primary' | 'soft' | 'border' | 'ghost' | 'danger' | 'dangerSoft' | 'dark'
  size?: 'sm' | 'md' | 'lg'
  icon?: LucideIcon
  end?: LucideIcon
  wide?: boolean
  disabled?: boolean
  busy?: boolean
  submit?: boolean
  className?: string
  tip?: string
}
export function B({
  children,
  variant = 'primary',
  size = 'md',
  icon: I,
  end: E,
  onClick,
  wide = false,
  disabled = false,
  busy = false,
  submit = false,
  className,
  tip,
}: ActionProps) {
  const { inAdmin } = useSite()
  const c = cx('act', 'act-' + variant, 'act-' + size, wide && 'act-wide', className)
  const body = (
    <>
      {busy ? <Loader2 size={16} className="spin" /> : I && <I size={size === 'lg' ? 18 : 16} />}
      {children}
      {E && !busy && <E size={size === 'lg' ? 18 : 16} />}
    </>
  )
  if (inAdmin)
    return (
      <button
        title={tip}
        type={submit ? 'submit' : 'button'}
        className={cx('btn', c)}
        disabled={disabled || busy}
        onClick={onClick}
      >
        {body}
      </button>
    )
  return (
    <Button
      aria-label={tip}
      type={submit ? 'submit' : 'button'}
      className={c}
      isDisabled={disabled || busy}
      onPress={onClick}
      size={size}
      variant={variant === 'primary' ? 'primary' : variant === 'danger' ? 'danger' : 'ghost'}
    >
      {body}
    </Button>
  )
}
export function IconBtn({
  icon: I,
  label,
  onClick,
  className,
  disabled = false,
  size = 18,
  children,
}: {
  icon: LucideIcon
  label: string
  onClick: () => void
  className?: string
  disabled?: boolean
  size?: number
  children?: Kids
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx('icon-control', className)}
      disabled={disabled}
      onClick={onClick}
    >
      <I size={size} />
      {children}
    </button>
  )
}
export function ThemeBtn() {
  const { dark, toggleTheme } = useSite()
  return <IconBtn label={dark ? '切换到浅色' : '切换到深色'} icon={dark ? Sun : Moon} onClick={toggleTheme} />
}
export function Label({
  children,
  tone = 'muted',
  dot = false,
}: {
  children: Kids
  tone?: string
  dot?: boolean
}) {
  return (
    <span className={'tag tag-' + tone}>
      {dot && <i />}
      {children}
    </span>
  )
}
export function PageTitle({
  title,
  sub,
  action,
  over,
}: {
  title: Kids
  sub?: Kids
  action?: Kids
  over?: Kids
}) {
  return (
    <div className="page-heading">
      <div>
        {over && <div className="eyeline">{over}</div>}
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {action && <div className="row gap-2 flex-wrap">{action}</div>}
    </div>
  )
}
export function Box({
  title,
  sub,
  action,
  children,
  extra = '',
  id,
}: {
  title?: Kids
  sub?: Kids
  action?: Kids
  children: Kids
  extra?: string
  id?: string
}) {
  return (
    <section id={id} className={'box ' + extra}>
      {(title || action) && (
        <div className="box-title">
          <div>
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}
export function LinkBtn({
  children,
  onClick,
  arrow = true,
}: {
  children: Kids
  onClick: () => void
  arrow?: boolean
}) {
  return (
    <button className="text-action" type="button" onClick={onClick}>
      {children}
      {arrow && <ChevronRight size={15} />}
    </button>
  )
}
export function Toggle({
  label,
  on,
  change,
  disabled = false,
}: {
  label: string
  on: boolean
  change: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <Switch
      aria-label={label}
      isSelected={on}
      isDisabled={disabled}
      onChange={change}
      size="sm"
      className="nice-switch"
    >
      <Switch.Content aria-label={label}>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Content>
    </Switch>
  )
}
export function Seg<T extends string>({
  options,
  value,
  onChange,
  name = '选项',
  style = 'solid',
}: {
  options: Record<T, string>
  value: T
  onChange: (v: T) => void
  name?: string
  style?: 'solid' | 'line'
}) {
  const { inAdmin } = useSite()
  const ids = Object.keys(options) as T[]
  if (inAdmin)
    return (
      <div
        className={cx('admin-seg', style === 'line' ? 'line-seg' : 'btn-group')}
        role="group"
        aria-label={name}
      >
        {ids.map((k) => (
          <button type="button" key={k} aria-pressed={value === k} onClick={() => onChange(k)}>
            {options[k]}
          </button>
        ))}
      </div>
    )
  return (
    <Tabs
      selectedKey={value}
      onSelectionChange={(k) => onChange(String(k) as T)}
      className={'nice-tabs nice-' + style}
    >
      <Tabs.ListContainer>
        <Tabs.List aria-label={name}>
          {ids.map((k) => (
            <Tabs.Tab key={k} id={k}>
              {options[k]}
              <Tabs.Indicator />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs.ListContainer>
    </Tabs>
  )
}
type SelectProps = {
  options: Record<string, string>
  value: string
  onChange: (v: string) => void
  label: string
  className?: string
  disabled?: boolean
  displayValue?: Kids
  details?: Record<string, string>
}
export function Select({
  options,
  value,
  onChange,
  label,
  className = '',
  disabled = false,
  displayValue,
  details,
}: SelectProps) {
  const { s, inAdmin } = useSite()
  const entries = Object.entries(options)
  const modelLabel =
    (label.includes('模型') && !['模型类型', '模型状态'].includes(label)) || label === '配置模板'
  const many = entries.length >= 8 || (modelLabel && entries.length >= 5) || label.includes('厂商')
  const show = (v: string) => 'opt:' + v
  const chosen = entries.find(([k]) => k === value)
  const icons: Record<string, LucideIcon> = {
    auto: Sparkles,
    latency: Timer,
    speed: Gauge,
    cost: Coins,
    inherit: SlidersHorizontal,
    self: UserRound,
    team: UsersRound,
    admin: ShieldCheck,
    member: UsersRound,
    viewer: UserRound,
    adaptive: Sparkles,
    throughput: Gauge,
    economy: Coins,
    balanced: SlidersHorizontal,
    sticky: Layers,
    weighted: SlidersHorizontal,
    chat: MessageSquare,
    completion: Braces,
    speech: Mic,
    image: ImageIcon,
    tokens: Hash,
    variants: Layers,
    request: Coins,
    home: Cube,
    models: Layers,
    play: MessageSquare,
    wallet: Wallet,
    usage: Clock,
    对话: MessageSquare,
    图像: ImageIcon,
    编程: Braces,
    语音: Mic,
    向量: Hash,
    全部类型: Layers,
    新建专用密钥: KeyRound,
    负责人: ShieldCheck,
    项目管理员: FolderKanban,
    开发者: Braces,
    财务: Wallet,
    观察者: UserRound,
  }
  const accents: Record<string, string> = {
    已停用: 'muted',
    已过期: 'muted',
    启用中: 'green',
    额度耗尽: 'orange',
    已失败: 'red',
    成功: 'green',
    已退款: 'muted',
    待核对: 'orange',
    已上架: 'green',
    已下架: 'muted',
    需要检查: 'orange',
    未达阈值: 'orange',
    可用: 'green',
    正常: 'green',
  }
  const rows = entries.map(([key, title]) => {
    const m = modelLabel ? s.models.find((m) => m.id === key) : undefined
    const brand = label.includes('厂商')
      ? Object.keys(brandNames).find((v) => v === key || brandNames[v] === key)
      : undefined
    const icon =
      (Object.hasOwn(icons, key) ? icons[key] : undefined) ||
      (Object.hasOwn(icons, title) ? icons[title] : undefined) ||
      (label.includes('项目') && key
        ? FolderKanban
        : label.includes('密钥') || (label === '调用身份' && key)
          ? KeyRound
          : label.includes('协议')
            ? Globe2
            : label.includes('时间')
              ? Clock
              : undefined)
    const detail =
      details && Object.hasOwn(details, key)
        ? details[key]
        : m
          ? m.context
          : label.includes('偏好')
            ? (
                {
                  auto: '综合评分',
                  latency: '首字优先',
                  cost: '采购价优先',
                  speed: '输出优先',
                } as Record<string, string>
              )[key]
            : undefined
    return {
      key,
      title,
      icon,
      brand: m?.logo || brand,
      detail,
      accent: Object.hasOwn(accents, title) ? accents[title] : undefined,
      words: [title, m?.id || '', m?.vendor || '', m?.type || ''].join(' '),
    }
  })
  const props = {
    'aria-label': label,
    value: chosen ? show(chosen[0]) : null,
    onChange: (k: unknown) => {
      if (typeof k === 'string' && k.startsWith('opt:')) onChange(k.slice(4))
    },
    className: cx('selector', 'picker-root', inAdmin && 'bc-picker select', many && 'pick-long', className),
    isDisabled: disabled || !entries.length,
    placeholder: entries.length ? '请选择' : '无可用选项',
  }
  const items = (
    <ListBox
      className="pick-list"
      aria-label={label}
      renderEmptyState={() => <div className="pick-empty">无匹配结果，试试其他关键词</div>}
    >
      {rows.map(({ key, title, icon: I, brand, accent, detail, words }) => (
        <ListBox.Item className="pick-row" id={show(key)} key={show(key)} textValue={words}>
          {brand ? (
            <Logo name={brand} size={19} />
          ) : accent ? (
            <i className={'pick-status ps-' + accent} />
          ) : I ? (
            <I size={16} className="item-symbol" />
          ) : null}
          <span className="pick-text">{title}</span>
          {detail && <small>{detail}</small>}
          <ListBox.ItemIndicator className="pick-check">
            <Check size={15} />
          </ListBox.ItemIndicator>
        </ListBox.Item>
      ))}
    </ListBox>
  )
  const optionsList = inAdmin ? (
    <div className="select bc-options" data-select-initialized="true">
      <div data-popover="">{items}</div>
    </div>
  ) : (
    items
  )
  const popProps = {
    placement: 'bottom start' as const,
    className: cx('pick-pop', inAdmin && 'bc-pop', many && 'has-filter', modelLabel && 'model-pop'),
    offset: 6,
    containerPadding: 12,
    shouldFlip: true,
  }
  const valueText = displayValue ?? (chosen?.[1] || (entries.length ? '请选择' : '无可用选项'))
  if (!many)
    return (
      <HeroSelect {...props}>
        <HeroSelect.Trigger className="pick-trigger" aria-label={label}>
          <HeroSelect.Value className="pick-title">{() => valueText}</HeroSelect.Value>
          <ChevronDown className="pick-arrow" size={15} />
        </HeroSelect.Trigger>
        <HeroSelect.Popover {...popProps}>{optionsList}</HeroSelect.Popover>
      </HeroSelect>
    )
  return (
    <Autocomplete {...props}>
      <Autocomplete.Trigger className="pick-trigger" aria-label={label}>
        <Autocomplete.Value className="pick-title">{() => valueText}</Autocomplete.Value>
        <Autocomplete.Indicator className="pick-arrow" />
      </Autocomplete.Trigger>
      <Autocomplete.Popover {...popProps}>
        <Autocomplete.Filter
          filter={(text, query) =>
            text
              .toLocaleLowerCase()
              .replaceAll(' ', '')
              .includes(query.trim().toLocaleLowerCase().replaceAll(' ', ''))
          }
        >
          <SearchField
            aria-label={'搜索' + label}
            className="pick-find"
            autoFocus={!matchMedia('(pointer: coarse)').matches}
          >
            <SearchField.Group className="pick-find-in">
              <Search size={16} />
              <SearchField.Input
                placeholder={modelLabel ? '搜索模型或厂商…' : '输入关键词筛选…'}
                className="find-in-menu"
              />
              <SearchField.ClearButton aria-label="清空筛选" className="filter-x">
                <X size={14} />
              </SearchField.ClearButton>
            </SearchField.Group>
          </SearchField>
          {optionsList}
        </Autocomplete.Filter>
      </Autocomplete.Popover>
    </Autocomplete>
  )
}
export function Field({
  label,
  children,
  hint,
  tip,
}: {
  label: Kids
  children: Kids
  hint?: Kids
  tip?: Kids
}) {
  return (
    <div className="fld">
      <div className="row justify-between">
        <span>{label}</span>
        {tip}
      </div>
      {children}
      {hint && <small>{hint}</small>}
    </div>
  )
}
export function SearchBox({
  value,
  onChange,
  placeholder = '搜索',
  simple = false,
  auto = false,
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  simple?: boolean
  auto?: boolean
}) {
  return (
    <div className={cx('find-bar', simple && 'simple-search')}>
      <Search size={17} />
      <input
        type="search"
        aria-label={placeholder}
        autoFocus={auto}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && <IconBtn label="清除搜索" icon={X} size={15} onClick={() => onChange('')} />}
    </div>
  )
}
export function Hint({ children, tone = 'blue' }: { children: Kids; tone?: string }) {
  const I = tone === 'orange' || tone === 'red' ? AlertTriangle : tone === 'green' ? CheckCircle2 : Info
  return (
    <div className={'hint hint-' + tone}>
      <I size={16} />
      <div>{children}</div>
    </div>
  )
}
export function Empty({
  title = '没有匹配的内容',
  detail,
  action,
  icon: I = Inbox,
}: {
  title?: Kids
  detail?: Kids
  action?: Kids
  icon?: LucideIcon
}) {
  return (
    <div className="blank">
      <span className="icon-tile">
        <I size={24} />
      </span>
      <h3>{title}</h3>
      {detail && <p>{detail}</p>}
      {action}
    </div>
  )
}
export function Pair({ k, v }: { k: Kids; v: Kids }) {
  return (
    <div className="pair">
      <span>{k}</span>
      <strong>{v}</strong>
    </div>
  )
}
export function Row({
  name,
  desc,
  side,
  icon: I,
}: {
  name: Kids
  desc?: Kids
  side: Kids
  icon?: LucideIcon
}) {
  return (
    <div className="choice-row">
      {I && (
        <span className="icon-tile">
          <I size={18} />
        </span>
      )}
      <div className="grow min-w-0">
        <b>{name}</b>
        {desc && <p>{desc}</p>}
      </div>
      {side}
    </div>
  )
}
export function Overlay({
  title,
  subtitle,
  children,
  foot,
  sheet = false,
  className = '',
  width = 480,
  back,
  close,
  plain = false,
}: {
  title: Kids
  subtitle?: Kids
  children: Kids
  foot?: Kids
  sheet?: boolean
  className?: string
  width?: number
  back?: () => void
  close?: () => void
  plain?: boolean
}) {
  const { dismiss } = useSite()
  const hide = close || dismiss
  useEffect(() => {
    const rescue = (e: KeyboardEvent) => {
      if (
        document.querySelector('.pick-pop,.actions-pop') ||
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        e.isComposing ||
        e.target instanceof HTMLSelectElement
      )
        return
      if (document.querySelectorAll('[role=dialog]').length === 1) hide()
    }
    window.addEventListener('keydown', rescue)
    return () => window.removeEventListener('keydown', rescue)
  }, [hide])
  return (
    <Modal.Backdrop
      isOpen
      isDismissable
      style={vars({ '--dialog-width': width + 'px' })}
      onOpenChange={(v) => {
        if (!v) hide()
      }}
      className={cx('nice-back', sheet && 'sheet-back')}
    >
      <Modal.Container placement="center" className="nice-overlay">
        <Modal.Dialog
          aria-label={typeof title === 'string' ? title : '详情'}
          className={cx('nice-dialog', className, plain && 'plain-modal')}
        >
          <div className="modal-top">
            {back && (
              <button type="button" aria-label="返回上一步" className="icon-control" onClick={back}>
                <ChevronRight size={17} style={{ transform: 'rotate(180deg)' }} />
              </button>
            )}
            <div className="grow">
              <Modal.Heading>{title}</Modal.Heading>
              {subtitle && <p>{subtitle}</p>}
            </div>
            <IconBtn icon={X} label="关闭" onClick={hide} />
          </div>
          <section className="modal-scroll">{children}</section>
          {foot && <footer className="modal-actions">{foot}</footer>}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
export function CopyButton({ text, desc = '复制' }: { text: string; desc?: string }) {
  const { copy } = useSite()
  const [done, ok] = useState(false)
  return (
    <IconBtn
      icon={done ? Check : Copy}
      className={done ? 'copied' : ''}
      label={desc}
      size={16}
      onClick={async () => {
        await copy(text)
        ok(true)
        setTimeout(() => ok(false), 1700)
      }}
    />
  )
}
export function Toasts() {
  const { toasts } = useSite()
  return (
    <div className="notes" aria-live="polite">
      {toasts.map((x) => (
        <div key={x.id} className={cx('notice', x.error && 'notice-err')}>
          {x.error ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
          <span>{x.text}</span>
        </div>
      ))}
    </div>
  )
}
export function Avatar({ name, tone = 'sky', size = 34 }: { name: string; tone?: string; size?: number }) {
  return (
    <span
      className={'portrait portrait-' + tone}
      style={{ width: size, height: size, fontSize: Math.min(21, Math.floor(size * 0.4)) }}
    >
      {name.trim().slice(-1)}
    </span>
  )
}
export function useDelay() {
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (fn: () => void, time: number) => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(fn, time)
  }
}
export function Meter({ v }: { v: number }) {
  return (
    <div className={cx('meter', v > 90 && 'high')}>
      <i style={{ width: Math.max(0, Math.min(100, v)) + '%' }} />
    </div>
  )
}
