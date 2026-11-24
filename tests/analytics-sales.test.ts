import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb, openDb, type DB } from '../src/main/db'
import {
  aggregateSales,
  changePct,
  dashboard,
  periodRanges,
  prevMonthSpan,
  salesTotals,
  statsDaily,
  statsItems,
  statsMonthly,
  topProducts,
  weekStartOf,
  type SalesConfig
} from '../src/main/analytics/sales'
import { insertItem, insertPo, kst, resetTables } from './analytics-fixtures'

const EMPTY_BADGES = { newOrders: 0, cancelRequests: 0, readyToShip: 0, readyBoxes: 0, delayRisk: 0, trackingFixPending: 0, addressConflicts: 0 }

let db: DB
beforeAll(() => {
  openDb(':memory:')
  db = getDb()
})
beforeEach(() => resetTables(db))

const day = (ymd: string) => ({ from: ymd, to: ymd, basis: 'payment' as const })

describe('매출 집계 규칙', () => {
  it('취소완료·미결제취소·반품완료는 매출에서 빼고 취소·반품 열로 센다', () => {
    insertPo(db, { id: 'A1', order: 'A', pay: 10000, feeEst: 500 })
    insertPo(db, { id: 'B1', order: 'B', status: 'CANCELED', pay: 0, initPay: 8000 })
    insertPo(db, { id: 'C1', order: 'C', status: 'RETURNED', pay: 7000 })
    insertPo(db, { id: 'D1', order: 'D', status: 'CANCELED_BY_NOPAYMENT', pay: 5000 })
    insertPo(db, { id: 'E1', order: 'E', status: 'PAYMENT_WAITING', pay: 9000 })
    const t = salesTotals(db, day('2026-11-20'), false)
    expect(t.orders).toBe(1)
    expect(t.productOrders).toBe(1)
    expect(t.payment).toBe(10000)
    expect(t.fee).toBe(500)
    expect(t.revenue).toBe(9500)
    expect(t.canceledCount).toBe(3)
    expect(t.canceledAmount).toBe(8000 + 7000 + 5000)
  })

  it('부분 취소는 남은 금액만 매출로 잡고, 빠진 금액은 취소·반품에 넣는다', () => {
    insertPo(db, { id: 'A1', order: 'A', qty: 2, initQty: 3, pay: 20000, initPay: 30000, feeActual: 1000 })
    const t = salesTotals(db, day('2026-11-20'), false)
    expect(t.payment).toBe(20000)
    expect(t.quantity).toBe(2)
    expect(t.revenue).toBe(19000)
    expect(t.canceledCount).toBe(1)
    expect(t.canceledAmount).toBe(10000)
    expect(t.estimated).toBe(false)
  })

  it('수수료: 확정 우선, 없으면 추정 — 추정분이 있으면 estimated', () => {
    insertPo(db, { id: 'A1', order: 'A', pay: 10000, feeActual: 400, feeEst: 500 })
    insertPo(db, { id: 'A2', order: 'A', pay: 10000, feeActual: null, feeEst: 498 })
    const t = salesTotals(db, day('2026-11-20'), false)
    expect(t.feeConfirmed).toBe(400)
    expect(t.feeEstimated).toBe(498)
    expect(t.fee).toBe(898)
    expect(t.estimated).toBe(true)
    expect(t.orders).toBe(1)
    expect(t.productOrders).toBe(2)
  })

  it('배송비는 묶음배송 그룹(없으면 주문번호)당 한 번만 센다', () => {
    // 같은 주문 2행, 같은 묶음배송 금액 3000이 행마다 들어 있음
    insertPo(db, { id: 'A1', order: 'A', pay: 10000, deliveryFee: 3000, pkg: 'PK1', feeEst: 0 })
    insertPo(db, { id: 'A2', order: 'A', pay: 5000, deliveryFee: 3000, pkg: 'PK1', feeEst: 0 })
    // 묶음번호 없는 주문 2행
    insertPo(db, { id: 'B1', order: 'B', pay: 4000, deliveryFee: 2500, feeEst: 0 })
    insertPo(db, { id: 'B2', order: 'B', pay: 4000, deliveryFee: 2500, feeEst: 0 })
    // 취소된 그룹의 배송비는 넣지 않음
    insertPo(db, { id: 'C1', order: 'C', status: 'CANCELED', pay: 0, deliveryFee: 3000, feeEst: 0 })
    const off = salesTotals(db, day('2026-11-20'), false)
    expect(off.shipping).toBe(5500)
    expect(off.revenue).toBe(23000)
    const on = salesTotals(db, day('2026-11-20'), true)
    expect(on.revenue).toBe(23000 + 5500)
  })

  it('기준일 전환: 결제일 / 발송일', () => {
    insertPo(db, { id: 'A1', order: 'A', payAt: kst('2026-11-19', '23:30'), dispatchedAt: kst('2026-11-21', '10:00'), pay: 10000, feeEst: 0 })
    insertPo(db, { id: 'B1', order: 'B', payAt: kst('2026-11-20', '00:10'), dispatchedAt: null, pay: 7000, feeEst: 0 })
    expect(salesTotals(db, day('2026-11-19'), false).payment).toBe(10000)
    expect(salesTotals(db, day('2026-11-20'), false).payment).toBe(7000)
    const d = salesTotals(db, { from: '2026-11-19', to: '2026-11-21', basis: 'dispatch' }, false)
    expect(d.payment).toBe(10000)
    expect(salesTotals(db, { from: '2026-11-21', to: '2026-11-21', basis: 'dispatch' }, false).orders).toBe(1)
  })

  it('KST 자정 경계: UTC 15시 이후는 다음 날', () => {
    insertPo(db, { id: 'A1', order: 'A', payAt: '2026-11-19T15:00:00.000Z', pay: 1000, feeEst: 0 })
    const m = aggregateSales(db, { from: '2026-11-19', to: '2026-11-20', basis: 'payment' }, 'day', false)
    expect(m.get('2026-11-20')?.payment).toBe(1000)
    expect(m.has('2026-11-19')).toBe(false)
  })

  it('상품 필터', () => {
    insertPo(db, { id: 'A1', order: 'A', productId: '1', pay: 1000, feeEst: 0 })
    insertPo(db, { id: 'B1', order: 'B', productId: '2', pay: 2000, feeEst: 0 })
    expect(salesTotals(db, { ...day('2026-11-20'), productKeys: ['P:2'] }, false).payment).toBe(2000)
  })

  it('클레임 진행 중은 매출에 포함하고 따로 센다', () => {
    insertPo(db, { id: 'A1', order: 'A', claimStatus: 'CANCEL_REQUEST', pay: 1000, feeEst: 0 })
    insertPo(db, { id: 'B1', order: 'B', status: 'DELIVERED', claimStatus: 'RETURN_REQUEST', pay: 2000, feeEst: 0 })
    const t = salesTotals(db, day('2026-11-20'), false)
    expect(t.payment).toBe(3000)
    expect(t.claimInProgress).toBe(2)
  })
})

