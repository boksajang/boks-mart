// 공통 입력 컴포넌트
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import { addDays, addMonths, todayKst } from '@shared/format'
import { isEnterKey } from '@/lib/keys'

export function SearchInput({ value, onChange, placeholder = '검색', width = 220, delay = 250 }: { value: string; onChange: (v: string) => void; placeholder?: string; width?: number; delay?: number }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const t = useRef<ReturnType<typeof setTimeout> | null>(null)
  return (
    <div className="search">
      <Search size={14} />
      <input
        className="input"
        style={{ width, paddingRight: v ? 26 : undefined }}
        value={v}
        placeholder={placeholder}
        onChange={(e) => {
          const nv = e.target.value
          setV(nv)
          if (t.current) clearTimeout(t.current)
          t.current = setTimeout(() => onChange(nv), delay)
        }}
        onKeyDown={(e) => {
          if (isEnterKey(e)) {
            if (t.current) clearTimeout(t.current)
            onChange(v)
          }
        }}
      />
      {v && (
        <button
          className="copy-btn"
          style={{ position: 'absolute', right: 5 }}
          onClick={() => {
            setV('')
            onChange('')
          }}
          aria-label="지우기"
        >
          <X size={13} />
        </button>
      )}
    </div>
  )
}

export function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="tablist">
      {options.map((o) => (
        <button key={String(o.value)} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)} role="tab" aria-selected={o.value === value}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Select<T extends string | number>({ value, options, onChange, width, className = '', disabled, title }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; width?: number; className?: string; disabled?: boolean; title?: string }) {
  return (
    <select
      className={`select ${className}`}
      style={{ width }}
      value={String(value)}
      disabled={disabled}
      title={title}
      onChange={(e) => {
        const raw = e.target.value
        const hit = options.find((o) => String(o.value) === raw)
        if (hit) onChange(hit.value)
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

export function Checkbox({ checked, onChange, children, disabled, title }: { checked: boolean; onChange: (v: boolean) => void; children?: ReactNode; disabled?: boolean; title?: string }) {
  return (
    <label className="checkbox" title={title} style={disabled ? { opacity: 0.55, cursor: 'default' } : undefined}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  )
}

export function NumberInput({ value, onChange, min, max, width = 80, className = '', placeholder, step = 1, sm }: { value: number | null; onChange: (v: number | null) => void; min?: number; max?: number; width?: number; className?: string; placeholder?: string; step?: number; sm?: boolean }) {
  const [text, setText] = useState(value === null || value === undefined ? '' : String(value))
  useEffect(() => setText(value === null || value === undefined ? '' : String(value)), [value])
  const commit = () => {
    if (text.trim() === '') return onChange(null)
    let n = Number(text.replace(/,/g, ''))
    if (Number.isNaN(n)) return setText(value === null ? '' : String(value))
    if (min !== undefined) n = Math.max(min, n)
    if (max !== undefined) n = Math.min(max, n)
    setText(String(n))
    if (n !== value) onChange(n)
  }
  return (
    <input
      className={`input num ${sm ? 'sm' : ''} ${className}`}
      style={{ width }}
      inputMode="numeric"
      value={text}
      placeholder={placeholder}
      step={step}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (isEnterKey(e)) (e.target as HTMLInputElement).blur()
      }}
    />
  )
}

export type DatePreset = 'today' | 'yesterday' | '7d' | '30d' | '90d' | 'thisMonth' | 'lastMonth' | '3m' | 'thisYear' | 'custom'

export const DATE_PRESET_LABEL: Record<DatePreset, string> = {
  today: '오늘',
  yesterday: '어제',
  '7d': '최근 7일',
  '30d': '최근 30일',
  '90d': '최근 90일',
  thisMonth: '이번 달',
  lastMonth: '지난달',
  '3m': '최근 3개월',
  thisYear: '올해',
  custom: '직접'
}

/** 기간 프리셋 → [from, to] (YYYY-MM-DD, KST) */
export function presetRange(p: DatePreset, today = todayKst()): [string, string] {
  const ym = today.slice(0, 7)
  switch (p) {
    case 'today':
      return [today, today]
    case 'yesterday':
      return [addDays(today, -1), addDays(today, -1)]
    case '7d':
      return [addDays(today, -6), today]
    case '30d':
      return [addDays(today, -29), today]
    case '90d':
      return [addDays(today, -89), today]
    case 'thisMonth':
      return [`${ym}-01`, today]
    case 'lastMonth': {
      const lm = addMonths(ym, -1)
      return [`${lm}-01`, addDays(`${ym}-01`, -1)]
    }
    case '3m':
      return [`${addMonths(ym, -2)}-01`, today]
    case 'thisYear':
      return [`${today.slice(0, 4)}-01-01`, today]
    default:
      return [today, today]
  }
}

export interface DateRangeValue {
  preset: DatePreset
  from: string
  to: string
}

export function DateRange({ value, onChange, presets = ['today', '7d', '30d', '90d', 'custom'] }: { value: DateRangeValue; onChange: (v: DateRangeValue) => void; presets?: DatePreset[] }) {
  return (
    <div className="inline">
      <Select
        value={value.preset}
        options={presets.map((p) => ({ value: p, label: DATE_PRESET_LABEL[p] }))}
        onChange={(p) => {
          if (p === 'custom') onChange({ ...value, preset: 'custom' })
          else {
            const [from, to] = presetRange(p)
            onChange({ preset: p, from, to })
          }
        }}
        width={112}
      />
      <input type="date" className="input" style={{ width: 132 }} value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ preset: 'custom', from: e.target.value, to: value.to < e.target.value ? e.target.value : value.to })} />
      <span className="faint">~</span>
      <input type="date" className="input" style={{ width: 132 }} value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ preset: 'custom', from: value.from > e.target.value ? e.target.value : value.from, to: e.target.value })} />
    </div>
  )
}

export function makeRange(p: DatePreset): DateRangeValue {
  const [from, to] = presetRange(p)
  return { preset: p, from, to }
}
