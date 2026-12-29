import { ArrowRight, Copy, Download } from 'lucide-react'
import { useSite } from './brain'
import { Input } from './common'
import { B, Field, Hint } from './ui'
import type { BulkPlan } from './price-bulk'

function download(template: string) {
  const url = URL.createObjectURL(
    new Blob(['\uFEFF', template], { type: 'text/tab-separated-values;charset=utf-8' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = `NiceAPI-sales-${new Date().toISOString().slice(0, 10)}.tsv`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function BulkFields({
  plan,
  value,
  change,
}: {
  plan: BulkPlan
  value: string
  change: (value: string) => void
}) {
  const { copy } = useSite()
  const { errors, entries, template, count, changes, unchanged, routes, excluded } = plan
  const purchase = plan.mode === 'purchase'
  return (
    <div className="bulk-prices">
      {purchase ? (
        <Input
          label="采购价加成 · %"
          placeholder="例如 15，填 0 则按采购基价销售"
          inputMode="decimal"
          required
          v={value}
          change={change}
          hint="逐项取有效线路中的最高采购基价，加成后向上取整至 6 位小数。保留销售附加费、服务档位和批处理折扣。"
        />
      ) : (
        <>
          <div className="bulk-actions">
            <B
              icon={Copy}
              variant="border"
              size="sm"
              disabled={!template}
              onClick={() => copy(template, '已复制当前售价，可粘贴到表格软件中编辑')}
            >
              复制当前售价
            </B>
            <B
              icon={Download}
              variant="border"
              size="sm"
              disabled={!template}
              onClick={() => download(template)}
            >
              下载 TSV
            </B>
          </div>
          <Field
            label="粘贴调价表"
            hint="只改金额，最多 6 位小数。保留表头、版本和「—」，连同表头一起复制粘贴。表格仅在本地解析。"
            tip={
              value && (
                <button type="button" className="route-link" onClick={() => change('')}>
                  清空
                </button>
              )
            }
          >
            <textarea
              className="entry bulk-sheet"
              aria-label="粘贴调价表"
              placeholder="在 Excel 或 WPS 编辑，复制整张表到此处"
              spellCheck={false}
              required
              wrap="off"
              value={value}
              onChange={(e) => change(e.currentTarget.value)}
            />
          </Field>
        </>
      )}
      <div aria-live="polite" className="bulk-status">
        {errors.length ? (
          <Hint tone="orange">
            <div className="bulk-issues">
              {errors.map((error, i) => (
                <div key={i}>{error}</div>
              ))}
            </div>
          </Hint>
        ) : (
          <>
            {purchase && routes > 0 && (
              <small>
                已比较 {routes} 条有效线路{excluded ? `，排除 ${excluded} 条停用、未配置或零权重线路` : ''}
                。折扣和附加费可能影响实际毛利，请在预览时核对。
              </small>
            )}
            {count > 0 ? (
              <div className="bulk-diff">
                <strong>
                  {entries.length} 个模型 · {count} 项变更{unchanged > 0 && ` · ${unchanged} 个价格不变`}
                </strong>
                {changes.map((item) => (
                  <div className="bulk-delta" key={item.name + '\t' + item.title}>
                    <div>
                      <b>{item.name}</b>
                      <small>
                        {item.title}
                        {item.source && ` · 采购 ${item.source}`}
                      </small>
                    </div>
                    <span>
                      {item.before}
                      <ArrowRight aria-hidden size={14} />
                      <b>{item.after}</b>
                    </span>
                  </div>
                ))}
                {count > changes.length && (
                  <small>这里只列出前 {changes.length} 项，预览中可核对全部变更。</small>
                )}
              </div>
            ) : (
              unchanged > 0 && <Hint>所选模型的售价均未变化，无需发布。</Hint>
            )}
          </>
        )}
      </div>
    </div>
  )
}