describe('기간 계산', () => {
  it('주 시작 요일', () => {
    // 2026-11-24 = 화요일
    expect(weekStartOf('2026-11-24', 'mon')).toBe('2026-11-23')
    expect(weekStartOf('2026-11-24', 'sun')).toBe('2026-11-22')
    expect(weekStartOf('2026-11-22', 'mon')).toBe('2026-11-16')
    expect(weekStartOf('2026-11-22', 'sun')).toBe('2026-11-22')
  })

  it('전기 같은 기간', () => {
    const r = periodRanges('2026-11-24', 'mon')
    expect(r.today).toEqual({ from: '2026-11-24', to: '2026-11-24', prevFrom: '2026-11-23', prevTo: '2026-11-23' })
    expect(r.week).toEqual({ from: '2026-11-23', to: '2026-11-24', prevFrom: '2026-11-16', prevTo: '2026-11-17' })
    expect(r.month).toEqual({ from: '2026-11-01', to: '2026-11-24', prevFrom: '2026-10-01', prevTo: '2026-10-24' })
    // 3월 30일 → 2월은 말일까지만
    expect(periodRanges('2026-03-30', 'mon').month).toMatchObject({ prevFrom: '2026-02-01', prevTo: '2026-02-28' })
    expect(prevMonthSpan('2026-03-01', '2026-03-31')).toEqual(['2026-02-01', '2026-02-28'])
    expect(prevMonthSpan('2026-05-01', '2026-05-31')).toEqual(['2026-04-01', '2026-04-30'])
    expect(prevMonthSpan('2026-01-10', '2026-01-20')).toEqual(['2025-12-10', '2025-12-20'])
  })

  it('증감률', () => {
    expect(changePct(150, 100)).toBe(50)
    expect(changePct(50, 100)).toBe(-50)
    expect(changePct(100, 0)).toBeNull()
  })
})

const cfg: SalesConfig = { basis: 'payment', includeShipping: false, weekStart: 'mon', today: '2026-11-24' }

