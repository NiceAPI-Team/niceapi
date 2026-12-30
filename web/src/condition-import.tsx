import { useState } from 'react'
import type { Rate } from './data'
import { B } from './ui'
import { ConditionSummary } from './condition-summary'
import { migrateExpression } from './price-sync-data'

export default function ImportRules({ rate, set }: { rate: Rate; set: (v: Rate) => void }) {
  const [value, write] = useState(''),
    [group, ratio] = useState('')
  let proposed: Rate | undefined,
    error = ''
  if (value.trim() && group.trim()) {
    try {
      proposed = migrateExpression(value, group)
    } catch (e) {
      error = e instanceof Error ? e.message : '请核对格式。'
    }
  }
  return (
    <details className="rule-import">
      <summary>从 New API 迁入文本阶梯价</summary>
      <small>只接受 v1 格式，按总输入 len 或总输出 c 单向分档，各档计价项须一致。请只粘贴公开表达式。</small>
      <textarea
        className="entry"
        rows={3}
        maxLength={4096}
        autoComplete="off"
        spellCheck={false}
        aria-label="公开计费表达式"
        placeholder={'len <= 1000 ? tier("a", p * 2 + c * 6) : tier("b", p * 3 + c * 8)'}
        value={value}
        onChange={(e) => write(e.currentTarget.value)}
      />
      <label className="rule-name">
        源站组倍率
        <input
          className="entry"
          inputMode="decimal"
          maxLength={26}
          autoComplete="off"
          placeholder="按原价迁入填 1"
          value={group}
          onChange={(e) => ratio(e.currentTarget.value)}
        />
      </label>
      {error && <small role="alert">{error}</small>}
      {proposed && (
        <>
          <small>
            未命中时的基础价（USD / 百万） 输入 {proposed.input}，输出 {proposed.output}，读取 {proposed.read}
            ，写入 {proposed.write}，1 小时 {proposed.write1h}，12 小时 {proposed.extra?.write12h}。
          </small>
          <ConditionSummary rules={proposed.conditions} open />
          <small>
            将替换基础单价，增加 12
            小时写入和条件分支。保留附加费、服务档、批次与站内项目折扣。请核对组倍率和缓存时长，避免重复折扣。这里只更新草稿。
          </small>
          <B size="sm" variant="border" onClick={() => proposed && set({ ...rate, ...proposed })}>
            替换草稿单价并迁入分支
          </B>
        </>
      )}
    </details>
  )
}
