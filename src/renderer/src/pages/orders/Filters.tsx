// 주문 화면 필터 — 기간(전체 기간 포함), 상품 선택(다중)
import { useMemo, useRef, useState } from 'react'
import { ChevronDown, Package, Search } from 'lucide-react'
import { Popover } from '@/components/ContextMenu'
import { DATE_PRESET_LABEL, presetRange, Select, type DatePreset } from '@/components/Inputs'
import { useIpc } from '@/hooks/useIpc'
import type { ProductFilterOption } from '@shared/ipc/orders'

export type PeriodPreset = 'all' | DatePreset

export interface PeriodValue {
  preset: PeriodPreset
  from: string
  to: string
}

const PERIOD_PRESETS: PeriodPreset[] = ['all', 'today', '7d', '30d', '90d', 'thisMonth', 'lastMonth', 'custom']

export function makePeriod(p: PeriodPreset): PeriodValue {
  if (p === 'all' || p === 'custom') {
    const [from, to] = presetRange('30d')
    return { preset: p, from, to }
  }
  const [from, to] = presetRange(p)
  return { preset: p, from, to }
}

/** 요청에 넣을 기간 (전체 기간이면 null) */
export function periodRange(v: PeriodValue): { from: string | null; to: string | null } {
  if (v.preset === 'all') return { from: null, to: null }
  if (v.preset === 'custom') return { from: v.from, to: v.to }
  const [from, to] = presetRange(v.preset)
  return { from, to }
}

export function PeriodFilter({ label, value, onChange }: { label: string; value: PeriodValue; onChange: (v: PeriodValue) => void }) {
  return (
    <div className="inline">
      <span className="faint ord-filter-label">{label}</span>
      <Select
        value={value.preset}
        width={112}
        options={PERIOD_PRESETS.map((p) => ({ value: p, label: p === 'all' ? '전체 기간' : p === 'custom' ? '직접 지정' : DATE_PRESET_LABEL[p] }))}
        onChange={(p) => onChange(p === 'custom' ? { ...value, preset: 'custom' } : makePeriod(p))}
      />
      {value.preset !== 'all' && (
        <>
          <input
            type="date"
            className="input"
            style={{ width: 132 }}
            value={value.from}
            max={value.to}
            aria-label="시작일"
            onChange={(e) => e.target.value && onChange({ preset: 'custom', from: e.target.value, to: value.to < e.target.value ? e.target.value : value.to })}
          />
          <span className="faint">~</span>
          <input
            type="date"
            className="input"
            style={{ width: 132 }}
            value={value.to}
            min={value.from}
            aria-label="종료일"
            onChange={(e) => e.target.value && onChange({ preset: 'custom', from: value.from > e.target.value ? e.target.value : value.from, to: e.target.value })}
          />
        </>
      )}
    </div>
  )
}

const LEVEL_TAG: Record<ProductFilterOption['level'], string> = { product: '', option: '옵션', addon: '추가' }

export function ProductFilter({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const btnRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const opts = useIpc('orders:productOptions', undefined, { enabled: open, scopes: ['orders', 'items'] })
  const selected = useMemo(() => new Set(value), [value])
  const list = opts.data ?? []

  const visible = useMemo(() => {
    const term = q.trim().toLowerCase()
    if (!term) return list
    const hitParents = new Set(list.filter((o) => o.name.toLowerCase().includes(term)).map((o) => (o.level === 'product' ? o.key : o.parentKey)))
    return list.filter((o) => o.name.toLowerCase().includes(term) || hitParents.has(o.level === 'product' ? o.key : o.parentKey))
  }, [list, q])

  const toggle = (o: ProductFilterOption) => {
    const next = new Set(selected)
    if (next.has(o.key)) next.delete(o.key)
    else {
      next.add(o.key)
      // 상품 전체를 고르면 그 아래 개별 선택은 정리
      if (o.level === 'product') list.filter((c) => c.parentKey === o.key).forEach((c) => next.delete(c.key))
    }
    onChange([...next])
  }

  const label = value.length === 0 ? '상품 선택' : `상품 ${value.length}개`
  return (
    <>
      <button ref={btnRef} className={`btn ${value.length ? 'ord-filter-on' : ''}`} onClick={() => setOpen((v) => !v)} aria-haspopup="dialog" aria-expanded={open}>
        <Package size={14} /> {label} <ChevronDown size={13} />
      </button>
      <Popover anchor={btnRef.current} open={open} onClose={() => setOpen(false)} width={340}>
        <div className="ord-pf">
          <div className="search ord-pf-search">
            <Search size={14} />
            <input className="input" style={{ width: '100%' }} placeholder="상품·옵션 이름" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          </div>
          <div className="ord-pf-list">
            {opts.loading && !opts.data && (
              <div className="empty">
                <div className="spinner" />
              </div>
            )}
            {opts.data && visible.length === 0 && <div className="faint ord-pf-empty">표시할 상품이 없습니다.</div>}
            {visible.map((o) => {
              const parentOn = o.parentKey ? selected.has(o.parentKey) : false
              return (
                <label key={o.key} className={`checkbox ord-pf-item ${o.level !== 'product' ? 'child' : ''}`} title={o.name}>
                  <input type="checkbox" checked={selected.has(o.key) || parentOn} disabled={parentOn} onChange={() => toggle(o)} />
                  {LEVEL_TAG[o.level] && <span className="ord-pf-tag">{LEVEL_TAG[o.level]}</span>}
                  <span className="ellipsis grow">{o.name}</span>
                  {o.pendingQty > 0 && <span className="faint num">대기 {o.pendingQty}</span>}
                </label>
              )
            })}
          </div>
          <div className="ord-pf-foot">
            <span className="faint">{value.length ? `${value.length}개 선택` : '전체 상품'}</span>
            <span className="grow" />
            <button className="btn sm" disabled={!value.length} onClick={() => onChange([])}>
              선택 해제
            </button>
            <button className="btn sm primary" onClick={() => setOpen(false)}>
              닫기
            </button>
          </div>
        </div>
      </Popover>
    </>
  )
}