describe('대시보드', () => {
  it('금일·주·월 카드와 전기 대비', () => {
    insertPo(db, { id: 'T1', order: 'T', payAt: kst('2026-11-24'), pay: 20000, feeEst: 1000 })
    insertPo(db, { id: 'Y1', order: 'Y', payAt: kst('2026-11-23'), pay: 10000, feeEst: 500 })
    insertPo(db, { id: 'W1', order: 'W', payAt: kst('2026-11-17'), pay: 5000, feeActual: 250 })
    insertPo(db, { id: 'M1', order: 'M', payAt: kst('2026-10-20'), pay: 40000, feeActual: 2000 })
    insertPo(db, { id: 'M2', order: 'M2', payAt: kst('2026-10-28'), pay: 99999, feeActual: 0 }) // 지난달 같은 기간 밖
    const d = dashboard(db, { date: '2026-11-24', dailyDays: 14, months: 12 }, cfg, EMPTY_BADGES)
    expect(d.periods.today.current.revenue).toBe(19000)
    expect(d.periods.today.prev.revenue).toBe(9500)
    expect(d.periods.today.changePct).toBe(100)
    expect(d.periods.today.current.estimated).toBe(true)
    expect(d.periods.week.current.revenue).toBe(28500)
    expect(d.periods.week.prev.revenue).toBe(4750)
    expect(d.periods.month.current.revenue).toBe(28500 + 4750)
    expect(d.periods.month.prev.revenue).toBe(38000)

    expect(d.daily).toHaveLength(14)
    expect(d.daily[13]).toMatchObject({ key: '2026-11-24', revenue: 19000, partial: true, orders: 1 })
    expect(d.daily[12]).toMatchObject({ key: '2026-11-23', partial: false })
    expect(d.monthly).toHaveLength(12)
    expect(d.monthly[11]).toMatchObject({ key: '2026-11', partial: true })
    expect(d.monthly[10]).toMatchObject({ key: '2026-10', revenue: 38000 + 99999, partial: false })
  })

  it('TOP 상품: 상품 단위로 묶고(옵션 합산) 추가상품은 따로, 수량순', () => {
    insertItem(db, { key: 'P:1', level: 'product', name: '네이버 상품1', display: '사과' })
    insertPo(db, { id: 'A1', order: 'A', productId: '1', level: 'option', itemKey: 'O:1:a', qty: 2, pay: 2000, payAt: kst('2026-11-24') })
    insertPo(db, { id: 'A2', order: 'A', productId: '1', level: 'option', itemKey: 'O:1:b', qty: 3, pay: 3000, payAt: kst('2026-11-24') })
    insertPo(db, { id: 'A3', order: 'A', productId: '1', level: 'addon', itemKey: 'A:1:x', productName: '선물포장', qty: 1, pay: 500, payAt: kst('2026-11-24') })
    insertPo(db, { id: 'B1', order: 'B', productId: '2', productName: '배', qty: 4, pay: 8000, payAt: kst('2026-11-24') })
    insertPo(db, { id: 'C1', order: 'C', productId: '3', productName: '감', status: 'CANCELED', qty: 9, pay: 0, payAt: kst('2026-11-24') })
    const top = topProducts(db, { from: '2026-11-24', to: '2026-11-24', basis: 'payment' })
    expect(top.map((t) => [t.name, t.quantity, t.payment, t.addon])).toEqual([
      ['사과', 5, 5000, false],
      ['배', 4, 8000, false],
      ['선물포장', 1, 500, true]
    ])
  })
})

