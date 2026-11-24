// 수수료 확정·추정 (13장)
import type { Settings } from '@shared/settings'
import { getDb } from '../db'
import { getSettings } from '../services/config'
import { notifyChanged } from '../ipc'

export interface FeeFields {
  paymentCommission?: number | null
  saleCommission?: number | null
  channelCommission?: number | null
  knowledgeShoppingSellingInterlockCommission?: number | null
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * 상세 응답의 확정 수수료 합계. 네 항목이 모두 없으면 null(추정 대상).
 * 결제 직후처럼 값이 전부 0으로 오는 경우도 미확정으로 본다(결제금액이 0원인 주문 제외).
 */
export function actualFee(f: FeeFields, paymentAmount: number): number | null {
  const parts = [f.paymentCommission, f.saleCommission, f.channelCommission, f.knowledgeShoppingSellingInterlockCommission].map(num)
  if (parts.every((p) => p === null)) return null
  const sum = parts.reduce<number>((a, b) => a + (b ?? 0), 0)
  if (sum === 0 && paymentAmount > 0) return null
  return sum
}

/** 유입 경로가 마케팅 링크인지 (판매수수료 0.91% 적용 대상) */
export function isMarketingInflow(inflowPath: string | null | undefined): boolean {
  if (!inflowPath) return false
  return /마케팅|marketing/i.test(inflowPath)
}

/**
 * 추정 수수료 = 결제금액 × (주문관리수수료율 + 판매수수료율 × 1.1)
 * 판매수수료율은 VAT 별도이므로 1.1을 곱한다. 간편 추정이면 총 수수료율 하나만 쓴다.
 */
export function estimateFee(paymentAmount: number, inflowPath: string | null | undefined, sales: Settings['sales'] = getSettings().sales): number {
  if (!paymentAmount || paymentAmount <= 0) return 0
  if (sales.simpleEstimate) return Math.round((paymentAmount * sales.simpleRate) / 100)
  const grade = sales.gradeRates[sales.grade] ?? 0
  const saleRate = isMarketingInflow(inflowPath) ? sales.saleRateMarketing : sales.saleRateNormal
  return Math.round((paymentAmount * (grade + saleRate * 1.1)) / 100)
}

/** 확정값이 없는 상품주문의 fee_estimated를 현재 설정 요율로 다시 계산 (매출·수수료 설정 변경 시 호출) */
export function recomputeEstimatedFees(): number {
  const db = getDb()
  const sales = getSettings().sales
  const rows = db
    .prepare(`SELECT product_order_id, payment_amount, inflow_path, fee_estimated, settlement_amount FROM product_orders WHERE fee_actual IS NULL`)
    .all() as { product_order_id: string; payment_amount: number; inflow_path: string | null; fee_estimated: number | null; settlement_amount: number | null }[]
  const up = db.prepare(`UPDATE product_orders SET fee_estimated = ?, fee_is_estimated = 1, settlement_amount = ? WHERE product_order_id = ?`)
  let changed = 0
  db.transaction(() => {
    for (const r of rows) {
      const fee = estimateFee(r.payment_amount, r.inflow_path, sales)
      const settle = r.payment_amount - fee
      if (fee !== r.fee_estimated || settle !== r.settlement_amount) {
        up.run(fee, settle, r.product_order_id)
        changed++
      }
    }
  })()
  if (changed) notifyChanged('orders')
  return changed
}
