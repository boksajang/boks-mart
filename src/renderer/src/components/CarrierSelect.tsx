// 택배사 고르기 — 네이버 택배사 코드 전체(200여 곳)를 구분별로 묶고, 이름·다른 이름·코드로 찾는다
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Search } from 'lucide-react'
import { CARRIERS, carrierGroups, carrierMatches, type CarrierKey } from '@shared/constants'
import { isEnterKey } from '@/lib/keys'
import { Popover } from './ContextMenu'
import './multiselect.css'

export function CarrierSelect({
  value,
  onChange,
  width = 180,
  disabled,
  title = '택배사'
}: {
  value: CarrierKey
  onChange: (v: CarrierKey) => void
  width?: number
  disabled?: boolean
  title?: string
}) {
  const btn = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [active, setActive] = useState<CarrierKey | null>(null)

  const groups = useMemo(() => carrierGroups().map((g) => ({ ...g, keys: g.keys.filter((k) => carrierMatches(k, q)) })).filter((g) => g.keys.length), [q])
  const flat = useMemo(() => groups.flatMap((g) => g.keys), [groups])

  useEffect(() => {
    if (!open) return
    setActive(q ? (flat[0] ?? null) : value)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, open])

  // 열 때 지금 값이 보이도록
  useEffect(() => {
    if (!open || !active) return
    listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(active)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  const close = () => {
    setOpen(false)
    setQ('')
    btn.current?.focus()
  }
  const pick = (k: CarrierKey) => {
    if (k !== value) onChange(k)
    close()
  }
  const move = (d: number) => {
    if (!flat.length) return
    const i = active ? flat.indexOf(active) : -1
    setActive(flat[Math.max(0, Math.min(flat.length - 1, i + d))])
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        className="select ms cs-btn"
        style={{ width }}
        disabled={disabled}
        title={`${title}: ${CARRIERS[value]?.label ?? value}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setOpen(true)
          }
        }}
      >
        <span className="ms-value">{CARRIERS[value]?.label ?? value}</span>
        <ChevronDown size={13} className="ms-caret" />
      </button>
      <Popover anchor={btn.current} open={open} onClose={() => (setOpen(false), setQ(''))} width={Math.max(width, 260)}>
        <div className="ms-pop">
          <div className="search ms-search">
            <Search size={14} />
            <input
              className="input sm"
              style={{ width: '100%' }}
              value={q}
              placeholder="택배사 찾기 (예: 일양, GS, CU, 대신)"
              aria-label="택배사 찾기"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') (e.preventDefault(), move(1))
                else if (e.key === 'ArrowUp') (e.preventDefault(), move(-1))
                else if (isEnterKey(e) && active) (e.preventDefault(), pick(active))
                else if (e.key === 'Escape') (e.stopPropagation(), close())
              }}
              autoFocus
            />
          </div>
          <div className="ms-list cs-list" ref={listRef} role="listbox" aria-label={title}>
            {groups.map((g) => (
              <div key={g.group} role="group" aria-label={g.label}>
                <div className="cs-group">{g.label}</div>
                {g.keys.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="option"
                    aria-selected={k === value}
                    data-key={k}
                    className={`cs-item ${k === value ? 'on' : ''} ${k === active ? 'active' : ''}`}
                    onMouseEnter={() => setActive(k)}
                    onClick={() => pick(k)}
                  >
                    <span className="ellipsis">{CARRIERS[k].label}</span>
                    <span className="cs-code">{CARRIERS[k].naverCode}</span>
                  </button>
                ))}
              </div>
            ))}
            {!flat.length && <div className="faint ms-empty">찾는 택배사가 없습니다. 목록에 없으면 ‘기타택배’를 고르세요.</div>}
          </div>
        </div>
      </Popover>
    </>
  )
}
