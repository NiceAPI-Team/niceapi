import { Select as HeroSelect } from '@heroui/react/select'
import { Autocomplete } from '@heroui/react/autocomplete'
import { SearchField } from '@heroui/react/search-field'
import { ListBox } from '@heroui/react/list-box'
import { brandNames } from './data'
import {
  Check,
  X,
  Search,
  ChevronDown,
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
  type LucideIcon,
} from 'lucide-react'
import { useSite } from './brain'
import { Logo, cx, type Kids } from './ui'
export type SelectProps = {
  options: Record<string, string>
  value: string
  onChange: (v: string) => void
  label: string
  className?: string
  disabled?: boolean
  displayValue?: Kids
  details?: Record<string, string>
}
export default function Picker({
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
    const templateIcon: Record<string, string> = {
      flash: 'deepseek',
      pro: 'deepseek',
      sonnet: 'claude',
      opus: 'claude',
      sol: 'openai',
      astra: 'openai',
      carbon: 'gemini',
      qwen: 'qwen',
    }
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
      brand: m?.logo || brand || (label === '选择价格模板' && templateIcon[key]),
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
