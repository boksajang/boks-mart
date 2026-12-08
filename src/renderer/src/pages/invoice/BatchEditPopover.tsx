// 선택 항목 일괄 변경 — 박스수량·운임구분·운임
import { useEffect, useState } from 'react'
import { Popover } from '@/components/ContextMenu'
import { NumberInput, Select } from '@/components/Inputs'
import { FARE_TYPES, type FareType } from '@shared/settings'
import type { PackagePatch } from '@shared/ipc/invoice'

const FARE_OPTIONS = FARE_TYPES.map((v) => ({ value: v, label: v }))

export default function BatchEditPopover({
  anchor,
  open,
  count,
  defaults,
  noFare,
  onClose,
  onApply
}: {
  anchor: HTMLElement | null
  open: boolean
  count: number
  defaults: { boxQty: number; fareType: FareType; fare: number | null }
  /** 운임구분·운임 줄 숨김 (계약 택배사 없음) */
  noFare?: boolean
  onClose: () => void
  onApply: (patch: PackagePatch) => void
}) {
  const [boxQty, setBoxQty] = useState<number | null>(defaults.boxQty)
  const [fareType, setFareType] = useState<FareType>(defaults.fareType)
  const [fare, setFare] = useState<number | null>(defaults.fare)
  useEffect(() => {
    if (!open) return
    setBoxQty(defaults.boxQty)
    setFareType(defaults.fareType)
    setFare(defaults.fare)
  }, [open, defaults.boxQty, defaults.fareType, defaults.fare])

  return (
    <Popover anchor={anchor} open={open} onClose={onClose} width={300}>
      <div className="inv-batch">
        <div className="inv-batch-title">선택한 {count.toLocaleString()}건 일괄 변경</div>
        <div className="inv-batch-row">
          <span>박스수량</span>
          <NumberInput value={boxQty} onChange={setBoxQty} min={1} max={99} width={72} sm />
          <button className="btn sm" disabled={!count || !boxQty} onClick={() => boxQty && onApply({ boxQty })}>
            적용
          </button>
        </div>
        {!noFare && (
          <>
            <div className="inv-batch-row">
              <span>운임구분</span>
              <Select value={fareType} options={FARE_OPTIONS} onChange={setFareType} width={72} className="sm" />
              <button className="btn sm" disabled={!count} onClick={() => onApply({ fareType })}>
                적용
              </button>
            </div>
            <div className="inv-batch-row">
              <span>운임(원)</span>
              <NumberInput value={fare} onChange={setFare} min={0} max={9999999} width={96} sm placeholder="비움" />
              <button className="btn sm" disabled={!count} onClick={() => onApply({ fare })}>
                적용
              </button>
            </div>
          </>
        )}
        <div className="inv-batch-hint">이미 엑셀을 만든 포장을 바꾸면 택배 엑셀을 다시 만들어야 합니다.</div>
      </div>
    </Popover>
  )
}
