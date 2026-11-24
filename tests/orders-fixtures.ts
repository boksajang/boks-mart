// 주문 테스트 공용 픽스처 — 메모리 DB에 상품주문·개인정보·포장을 직접 넣는다
import { getDb, nowIso } from '../src/main/db'

export interface PoFixture {
  id: string
  order: string
  status?: string
  place?: string | null
  claimType?: string | null
  claimStatus?: string | null
  claimAt?: string | null
  payAt?: string
  dueAt?: string | null
  dispatchedAt?: string | null
  productId?: string
  itemKey?: string
  level?: 'single' | 'option' | 'addon'
  name?: string
  option?: string | null
  qty?: number
  pay?: number
  deliveryFee?: number
  pkgNumber?: string | null
  feeActual?: number | null
  feeEst?: number | null
  deliveryCompany?: string | null
  trackingNo?: string | null
  orderer?: string
  receiver?: string
  tel?: string
  zip?: string
  addr1?: string
  addr2?: string
  memo?: string
  noPii?: boolean
}

export function insertPo(f: PoFixture): void {
  const db = getDb()
  const now = nowIso()
  const productId = f.productId ?? '100'
  db.prepare(
    `INSERT INTO product_orders(product_order_id, order_id, status, place_order_status, claim_type, claim_status, claim_requested_at,
       payment_at, dispatch_due_at, dispatched_at, product_id, item_key, item_level, product_name, option_name, quantity,
       product_amount, payment_amount, delivery_fee, naver_package_number, fee_actual, fee_estimated, delivery_company, tracking_no,
       first_seen_at, synced_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    f.id,
    f.order,
    f.status ?? 'PAYED',
    f.place === undefined ? 'NOT_YET' : f.place,
    f.claimType ?? null,
    f.claimStatus ?? null,
    f.claimAt ?? null,
    f.payAt ?? '2026-11-20T01:00:00.000Z',
    f.dueAt ?? null,
    f.dispatchedAt ?? null,
    productId,
    f.itemKey ?? `P:${productId}`,
    f.level ?? 'single',
    f.name ?? '상품A',
    f.option ?? null,
    f.qty ?? 1,
    f.pay ?? 10000,
    f.pay ?? 10000,
    f.deliveryFee ?? 0,
    f.pkgNumber ?? null,
    f.feeActual ?? null,
    f.feeEst ?? 500,
    f.deliveryCompany ?? null,
    f.trackingNo ?? null,
    now,
    now
  )
  if (!f.noPii) {
    db.prepare(
      `INSERT INTO order_pii(product_order_id, orderer_name, orderer_tel, receiver_name, receiver_tel1, zip, addr1, addr2, delivery_memo)
       VALUES(?,?,?,?,?,?,?,?,?)`
    ).run(f.id, f.orderer ?? '홍길동', f.tel ?? '010-1234-5678', f.receiver ?? f.orderer ?? '홍길동', f.tel ?? '010-1234-5678', f.zip ?? '06236', f.addr1 ?? '서울 강남구 테헤란로 1', f.addr2 ?? '101호', f.memo ?? '문 앞')
  }
}

export function insertPackage(no: string, members: string[], opts: { exportedAt?: string | null; bundled?: boolean; boxQty?: number; status?: string } = {}): void {
  const db = getDb()
  db.prepare(`INSERT INTO packages(package_no, created_at, status, box_qty, bundled, exported_at) VALUES(?,?,?,?,?,?)`).run(
    no,
    nowIso(),
    opts.status ?? (opts.exportedAt ? 'exported' : 'draft'),
    opts.boxQty ?? 1,
    opts.bundled ? 1 : 0,
    opts.exportedAt ?? null
  )
  for (const m of members) db.prepare(`INSERT INTO package_items(package_no, product_order_id) VALUES(?,?)`).run(no, m)
}

export function resetOrders(): void {
  const db = getDb()
  db.exec(`DELETE FROM package_items; DELETE FROM packages; DELETE FROM tracking_numbers; DELETE FROM address_changes; DELETE FROM order_history;
           DELETE FROM job_items; DELETE FROM jobs; DELETE FROM order_pii; DELETE FROM product_orders; DELETE FROM items;`)
}
