// 주문 화면 공용 — 상태 배지, 배송지 배지, 표시 문자열
import { CLAIM_REASON, CLAIM_STATUS, CLAIM_TYPE, DELAY_REASONS, ORDER_UI_STATUS_LABEL, type OrderUiStatus } from '@shared/constants'
import { fmtDate, fmtDateTime } from '@shared/format'
import type { AddressBadge, AddressFields, OrderRow, OrdersTab } from '@shared/ipc/orders'

export const TAB_LABEL: Record<OrdersTab, string> = {
  new: '신규',
  ready: '배송준비',
  cancel: '취소요청',
  shipped: '발송완료',
  all: '전체'
}

export const LEVEL_LABEL: Record<string, string> = { single: '단일', option: '옵션', addon: '추가상품' }

const STATUS_TONE: Partial<Record<OrderUiStatus, string>> = {
  NEW: 'blue',
  READY: 'green',
  CANCEL_REQ: 'red',
  CLAIM: 'orange',
  RETURNED: 'orange',
  EXCHANGED: 'orange'
}

export function statusLabel(r: Pick<OrderRow, 'uiStatus' | 'claimStatus'>): string {
  if (r.uiStatus === 'CLAIM' && r.claimStatus) return CLAIM_STATUS[r.claimStatus] ?? ORDER_UI_STATUS_LABEL.CLAIM
  return ORDER_UI_STATUS_LABEL[r.uiStatus] ?? r.uiStatus
}

export function StatusBadge({ row }: { row: Pick<OrderRow, 'uiStatus' | 'claimStatus'> }) {
  return <span className={`badge ${STATUS_TONE[row.uiStatus] ?? ''}`}>{statusLabel(row)}</span>
}

export function delayReasonLabel(code: string | null | undefined): string {
  if (!code) return ''
  return DELAY_REASONS.find((d) => d.code === code)?.label ?? code
}

export function isPending(r: Pick<OrderRow, 'uiStatus'>): boolean {
  return r.uiStatus === 'NEW' || r.uiStatus === 'READY'
}

/** 발송지연 배지 (처리된 건 + 발송 전) */
export function DelayBadge({ row }: { row: Pick<OrderRow, 'uiStatus' | 'delayDueAt' | 'delayReason' | 'delayDetail'> }) {
  if (!row.delayDueAt || !isPending(row)) return null
  const tip = ['발송지연', delayReasonLabel(row.delayReason), row.delayDetail, `발송예정일 ${fmtDate(row.delayDueAt)}`].filter(Boolean).join(' · ')
  return (
    <span className="badge orange" title={tip}>
      발송지연 {fmtDate(row.delayDueAt).slice(5)}
    </span>
  )
}

export const ADDRESS_BADGE_LABEL: Record<Exclude<AddressBadge, null>, string> = {
  changed: '변경',
  synced: '변경·반영',
  conflict: '주소 확인 필요'
}

export function AddressBadgeView({ badge, onClick }: { badge: AddressBadge; onClick?: () => void }) {
  if (!badge) return null
  const tone = badge === 'conflict' ? 'orange' : badge === 'synced' ? 'green' : 'blue'
  const title =
    badge === 'conflict'
      ? '네이버 배송지가 앱에서 바꾼 주소와 다르게 바뀌었습니다. 눌러서 사용할 주소를 골라 주세요.'
      : badge === 'synced'
        ? '앱에서 바꾼 주소를 스마트스토어센터에도 수정했습니다.'
        : '앱에서 배송지를 바꿨습니다. 스마트스토어센터에도 수정해 주세요.'
  if (onClick) {
    return (
      <button type="button" className={`badge ${tone} ord-badge-btn`} title={title} onClick={onClick}>
        {ADDRESS_BADGE_LABEL[badge]}
      </button>
    )
  }
  return (
    <span className={`badge ${tone}`} title={title}>
      {ADDRESS_BADGE_LABEL[badge]}
    </span>
  )
}

export function addressText(a: Pick<AddressFields, 'addr1' | 'addr2'> | { addr1: string | null; addr2: string | null }): string {
  return [a.addr1, a.addr2].filter(Boolean).join(' ')
}

export function claimText(r: Pick<OrderRow, 'claimType' | 'claimStatus' | 'claimRequestedAt' | 'claimReason' | 'claimDetail'>): string {
  if (!r.claimType && !r.claimStatus) return ''
  const kind = (r.claimStatus && CLAIM_STATUS[r.claimStatus]) || (r.claimType && CLAIM_TYPE[r.claimType]) || ''
  const reason = r.claimReason ? (CLAIM_REASON[r.claimReason] ?? r.claimReason) : ''
  return [kind, fmtDateTime(r.claimRequestedAt), reason, r.claimDetail].filter(Boolean).join(' · ')
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
