import { type Branch, coreRates, criteria, describe } from './condition-data'
import { extras } from './rate-options'

export const fieldLabels = { ...coreRates, ...extras }
export function ConditionSummary({
  rules,
  title = '条件计费',
  open = false,
}: {
  rules?: Branch[]
  title?: string
  open?: boolean
}) {
  if (!rules?.length) return <small>{title} · 未设置</small>
  return (
    <details className="rule-summary" open={open || undefined}>
      <summary>
        {title} · {rules.length} 条
      </summary>
      <small>按顺序只用第一条满足全部条件的分支。未匹配沿用原价。</small>
      {rules.map((r, i) => (
        <div key={i}>
          <b>
            {i + 1}. {r.name}
          </b>
          <span>{criteria(r.when)}</span>
          <span>{describe(r, fieldLabels)}</span>
        </div>
      ))}
      <small>
        单位为
        USD。总输入含缓存，总输出含推理。单价在分时、阶梯后替换，累进加收只计算区间内用量。按次附加费不打折。
      </small>
    </details>
  )
}
