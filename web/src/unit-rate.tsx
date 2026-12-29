import { Input } from './common'
import { type Rate, qtyName, unitName } from './data'
import { Hint, Pair } from './ui'

export const measured = (kind: string) =>
  ['image', 'imageEdit', 'speech', 'transcription', 'translation'].includes(kind)
export function meterStart(kind: string, each = ''): Rate {
  const unit = kind === 'speech' ? 'character' : kind.startsWith('image') ? 'image' : 'audioSecond'
  return {
    mode: 'metered',
    unit,
    each,
    step: 1,
    minQuantity: 1,
    maxQuantity: unit === 'character' ? 4096 : unit === 'image' ? 1 : 600,
  }
}
export function ImageMax({ r, set }: { r: Rate; set: (v: Rate) => void }) {
  return (
    <Input
      type="number"
      step={1}
      min={1}
      max={10}
      label="单次最多生成的张数"
      v={r.maxQuantity ?? 1}
      change={(v) => set({ ...r, maxQuantity: Number(v) })}
    />
  )
}
export function UnitRate({
  rate: r,
  label,
  set,
  only = false,
}: {
  rate: Rate
  label: string
  set: (v: Rate) => void
  only?: boolean
}) {
  const quantity = qtyName(r),
    cap = r.maxQuantity ?? 1
  const desc =
    r.unit === 'audioSecond'
      ? '先按预留上限锁定额度，再按上游报告的音频秒数结算。没有可靠时长时转人工核对。'
      : r.unit === 'character'
        ? '按输入文本中的 Unicode 字符数计费，含标点、空格与换行。'
        : '只收取已返回的有效图片费用，张数不超过请求指定值。'
  return (
    <div className="stack">
      <div className="live-fields">
        <Input
          label={label + '单价 · USD / ' + unitName(r)}
          inputMode="decimal"
          v={r.each ?? ''}
          required
          change={(each) => set({ ...r, each })}
        />
        {only ? (
          <Pair k="当前单次上限" v={cap + ' ' + quantity} />
        ) : r.unit === 'image' ? (
          <ImageMax r={r} set={set} />
        ) : (
          <Input
            label={r.unit === 'audioSecond' ? '预留上限 · 秒' : '单次最多字符'}
            type="number"
            step={1}
            min={1}
            max={r.unit === 'audioSecond' ? 86400 : 1000000}
            required
            v={cap}
            change={(v) => set({ ...r, maxQuantity: Number(v) })}
          />
        )}
        {!only && r.unit !== 'image' && (
          <>
            <Input
              label={'最低起计 · ' + quantity}
              type="number"
              step={1}
              min={1}
              max={cap}
              v={r.minQuantity ?? 1}
              required
              change={(v) => set({ ...r, minQuantity: Number(v) })}
            />
            <Input
              label={'向上取整步长 · ' + quantity}
              type="number"
              min={1}
              step={1}
              max={cap}
              v={r.step ?? 1}
              required
              change={(v) => set({ ...r, step: Number(v) })}
            />
          </>
        )}
      </div>
      <Hint>
        {desc} {r.unit !== 'image' && '先按最低起计量补足，再按步长向上取整。'}
        {r.unit === 'audioSecond' && '超过预留的部分由平台承担，建议同步限制录音长度。'}
      </Hint>
    </div>
  )
}
