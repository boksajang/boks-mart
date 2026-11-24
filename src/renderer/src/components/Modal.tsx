// 대화상자 — Modal(일반), confirm/alert(Promise 기반)
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import './modal.css'

export interface ModalProps {
  open: boolean
  title: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  /** px 또는 'sm' | 'md' | 'lg' | 'xl' */
  width?: number | 'sm' | 'md' | 'lg' | 'xl'
  /** 바깥 클릭으로 닫지 않음 (작업 진행 중 등) */
  persistent?: boolean
  bodyClassName?: string
}

const WIDTHS = { sm: 420, md: 560, lg: 820, xl: 1100 }

/** 열린 대화상자 순서 — Esc는 맨 위 대화상자만 닫는다 */
const modalStack: number[] = []
let modalSeq = 0

export function Modal({ open, title, onClose, children, footer, width = 'md', persistent, bodyClassName }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const persistentRef = useRef(persistent)
  persistentRef.current = persistent
  useEffect(() => {
    if (!open) return
    const id = ++modalSeq
    modalStack.push(id)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || modalStack[modalStack.length - 1] !== id) return
      e.stopPropagation()
      if (!persistentRef.current) closeRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    const t = setTimeout(() => {
      const el = ref.current?.querySelector<HTMLElement>('[data-autofocus], input:not([type=checkbox]):not([readonly]), textarea, select, .btn.primary')
      el?.focus()
    }, 30)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      clearTimeout(t)
      const i = modalStack.indexOf(id)
      if (i >= 0) modalStack.splice(i, 1)
    }
  }, [open])
  if (!open) return null
  const w = typeof width === 'number' ? width : WIDTHS[width]
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !persistent && onClose()}>
      <div className="modal" style={{ width: `min(${w}px, calc(100vw - 48px))` }} ref={ref} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          {!persistent && (
            <button className="btn ghost icon sm" onClick={onClose} aria-label="닫기">
              <X size={16} />
            </button>
          )}
        </div>
        <div className={`modal-body ${bodyClassName ?? ''}`}>{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body
  )
}

// ── confirm / alert ──────────────────────────────────────

export interface ConfirmOptions {
  title: string
  message?: ReactNode
  /** 대상·제외 건수 등 강조 표 */
  details?: ReactNode
  okLabel?: string
  cancelLabel?: string
  danger?: boolean
  /** 확인 버튼만 (알림) */
  alertOnly?: boolean
  width?: ModalProps['width']
}

interface DialogCtx {
  confirm: (o: ConfirmOptions) => Promise<boolean>
  alert: (o: Omit<ConfirmOptions, 'alertOnly' | 'cancelLabel'>) => Promise<void>
}

const Ctx = createContext<DialogCtx | null>(null)

export function DialogProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null)
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), [])
  const alert = useCallback(async (o: Omit<ConfirmOptions, 'alertOnly' | 'cancelLabel'>) => {
    await new Promise<boolean>((resolve) => setState({ ...o, alertOnly: true, resolve }))
  }, [])
  const close = (v: boolean) => {
    state?.resolve(v)
    setState(null)
  }
  return (
    <Ctx.Provider value={{ confirm, alert }}>
      {children}
      <Modal
        open={!!state}
        title={state?.title ?? ''}
        onClose={() => close(false)}
        width={state?.width ?? 'sm'}
        footer={
          <>
            {!state?.alertOnly && (
              <button className="btn" onClick={() => close(false)}>
                {state?.cancelLabel ?? '취소'}
              </button>
            )}
            <button className={`btn ${state?.danger ? 'danger' : 'primary'}`} onClick={() => close(true)} data-autofocus>
              {state?.okLabel ?? '확인'}
            </button>
          </>
        }
      >
        {state?.message && <div className="confirm-msg">{state.message}</div>}
        {state?.details && <div className="confirm-details">{state.details}</div>}
      </Modal>
    </Ctx.Provider>
  )
}

export function useDialog(): DialogCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('DialogProvider 밖에서 useDialog 호출')
  return c
}

/** 확인창 안의 건수 표 (예: 발주확인 n건 / 남겨둘 주문 k건) */
export function CountTable({ rows }: { rows: { label: ReactNode; value: ReactNode; tone?: 'red' | 'orange' | 'green' | 'muted' }[] }) {
  return (
    <table className="count-table">
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className={r.tone ? `tone-${r.tone}` : ''}>
            <th>{r.label}</th>
            <td>{r.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
