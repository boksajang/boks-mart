// 배지·처리 대기 숫자 — 수집·처리 후 refreshBadges()로 화면에 방송한다.
import { getDb } from '../db'
import { emit, notifyChanged } from '../ipc'
import { log } from '../logger'
import { getSettings } from './config'
import { addBusinessDays } from '@shared/format'
import type { BadgeCounts, DataScope } from '@shared/ipc'

export function computeBadges(): BadgeCounts {
  const db = getDb()
  const one = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).get(...p) as T

  const newOrders = one<{ n: number }>(`SELECT COUNT(*) n FROM v_orders WHERE ui_status = 'NEW'`).n
  const cancelRequests = one<{ n: number }>(`SELECT COUNT(*) n FROM product_orders WHERE claim_status = 'CANCEL_REQUEST' AND status NOT IN ('CANCELED','RETURNED')`).n
  const ready = one<{ n: number }>(`SELECT COUNT(*) n FROM v_orders WHERE ui_status = 'READY'`).n

  // 박스 수: 활성 포장 그룹이 있으면 그 박스수량, 없으면 주문번호당 1
  const boxes = one<{ n: number | null }>(
    `WITH r AS (SELECT product_order_id, order_id FROM v_orders WHERE ui_status = 'READY'),
          pk AS (
            SELECT DISTINCT a.package_no FROM v_active_package_items a JOIN r ON r.product_order_id = a.product_order_id
          ),
          loose AS (
            SELECT DISTINCT r.order_id FROM r
            WHERE NOT EXISTS (SELECT 1 FROM v_active_package_items a WHERE a.product_order_id = r.product_order_id)
          )
     SELECT (SELECT COALESCE(SUM(p.box_qty), 0) FROM packages p JOIN pk ON pk.package_no = p.package_no)
          + (SELECT COUNT(*) FROM loose) AS n`
  ).n

  const warnDays = getSettings().shipping.delayWarnBusinessDays
  const now = Date.now()
  const pending = db
    .prepare(`SELECT payment_at, dispatch_due_at, delay_due_at FROM v_orders WHERE ui_status IN ('NEW','READY') AND payment_at IS NOT NULL`)
    .all() as { payment_at: string; dispatch_due_at: string | null; delay_due_at: string | null }[]
  let delayRisk = 0
  for (const r of pending) {
    if (isDelayRisk(r.payment_at, r.delay_due_at, warnDays, now)) delayRisk++
  }

  const trackingFixPending = one<{ n: number }>(`SELECT COUNT(*) n FROM tracking_fix_queue WHERE done_at IS NULL`).n
  const addressConflicts = one<{ n: number }>(
    `SELECT COUNT(*) n FROM product_orders WHERE address_conflict = 1 AND status = 'PAYED'`
  ).n

  return { newOrders, cancelRequests, readyToShip: ready, readyBoxes: boxes ?? 0, delayRisk, trackingFixPending, addressConflicts }
}

/** 발송 지연 위험: 결제 후 n영업일 경과 + 미발송 (발송지연 처리로 예정일이 지정됐으면 그 날짜 기준) */
export function isDelayRisk(paymentAt: string, delayDueAt: string | null, warnDays: number, now = Date.now()): boolean {
  if (delayDueAt) return new Date(delayDueAt).getTime() < now
  return addBusinessDays(paymentAt, warnDays).getTime() < now
}

export function refreshBadges(): BadgeCounts {
  const b = computeBadges()
  emit('badges', b)
  return b
}

/** 데이터 변경 알림 + 배지 갱신 — 처리(발주확인·발송·송장 등) 뒤에 쓴다. 배지 계산 실패는 기록만 하고 넘어간다 */
export function changedWithBadges(...scopes: DataScope[]): void {
  notifyChanged(...scopes)
  try {
    refreshBadges()
  } catch (e) {
    log.warn('배지 갱신 실패', (e as Error).message)
  }
}
