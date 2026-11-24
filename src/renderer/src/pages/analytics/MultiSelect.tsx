// 도구 줄용 다중 선택 (작업 종류·상품 필터)
import { useMemo, useRef, useState } from 'react'
import { ChevronDown, Search } from 'lucide-react'
import { Popover } from '@/components/ContextMenu'

export interface MultiSelectProps<T extends string> {
  label: string
  options: { value: T; label: string }[]
  value: T[]
  onChange: (v: T[]) => void
  /** 아무것도 고르지 않았을 때 표시 (= 전체) */
  allLabel?: string
  searchable?: boolean
  width?: number
  popoverWidth?: number
}

export function MultiSelect<T extends string>({ label, options, value, onChange, allLabel = '전체', searchable, width = 170, popoverWidth = 260 }: MultiSelectProps<T>) {
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const sel = useMemo(() => new Set(value), [value])
  const summary = !value.length
    ? allLabel
    : value.length === 1
      ? (options.find((o) => o.value === value[0])?.label ?? '1개')
      : `${options.find((o) => o.value === value[0])?.label ?? ''} 외 ${value.length - 1}`
  const shown = q.trim() ? options.filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase())) : options
  const toggle = (v: T) => {
    const next = new Set(sel)
    if (next.has(v)) next.delete(v)
    else next.add(v)
    onChange(options.filter((o) => next.has(o.value)).map((o) => o.value))
  }
  return (
    <>
      <button ref={btn} className={`select an-ms ${value.length ? 'on' : ''}`} style={{ width }} onClick={() => setOpen((o) => !o)} title={`${label}: ${summary}`}>
        <span className="an-ms-label">{label}</span>
        <span className="an-ms-value">{summary}</span>
        <ChevronDown size={13} className="an-ms-caret" />
      </button>
      <Popover anchor={btn.current} open={open} onClose={() => setOpen(false)} width={popoverWidth}>
        <div className="an-ms-pop">
          {searchable && (
            <div className="search an-ms-search">
              <Search size={14} />
              <input className="input sm" style={{ width: '100%' }} value={q} placeholder="찾기" onChange={(e) => setQ(e.target.value)} autoFocus />
            </div>
          )}
          <div className="an-ms-list">
            {shown.map((o) => (
              <label key={o.value} className="checkbox an-ms-item">
                <input type="checkbox" checked={sel.has(o.value)} onChange={() => toggle(o.value)} />
                <span className="ellipsis">{o.label}</span>
              </label>
            ))}
            {!shown.length && <div className="faint an-ms-empty">항목이 없습니다.</div>}
          </div>
          <div className="an-ms-foot">
            <button className="btn sm ghost" onClick={() => onChange([])} disabled={!value.length}>
              선택 해제 ({allLabel})
            </button>
            <button className="btn sm" onClick={() => setOpen(false)}>
              닫기
            </button>
          </div>
        </div>
      </Popover>
    </>
  )
}
