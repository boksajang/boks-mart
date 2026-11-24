// 송장번호 직접 변경 대화상자 (6-1장) — 송장 만들기·주문 화면 우클릭에서 사용
// 계약: packageNo 또는 productOrderId 중 하나로 대상 포장을 찾는다. open=false면 렌더하지 않음
import { useEffect, useState } from 'react'
import { Ticket } from 'lucide-react'
import { Modal } from '@/components/Modal'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { carrierLabel } from '@shared/constants'
import { fmtDateTime } from '@shared/format'
import { PACKAGE_STATUS_LABEL, TRACKING_ROLE_LABEL, type TrackingInfo } from '@shared/ipc/invoice'
import './invoice.css'

export interface TrackingChangeDialogProps {
  open: boolean
  packageNo?: string | null
  productOrderId?: string | null
  onClose: () => void
}

export default function TrackingChangeDialog(props: TrackingChangeDialogProps) {
  if (!props.open) return null
  return <TrackingChangeBody {...props} />
}

function TrackingChangeBody({ packageNo, productOrderId, onClose }: TrackingChangeDialogProps) {
  const toast = useToast()
  const [info, setInfo] = useState<TrackingInfo | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [no, setNo] = useState('')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    api('invoice:trackingInfo', { packageNo: packageNo ?? null, productOrderId: productOrderId ?? null })
      .then((r) => alive && setInfo(r))
      .catch((e) => alive && setError((e as Error).message))
    return () => {
      alive = false
    }
  }, [packageNo, productOrderId])

  const digits = no.replace(/[\s-]/g, '')
  const valid = !!info && /^\d+$/.test(digits) && digits.length >= info.digitsMin && digits.length <= info.digitsMax && digits !== info.currentTracking
  const canChange = !!info && (info.packageNo !== null || info.dispatched)

  const save = async () => {
    if (!info || !valid) return
    setSaving(true)
    try {
      const r = await api('invoice:changeTracking', {
        packageNo: info.packageNo,
        productOrderIds: info.packageNo ? undefined : info.productOrderIds,
        trackingNo: digits,
        carrier: info.carrier,
        reason: reason.trim() || undefined
      })
      toast({
        level: 'success',
        message: r.dispatched
          ? `송장번호를 바꾸고 네이버 송장 수정 대기 목록에 ${r.fixQueued}건 올렸습니다. 스마트스토어센터에서도 수정하세요.`
          : '송장번호를 바꿨습니다. 발송처리 때 새 번호를 씁니다.',
        ...(r.dispatched ? { action: { label: '수정 대기 목록 보기', navigate: { page: 'invoiceUpload' as const, params: { view: 'trackingFix' } } } } : {})
      })
      onClose()
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title={
        <>
          <Ticket size={17} /> 송장번호 변경
        </>
      }
      onClose={onClose}
      width="md"
      persistent={saving}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={saving}>
            취소
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={!valid || saving || !canChange}>
            {saving ? '저장 중…' : '변경'}
          </button>
        </>
      }
    >
      {error && <div className="banner red inv-dialog-banner">{error}</div>}
      {info === undefined && !error && (
        <div className="empty">
          <span className="spinner" />
        </div>
      )}
      {info === null && <div className="empty">대상 포장이나 주문을 찾을 수 없습니다.</div>}
      {info && (
        <div className="col" style={{ gap: 12 }}>
          <dl className="inv-dl">
            <dt>포장번호</dt>
            <dd className="inv-mono">{info.packageNo ?? '앱 포장 없음 (스마트스토어센터 발송)'}</dd>
            <dt>수취인</dt>
            <dd>{info.receiverName || '–'}</dd>
            <dt>내용물</dt>
            <dd className="inv-pre">{info.contentsText || '–'}</dd>
            <dt>상태</dt>
            <dd>
              {info.dispatched ? <span className="badge green">발송완료</span> : <span className="badge">{info.status ? PACKAGE_STATUS_LABEL[info.status] : '발송 전'}</span>}
              {info.carrier && <span className="faint"> · {carrierLabel(info.carrier)}</span>}
            </dd>
            <dt>지금 송장번호</dt>
            <dd className="inv-mono">{info.currentTracking ?? '없음'}</dd>
          </dl>
          {info.trackings.length > 0 && (
            <div className="inv-track-list">
              {info.trackings.map((t, i) => (
                <div key={`${t.no}-${i}`} className="inv-track-item">
                  <span className="inv-mono">{t.no}</span>
                  <span className={`badge ${t.role === 'use' ? 'green' : t.role === 'extra' ? 'blue' : ''}`}>{TRACKING_ROLE_LABEL[t.role]}</span>
                  <span className="faint">
                    {t.source === 'manual' ? '직접 입력' : '결과 파일'} · {fmtDateTime(t.receivedAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className={`inv-note ${info.dispatched ? 'warn' : ''}`}>
            {info.dispatched
              ? '이미 발송처리된 포장입니다. 커머스API에는 송장 수정 기능이 없어서, 앱의 번호를 바꾸고 ‘네이버 송장 수정 대기’ 목록에 올립니다. 스마트스토어센터에서 송장을 직접 수정하세요.'
              : info.packageNo
                ? '발송처리 전이라 앱의 송장번호만 바꿉니다. 기존 번호는 ‘폐기’로 남습니다.'
                : '앱에서 만든 포장이 없고 아직 발송되지 않은 주문은 바꿀 수 없습니다.'}
          </div>
          <div className="field">
            <label htmlFor="inv-new-tracking">새 송장번호</label>
            <input
              id="inv-new-tracking"
              className="input inv-mono"
              value={no}
              inputMode="numeric"
              placeholder={`숫자 ${info.digitsMin}~${info.digitsMax}자리`}
              onChange={(e) => setNo(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void save()}
              disabled={!canChange}
              data-autofocus
            />
            {no && !valid && (
              <span className="hint text-warn">{digits === info.currentTracking ? '지금 송장번호와 같습니다.' : `숫자 ${info.digitsMin}~${info.digitsMax}자리로 입력하세요.`}</span>
            )}
          </div>
          <div className="field">
            <label htmlFor="inv-tracking-reason">사유 (선택)</label>
            <input id="inv-tracking-reason" className="input" value={reason} placeholder="예: 송장 재출력" onChange={(e) => setReason(e.target.value)} disabled={!canChange} />
          </div>
        </div>
      )}
    </Modal>
  )
}
