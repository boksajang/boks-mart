// 주문 상세 창 — 주문 담당 모듈이 구현. 다른 화면에서도 상품주문번호로 열 수 있다
import { useMemo, useState, type ReactNode } from 'react'
import { Copy, ExternalLink, MapPin, RefreshCw } from 'lucide-react'
import { Modal } from '@/components/Modal'
import { MoneyCell } from '@/components/DataTable'
import { Segmented } from '@/components/Inputs'
import { useToast } from '@/components/Toast'
import { useIpc } from '@/hooks/useIpc'
import { api, copyText } from '@/lib/api'
import { carrierLabel, CLAIM_REASON, CLAIM_STATUS, CLAIM_TYPE, SELLER_CENTER_URLS } from '@shared/constants'
import { fmtDateTime, won } from '@shared/format'
import type { AddressFields, OrderDetailRes, OrderRow } from '@shared/ipc/orders'
import AddressChangeDialog from './AddressChangeDialog'
import { AddressConflictPanel } from './AddressConflictPanel'
import { AddressBadgeView, DelayBadge, errorMessage, LEVEL_LABEL, StatusBadge } from './common'
import './orders.css'

export interface OrderDetailDialogProps {
  open: boolean
  productOrderId: string | null
  onClose: () => void
}

type Section = 'info' | 'history' | 'claim' | 'address'

const HISTORY_KIND: Record<string, { label: string; tone: string }> = {
  status: { label: '상태', tone: 'blue' },
  claim: { label: '클레임', tone: 'red' },
  address: { label: '배송지', tone: 'orange' },
  app: { label: '앱', tone: '' }
}

const PKG_STATUS: Record<string, string> = { draft: '작성 중', exported: '엑셀 생성', dispatched: '발송완료', partial: '일부 발송' }
const TRACK_ROLE: Record<string, string> = { use: '사용', extra: '추가 박스', discard: '폐기' }

const ADDR_LABEL: Record<keyof AddressFields, string> = {
  receiverName: '수취인',
  tel1: '연락처1',
  tel2: '연락처2',
  zip: '우편번호',
  addr1: '기본주소',
  addr2: '상세주소',
  deliveryMemo: '배송메시지'
}

function lineOf(r: Pick<OrderRow, 'productName' | 'optionName'>): string {
  return [r.productName, r.optionName].filter(Boolean).join(' · ')
}

function MoneyRow({ label, value, sub, estimated, strong, negative }: { label: ReactNode; value: number; sub?: boolean; estimated?: boolean; strong?: boolean; negative?: boolean }) {
  return (
    <div className={`ord-money-row ${sub ? 'sub' : ''} ${strong ? 'strong' : ''}`}>
      <span>{label}</span>
      <span className="num">
        {negative && value > 0 ? '−' : ''}
        <MoneyCell value={value} estimated={estimated} />
      </span>
    </div>
  )
}

