// 발송지연 처리 대화상자 — 사유·발송예정일·상세 사유 입력 후 'naver:delay' 호출
import { useEffect, useState } from 'react'
import { Modal, CountTable } from '@/components/Modal'
import { Select } from '@/components/Inputs'
import { DELAY_REASONS } from '@shared/constants'
import type { PrepareActionRes } from '@shared/ipc/orders'

export interface DelayInput {
  reason: string
  detail: string
  dueDate: string
}

export function DelayDialog({ open, prep, onCancel, onSubmit }: { open: boolean; prep: PrepareActionRes | null; onCancel: () => void; onSubmit: (v: DelayInput) => Promise<void> }) {
  const [reason, setReason] = useState<string>(DELAY_REASONS[0].code)
  const [dueDate, setDueDate] = useState('')
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (!open || !prep) return
    setReason(DELAY_REASONS[0].code)
    setDueDate(prep.delayDefaultDate)
    setDetail('')
    setTouched(false)
    setBusy(false)
  }, [open, prep])

  const dateOk = !!dueDate && !!prep && dueDate >= prep.delayMinDate
  const detailOk = detail.trim().length > 0
  const submit = async () => {
    setTouched(true)
    if (!dateOk || !detailOk || !prep) return
    setBusy(true)
    try {
      await onSubmit({ reason, detail: detail.trim(), dueDate })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open && !!prep}
      title="발송지연 처리"
      onClose={onCancel}
      persistent={busy}
      width="md"
      footer={
        <>
          <button className="btn" onClick={onCancel} disabled={busy}>
            취소
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={busy || !prep?.eligible.length}>
            {busy ? '처리 중…' : `발송지연 처리 ${prep?.eligible.length ?? 0}건`}
          </button>
        </>
      }
    >
      {prep && (
        <div className="col" style={{ gap: 14 }}>
          <CountTable
            rows={[
              { label: '발송지연 처리', value: `${prep.eligible.length}건 (주문 ${prep.orderCount}개)`, tone: 'orange' },
              ...(prep.excluded.length ? [{ label: '제외 (발송 전 주문 아님·취소요청)', value: `${prep.excluded.length}건`, tone: 'muted' as const }] : [])
            ]}
          />
          <div className="ord-form-grid">
            <div className="field">
              <label>지연 사유</label>
              <Select value={reason} options={DELAY_REASONS.map((d) => ({ value: d.code, label: d.label }))} onChange={setReason} />
            </div>
            <div className="field">
              <label htmlFor="delay-date">발송예정일</label>
              <input id="delay-date" type="date" className="input" value={dueDate} min={prep.delayMinDate} onChange={(e) => setDueDate(e.target.value)} aria-invalid={touched && !dateOk} />
              {touched && !dateOk && <span className="ord-err">내일 이후 날짜를 골라 주세요.</span>}
            </div>
          </div>
          <div className="field">
            <label htmlFor="delay-detail">상세 사유 (구매자에게 안내됩니다)</label>
            <textarea
              id="delay-detail"
              className="input"
              rows={3}
              maxLength={200}
              value={detail}
              placeholder="예: 주문 폭주로 상품 준비에 시간이 걸리고 있습니다. 양해 부탁드립니다."
              onChange={(e) => setDetail(e.target.value)}
              aria-invalid={touched && !detailOk}
            />
            {touched && !detailOk && <span className="ord-err">상세 사유를 입력해 주세요.</span>}
          </div>
          <div className="faint">처리하면 네이버에 발송예정일이 등록되고, 구매자에게 발송지연 안내가 전달됩니다.</div>
        </div>
      )}
    </Modal>
  )
}
