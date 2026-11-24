// 송장 화면 공용 셀·작은 부품
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Ban, Copy, TreePalm, MapPinOff, PhoneOff, RefreshCw, TriangleAlert, Unlink } from 'lucide-react'
import { copyText } from '@/lib/api'
import { useToast } from '@/components/Toast'
import { fmtDateTime } from '@shared/format'
import {
  MATCH_VERDICT_LABEL,
  PACKAGE_STATUS_LABEL,
  PACKAGE_WARNING_LABEL,
  type MatchVerdict,
  type PackageRow,
  type PackageWarning
} from '@shared/ipc/invoice'

/** 셀 안 텍스트 편집 — Enter/blur로 저장, Esc로 취소 */
export function EditableText({
  value,
  onCommit,
  placeholder,
  title,
  overridden,
  maxLength,
  disabled
}: {
  value: string
  onCommit: (v: string) => void
  placeholder?: string
  title?: string
  overridden?: boolean
  maxLength?: number
  disabled?: boolean
}) {
  const [text, setText] = useState(value)
  const cancel = useRef(false)
  useEffect(() => setText(value), [value])
  return (
    <input
      className={`cell-input inv-edit ${overridden ? 'overridden' : ''}`}
      value={text}
      placeholder={placeholder}
      title={title ?? text}
      maxLength={maxLength}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (cancel.current) {
          cancel.current = false
          setText(value)
          return
        }
        if (text.trim() !== value.trim()) onCommit(text)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          e.stopPropagation()
          cancel.current = true
          ;(e.target as HTMLInputElement).blur()
        }
      }}
    />
  )
}

const WARN_ICON: Record<PackageWarning, ReactNode> = {
  noAddress: <MapPinOff size={14} />,
  noPhone: <PhoneOff size={14} />,
  remote: <TreePalm size={14} />,
  cancelReq: <Ban size={14} />,
  reexport: <RefreshCw size={14} />,
  addressConflict: <TriangleAlert size={14} />,
  bundleMismatch: <Unlink size={14} />
}

const WARN_TONE: Record<PackageWarning, 'red' | 'orange' | 'blue'> = {
  noAddress: 'red',
  noPhone: 'red',
  remote: 'blue',
  cancelReq: 'red',
  reexport: 'orange',
  addressConflict: 'orange',
  bundleMismatch: 'orange'
}

export function warningText(ws: PackageWarning[]): string {
  return ws.map((w) => PACKAGE_WARNING_LABEL[w]).join(', ')
}

export function WarningIcons({ warnings }: { warnings: PackageWarning[] }) {
  if (!warnings.length) return null
  return (
    <span className="inv-warns" title={warningText(warnings)}>
      {warnings.map((w) => (
        <span key={w} className={`inv-warn ${WARN_TONE[w]}`} aria-label={PACKAGE_WARNING_LABEL[w]}>
          {WARN_ICON[w]}
        </span>
      ))}
    </span>
  )
}

export function fileBaseName(p: string | null | undefined): string {
  if (!p) return ''
  const parts = p.split(/[\\/]/)
  return parts[parts.length - 1]
}

export function PackageStatusCell({ row }: { row: PackageRow }) {
  const st = row.displayStatus
  const tone = st === 'dispatched' ? 'green' : st === 'exported' ? 'blue' : st === 'partial' ? 'orange' : ''
  return (
    <span className="inv-status">
      <span className={`badge ${tone}`}>{row.cancelRequested ? '취소요청' : PACKAGE_STATUS_LABEL[st]}</span>
      {st === 'exported' && row.exportedAt && (
        <span className="inv-status-sub" title={row.exportedFile ?? ''}>
          {fileBaseName(row.exportedFile)} · {fmtDateTime(row.exportedAt).slice(5)}
          {row.exportCount > 1 ? ` · ${row.exportCount}회` : ''}
        </span>
      )}
      {st === 'dispatched' && row.trackingNo && <span className="inv-status-sub">{row.trackingNo}</span>}
    </span>
  )
}

const VERDICT_TONE: Record<MatchVerdict, string> = {
  ok: 'green',
  multi: 'blue',
  reprint: 'orange',
  unmatched: 'red',
  cancel: 'red',
  dispatched: '',
  change: 'orange',
  invalid: 'red',
  notOrder: ''
}

export function VerdictBadge({ verdict }: { verdict: MatchVerdict }) {
  return <span className={`badge ${VERDICT_TONE[verdict]}`}>{MATCH_VERDICT_LABEL[verdict]}</span>
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const toast = useToast()
  return (
    <button
      className="copy-btn"
      title={label ?? '복사'}
      aria-label={label ?? '복사'}
      onClick={(e) => {
        e.stopPropagation()
        void copyText(text).then(() => toast({ level: 'success', message: `복사했습니다: ${text}` }))
      }}
    >
      <Copy size={13} />
    </button>
  )
}

/** 오류를 알림으로 */
export function useErrorToast(): (e: unknown, prefix?: string) => void {
  const toast = useToast()
  return (e, prefix) => toast({ level: 'error', message: `${prefix ? prefix + ' ' : ''}${(e as Error)?.message ?? String(e)}` })
}

/** 셀 안 숫자 편집 — 범위를 벗어나면 되돌림 */
export function EditableNumber({
  value,
  onCommit,
  min,
  max,
  placeholder,
  disabled,
  allowEmpty
}: {
  value: number | null
  onCommit: (v: number | null) => void
  min?: number
  max?: number
  placeholder?: string
  disabled?: boolean
  allowEmpty?: boolean
}) {
  const show = (v: number | null) => (v === null || v === undefined ? '' : v.toLocaleString('ko-KR'))
  const [text, setText] = useState(show(value))
  const [focus, setFocus] = useState(false)
  const cancel = useRef(false)
  useEffect(() => {
    if (!focus) setText(show(value))
  }, [value, focus])
  const commit = () => {
    setFocus(false)
    if (cancel.current) {
      cancel.current = false
      setText(show(value))
      return
    }
    const t = text.replace(/[,\s]/g, '')
    if (t === '') {
      if (allowEmpty && value !== null) onCommit(null)
      else setText(show(value))
      return
    }
    let n = Math.round(Number(t))
    if (!Number.isFinite(n)) return setText(show(value))
    if (min !== undefined) n = Math.max(min, n)
    if (max !== undefined) n = Math.min(max, n)
    setText(show(n))
    if (n !== value) onCommit(n)
  }
  return (
    <input
      className="cell-input num"
      inputMode="numeric"
      value={text}
      placeholder={placeholder}
      disabled={disabled}
      onFocus={(e) => {
        setFocus(true)
        setText(value === null ? '' : String(value))
        requestAnimationFrame(() => e.target.select())
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') {
          e.stopPropagation()
          cancel.current = true
          ;(e.target as HTMLInputElement).blur()
        }
      }}
    />
  )
}
