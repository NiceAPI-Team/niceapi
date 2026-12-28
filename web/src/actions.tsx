import { Dropdown } from '@heroui/react/dropdown'
import {
  ArrowUpRight,
  ArrowLeftRight,
  Check,
  CircleUserRound,
  FolderKanban,
  Globe,
  LogOut,
  PanelsTopLeft,
  Settings2,
  type LucideIcon,
} from 'lucide-react'
import { useSite } from './brain'
import { roles } from './data'
import { Avatar, cx, type Kids } from './ui'

type Action = {
  id: string
  title: string
  Icon: LucideIcon
  run: () => void
  current?: boolean
  external?: boolean
  danger?: boolean
  separate?: boolean
}
type MenuProps = { children: Kids; className?: string; label: string; top?: boolean; right?: boolean }
function Actions({
  children,
  label,
  className = '',
  top,
  right,
  heading,
  items,
}: MenuProps & { heading: Kids; items: Action[] }) {
  const { inAdmin } = useSite()
  const side = top ? (right ? 'top end' : 'top start') : right ? 'bottom end' : 'bottom start'
  return (
    <Dropdown>
      <Dropdown.Trigger aria-label={label} className={className}>
        {children}
      </Dropdown.Trigger>
      <Dropdown.Popover
        placement={side}
        offset={8}
        containerPadding={10}
        className={cx('actions-pop', inAdmin && 'bc-pop dropdown-menu')}
      >
        {heading}
        <Dropdown.Menu
          aria-label={label}
          className="action-list"
          onAction={(id) => items.find((row) => row.id === id)?.run()}
        >
          {items.map(({ id, title, Icon, current, external, danger, separate }) => (
            <Dropdown.Item
              id={id}
              key={id}
              textValue={title}
              className={cx(
                'action-opt',
                current && 'act-current',
                separate && 'act-separate',
                danger && 'act-exit',
              )}
            >
              <Icon size={17} />
              <span className="pick-text">{title}</span>
              {current ? <Check size={15} /> : external ? <ArrowUpRight size={14} /> : null}
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

export function AccountMenu(props: MenuProps) {
  const { s, user, workspace, pop, logout, go, privatePage, isAdmin } = useSite()
  if (!user) return null
  const name = s.profile.displayName || user.name
  const items: Action[] = [
    { id: 'profile', title: '个人设置', Icon: CircleUserRound, run: () => workspace('profile') },
    privatePage
      ? { id: 'home', title: '返回网站首页', Icon: Globe, run: () => go('') }
      : {
          id: 'home',
          title: isAdmin ? '进入管理后台' : '进入工作台',
          Icon: PanelsTopLeft,
          run: () => workspace(),
        },
  ]
  if (s.demo)
    items.push({
      id: 'switch',
      title: '切换演示账号',
      Icon: ArrowLeftRight,
      run: () => pop('login'),
      separate: true,
    })
  items.push({ id: 'logout', title: '退出登录', Icon: LogOut, danger: true, run: () => void logout() })
  return (
    <Actions
      {...props}
      items={items}
      heading={
        <div className="account-mini">
          <Avatar size={37} name={name} tone={isAdmin ? 'violet' : 'sky'} />
          <div>
            <b>{name}</b>
            <small>{roles[user.role]}</small>
          </div>
        </div>
      }
    />
  )
}
export function SpaceMenu({ children }: { children: Kids }) {
  const { s, current, workspace, pop, switchProject, setNav } = useSite()
  const items: Action[] = s.projects.map((p) => ({
    id: p.id,
    title: p.name,
    Icon: FolderKanban,
    current: p.id === current?.id,
    run: () => {
      switchProject(p.id)
      setNav(false)
    },
  }))
  items.push({
    id: 'profile',
    title: '空间偏好',
    Icon: Settings2,
    separate: true,
    run: () => workspace('profile'),
  })
  if (s.demo)
    items.push({ id: 'switch', title: '切换演示身份', Icon: ArrowLeftRight, run: () => pop('login') })
  return (
    <Actions
      items={items}
      label="当前空间"
      className="space-pick"
      heading={<div className="menu-caption">可访问的项目</div>}
    >
      {children}
    </Actions>
  )
}
