// '주소 확인 필요' 해결 — 앱에서 바꾼 주소와 네이버의 새 주소 중 하나를 고른다 (4-1장 동기화 충돌)
import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { api } from '@/lib/api'
import { useToast } from '@/components/Toast'
import { Modal } from '@/components/Modal'
import { useIpc } from '@/hooks/useIpc'
import type { AddressFields, AddressState } from '@shared/ipc/orders'
import { errorMessage } from './common'

function AddressCard({ title, a, tone }: { title: string; a: AddressFields; tone?: 'app' | 'naver' }) {
  return (
    <div className={`ord-addr-card ${tone ?? ''}`}>
      <div className="ord-addr-card-title">{title}</div>
      <dl className="ord-dl">
        <dt>수취인</dt>
        <dd>{a.receiverName || '–'}</dd>
        <dt>연락처</dt>
        <dd>{[a.tel1, a.tel2].filter(Boolean).join(' / ') || '–'}</dd>
        <dt>주소</dt>
        <dd>
          {a.zip && <span className="faint">({a.zip}) </span>}
          {[a.addr1, a.addr2].filter(Boolean).join(' ') || '–'}
        </dd>
        <dt>배송메시지</dt>
        <dd>{a.deliveryMemo || '–'}</dd>
      </dl>
    </div>
  )
}

export function AddressConflictPanel({ productOrderIds, state, onResolved }: { productOrderIds: string[]; state: AddressState; onResolved: () => void }) {
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const naverNew = state.conflictNaver ?? state.naver
  const resolve = async (use: 'app' | 'naver') => {
    setBusy(true)
    try {
      await api('orders:resolveAddressConflict', { productOrderIds, use })
      toast({ level: 'success', message: use === 'app' ? '앱에서 변경한 주소를 계속 사용합니다.' : '네이버 주소로 바꿨습니다.' })
      onResolved()
    } catch (e) {
      toast({ level: 'error', message: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ord-conflict">
      <div className="ord-conflict-head">
        <AlertTriangle size={16} />
        <span>네이버의 배송지가 앱에서 바꾼 주소와 다르게 바뀌었습니다. 택배에 쓸 주소를 골라 주세요.</span>
      </div>
      <div className="ord-conflict-grid">
        {state.overridden && (
          <div className="col">
            <AddressCard title="앱에서 변경한 주소" a={state.current} tone="app" />
            <button className="btn" disabled={busy} onClick={() => void resolve('app')}>
              앱 주소 계속 사용
            </button>
          </div>
        )}
        <div className="col">
          <AddressCard title="네이버의 새 주소" a={naverNew} tone="naver" />
          <button className="btn primary" disabled={busy} onClick={() => void resolve('naver')}>
            네이버 주소 사용
          </button>
        </div>
      </div>
    </div>
  )
}

/** 표 배지·우클릭에서 여는 '주소 확인' 창 */
export function AddressConflictDialog({ open, productOrderIds, onClose }: { open: boolean; productOrderIds: string[]; onClose: (changed: boolean) => void }) {
  const q = useIpc('orders:addressInfo', { productOrderIds }, { enabled: open && productOrderIds.length > 0 })
  // 이전에 연 다른 주문의 응답은 보여주지 않는다
  const info = open && q.data && q.data.targets.some((t) => productOrderIds.includes(t.productOrderId)) ? q.data : undefined
  return (
    <Modal open={open} title="주소 확인 필요" onClose={() => onClose(false)} width="lg">
      {q.error && <div className="banner red">{q.error}</div>}
      {!info && !q.error && (
        <div className="empty">
          <div className="spinner" />
        </div>
      )}
      {info && !info.address.conflict && <div className="empty">이미 확인을 마친 주문입니다.</div>}
      {info && info.address.conflict && (
        <AddressConflictPanel productOrderIds={info.targets.map((t) => t.productOrderId)} state={info.address} onResolved={() => onClose(true)} />
      )}
    </Modal>
  )
}
