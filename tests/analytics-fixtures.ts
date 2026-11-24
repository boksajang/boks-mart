// 분석 테스트 공용 픽스처 — product_orders / items 삽입 헬퍼
import type { DB } from '../src/main/db'

export interface PoFixture {
  id: string
  order: string
  status?: string
  claimStatus?: string | null
  placeOrder?: string
  /** 결제 시각 ISO (UTC) */
  payAt?: string | null
  dispatchedAt?: string | null
  qty?: number
  initQty?: number | null
  productAmount?: number
  sellerDiscount?: number
  pay?: number
  initPay?: number | null
  deliveryFee?: number
  pkg?: string | null
  feeActual?: number | null
  feeEst?: number | null
  productId?: string
  itemKey?: string
  level?: 'single' | 'option' | 'addon'
  productName?: string
  optionName?: string | null
}

/** KST 날짜·시각 → UTC ISO */
export function kst(ymd: string, hm = '12:00'): string {
  return new Date(`${ymd}T${hm}:00.000+09:00`).toISOString()
}

export function insertPo(db: DB, f: PoFixture): void {
  const now = new Date().toISOString()
  const pid = f.productId ?? '100'
  const level = f.level ?? 'single'
  db.prepare(
    `INSERT INTO product_orders(
      product_order_id, order_id, status, claim_status, place_order_status, payment_at, dispatched_at,
      quantity, initial_quantity, product_amount, seller_discount_amount, payment_amount, initial_payment_amount,
      delivery_fee, naver_package_number, fee_actual, fee_estimated, fee_is_estimated,
      product_id, item_key, item_level, product_name, option_name, first_seen_at, synced_at)
     VALUES (?,?,?,?,?,?,?, ?,?,?,?,?,?, ?,?,?,?,?, ?,?,?,?,?, ?,?)`
  ).run(
    f.id,
    f.order,
    f.status ?? 'PAYED',
    f.claimStatus ?? null,
    f.placeOrder ?? 'OK',
    f.payAt === undefined ? kst('2026-11-20') : f.payAt,
    f.dispatchedAt ?? null,
    f.qty ?? 1,
    f.initQty ?? null,
    f.productAmount ?? f.pay ?? 10000,
    f.sellerDiscount ?? 0,
    f.pay ?? 10000,
    f.initPay ?? null,
    f.deliveryFee ?? 0,
    f.pkg ?? null,
    f.feeActual ?? null,
    f.feeEst === undefined ? 500 : f.feeEst,
    f.feeActual == null ? 1 : 0,
    pid,
    f.itemKey ?? (level === 'single' ? `P:${pid}` : `${level === 'option' ? 'O' : 'A'}:${pid}:${f.id}`),
    level,
    f.productName ?? '상품',
    f.optionName ?? null,
    now,
    now
  )
}

export function insertItem(
  db: DB,
  it: { key: string; level: 'product' | 'option' | 'addon'; parent?: string | null; name: string; display?: string | null; label?: string | null; pick?: number | null; active?: boolean; productId?: string }
): void {
  db.prepare(
    `INSERT INTO items(item_key, level, parent_key, naver_product_id, naver_name, display_name, label_name, pick_order, active, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  ).run(it.key, it.level, it.parent ?? null, it.productId ?? null, it.name, it.display ?? null, it.label ?? null, it.pick ?? null, it.active === false ? 0 : 1, new Date().toISOString())
}

export function resetTables(db: DB): void {
  db.exec(`DELETE FROM job_items; DELETE FROM jobs; DELETE FROM order_pii; DELETE FROM product_orders; DELETE FROM item_name_history; DELETE FROM items;`)
}
