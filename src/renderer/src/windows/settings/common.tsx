// 환경설정 공통 — 즉시 저장 + '저장됨' 표시, 행·그룹·스위치·텍스트 입력
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, AlertCircle } from 'lucide-react'
import type { DeepPartial } from '@shared/ipc'
import type { Settings } from '@shared/settings'
import { useApp } from '@/lib/app-context'

type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; at: number } | { kind: 'error'; message: string }

interface SaveCtx {
  state: SaveState
  save: (patch: DeepPartial<Settings>) => Promise<boolean>
  /** 설정 외 저장(연결 정보 등)도 같은 표시를 쓰도록 */
  report: (s: SaveState) => void
}

const Ctx = createContext<SaveCtx | null>(null)

export function SaveProvider({ children }: { children: ReactNode }) {
  const { updateSettings } = useApp()
  const [state, setState] = useState<SaveState>({ kind: 'idle' })
  const seq = useRef(0)
  const save = useCallback(
    async (patch: DeepPartial<Settings>) => {
      const my = ++seq.current
      setState({ kind: 'saving' })
      try {
        await updateSettings(patch)
        if (my === seq.current) setState({ kind: 'saved', at: Date.now() })
        return true
      } catch (e) {
        if (my === seq.current) setState({ kind: 'error', message: (e as Error).message })
        return false
      }
    },
    [updateSettings]
  )
  return <Ctx.Provider value={{ state, save, report: setState }}>{children}</Ctx.Provider>
}

export function useSave(): SaveCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('SaveProvider 밖에서 useSave 호출')
  return c
}

/** 섹션 머리의 저장 상태 표시 */
export function SaveIndicator() {
  const { state } = useSave()
  const [, tick] = useState(0)
  useEffect(() => {
    if (state.kind !== 'saved') return
    const t = setTimeout(() => tick((x) => x + 1), 4000)
    return () => clearTimeout(t)
  }, [state])
  if (state.kind === 'saving') {
    return (
      <span className="st-save">
        <span className="spinner" style={{ width: 12, height: 12 }} /> 저장 중…
      </span>
    )
  }
  if (state.kind === 'error') {
    return (
      <span className="st-save error" title={state.message}>
        <AlertCircle size={14} /> 저장하지 못했습니다
      </span>
    )
  }
  if (state.kind === 'saved' && Date.now() - state.at < 4000) {
    return (
      <span className="st-save ok">
        <Check size={14} /> 저장됨
      </span>
    )
  }
  return <span className="st-save idle">변경하면 바로 저장됩니다</span>
}

export function Group({ title, children, actions }: { title?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="st-group">
      {(title || actions) && (
        <div className="st-group-head">
          {title && <h3>{title}</h3>}
          <span className="spacer" />
          {actions}
        </div>
      )}
      <div className="st-group-body">{children}</div>
    </section>
  )
}

export function Row({ label, hint, children, align = 'center' }: { label: ReactNode; hint?: ReactNode; children: ReactNode; align?: 'center' | 'start' }) {
  return (
    <div className={`st-row ${align === 'start' ? 'top' : ''}`}>
      <div className="st-row-label">
        <div className="st-label">{label}</div>
        {hint && <div className="st-hint">{hint}</div>}
      </div>
      <div className="st-row-control">{children}</div>
    </div>
  )
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className={`st-switch ${disabled ? 'disabled' : ''}`}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="st-switch-track" aria-hidden>
        <span className="st-switch-thumb" />
      </span>
      {label !== undefined && <span className="st-switch-label">{label}</span>}
    </label>
  )
}

/** 입력을 마치면(포커스 이동·Enter) 한 번 반영하는 텍스트 입력 */
export function TextInput({
  value,
  onCommit,
  placeholder,
  width,
  maxLength,
  type = 'text',
  className = '',
  autoFocus
}: {
  value: string
  onCommit: (v: string) => void
  placeholder?: string
  width?: number | string
  maxLength?: number
  type?: 'text' | 'tel'
  className?: string
  autoFocus?: boolean
}) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const commit = () => {
    const nv = v.trim()
    if (nv !== value) onCommit(nv)
    else if (v !== value) setV(value)
  }
  return (
    <input
      className={`input ${className}`}
      style={{ width }}
      type={type}
      value={v}
      placeholder={placeholder}
      maxLength={maxLength}
      autoFocus={autoFocus}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          setV(value)
          ;(e.target as HTMLInputElement).blur()
        }
      }}
    />
  )
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function errMsg(e: unknown): string {
  return (e as Error)?.message || String(e)
}
