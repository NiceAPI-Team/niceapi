import { useState } from 'react'
import { CalendarDays, Undo2 } from 'lucide-react'
import { api, useAction, useLoad, useSite } from './brain'
import { LoadState } from './common'
import { stamp, type Terms } from './data'
import { B, Box, Empty, Hint, Label, Overlay, Pair, Seg } from './ui'
import { Table } from './access'
import { intent, precise } from './finance-tools'

type Sub = {
  id: string
  starts: number
  ends: number
  amount?: number
  cancelled?: number
  returned?: number
  canReturn: number
  snapshot: { name: string; terms: Terms }
}
type Cycle = {
  start: number
  end: number
  held: number
  charged: number
  quota: number
  subscription: string
}
export type Schedule = {
  at: number
  items: Sub[]
  current: { id?: string; version: number; active?: boolean } | null
  refunds: { count: number; totalNano: string; tail: string | null }
  usage: Cycle[]
}
function ReturnOrder({ item, version, close }: { item: Sub; version: number; close: () => void }) {
  const { s, current } = useSite()
  const { busy, run, error } = useAction()
  const [key] = useState(intent)
  return (
    <Overlay
      title="退回未生效的续购"
      subtitle={item.snapshot.name}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="stack">
        <Pair k="原扣款项目" v={current?.name} />
        <Pair k="原定生效时间" v={stamp(item.starts, true)} />
        <Pair k="退回项目余额" v={precise(item.amount)} />
        <Hint>只取消队尾这份续购。款项将原额退回项目钱包，当前套餐和以往用量保持不变。</Hint>
        {error && (
          <p role="alert" className="fin-error">
            {error} 关闭窗口可刷新排期。
          </p>
        )}
        <div className="fin-actions">
          <B variant="border" disabled={busy} onClick={close}>
            保留续购
          </B>
          <B
            icon={Undo2}
            busy={busy}
            onClick={() =>
              void run(async () => {
                await api('finance/return', {
                  project: s.project,
                  id: item.id,
                  version,
                  expected: item.amount,
                  starts: item.starts,
                  intent: key,
                })
                close()
              }, '已退回项目余额')
            }
          >
            确认退回 {precise(item.amount)}
          </B>
        </div>
      </div>
    </Overlay>
  )
}
function status(x: Sub, at: number) {
  if (x.returned) return '已退回'
  if (x.cancelled) return '已停止'
  if (x.ends <= at) return '已结束'
  return x.starts > at ? '待生效' : '生效中'
}
export function Timeline() {
  const { s, epoch, inAdmin, pop, readOnly } = useSite()
  const { data, error, reload } = useLoad<Schedule>(
    'subscriptions?project=' + encodeURIComponent(s.project),
    epoch,
  )
  const [tab, select] = useState('orders')
  const [item, open] = useState<Sub>()
  return (
    <Box
      title="订阅记录"
      sub={
        data?.refunds.count
          ? '待生效续购 ' + data.refunds.count + ' 份 · 共 ' + precise(data.refunds.totalNano)
          : '最近的生效排期和周期用量'
      }
      action={
        <div className="live-inline">
          <Seg
            value={tab}
            onChange={select}
            name="订阅视图"
            options={{ orders: '订阅排期', cycles: '周期用量' }}
          />
          {inAdmin && (
            <B size="sm" variant="border" onClick={() => pop('assign')}>
              分配套餐
            </B>
          )}
        </div>
      }
    >
      {!data ? (
        <LoadState error={error} retry={reload} />
      ) : tab === 'orders' ? (
        data.items.length ? (
          <Table columns={['套餐 / 周期额度', '开始时间', '结束时间', '项目扣款', '状态', '操作']}>
            {data.items.map((x) => (
              <tr key={x.id}>
                <td>
                  <div className="fin-cell">
                    <b>{x.snapshot.name}</b>
                    <small>{precise(x.snapshot.terms.quota)} / 周期</small>
                  </div>
                </td>
                <td>{stamp(x.starts, true)}</td>
                <td>{stamp(x.ends, true)}</td>
                <td>{x.amount ? precise(x.amount) : '管理员分配'}</td>
                <td>
                  <Label
                    tone={
                      x.id === data.current?.id
                        ? 'green'
                        : !x.cancelled && x.starts > data.at
                          ? 'blue'
                          : 'muted'
                    }
                  >
                    {status(x, data.at)}
                  </Label>
                </td>
                <td>
                  {x.canReturn && !readOnly ? (
                    <B variant="soft" size="sm" icon={Undo2} onClick={() => open(x)}>
                      退回续购
                    </B>
                  ) : x.returned ? (
                    stamp(x.returned, true)
                  ) : !x.cancelled && x.amount && x.starts > data.at && x.id !== data.refunds.tail ? (
                    '从队尾退回'
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty icon={CalendarDays} title="暂无订阅" />
        )
      ) : data.usage.length ? (
        <Table columns={['套餐', '周期开始', '周期结束', '额度', '已抵扣', '预留']}>
          {data.usage.map((c) => (
            <tr key={c.subscription + '-' + c.start}>
              <td>{data.items.find((x) => x.id === c.subscription)?.snapshot.name || c.subscription}</td>
              <td>{stamp(c.start, true)}</td>
              <td>{stamp(c.end, true)}</td>
              <td>{precise(c.quota)}</td>
              <td>{precise(c.charged)}</td>
              <td>{precise(c.held)}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty
          icon={CalendarDays}
          title="暂无周期用量"
          detail="使用套餐抵扣后，这里会列出每个周期的实际抵扣和预留。"
        />
      )}
      {item && data?.current && (
        <ReturnOrder
          item={item}
          version={data.current.version}
          close={() => {
            open(undefined)
            reload()
          }}
        />
      )}
    </Box>
  )
}
