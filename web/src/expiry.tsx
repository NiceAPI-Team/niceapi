import { useState } from 'react'
import { Button } from '@heroui/react/button'
import { Calendar } from '@heroui/react/calendar'
import { Popover } from '@heroui/react/popover'
import { parseDate } from '@internationalized/date'
import { CalendarDays, ChevronDown } from 'lucide-react'
import { day } from './data'

const durations = [7, 30, 90] as const
const label = (date: string) =>
  date ? date.replace(/^(\d{4})-0?(\d{1,2})-0?(\d{1,2})$/, '$1 年 $2 月 $3 日') : '长期有效'
export function ExpiryPicker({ value, onChange }: { value: string; onChange: (date: string) => void }) {
  const [open, setOpen] = useState(false)
  const current = parseDate(day()),
    chosen = value ? parseDate(value) : null
  const select = (next: string) => {
    onChange(next)
    setOpen(false)
  }
  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Button className="expiry-trigger" aria-label={'有效期，' + label(value)} variant="ghost">
        <CalendarDays size={16} />
        <span>{label(value)}</span>
        <ChevronDown size={15} />
      </Button>
      <Popover.Content
        className="pick-pop expiry-pop"
        placement="bottom start"
        offset={6}
        containerPadding={10}
        shouldFlip
      >
        <Popover.Dialog className="expiry-dialog" aria-label="选择有效期">
          <div className="expiry-options" role="group" aria-label="从今天起">
            {durations.map((d) => {
              const to = current.add({ days: d }).toString()
              return (
                <button
                  type="button"
                  key={d}
                  aria-pressed={value === to}
                  title={label(to)}
                  onClick={() => select(to)}
                >
                  {d} 天
                </button>
              )
            })}
            <button type="button" aria-pressed={!value} onClick={() => select('')}>
              长期有效
            </button>
          </div>
          <Calendar
            aria-label="到期日"
            value={chosen}
            minValue={current}
            onChange={(d) => select(d.toString())}
            firstDayOfWeek="mon"
          >
            <Calendar.Header>
              <Calendar.NavButton slot="previous" />
              <Calendar.Heading />
              <Calendar.NavButton slot="next" />
            </Calendar.Header>
            <Calendar.Grid weekdayStyle="narrow">
              <Calendar.GridHeader>
                {(name) => <Calendar.HeaderCell>{name}</Calendar.HeaderCell>}
              </Calendar.GridHeader>
              <Calendar.GridBody>{(date) => <Calendar.Cell date={date} />}</Calendar.GridBody>
            </Calendar.Grid>
          </Calendar>
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  )
}
