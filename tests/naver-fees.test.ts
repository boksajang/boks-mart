import { beforeAll, describe, expect, it } from 'vitest'
import { getDb, nowIso, openDb } from '../src/main/db'
import { getSettings, updateSettings } from '../src/main/services/config'
import { actualFee, estimateFee, isMarketingInflow, recomputeEstimatedFees } from '../src/main/naver/fees'

describe('naver fees', () => {
  beforeAll(() => {
    openDb(':memory:')
  })

  it('estimates with grade rate + sale rate × 1.1', () => {
    const sales = getSettings().sales
    // 영세 1.947% + 일반 유입 2.73% × 1.1 = 4.95%
    expect(estimateFee(10000, '네이버 쇼핑', sales)).toBe(495)
    // 마케팅 링크 0.91% × 1.1 = 1.001% → 2.948%
    expect(estimateFee(10000, '마케팅 링크', sales)).toBe(295)
    expect(estimateFee(0, null, sales)).toBe(0)
    expect(estimateFee(10000, null, { ...sales, grade: 'general' })).toBe(Math.round(10000 * (3.63 + 2.73 * 1.1) / 100))
    expect(estimateFee(10000, null, { ...sales, simpleEstimate: true, simpleRate: 6 })).toBe(600)
    expect(isMarketingInflow('MARKETING_LINK')).toBe(true)
    expect(isMarketingInflow('검색광고(SA)')).toBe(false)
  })

  it('actual fee = sum of four commissions; absent or all-zero → null', () => {
    expect(actualFee({ paymentCommission: 100, saleCommission: 0, channelCommission: 50, knowledgeShoppingSellingInterlockCommission: 25 }, 5000)).toBe(175)
    expect(actualFee({}, 5000)).toBeNull()
    expect(actualFee({ paymentCommission: 0, channelCommission: 0 }, 5000)).toBeNull()
    expect(actualFee({ paymentCommission: 0 }, 0)).toBe(0)
  })

  it('recomputeEstimatedFees updates only rows without actual fee', () => {
    const db = getDb()
    const now = nowIso()
    const ins = db.prepare(
      `INSERT INTO product_orders(product_order_id, order_id, status, payment_amount, fee_actual, fee_estimated, fee_is_estimated, settlement_amount, first_seen_at, synced_at)
       VALUES (?, 'O', 'PAYED', ?, ?, ?, ?, ?, ?, ?)`
    )
    ins.run('F1', 10000, null, 498, 1, 9502, now, now)
    ins.run('F2', 10000, 300, 498, 0, 9700, now, now)
    updateSettings({ sales: { simpleEstimate: true, simpleRate: 5 } })
    expect(recomputeEstimatedFees()).toBe(1)
    const rows = db.prepare(`SELECT product_order_id, fee_estimated, settlement_amount FROM product_orders ORDER BY product_order_id`).all()
    expect(rows).toEqual([
      { product_order_id: 'F1', fee_estimated: 500, settlement_amount: 9500 },
      { product_order_id: 'F2', fee_estimated: 498, settlement_amount: 9700 }
    ])
    expect(recomputeEstimatedFees()).toBe(0)
  })
})