export default function OrderDetailDialog({ open, productOrderId, onClose }: OrderDetailDialogProps) {
  const q = useIpc('orders:detail', { productOrderId: productOrderId ?? '' }, { enabled: open && !!productOrderId, scopes: ['orders', 'packages'] })
  const d: OrderDetailRes | undefined = open && q.data && q.data.rows.some((r) => r.productOrderId === productOrderId) ? q.data : undefined
  const [section, setSection] = useState<Section>('info')
  const [addrOpen, setAddrOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const toast = useToast()

  const lineName = useMemo(() => new Map((d?.rows ?? []).map((r) => [r.productOrderId, lineOf(r)])), [d])
  const claims = (d?.rows ?? []).filter((r) => r.claimType || r.claimStatus)
  const focus = d?.rows.find((r) => r.productOrderId === d.focusProductOrderId) ?? d?.rows[0]
  const pendingIds = (d?.rows ?? []).filter((r) => r.uiStatus === 'NEW' || r.uiStatus === 'READY').map((r) => r.productOrderId)
  const conflictIds = (d?.rows ?? []).filter((r) => r.addressBadge === 'conflict').map((r) => r.productOrderId)

  const copy = async (text: string, label: string) => {
    await copyText(text)
    toast({ level: 'success', message: `${label}를 복사했습니다.` })
  }

  const refresh = async () => {
    if (!d) return
    setRefreshing(true)
    try {
      await api('naver:refresh', { productOrderIds: d.rows.map((r) => r.productOrderId) })
      await q.reload()
      toast({ level: 'success', message: '네이버에서 주문 정보를 다시 불러왔습니다.' })
    } catch (e) {
      toast({ level: 'error', message: errorMessage(e), action: { label: '처리 내역 보기', navigate: { page: 'jobs' } } })
    } finally {
      setRefreshing(false)
    }
  }

  const sectionOptions: { value: Section; label: ReactNode }[] = [
    { value: 'info', label: '주문 정보' },
    { value: 'history', label: `상태 변경 이력${d?.history.length ? ` ${d.history.length}` : ''}` },
    { value: 'claim', label: `클레임${claims.length ? ` ${claims.length}` : ''}` },
    { value: 'address', label: `배송지 변경 이력${d?.addressChanges.length ? ` ${d.addressChanges.length}` : ''}` }
  ]

  const statuses = d ? [...new Map(d.rows.map((r) => [`${r.uiStatus}:${r.claimStatus ?? ''}`, r])).values()] : []

  return (
    <>
      <Modal
        open={open}
        persistent={addrOpen}
        onClose={() => {
          setSection('info')
          onClose()
        }}
        width="xl"
        title={
          <>
            주문 상세
            {d && <span className="faint ord-title-sub">주문번호 {d.orderId}</span>}
          </>
        }
        footer={
          d && (
            <>
              <button className="btn" onClick={() => void copy(d.orderId, '주문번호')}>
                <Copy size={14} /> 주문번호 복사
              </button>
              <button className="btn" onClick={() => void api('app:openExternal', focus && (focus.uiStatus === 'NEW' || focus.uiStatus === 'READY') ? SELLER_CENTER_URLS.delivery : focus?.uiStatus === 'CANCEL_REQ' ? SELLER_CENTER_URLS.cancel : SELLER_CENTER_URLS.home)}>
                <ExternalLink size={14} /> 스마트스토어센터
              </button>
              <button className="btn" onClick={() => void refresh()} disabled={refreshing}>
                <RefreshCw size={14} className={refreshing ? 'ord-spin' : ''} /> 네이버에서 다시 불러오기
              </button>
              <span className="spacer" />
              <button className="btn primary" onClick={onClose}>
                닫기
              </button>
            </>
          )
        }
      >
        {q.error && <div className="banner red">{q.error}</div>}
        {!d && !q.error && (
          <div className="empty">
            <div className="spinner" />
          </div>
        )}
        {d && (
          <div className="ord-detail">
            <div className="ord-detail-summary">
              <div className="inline" style={{ flexWrap: 'wrap' }}>
                {statuses.map((r) => (
                  <StatusBadge key={`${r.uiStatus}:${r.claimStatus}`} row={r} />
                ))}
                {focus && <DelayBadge row={focus} />}
              </div>
              <span className="muted">결제 {fmtDateTime(focus?.paymentAt) || '–'}</span>
              <span className="muted">
                주문자 <b>{focus?.ordererName || '–'}</b> {focus?.ordererTel ?? ''}
              </span>
              <span className="muted">상품주문 {d.rows.length}건</span>
            </div>
            <Segmented value={section} options={sectionOptions} onChange={setSection} />

            {section === 'info' && (
              <div className="ord-detail-grid">
                <div className="col ord-detail-main">
                  <div className="ord-tablewrap">
                    <table className="ord-table">
                      <thead>
                        <tr>
                          <th>상태</th>
                          <th>상품주문번호</th>
                          <th>상품</th>
                          <th>옵션</th>
                          <th>구분</th>
                          <th className="num">수량</th>
                          <th className="num">상품금액</th>
                          <th className="num">할인</th>
                          <th className="num">결제금액</th>
                          <th className="num">수수료</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.rows.map((r) => (
                          <tr key={r.productOrderId} className={`${r.uiStatus === 'CANCEL_REQ' ? 'row-danger' : ''} ${r.productOrderId === d.focusProductOrderId ? 'focus' : ''}`}>
                            <td>
                              <StatusBadge row={r} />
                            </td>
                            <td className="nowrap">{r.productOrderId}</td>
                            <td>{r.productName}</td>
                            <td>{r.optionName || <span className="faint">–</span>}</td>
                            <td className="nowrap">{r.itemLevel ? LEVEL_LABEL[r.itemLevel] : ''}</td>
                            <td className="num">{r.quantity}</td>
                            <td className="num">{won(r.productAmount)}</td>
                            <td className="num">{won(r.discountAmount)}</td>
                            <td className="num">{won(r.paymentAmount)}</td>
                            <td className="num">
                              <MoneyCell value={r.fee} estimated={r.feeEstimated} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="card">
                    <div className="card-title">포장·송장</div>
                    {d.packages.length === 0 && <div className="faint">아직 포장(송장 만들기)에 들어가지 않은 주문입니다.</div>}
                    {d.packages.map((p) => (
                      <div key={p.packageNo} className={`ord-pkg ${p.dissolvedAt ? 'dissolved' : ''}`}>
                        <div className="inline" style={{ flexWrap: 'wrap' }}>
                          <b>{p.packageNo}</b>
                          <span className="badge">{p.dissolvedAt ? '묶음 해제' : (PKG_STATUS[p.status] ?? p.status)}</span>
                          {p.bundled && <span className="badge blue">합포장</span>}
                          {p.needsReexport && !p.dissolvedAt && <span className="badge orange">엑셀 재작성 필요</span>}
                          <span className="faint">
                            {carrierLabel(p.carrier)} · 박스 {p.boxQty}
                            {p.exportedAt ? ` · 엑셀 ${fmtDateTime(p.exportedAt)}` : ''}
                            {p.dispatchedAt ? ` · 발송 ${fmtDateTime(p.dispatchedAt)}` : ''}
                          </span>
                        </div>
                        {p.trackings.length > 0 && (
                          <div className="ord-tracks">
                            {p.trackings.map((t, i) => (
                              <span key={i} className={`ord-track ${t.role}`}>
                                {t.trackingNo}
                                <span className="faint"> {TRACK_ROLE[t.role] ?? t.role}</span>
                              </span>
                            ))}
                          </div>
                        )}
                        {p.productOrderIds.length > 0 && (
                          <div className="faint ord-pkg-items">
                            {p.productOrderIds.map((id) => lineName.get(id) ?? `다른 주문 ${id}`).join(' / ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="col ord-detail-side">
                  <div className="card">
                    <div className="card-title">
                      배송지
                      {focus && <AddressBadgeView badge={focus.addressBadge} />}
                      <span className="grow" />
                      {d.addressEditable && pendingIds.length > 0 && (
                        <button className="btn sm" onClick={() => setAddrOpen(true)}>
                          <MapPin size={13} /> 배송지 변경
                        </button>
                      )}
                    </div>
                    {!d.address && <div className="faint">개인정보 보관 기간이 지나 배송지 정보가 삭제되었습니다.</div>}
                    {d.address && (
                      <dl className="ord-dl">
                        <dt>수취인</dt>
                        <dd>{d.address.current.receiverName || '–'}</dd>
                        <dt>연락처</dt>
                        <dd>{[d.address.current.tel1, d.address.current.tel2].filter(Boolean).join(' / ') || '–'}</dd>
                        <dt>주소</dt>
                        <dd>
                          {d.address.current.zip && <span className="faint">({d.address.current.zip}) </span>}
                          {[d.address.current.addr1, d.address.current.addr2].filter(Boolean).join(' ')}
                        </dd>
                        <dt>배송메시지</dt>
                        <dd>{d.address.current.deliveryMemo || '–'}</dd>
                        {d.address.overridden && (
                          <>
                            <dt>네이버 주소</dt>
                            <dd className="faint">
                              {d.address.naver.receiverName} · {[d.address.naver.addr1, d.address.naver.addr2].filter(Boolean).join(' ')}
                            </dd>
                          </>
                        )}
                      </dl>
                    )}
                    {d.address?.conflict && conflictIds.length > 0 && (
                      <div style={{ marginTop: 10 }}>
                        <AddressConflictPanel productOrderIds={conflictIds} state={d.address} onResolved={() => void q.reload()} />
                      </div>
                    )}
                  </div>

                  <div className="card">
                    <div className="card-title">금액 내역</div>
                    <MoneyRow label="상품금액" value={d.amounts.productAmount} />
                    <MoneyRow label="상품 할인" value={d.amounts.discountAmount} negative sub />
                    <MoneyRow label="결제금액" value={d.amounts.paymentAmount} strong />
                    <MoneyRow label="배송비" value={d.amounts.deliveryFee} />
                    {d.amounts.sectionDeliveryFee > 0 && <MoneyRow label="지역별 추가 배송비" value={d.amounts.sectionDeliveryFee} sub />}
                    {d.amounts.deliveryDiscount > 0 && <MoneyRow label="배송비 할인" value={d.amounts.deliveryDiscount} negative sub />}
                    <div className="ord-money-sep" />
                    {!d.amounts.feeEstimated && (
                      <>
                        <MoneyRow label="결제 수수료" value={d.amounts.feePayment} sub />
                        <MoneyRow label="판매 수수료" value={d.amounts.feeSale} sub />
                        <MoneyRow label="채널 수수료" value={d.amounts.feeChannel} sub />
                        <MoneyRow label="네이버쇼핑 매출 연동 수수료" value={d.amounts.feeInterlock} sub />
                      </>
                    )}
                    <MoneyRow label="수수료 합계" value={d.amounts.feeTotal} estimated={d.amounts.feeEstimated} negative />
                    {d.amounts.feeEstimated && <div className="faint ord-money-note">확정 수수료가 아직 없어 설정한 요율로 추정했습니다.</div>}
                    <MoneyRow label="정산예정 (결제금액 − 수수료)" value={d.amounts.settle} strong />
                    {d.amounts.expectedSettlement !== null && <MoneyRow label="네이버 정산 예정 금액" value={d.amounts.expectedSettlement} sub />}
                  </div>
                </div>
              </div>
            )}

            {section === 'history' && (
              <div className="ord-list">
                {d.history.length === 0 && <div className="empty">기록된 이력이 없습니다.</div>}
                {d.history.map((h, i) => (
                  <div key={i} className="ord-list-row">
                    <span className="nowrap faint ord-list-at">{fmtDateTime(h.at)}</span>
                    <span className={`badge ${HISTORY_KIND[h.kind]?.tone ?? ''}`}>{HISTORY_KIND[h.kind]?.label ?? h.kind}</span>
                    <span className="ord-list-line muted ellipsis" title={lineName.get(h.productOrderId)}>
                      {lineName.get(h.productOrderId) ?? h.productOrderId}
                    </span>
                    <span className="grow">{h.text}</span>
                  </div>
                ))}
              </div>
            )}

            {section === 'claim' && (
              <div className="ord-list">
                {claims.length === 0 && <div className="empty">클레임 내역이 없습니다.</div>}
                {claims.map((r) => (
                  <div key={r.productOrderId} className={`ord-claim ${r.uiStatus === 'CANCEL_REQ' ? 'danger' : ''}`}>
                    <div className="inline" style={{ flexWrap: 'wrap' }}>
                      <span className="badge red">{(r.claimType && CLAIM_TYPE[r.claimType]) || '클레임'}</span>
                      <b>{(r.claimStatus && CLAIM_STATUS[r.claimStatus]) || r.claimStatus}</b>
                      <span className="faint">요청 {fmtDateTime(r.claimRequestedAt) || '–'}</span>
                    </div>
                    <div className="muted">{lineOf(r)}</div>
                    <div>
                      사유: {r.claimReason ? (CLAIM_REASON[r.claimReason] ?? r.claimReason) : '–'}
                      {r.claimDetail && <span className="muted"> · {r.claimDetail}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {section === 'address' && (
              <div className="ord-list">
                {d.addressChanges.length === 0 && <div className="empty">배송지 변경 이력이 없습니다.</div>}
                {groupChanges(d.addressChanges).map((g) => (
                  <div key={g.key} className="ord-change">
                    <div className="inline" style={{ flexWrap: 'wrap' }}>
                      <b>{fmtDateTime(g.changedAt)}</b>
                      {g.reason && <span className="muted">사유: {g.reason}</span>}
                      <span className="faint">{g.ids.map((id) => lineName.get(id) ?? id).join(' / ')}</span>
                    </div>
                    <table className="ord-table compact">
                      <thead>
                        <tr>
                          <th>항목</th>
                          <th>기존 값</th>
                          <th>새 값</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(Object.keys(ADDR_LABEL) as (keyof AddressFields)[])
                          .filter((k) => (g.before[k] ?? '') !== (g.after[k] ?? ''))
                          .map((k) => (
                            <tr key={k}>
                              <th>{ADDR_LABEL[k]}</th>
                              <td className="faint">{g.before[k] || '–'}</td>
                              <td>{g.after[k] || '–'}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>
      <AddressChangeDialog
        open={addrOpen}
        productOrderIds={pendingIds}
        onClose={(changed) => {
          setAddrOpen(false)
          if (changed) void q.reload()
        }}
      />
    </>
  )
}

/** 같은 시각·사유로 함께 바뀐 상품주문을 한 묶음으로 */
function groupChanges(list: OrderDetailRes['addressChanges']) {
  const out: { key: string; changedAt: string; reason: string | null; before: Partial<AddressFields>; after: Partial<AddressFields>; ids: string[] }[] = []
  for (const c of list) {
    const key = `${c.changedAt}|${c.reason ?? ''}|${JSON.stringify(c.after)}`
    const hit = out.find((o) => o.key === key)
    if (hit) hit.ids.push(c.productOrderId)
    else out.push({ key, changedAt: c.changedAt, reason: c.reason, before: c.before, after: c.after, ids: [c.productOrderId] })
  }
  return out
}
