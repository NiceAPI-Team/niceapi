import { lazy, Suspense, useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { B } from './ui'
import type { Rate } from './data'
import type { Conversion } from './price-convert-data'

const Converter = lazy(() => import('./price-convert'))
export type ConvertProps = {
  label?: string
  initial?: Conversion
  target?: {
    rate: Rate
    set: (value: Rate, high?: boolean) => void
    use: 'purchase' | 'draft' | 'trial'
    high?: boolean
  }
}
export function ConvertTrigger({ label = '单价换算', ...props }: ConvertProps) {
  const [open, show] = useState(false)
  return (
    <>
      <B variant="border" size="sm" icon={ArrowLeftRight} className="convert-open" onClick={() => show(true)}>
        {label}
      </B>
      {open && (
        <Suspense fallback={<small role="status">加载换算工具…</small>}>
          <Converter {...props} close={() => show(false)} />
        </Suspense>
      )}
    </>
  )
}
