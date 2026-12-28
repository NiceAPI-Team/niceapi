import { useEffect } from 'react'
import { Modal } from '@heroui/react/modal'
import { Switch } from '@heroui/react/switch'
import { ChevronRight, X } from 'lucide-react'
import { useSite } from './brain'
import { vars, cx, IconBtn, type Kids } from './ui'
export function Toggle({
  label,
  on,
  change,
  disabled = false,
}: {
  label: string
  on: boolean
  change: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <Switch
      aria-label={label}
      isSelected={on}
      isDisabled={disabled}
      onChange={change}
      size="sm"
      className="nice-switch"
    >
      <Switch.Content aria-label={label}>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Content>
    </Switch>
  )
}

export function Overlay({
  title,
  subtitle,
  children,
  foot,
  step,
  sheet = false,
  className = '',
  width = 480,
  back,
  close,
  plain = false,
}: {
  title: Kids
  subtitle?: Kids
  children: Kids
  foot?: Kids
  step?: string
  sheet?: boolean
  className?: string
  width?: number
  back?: () => void
  close?: () => void
  plain?: boolean
}) {
  const { dismiss } = useSite()
  const hide = close || dismiss
  useEffect(() => {
    const rescue = (e: KeyboardEvent) => {
      if (
        document.querySelector('.pick-pop,.actions-pop') ||
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        e.isComposing ||
        e.target instanceof HTMLSelectElement
      )
        return
      if (document.querySelectorAll('[role=dialog]').length === 1) hide()
    }
    window.addEventListener('keydown', rescue)
    return () => window.removeEventListener('keydown', rescue)
  }, [hide])
  return (
    <Modal.Backdrop
      isOpen
      isDismissable
      style={vars({ '--dialog-width': width + 'px' })}
      onOpenChange={(v) => {
        if (!v) hide()
      }}
      className={cx('nice-back', sheet && 'sheet-back')}
    >
      <Modal.Container placement="center" className="nice-overlay">
        <Modal.Dialog
          aria-label={typeof title === 'string' ? title : '详情'}
          className={cx('nice-dialog', className, plain && 'plain-modal')}
        >
          <div className="modal-top">
            {back && (
              <button type="button" aria-label="返回上一步" className="icon-control" onClick={back}>
                <ChevronRight size={17} style={{ transform: 'rotate(180deg)' }} />
              </button>
            )}
            <div className="grow">
              <Modal.Heading>{title}</Modal.Heading>
              {subtitle && <p>{subtitle}</p>}
            </div>
            <IconBtn icon={X} label="关闭" onClick={hide} />
          </div>
          <section key={step} className="modal-scroll">
            {children}
          </section>
          {foot && <footer className="modal-actions">{foot}</footer>}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