describe('현황 일자별·월별', () => {
  it('일자별: 빈 날짜도 채우고 합계는 주문번호 중복 없이', () => {
    insertPo(db, { id: 'A1', order: 'A', payAt: kst('2026-11-02'), pay: 1000, feeEst: 0 })
    insertPo(db, { id: 'A2', order: 'A', payAt: kst('2026-11-02'), pay: 1000, feeEst: 0 })
    insertPo(db, { id: 'B1', order: 'B', payAt: kst('2026-11-04'), pay: 3000, feeEst: 0 })
    const r = statsDaily(db, { from: '2026-11-01', to: '2026-11-05', basis: 'payment' }, { includeShipping: false })
    expect(r.rows.map((x) => x.key)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'])
    expect(r.rows[1]).toMatchObject({ orders: 1, productOrders: 2, payment: 2000 })
    expect(r.rows[2].payment).toBe(0)
    expect(r.total).toMatchObject({ orders: 2, productOrders: 3, payment: 5000 })
  })

  it('월별: 영업일수·일평균·전월 대비(현재 월은 같은 날짜까지)', () => {
    insertPo(db, { id: 'O1', order: 'O1', payAt: kst('2026-10-05'), pay: 10000, feeEst: 0 })
    insertPo(db, { id: 'O2', order: 'O2', payAt: kst('2026-10-30'), pay: 50000, feeEst: 0 }) // 11/24 이후 날짜 → 11월 비교에서 빠짐
    insertPo(db, { id: 'N1', order: 'N1', payAt: kst('2026-11-03'), pay: 12000, feeEst: 0 })
    insertPo(db, { id: 'N2', order: 'N2', payAt: kst('2026-11-03'), pay: 6000, feeEst: 0 })
    insertPo(db, { id: 'N3', order: 'N3', payAt: kst('2026-11-20'), pay: 6000, feeEst: 0 })
    const r = statsMonthly(db, { from: '2026-10-01', to: '2026-11-24', basis: 'payment' }, { includeShipping: false, today: '2026-11-24' })
    expect(r.rows.map((x) => x.key)).toEqual(['2026-10', '2026-11'])
    const [oct, nov] = r.rows
    expect(oct).toMatchObject({ revenue: 60000, businessDays: 2, elapsedDays: 31, partial: false, dailyAvgRevenue: Math.round(60000 / 31) })
    expect(nov).toMatchObject({ revenue: 24000, businessDays: 2, elapsedDays: 24, partial: true, prevRevenue: 10000, dailyAvgRevenue: 1000 })
    expect(nov.changePct).toBeCloseTo(140)
    expect(r.total.revenue).toBe(84000)
  })
})

describe('현황 품목별 트리', () => {
  it('상품 > 옵션·추가상품, 상품명이 바뀌어도 상품번호로 묶음, 비중·평균가', () => {
    insertItem(db, { key: 'P:1', level: 'product', name: '새 이름 티셔츠', display: '티셔츠' })
    insertItem(db, { key: 'O:1:1', level: 'option', parent: 'P:1', name: '블랙 / L' })
    insertItem(db, { key: 'O:1:2', level: 'option', parent: 'P:1', name: '화이트 / M', display: '흰 M' })
    insertItem(db, { key: 'A:1:9', level: 'addon', parent: 'P:1', name: '선물 포장' })
    insertPo(db, { id: 'A1', order: 'A', productId: '1', level: 'option', itemKey: 'O:1:1', productName: '옛 이름 티셔츠', qty: 2, pay: 20000, feeEst: 1000 })
    insertPo(db, { id: 'B1', order: 'B', productId: '1', level: 'option', itemKey: 'O:1:2', productName: '새 이름 티셔츠', qty: 1, pay: 10000, feeActual: 500 })
    insertPo(db, { id: 'B2', order: 'B', productId: '1', level: 'addon', itemKey: 'A:1:9', productName: '선물 포장', qty: 1, pay: 2000, feeActual: 100 })
    insertPo(db, { id: 'C1', order: 'C', productId: '1', level: 'option', itemKey: 'O:1:1', status: 'RETURNED', qty: 1, pay: 10000 })
    insertPo(db, { id: 'D1', order: 'D', productId: '2', productName: '양말', qty: 4, pay: 8000, feeActual: 400 })

    const r = statsItems(db, { from: '2026-11-20', to: '2026-11-20', basis: 'payment' })
    expect(r.rows.map((x) => x.name)).toEqual(['티셔츠', '양말'])
    const [shirt, socks] = r.rows
    expect(shirt).toMatchObject({ orders: 2, quantity: 4, payment: 32000, fee: 1600, revenue: 30400, canceledQty: 1, estimated: true, avgPrice: 8000 })
    expect(shirt.children?.map((c) => [c.name, c.level, c.quantity, c.revenue])).toEqual([
      ['블랙 / L', 'option', 2, 19000],
      ['흰 M', 'option', 1, 9500],
      ['선물 포장', 'addon', 1, 1900]
    ])
    expect(shirt.children?.[0].canceledQty).toBe(1)
    expect(socks.children).toBeUndefined()
    expect(r.total).toMatchObject({ orders: 3, quantity: 8, payment: 40000, revenue: 38000 })
    expect(shirt.share + socks.share).toBeCloseTo(100)
    expect(socks.share).toBeCloseTo((7600 / 38000) * 100)
  })

  it('단일상품 + 추가상품이면 기본 상품 행을 함께 둔다', () => {
    insertPo(db, { id: 'A1', order: 'A', productId: '5', productName: '머그컵', qty: 1, pay: 9000, feeEst: 0 })
    insertPo(db, { id: 'A2', order: 'A', productId: '5', level: 'addon', itemKey: 'A:5:1', productName: '컵받침', qty: 1, pay: 1000, feeEst: 0 })
    const r = statsItems(db, { from: '2026-11-20', to: '2026-11-20', basis: 'payment' })
    expect(r.rows[0].name).toBe('머그컵')
    expect(r.rows[0].children?.map((c) => [c.name, c.level])).toEqual([
      ['기본 상품', 'base'],
      ['컵받침', 'addon']
    ])
  })
})
