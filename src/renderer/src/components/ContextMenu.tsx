// 우클릭 메뉴 + 팝오버
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface MenuItem {
  label: string
  icon?: ReactNode
  hint?: string
  disabled?: boolean
  danger?: boolean
  onClick?: () => void
}
export type MenuEntry = MenuItem | 'sep'

export interface MenuState {
  x: number
  y: number
  items: MenuEntry[]
}

export function ContextMenu({ state, onClose }: { state: MenuState | null; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    if (!state || !ref.current) return setPos(null)
    const r = ref.current.getBoundingClientRect()
    setPos({
      x: Math.max(4, Math.min(state.x, window.innerWidth - r.width - 6)),
      y: Math.max(4, Math.min(state.y, window.innerHeight - r.height - 6))
    })
  }, [state])
  useEffect(() => {
    if (!state) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return
      onClose()
    }
    window.addEventListener('mousedown', close, true)
    window.addEventListener('keydown', close, true)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('mousedown', close, true)
      window.removeEventListener('keydown', close, true)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [state, onClose])
  if (!state) return null
  return createPortal(
    <div className="ctx-menu" ref={ref} style={{ left: pos?.x ?? state.x, top: pos?.y ?? state.y, visibility: pos ? 'visible' : 'hidden' }} onContextMenu={(e) => e.preventDefault()}>
      {state.items.map((it, i) =>
        it === 'sep' ? (
          <div key={i} className="ctx-sep" />
        ) : (
          <button
            key={i}
            className={`ctx-item ${it.danger ? 'danger' : ''}`}
            disabled={it.disabled}
            onClick={() => {
              onClose()
              it.onClick?.()
            }}
          >
            {it.icon}
            <span>{it.label}</span>
            {it.hint && <span className="hint">{it.hint}</span>}
          </button>
        )
      )}
    </div>,
    document.body
  )
}

/** 앵커 요소 아래에 뜨는 팝오버 */
export function Popover({ anchor, open, onClose, children, align = 'left', width }: { anchor: HTMLElement | null; open: boolean; onClose: () => void; children: ReactNode; align?: 'left' | 'right'; width?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    if (!open || !anchor || !ref.current) return setPos(null)
    const a = anchor.getBoundingClientRect()
    const r = ref.current.getBoundingClientRect()
    let x = align === 'right' ? a.right - r.width : a.left
    x = Math.max(6, Math.min(x, window.innerWidth - r.width - 6))
    let y = a.bottom + 4
    if (y + r.height > window.innerHeight - 6) y = Math.max(6, a.top - r.height - 4)
    setPos({ x, y })
  }, [open, anchor, align, children])
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === 'Escape') onClose()
        return
      }
      if (ref.current?.contains(e.target as Node) || anchor?.contains(e.target as Node)) return
      onClose()
    }
    window.addEventListener('mousedown', close, true)
    window.addEventListener('keydown', close, true)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('mousedown', close, true)
      window.removeEventListener('keydown', close, true)
      window.removeEventListener('resize', onClose)
    }
  }, [open, onClose, anchor])
  if (!open) return null
  return createPortal(
    <div className="popover" ref={ref} style={{ left: pos?.x ?? -9999, top: pos?.y ?? -9999, width }}>
      {children}
    </div>,
    document.body
  )
}
