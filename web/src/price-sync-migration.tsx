import { useState } from 'react'
import { ArrowRight, FileInput } from 'lucide-react'
import { B, Overlay, Field, Hint, Select } from './ui'
import { Input } from './common'
import { migrateCatalog, type Catalog } from './price-sync-data'

export function MigrationSetup({
  source,
  done,
  back,
  close,
}: {
  source: Catalog
  done: (value: Catalog) => void
  back: () => void
  close: () => void
}) {
  const migration = source.migration!
  const [group, select] = useState('')
  const [quota, setQuota] = useState('500000')
  const [custom, setCustom] = useState('')
  const [confirmed, confirm] = useState(false)
  const [error, report] = useState('')
  const pricing = migration.kind === 'pricing'
  const fixed = migration.rows.filter((r) => r.fixed).length
  const options: Record<string, string> = { '': '请选择报价口径', base: '原始报价 · 不乘组倍率' }
  for (const g of migration.groups) options['g:' + g.name] = g.name + ' · × ' + g.ratio
  if (!pricing) options.custom = '手动填写已知的组倍率'
  const choose = (set: (value: string) => void) => (v: string) => {
    confirm(false)
    report('')
    set(v)
  }
  const convert = () => {
    if (!confirmed || !group) return
    try {
      done(migrateCatalog(source, { group, quota, custom }))
    } catch (e) {
      report(e instanceof Error ? e.message : '请核对报价口径。')
    }
  }
  return (
    <Overlay
      title="迁入报价"
      width={660}
      className="quote-dialog"
      back={back}
      close={close}
      subtitle={'New API · /api/' + migration.kind + ' · 本地解析，无需源站密钥'}
    >
      <div className="stack quote-migration">
        <div className="quote-local">
          <FileInput size={22} />
          <div>
            <strong>{migration.rows.length} 个模型</strong>
            <small>
              {fixed} 款按次计价，其余按量或待核对。可识别的 v1 文本阶梯价可独立试算，不执行外部表达式。
            </small>
          </div>
        </div>
        <div className="quote-quantities">
          <Field label="计价分组">
            <Select label="计价分组" value={group} options={options} onChange={choose(select)} />
          </Field>
          <Input label="每美元额度" inputMode="decimal" v={quota} change={choose(setQuota)} />
        </div>
        {group === 'custom' && (
          <Input label="组倍率" v={custom} inputMode="decimal" change={choose(setCustom)} />
        )}
        <div className="quote-formulas">
          <strong>换算口径</strong>
          <span>输入 USD / 百万 = 模型倍率 × 1,000,000 ÷ 每美元额度 × 组倍率</span>
          <span>输出与缓存按各自倍率乘输入价。按次 USD = 每次原价 × 组倍率。</span>
          <small>500,000 是上游软件默认值，公开文件未声明实际额度。按次与 v1 文本公式不受该值影响。</small>
        </div>
        <Hint tone="orange">
          {pricing
            ? '公开组倍率可能包含导出账户的专属折扣。选定分组后，只允许迁入该组可用的模型。'
            : '倍率目录没有分组可用范围，输出倍率还可能受源站内置规则影响。请优先对照 /api/pricing。'}
          站内项目折扣仍会生效。两站取整和最低扣费方式可能不同。
        </Hint>
        {error && (
          <div role="alert">
            <Hint tone="orange">{error}</Hint>
          </div>
        )}
        <label className="quote-confirm">
          <input
            type="checkbox"
            checked={confirmed}
            disabled={!group}
            onChange={(e) => confirm(e.currentTarget.checked)}
          />
          已核对源站每美元额度、适用分组及倍率，继续比价
        </label>
        <B
          end={ArrowRight}
          disabled={!confirmed || !group || !quota || (group === 'custom' && !custom)}
          onClick={convert}
        >
          换算并比价
        </B>
      </div>
    </Overlay>
  )
}
