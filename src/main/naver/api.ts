// 커머스API 엔드포인트 래퍼 (주문 판매자 그룹)
import { toNaverIso } from '@shared/format'
import { naverRequest } from './client'
import { isNaverLocked } from '../services/testMode'
import { log } from '../logger'
import type {
  ChangeResponse,
  ConditionalResponse,
  ConfirmResponse,
  LastChangedResponse,
  NaverChangeStatus,
  NaverDetail,
  QueryResponse
} from './types'

const PO = '/v1/pay-order/seller/product-orders'

export const MAX_QUERY = 300
export const MAX_CONFIRM = 30
export const MAX_DISPATCH = 30
export const DAY_MS = 24 * 60 * 60 * 1000

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

/** [from, to] 구간을 24시간 이하 조각으로 */
export function dayWindows(fromMs: number, toMs: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  let s = fromMs
  while (s < toMs) {
    const e = Math.min(s + DAY_MS, toMs)
    out.push({ from: s, to: e })
    s = e
  }
  return out
}

/** 변경 상품 주문 내역 — 한 구간(24시간 이하)을 more가 없을 때까지 */
export async function fetchLastChanged(fromMs: number, toMs: number): Promise<NaverChangeStatus[]> {
  const out: NaverChangeStatus[] = []
  let lastChangedFrom = toNaverIso(new Date(fromMs))
  const lastChangedTo = toNaverIso(new Date(toMs))
  let moreSequence: string | undefined
  for (let guard = 0; guard < 10_000; guard++) {
    const r = await naverRequest<LastChangedResponse>('GET', `${PO}/last-changed-statuses`, {
      query: { lastChangedFrom, lastChangedTo, moreSequence }
    })
    const list = r.data?.lastChangeStatuses ?? []
    out.push(...list)
    const more = r.data?.more
    if (!more?.moreFrom) break
    if (more.moreFrom === lastChangedFrom && more.moreSequence === moreSequence) break // 진행 없음 방지
    lastChangedFrom = more.moreFrom
    moreSequence = more.moreSequence ?? undefined
  }
  return out
}

/** 상품 주문 상세 내역 (최대 300건) */
export async function queryDetails(productOrderIds: string[]): Promise<NaverDetail[]> {
  if (!productOrderIds.length) return []
  if (productOrderIds.length > MAX_QUERY) throw new Error(`상세 조회는 한 번에 ${MAX_QUERY}건까지입니다.`)
  const r = await naverRequest<QueryResponse>('POST', `${PO}/query`, {
    body: { productOrderIds, quantityClaimCompatibility: true }
  })
  return (r.data ?? []).filter((d): d is NaverDetail => !!d?.productOrder?.productOrderId)
}

/** 300건씩 나눠 전체 상세 조회 */
export async function queryDetailsAll(productOrderIds: string[], onBatch?: (details: NaverDetail[]) => void): Promise<NaverDetail[]> {
  const all: NaverDetail[] = []
  for (const part of chunk([...new Set(productOrderIds)], MAX_QUERY)) {
    const d = await queryDetails(part)
    onBatch?.(d)
    all.push(...d)
  }
  return all
}

export type RangeType =
  | 'PAYED_DATETIME'
  | 'ORDERED_DATETIME'
  | 'DISPATCHED_DATETIME'
  | 'PURCHASE_DECIDED_DATETIME'
  | 'CLAIM_REQUESTED_DATETIME'
  | 'CLAIM_COMPLETED_DATETIME'

/** 조건형 상품 주문 상세 내역 — 한 구간(24시간 이하)을 마지막 페이지까지. 페이지마다 onPage 호출 */
export async function fetchConditional(
  rangeType: RangeType,
  fromMs: number,
  toMs: number,
  onPage: (details: NaverDetail[]) => void
): Promise<number> {
  let page = 1
  let total = 0
  for (let guard = 0; guard < 10_000; guard++) {
    const r = await naverRequest<ConditionalResponse>('GET', PO, {
      query: {
        from: toNaverIso(new Date(fromMs)),
        to: toNaverIso(new Date(toMs)),
        rangeType,
        pageSize: MAX_QUERY,
        page,
        quantityClaimCompatibility: true
      }
    })
    const details = (r.data?.contents ?? [])
      .map((c) => c?.content)
      .filter((d): d is NaverDetail => !!d?.productOrder?.productOrderId)
    total += details.length
    if (details.length) onPage(details)
    if (!r.data?.pagination?.hasNext) break
    page++
  }
  return total
}

// ── 네이버 상태 변경 (테스트 모드에서는 보내지 않고 성공으로 돌려준다) ──

function simulated(label: string, ids: string[]): void {
  log.warn(`[테스트 모드] 네이버에 보내지 않음: ${label} ${ids.length}건 — 앱 안에서만 처리`)
}

export function postConfirm(productOrderIds: string[]): Promise<ConfirmResponse> {
  if (isNaverLocked()) {
    simulated('발주확인', productOrderIds)
    return Promise.resolve({ data: { successProductOrderInfos: productOrderIds.map((productOrderId) => ({ productOrderId, isReceiverAddressChanged: false })), failProductOrderInfos: [] } })
  }
  return naverRequest<ConfirmResponse>('POST', `${PO}/confirm`, { body: { productOrderIds } })
}

export interface DispatchEntry {
  productOrderId: string
  deliveryMethod: 'DELIVERY'
  deliveryCompanyCode: string
  trackingNumber: string
  dispatchDate: string
}

export function postDispatch(dispatchProductOrders: DispatchEntry[]): Promise<ChangeResponse> {
  if (isNaverLocked()) {
    const ids = dispatchProductOrders.map((d) => d.productOrderId)
    simulated('발송처리', ids)
    return Promise.resolve({ data: { successProductOrderIds: ids, failProductOrderInfos: [] } })
  }
  return naverRequest<ChangeResponse>('POST', `${PO}/dispatch`, { body: { dispatchProductOrders } })
}

export function postDelay(
  productOrderId: string,
  body: { dispatchDueDate: string; delayedDispatchReason: string; dispatchDelayedDetailedReason: string }
): Promise<ChangeResponse> {
  if (isNaverLocked()) {
    simulated('발송지연', [productOrderId])
    return Promise.resolve({ data: { successProductOrderIds: [productOrderId], failProductOrderInfos: [] } })
  }
  return naverRequest<ChangeResponse>('POST', `${PO}/${encodeURIComponent(productOrderId)}/delay`, { body })
}

export function postApproveCancel(productOrderId: string): Promise<ChangeResponse> {
  if (isNaverLocked()) {
    simulated('취소 승인', [productOrderId])
    return Promise.resolve({ data: { successProductOrderIds: [productOrderId], failProductOrderInfos: [] } })
  }
  return naverRequest<ChangeResponse>('POST', `${PO}/${encodeURIComponent(productOrderId)}/claim/cancel/approve`)
}
