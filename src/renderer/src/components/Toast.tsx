// 오른쪽 아래 알림 — main의 toast 이벤트 + 화면 내 useToast()
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import type { ToastMessage } from '@shared/ipc'
import { api, onEvent } from '@/lib/api'
import { useApp } from '@/lib/app-context'

interface Item extends ToastMessage {
  id: number
}

const Ctx = createContext<(t: ToastMessage) => void>(() => {})

export function ToastProvider({ children, withNavigation = true }: { children: ReactNode; withNavigation?: boolean }) {
  const [items, setItems] = useState<Item[]>([])
  const seq = useRef(0)
  const push = useCallback((t: ToastMessage) => {
    const id = ++seq.current
    setItems((prev) => [...prev.slice(-4), { ...t, id }])
    const ms = t.level === 'error' ? 9000 : t.level === 'warn' ? 7000 : 4500
    setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== id)), ms)
  }, [])
  useEffect(() => onEvent('toast', push), [push])
  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="toasts">
        {items.map((t) => (
          <ToastView key={t.id} t={t} withNavigation={withNavigation} onClose={() => setItems((p) => p.filter((x) => x.id !== t.id))} />
        ))}
      </div>
    </Ctx.Provider>
  )
}

function ToastView({ t, onClose, withNavigation }: { t: Item; onClose: () => void; withNavigation: boolean }) {
  const Icon = t.level === 'success' ? CheckCircle2 : t.level === 'error' ? XCircle : t.level === 'warn' ? AlertTriangle : Info
  return (
    <div className={`toast ${t.level}`} role="status">
      <Icon size={18} className="toast-icon" />
      <div className="toast-body">
        {t.title && <div className="toast-title">{t.title}</div>}
        <div className="toast-msg">{t.message}</div>
        {t.action?.navigate && withNavigation && <NavAction label={t.action.label} target={t.action.navigate} onDone={onClose} />}
        {t.action?.openSettings !== undefined && !t.action.navigate && (
          <button
            className="btn sm"
            style={{ marginTop: 6 }}
            onClick={() => {
              void api('win:openSettings', t.action?.openSettings || undefined)
              onClose()
            }}
          >
            {t.action.label}
          </button>
        )}
      </div>
      <button className="copy-btn" onClick={onClose} aria-label="닫기">
        <X size={14} />
      </button>
    </div>
  )
}

function NavAction({ label, target, onDone }: { label: string; target: NonNullable<ToastMessage['action']>['navigate']; onDone: () => void }) {
  const { navigate } = useApp()
  return (
    <button
      className="btn sm"
      style={{ marginTop: 6 }}
      onClick={() => {
        if (target) navigate(target)
        onDone()
      }}
    >
      {label}
    </button>
  )
}

export function useToast(): (t: ToastMessage) => void {
  return useContext(Ctx)
}
