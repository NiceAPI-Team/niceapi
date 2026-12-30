import { useState } from 'react'
import { Calculator } from 'lucide-react'
import { type Branch, type Evidence, metrics, criteria, probe } from './condition-data'
import { B, Select } from './ui'
import { money } from './data'
export function ConditionTrial({
  rules,
  lines,
  reserve,
  change,
}: {
  rules: Branch[]
  lines?: Evidence[]
  reserve?: number | null
  change: (v: Record<string, string>) => void
}) {
  const [selected, pick] = useState('0')
  const index = rules[Number(selected)] ? selected : '0'
  const branch = rules[Number(index)]
  const match = lines?.find((l) => l.kind === 'condition')
  const sample = probe(branch)
  return (
    <section className="rule-trial">
      <div className="rule-title">
        <b>{lines ? (match ? '命中 · ' + match.name : '未命中 · 使用原价') : '条件试算'}</b>
        <span>
          {reserve != null ? '预留上界 ' + money(reserve, 9) : reserve === null ? '预留超出单笔上限' : ''}
        </span>
      </div>
      <small>
        以本次输入、输出作为数量上限，按可达分支和最高服务倍率估算预留。实际请求使用网关预估上限。
      </small>
      <div className="rule-actions">
        <Select
          label="模拟条件分支"
          value={index}
          options={Object.fromEntries(rules.map((r, i) => [String(i), i + 1 + ' · ' + r.name]))}
          onChange={pick}
        />
        <B
          variant="border"
          size="sm"
          disabled={!sample}
          icon={Calculator}
          onClick={() => sample && change(sample)}
        >
          填入示例用量
        </B>
      </div>
      <small>
        {sample
          ? '将按所选分支生成一组用量。先匹配到其他分支时，以上方实际命中结果为准。'
          : '当前条件超出可试算范围或有冲突。'}
      </small>
      {!!branch.when.length && (
        <details>
          <summary>试试边界 · {criteria(branch.when)}</summary>
          {branch.when.map((check, i) => (
            <div className="rule-boundaries" key={i}>
              <span>{metrics[check.metric]}</span>
              {[-1, 0, 1].map((delta) => {
                const n = check.value + delta
                const fields = probe(branch, { index: i, n })
                return (
                  <button
                    type="button"
                    key={delta}
                    disabled={!fields}
                    onClick={() => fields && change(fields)}
                    aria-label={metrics[check.metric] + '设为 ' + n}
                  >
                    {n < 0 ? '—' : n.toLocaleString('zh-CN')}
                  </button>
                )
              })}
            </div>
          ))}
        </details>
      )}
    </section>
  )
}
