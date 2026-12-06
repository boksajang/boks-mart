// 주문 도메인 IPC 등록 — 주문 목록·상세·배송지 변경·피킹 리스트
import { handle, notifyChanged, UserError } from '../ipc'
import { refreshBadges } from '../services/status'
import { listOrders, orderDetail, prepareAction, productOptions } from './query'
import { changeAddress, getAddressInfo, markAddressSynced, resolveAddressConflict } from './address'
import { printPicking } from './picking'
import { printOrderSheets } from '../invoice/orderSheet'
import type { OrderActionKind } from '@shared/ipc/orders'

const ACTIONS: OrderActionKind[] = ['confirm', 'delay', 'cancelApprove']

function idsOf(v: unknown): string[] {
  if (!Array.isArray(v)) throw new UserError('대상 주문 목록이 올바르지 않습니다.')
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0))]
}

export function register(): void {
  handle('orders:list', (req) => listOrders(req ?? { tab: 'new' }))
  handle('orders:productOptions', () => productOptions())
  handle('orders:detail', (req) => {
    if (!req?.productOrderId) throw new UserError('상품주문번호가 없습니다.')
    return orderDetail(req.productOrderId)
  })
  handle('orders:prepareAction', (req) => {
    if (!ACTIONS.includes(req.action)) throw new UserError('알 수 없는 작업입니다.')
    return prepareAction(req.action, idsOf(req.productOrderIds))
  })
  handle('orders:addressInfo', (req) => getAddressInfo(idsOf(req.productOrderIds)))
  handle('orders:changeAddress', (req) => {
    const res = changeAddress(idsOf(req.productOrderIds), req.address, req.reason ?? '')
    notifyChanged('orders', 'packages')
    refreshBadges()
    return res
  })
  handle('orders:markAddressSynced', (req) => {
    const updated = markAddressSynced(idsOf(req.productOrderIds), !!req.synced)
    notifyChanged('orders')
    return { updated }
  })
  handle('orders:resolveAddressConflict', (req) => {
    if (req.use !== 'app' && req.use !== 'naver') throw new UserError('사용할 주소를 선택해 주세요.')
    const resolved = resolveAddressConflict(idsOf(req.productOrderIds), req.use)
    notifyChanged('orders', 'packages')
    refreshBadges()
    return { resolved }
  })
  handle('orders:printPicking', (req) => printPicking(idsOf(req.productOrderIds)))
  handle('orders:printOrderSheet', (req) => printOrderSheets(idsOf(req.productOrderIds)))
}

/** 앱 준비 후 백그라운드 작업 — 주문 도메인은 없음 */
export async function onAppReady(): Promise<void> {}
