import { lazy, Suspense, useEffect, useState, useRef, type ReactNode, type CSSProperties } from 'react'
import { Button } from '@heroui/react/button'
import { Tabs } from '@heroui/react/tabs'
import type { SelectProps } from './picker'
import {
  Check,
  ChevronRight,
  X,
  Copy,
  AlertTriangle,
  Search,
  CheckCircle2,
  Info,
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
export const Toggle = lazy(() => import('./dialog').then((m) => ({ default: m.Toggle })))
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
const Picker = lazy(() => import('./picker'))
export function Select(props: SelectProps) {
  return (
    <Suspense
      fallback={
        <button type="button" aria-busy="true" disabled className="pick-trigger">
          {props.options[props.value] || props.label}
        </button>
      }
    >
      <Picker {...props} />
    </Suspense>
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
export const Overlay = lazy(() => import('./dialog').then((m) => ({ default: m.Overlay })))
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
        if (!(await copy(text))) return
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
