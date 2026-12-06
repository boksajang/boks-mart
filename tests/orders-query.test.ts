import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb, openDb } from '../src/main/db'
import { listOrders, orderDetail, prepareAction, productOptions } from '../src/main/orders/query'
import { insertPackage, insertPo, resetOrders } from './orders-fixtures'

describe('orders:list', () => {
  beforeAll(() => {
    openDb(':memory:')
  })
  beforeEach(() => {
    resetOrders()
  })

  it('splits rows into tabs by ui_status and returns pending counts', () => {
    insertPo({ id: 'N1', order: 'O1' })
    insertPo({ id: 'N2', order: 'O1', itemKey: 'O:100:1', level: 'option', option: '색상: 블랙' })
    insertPo({ id: 'R1', order: 'O2', place: 'OK' })
    insertPo({ id: 'C1', order: 'O3', claimType: 'CANCEL', claimStatus: 'CANCEL_REQUEST', claimAt: '2026-11-21T00:00:00.000Z' })
    insertPo({ id: 'S1', order: 'O4', status: 'DELIVERING', place: 'OK', dispatchedAt: '2026-11-22T03:00:00.000Z', deliveryCompany: 'KGB', trackingNo: '12345678901' })
    insertPo({ id: 'X1', order: 'O5', status: 'CANCELED' })

    const n = listOrders({ tab: 'new' })
    expect(n.rows.map((r) => r.productOrderId)).toEqual(['N1', 'N2'])
    expect(n.counts).toMatchObject({ new: 2, ready: 1, cancel: 1 })
    expect(listOrders({ tab: 'ready' }).rows.map((r) => r.productOrderId)).toEqual(['R1'])
    const c = listOrders({ tab: 'cancel' }).rows
    expect(c.map((r) => r.productOrderId)).toEqual(['C1'])
    expect(c[0].uiStatus).toBe('CANCEL_REQ')
    const s = listOrders({ tab: 'shipped', from: '2026-11-01', to: '2026-11-30' }).rows
    expect(s.map((r) => r.productOrderId)).toEqual(['S1'])
    expect(s[0].carrierLabel).toBe('로젠택배')
    expect(s[0].trackingNo).toBe('12345678901')
    // 발송완료 기간은 발송일 기준
    expect(listOrders({ tab: 'shipped', from: '2026-11-23', to: '2026-11-30' }).rows).toHaveLength(0)
    expect(listOrders({ tab: 'all' }).rows).toHaveLength(6)
  })

  it('filters shipped/all tabs by status and returns per-status counts before the status filter', () => {
    const d = { place: 'OK', dispatchedAt: '2026-11-22T03:00:00.000Z' }
    insertPo({ id: 'S1', order: 'O1', status: 'DELIVERING', ...d })
    insertPo({ id: 'S2', order: 'O2', status: 'DELIVERED', ...d })
    insertPo({ id: 'S3', order: 'O3', status: 'PURCHASE_DECIDED', ...d })
    insertPo({ id: 'S4', order: 'O4', status: 'DELIVERED', ...d })
    insertPo({ id: 'N1', order: 'O5' })
    insertPo({ id: 'X1', order: 'O6', status: 'CANCELED' })
    const range = { from: '2026-11-01', to: '2026-11-30' }

    const delivered = listOrders({ tab: 'shipped', ...range, statuses: ['DELIVERED'] })
    expect(delivered.rows.map((r) => r.productOrderId).sort()).toEqual(['S2', 'S4'])
    expect(delivered.counts.shipped).toBe(2)
    expect(delivered.statusCounts).toEqual({ DELIVERING: 1, DELIVERED: 2, DECIDED: 1 })
    expect(listOrders({ tab: 'shipped', ...range, statuses: ['DELIVERING', 'DECIDED'] }).rows.map((r) => r.productOrderId).sort()).toEqual(['S1', 'S3'])
    // 탭에 없는 상태는 무시 (발송완료 탭에서 '신규' → 필터 없음)
    expect(listOrders({ tab: 'shipped', ...range, statuses: ['NEW'] }).rows).toHaveLength(4)

    const all = listOrders({ tab: 'all', statuses: ['CANCELED', 'NEW'] })
    expect(all.rows.map((r) => r.productOrderId).sort()).toEqual(['N1', 'X1'])
    expect(all.statusCounts).toMatchObject({ NEW: 1, CANCELED: 1, DELIVERED: 2 })
    // 상태 필터가 없는 탭은 상태별 건수도 없음
    expect(listOrders({ tab: 'new', statuses: ['CANCELED'] }).statusCounts).toEqual({})
    expect(listOrders({ tab: 'new', statuses: ['CANCELED'] }).rows.map((r) => r.productOrderId)).toEqual(['N1'])
  })

  it('filters by payment date range, search terms and product keys', () => {
    insertPo({ id: 'A1', order: 'O1', payAt: '2026-11-10T01:00:00.000Z', orderer: '김민수', tel: '010-2222-3333', name: '머그컵' })
    insertPo({ id: 'B1', order: 'O2', payAt: '2026-11-20T01:00:00.000Z', orderer: '이영희', tel: '010-4444-9876', productId: '200', name: '텀블러' })
    insertPo({ id: 'B2', order: 'O2', payAt: '2026-11-20T01:00:00.000Z', orderer: '이영희', productId: '200', itemKey: 'O:200:7', level: 'option', option: '용량: 500ml', name: '텀블러' })

    expect(listOrders({ tab: 'new', from: '2026-11-15', to: '2026-11-30' }).rows.map((r) => r.productOrderId)).toEqual(['B1', 'B2'])
    expect(listOrders({ tab: 'new', search: '민수' }).rows.map((r) => r.productOrderId)).toEqual(['A1'])
    expect(listOrders({ tab: 'new', search: '9876' }).rows.map((r) => r.productOrderId)).toEqual(['B1'])
    expect(listOrders({ tab: 'new', search: '500ml' }).rows.map((r) => r.productOrderId)).toEqual(['B2'])
    expect(listOrders({ tab: 'new', search: 'O2' }).rows).toHaveLength(2)
    expect(listOrders({ tab: 'new', search: '텀블러 이영희' }).rows).toHaveLength(2)
    expect(listOrders({ tab: 'new', search: '100%' }).rows).toHaveLength(0)
    expect(listOrders({ tab: 'new', products: ['P:200'] }).rows.map((r) => r.productOrderId)).toEqual(['B1', 'B2'])
    expect(listOrders({ tab: 'new', products: ['O:200:7'] }).rows.map((r) => r.productOrderId)).toEqual(['B2'])
    expect(listOrders({ tab: 'new', products: ['P:100', 'O:200:7'] }).rows.map((r) => r.productOrderId)).toEqual(['A1', 'B2'])
  })

  it('computes delivery fee per order, first row flag, receiver differs and overdue', () => {
    insertPo({ id: 'P1', order: 'O1', deliveryFee: 3000, pkgNumber: 'K1', orderer: '홍길동', receiver: '홍길순', dueAt: '2020-01-01T00:00:00.000Z' })
    insertPo({ id: 'P2', order: 'O1', deliveryFee: 3000, pkgNumber: 'K1' })
    insertPo({ id: 'P3', order: 'O1', deliveryFee: 2500, pkgNumber: 'K2' })
    const rows = listOrders({ tab: 'new' }).rows
    expect(rows.map((r) => r.isOrderFirst)).toEqual([true, false, false])
    expect(rows[0].orderDeliveryFee).toBe(5500)
    expect(rows[0].receiverDiffers).toBe(true)
    expect(rows[1].receiverDiffers).toBe(false)
    expect(rows[0].overdue).toBe(true)
    expect(rows[1].overdue).toBe(false)
  })

  it('finds bundle candidates by effective address and skips orders already in the same package', () => {
    insertPo({ id: 'A1', order: 'O1', receiver: '박지성', tel: '010-1111-2222', addr1: '서울 마포구 월드컵로 240', addr2: '1층' })
    insertPo({ id: 'B1', order: 'O2', place: 'OK', receiver: '박지성', tel: '01011112222', addr1: '서울 마포구 월드컵로 240', addr2: '1 층' })
    insertPo({ id: 'C1', order: 'O3', receiver: '박지성', tel: '010-1111-2222', addr1: '부산 해운대구 1', addr2: '' })
    insertPo({ id: 'D1', order: 'O4', status: 'DELIVERING', place: 'OK', receiver: '박지성', tel: '010-1111-2222', addr1: '서울 마포구 월드컵로 240', addr2: '1층' })
    const a = listOrders({ tab: 'new' }).rows.find((r) => r.productOrderId === 'A1')!
    expect(a.bundleWith).toEqual(['O2'])
    const c = listOrders({ tab: 'new' }).rows.find((r) => r.productOrderId === 'C1')!
    expect(c.bundleWith).toEqual([])
    // 앱에서 주소를 바꾸면 바뀐 주소로 다시 계산
    getDb().prepare(`UPDATE order_pii SET override_active=1, override_receiver_name='박지성', override_tel1='010-1111-2222', override_zip='06236', override_addr1='부산 해운대구 1', override_addr2='' WHERE product_order_id='A1'`).run()
    const a2 = listOrders({ tab: 'new' }).rows.find((r) => r.productOrderId === 'A1')!
    expect(a2.bundleWith).toEqual(['O3'])
    expect(a2.addressBadge).toBe('changed')
    // 같은 포장에 이미 묶이면 후보에서 제외
    insertPackage('261124-001', ['A1', 'C1'], { bundled: true })
    const a3 = listOrders({ tab: 'new' }).rows.find((r) => r.productOrderId === 'A1')!
    expect(a3.bundleWith).toEqual([])
    expect(a3.packageNo).toBe('261124-001')
    expect(a3.packageBundled).toBe(true)
  })

  it('returns order detail with amounts, history and packages', () => {
    insertPo({ id: 'P1', order: 'O1', pay: 12000, feeActual: 600, deliveryFee: 3000 })
    insertPo({ id: 'P2', order: 'O1', pay: 8000, feeActual: null, feeEst: 400, deliveryFee: 3000 })
    insertPo({ id: 'Z1', order: 'O9' })
    getDb().prepare(`INSERT INTO order_history(product_order_id, at, kind, text) VALUES('P2','2026-11-21T00:00:00.000Z','status','발주확인')`).run()
    insertPackage('261124-002', ['P1', 'P2'], { exportedAt: '2026-11-22T00:00:00.000Z' })
    getDb().prepare(`INSERT INTO tracking_numbers(package_no, carrier, tracking_no, source, role, received_at) VALUES('261124-002','LOGEN','99887766554','file','use','2026-11-22T05:00:00.000Z')`).run()
    const d = orderDetail('P2')
    expect(d.orderId).toBe('O1')
    expect(d.rows.map((r) => r.productOrderId)).toEqual(['P1', 'P2'])
    expect(d.amounts.paymentAmount).toBe(20000)
    expect(d.amounts.feeTotal).toBe(1000)
    expect(d.amounts.feeEstimated).toBe(true)
    expect(d.amounts.settle).toBe(19000)
    expect(d.amounts.deliveryFee).toBe(3000)
    expect(d.history).toHaveLength(1)
    expect(d.packages[0].packageNo).toBe('261124-002')
    expect(d.packages[0].trackings[0].trackingNo).toBe('99887766554')
    expect(d.rows[0].trackingNo).toBe('99887766554')
    expect(d.address?.current.receiverName).toBe('홍길동')
    expect(d.addressEditable).toBe(true)
    expect(() => orderDetail('없음')).toThrow()
  })

  it('prepares batch actions with eligible/excluded counts', () => {
    insertPo({ id: 'N1', order: 'O1', pay: 1000 })
    insertPo({ id: 'N2', order: 'O2', pay: 2000 })
    insertPo({ id: 'N3', order: 'O3', pay: 3000 })
    insertPo({ id: 'R1', order: 'O4', place: 'OK' })
    insertPo({ id: 'C1', order: 'O5', pay: 7000, claimType: 'CANCEL', claimStatus: 'CANCEL_REQUEST' })
    insertPo({ id: 'C2', order: 'O5', pay: 5000, claimType: 'CANCEL', claimStatus: 'CANCEL_REQUEST' })

    const conf = prepareAction('confirm', ['N1', 'N2', 'R1'])
    expect(conf.eligible).toEqual(['N1', 'N2'])
    expect(conf.excluded.map((e) => e.productOrderId)).toEqual(['R1'])
    expect(conf.remainingNew).toBe(1)

    const delay = prepareAction('delay', ['N1', 'R1', 'C1'])
    expect(delay.eligible.sort()).toEqual(['N1', 'R1'])
    expect(delay.delayDefaultDate > delay.delayMinDate || delay.delayDefaultDate === delay.delayMinDate).toBe(true)

    const cancel = prepareAction('cancelApprove', ['C1', 'C2', 'N1', 'GONE'])
    expect(cancel.eligible).toEqual(['C1', 'C2'])
    expect(cancel.amount).toBe(12000)
    expect(cancel.orderCount).toBe(1)
    expect(cancel.excluded).toHaveLength(2)
  })

  it('lists product filter options with options nested under products', () => {
    getDb().prepare(`INSERT INTO items(item_key, level, naver_name, display_name, created_at) VALUES('P:300','product','네이버 이름','표시 이름', '2026-01-01')`).run()
    insertPo({ id: 'A1', order: 'O1', productId: '300', itemKey: 'O:300:1', level: 'option', option: '빨강', qty: 2, payAt: new Date().toISOString() })
    insertPo({ id: 'A2', order: 'O1', productId: '300', itemKey: 'A:300:9', level: 'addon', name: '포장 상자', payAt: new Date().toISOString() })
    const opts = productOptions()
    expect(opts.map((o) => o.key)).toEqual(['P:300', 'O:300:1', 'A:300:9'])
    expect(opts[0]).toMatchObject({ name: '표시 이름', level: 'product', pendingQty: 3 })
    expect(opts[2]).toMatchObject({ name: '포장 상자', level: 'addon', parentKey: 'P:300' })
  })
})

describe('orders:list shipped default period', () => {
  beforeAll(() => {
    openDb(':memory:')
  })
  it('uses the last 30 days when no period is given, null means all', () => {
    resetOrders()
    insertPo({ id: 'S1', order: 'O1', status: 'DELIVERED', place: 'OK', dispatchedAt: new Date().toISOString() })
    insertPo({ id: 'S2', order: 'O2', status: 'PURCHASE_DECIDED', place: 'OK', dispatchedAt: '2025-01-05T03:00:00.000Z' })
    expect(listOrders({ tab: 'shipped' }).rows.map((r) => r.productOrderId)).toEqual(['S1'])
    expect(listOrders({ tab: 'shipped', from: null, to: null }).rows.map((r) => r.productOrderId)).toEqual(['S1', 'S2'])
    expect(listOrders({ tab: 'shipped' }).tab).toBe('shipped')
  })
})
