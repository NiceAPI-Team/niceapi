import { lazy, Suspense, useState } from 'react'
import { ArrowRight, Check, Copy, RotateCcw } from 'lucide-react'
import { useSite } from './brain'
import { Overlay, Field, B, Select, Seg } from './ui'
import type { Rate } from './data'
import type { ConvertProps } from './price-convert-trigger'
import {
  quoteUnits,
  priceFields,
  methods,
  destinations,
  emptyConversion,
  convertPrices,
  convertedRate,
  type Conversion,
} from './price-convert-data'

const Simulator = lazy(() => import('./simulator').then((m) => ({ default: m.Simulator })))
const fresh: Rate = { mode: 'tokens' }

function Result({ value, label }: { value?: string; label: string }) {
  const { note } = useSite()
  const [copied, mark] = useState('')
  if (!value) return <span className="convert-blank">—</span>
  const ok = copied === value
  return (
    <button
      type="button"
      aria-label={'复制' + label + ' ' + value}
      title={'复制' + label}
      onClick={async (event) => {
        const cell = event.currentTarget
        try {
          await navigator.clipboard.writeText(value)
          mark(value)
          note('已复制' + label)
        } catch {
          // The shared copy fallback navigates to a new dialog. Keep unsaved price edits here.
          const text = cell.querySelector('span')
          if (!cell.isConnected || !text) return
          const range = document.createRange()
          range.selectNodeContents(text)
          const selection = window.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
          if (selection?.toString() === value) {
            try {
              if (document.execCommand('copy')) {
                selection.removeAllRanges()
                mark(value)
                note('已复制' + label)
                return
              }
            } catch {
              /* Selection is still available for manual copy. */
            }
            note('已选中单价，请按复制快捷键。', true)
          } else note('浏览器未允许自动复制，请选中金额并手动复制。', true)
        }
      }}
      onBlur={() => mark('')}
      className="convert-result"
    >
      <span>{value}</span>
      {ok ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

export default function Converter({
  target,
  initial = emptyConversion,
  close,
}: ConvertProps & { close: () => void }) {
  const { note } = useSite()
  const [state, edit] = useState(initial)
  const [trial, start] = useState<Rate | null>(null)
  const [slot, choose] = useState(target?.high && target.rate.schedule ? 'peak' : 'base')
  const options = destinations(target?.rate || fresh)
  const dest = options.find((t) => t.id === slot)
  const purchase = target?.use === 'purchase'
  const { cost, sale, count, rows, valid, rounded, exchangeError, profitError, factor } = convertPrices(state)
  const next = valid ? convertedRate(target?.rate || fresh, slot, purchase ? cost : sale) : null
  const incomplete = !target && (!sale.input || !sale.output)
  const unchanged =
    !!dest &&
    rows.every((item) => {
      const patch = purchase ? item.cost : item.sale
      return patch === undefined || patch === dest.card[item.key]
    })
  const action = !target
    ? '带入价格试算'
    : purchase
      ? '带入采购草稿'
      : target.use === 'trial'
        ? '带入当前试算'
        : '带入销售草稿'
  const hint = !dest
    ? '当前价档已变化，请重新选择。'
    : !count
      ? '填写需要换算的单价。'
      : !valid
        ? '请检查标出的数值。'
        : !next
          ? '全部为零时请明确选择免费。'
          : incomplete
            ? '试算需填写输入和输出，若无输出请填 0。'
            : unchanged
              ? '所填金额与该档当前单价一致。'
              : target
                ? '仅写入本档 ' +
                  count +
                  ' 项' +
                  (purchase ? '成本' : '售价') +
                  '。未填项、其他档位和特殊规则保持原样。'
                : '按建议售价试算。未填缓存沿用输入价，1 小时写入默认沿用短时写入。'
  const update = (v: Partial<Conversion>) => edit({ ...state, ...v })
  const apply = () => {
    if (!next || incomplete || unchanged) return
    if (!target) return start(next)
    target.set(next, dest?.high)
    close()
    note(
      target.use === 'trial' ? '已更新试算价档 · ' + dest?.label : '已写入' + dest?.label + '草稿，尚未发布',
    )
  }
  if (trial)
    return (
      <Suspense fallback={<span role="status">正在载入价格试算…</span>}>
        <Simulator initial={trial} close={close} back={() => start(null)} />
      </Suspense>
    )
  return (
    <Overlay
      title="单价换算"
      subtitle="以采购报价计算美元成本与建议售价。仅本次使用，不改变账本币种，也不会自动发布。"
      width={target ? 866 : 776}
      className="convert-dialog"
      close={close}
      foot={
        <div className="convert-foot">
          <small role="status" className={valid && (!next || !dest) ? 'convert-invalid' : ''}>
            {hint}
          </small>
          <B icon={ArrowRight} disabled={!next || incomplete || unchanged} onClick={apply}>
            {action}
          </B>
        </div>
      }
    >
      <div className="convert-workspace">
        <div className="convert-sources">
          <Field label="报价币种">
            <Seg
              value={state.currency}
              onChange={(currency) => update({ currency })}
              name="报价币种"
              options={{ USD: 'USD 美元', CNY: 'CNY 人民币' }}
            />
          </Field>
          <Field label="报价单位">
            <Select
              label="报价单位"
              value={state.unit}
              options={quoteUnits}
              onChange={(unit) => update({ unit: unit as Conversion['unit'] })}
            />
          </Field>
          {state.currency === 'CNY' ? (
            <Field label="1 USD 兑换 CNY">
              <input
                className="entry"
                inputMode="decimal"
                autoComplete="off"
                aria-label="1 USD 兑换 CNY"
                placeholder="手动填写汇率"
                value={state.exchange}
                aria-invalid={!!exchangeError && !!state.exchange}
                onChange={(e) => update({ exchange: e.currentTarget.value })}
              />
            </Field>
          ) : (
            <div className="convert-unit">
              <small>统一为</small>
              <strong>USD / 百万 tokens</strong>
            </div>
          )}
        </div>
        {exchangeError && (
          <small className={state.exchange ? 'convert-invalid' : ''} role="status">
            {exchangeError}
          </small>
        )}
        {initial !== emptyConversion &&
          (state.currency !== initial.currency || state.unit !== initial.unit) && (
            <small role="status">原报价来自美元目录。若要更换币种或单位，请同步填写该口径的报价。</small>
          )}
        <div className="convert-method">
          <Seg
            name="售价算法"
            value={state.method}
            onChange={(method) => update({ method })}
            options={methods}
          />
          <label>
            <input
              className="entry"
              inputMode="decimal"
              autoComplete="off"
              aria-label={methods[state.method]}
              value={state.percent}
              aria-invalid={!!profitError}
              onChange={(e) => update({ percent: e.currentTarget.value })}
            />{' '}
            %
          </label>
          <span>
            {!factor ? (
              <span className="convert-invalid">{profitError}</span>
            ) : (
              <>
                {state.method === 'markup' ? '售价 = 成本 × (1 + 加价率)' : '售价 = 成本 ÷ (1 − 毛利率)'}
                <strong>
                  {state.method === 'markup' ? '折合毛利率 ' : '折合加价率 '}
                  {factor.equivalent}
                </strong>
              </>
            )}
          </span>
        </div>
        <div className="convert-head">
          <strong>结果 · USD / 百万 tokens</strong>
          {target && options.length > 1 && (
            <Select
              label="带入价档"
              value={slot}
              options={Object.fromEntries(options.map((t) => [t.id, t.label]))}
              onChange={choose}
            />
          )}
          <button type="button" className="route-link" onClick={() => edit({ ...state, values: {} })}>
            <RotateCcw size={13} />
            清空单价
          </button>
        </div>
        <table className="convert-table" data-apply={purchase ? 'cost' : 'sale'} aria-label="单价换算结果">
          <thead>
            <tr>
              <th>计费项</th>
              <th>
                原报价 · {state.currency}
                <small>{quoteUnits[state.unit]}</small>
              </th>
              <th className="convert-cost">标准成本</th>
              <th className="convert-sale">建议售价</th>
              {target && <th>草稿原价</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const label = priceFields[row.key]
              return (
                <tr key={row.key}>
                  <th scope="row">{label}</th>
                  <td>
                    <input
                      className="entry"
                      inputMode="decimal"
                      autoComplete="off"
                      aria-label={'原报价 ' + label}
                      aria-invalid={!!row.error}
                      placeholder={target ? '保留原值' : '未填写'}
                      value={state.values[row.key] || ''}
                      onChange={(e) =>
                        update({ values: { ...state.values, [row.key]: e.currentTarget.value } })
                      }
                    />
                    {row.error && (
                      <small className="convert-invalid" role="status">
                        {row.error}
                      </small>
                    )}
                  </td>
                  <td className="convert-cost" data-title="标准成本">
                    <Result label={label + '成本'} value={row.cost} />
                  </td>
                  <td className="convert-sale" data-title="建议售价">
                    <Result label={label + '售价'} value={row.sale} />
                  </td>
                  {target && (
                    <td className="convert-current" data-title="草稿原价">
                      {dest?.card[row.key] || '未填'}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
        <small className="convert-caption">
          {rounded && <b>有单价已向上取整。 </b>}
          成本和售价各自按原报价换算，最多保留六位小数。点击金额可复制，毛利仅计单价差。
        </small>
      </div>
    </Overlay>
  )
}
