// 개인정보 정리·처리 내역 보관 (10장 개인정보·데이터, 12장 개인정보 분리)
// 삭제 대상: 주문자·수취인 이름, 연락처, 주소, 배송메시지 (order_pii 행 + 배송지 변경 기록 + 포장 배송메시지)
// 금액·품목·날짜는 매출용으로 보관한다.
import { getDb, nowIso } from '../db'
import { getSettings } from '../services/config'
import { recordJob } from '../services/jobs'
import { countBackupsOlderThan, deleteBackupsOlderThan } from '../services/backup'
import { notifyChanged } from '../ipc'
import { log } from '../logger'
import type { PurgePreview, PurgeResult } from '@shared/ipc/admin'

export const PII_RETENTION_MIN = 7
export const PII_RETENTION_MAX = 3650

export function clampRetentionDays(days: number): number {
  if (!Number.isFinite(days)) return 90
  return Math.min(PII_RETENTION_MAX, Math.max(PII_RETENTION_MIN, Math.round(days)))
}

function cutoffIso(days: number, now: number): string {
  return new Date(now - days * 86400000).toISOString()
}

/**
 * 개인정보 보관 기준 시각: 발송일(없으면 배송완료·구매확정·마지막 변경),
 * 발송 없이 끝난 취소·반품은 클레임 완료·마지막 변경 시각. 아직 처리 중인 주문은 NULL(대상 아님).
 */
const BASE_AT_SQL = /* sql */ `
  CASE
    WHEN po.dispatched_at IS NOT NULL THEN po.dispatched_at
    WHEN po.status IN ('DELIVERING','DELIVERED','PURCHASE_DECIDED','EXCHANGED','RETURNED')
      THEN COALESCE(po.delivered_at, po.decided_at, po.claim_completed_at, po.last_changed_at)
    WHEN po.status IN ('CANCELED','CANCELED_BY_NOPAYMENT')
      THEN COALESCE(po.claim_completed_at, po.last_changed_at, po.synced_at)
    ELSE NULL
  END`

const TARGET_SQL = /* sql */ `
  SELECT po.product_order_id AS id
  FROM product_orders po
  WHERE (${BASE_AT_SQL}) < @cutoff
    AND (EXISTS (SELECT 1 FROM order_pii p WHERE p.product_order_id = po.product_order_id)
      OR EXISTS (SELECT 1 FROM address_changes a WHERE a.product_order_id = po.product_order_id))`

export function previewPurge(opts: { days?: number; now?: number } = {}): PurgePreview {
  const s = getSettings()
  const days = clampRetentionDays(opts.days ?? s.privacy.piiRetentionDays)
  const now = opts.now ?? Date.now()
  const cutoff = cutoffIso(days, now)
  const db = getDb()
  const orders = (db.prepare(`SELECT COUNT(*) AS n FROM (${TARGET_SQL})`).get({ cutoff }) as { n: number }).n
  const addressChanges = (
    db.prepare(`SELECT COUNT(*) AS n FROM address_changes WHERE product_order_id IN (${TARGET_SQL})`).get({ cutoff }) as { n: number }
  ).n
  const jobDays = s.privacy.jobRetentionDays
  const jobs = (
    db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE started_at < ? AND status <> 'running'`).get(cutoffIso(jobDays, now)) as { n: number }
  ).n
  let backups = 0
  try {
    backups = countBackupsOlderThan(days, now)
  } catch {
    backups = 0
  }
  return { retentionDays: days, cutoff, orders, addressChanges, backups, jobRetentionDays: jobDays, jobs }
}

/** 개인정보 삭제 (트랜잭션). 반환: 상품주문 수, 배송지 변경 기록 수 */
export function purgePii(days: number, now = Date.now()): { orders: number; addressChanges: number } {
  const db = getDb()
  const cutoff = cutoffIso(clampRetentionDays(days), now)
  const at = new Date(now).toISOString()
  return db.transaction(() => {
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS _pii_purge (id TEXT PRIMARY KEY)`)
    db.exec(`DELETE FROM _pii_purge`)
    db.prepare(`INSERT INTO _pii_purge(id) ${TARGET_SQL}`).run({ cutoff })
    const orders = (db.prepare(`SELECT COUNT(*) AS n FROM _pii_purge`).get() as { n: number }).n
    if (!orders) return { orders: 0, addressChanges: 0 }
    db.prepare(`DELETE FROM order_pii WHERE product_order_id IN (SELECT id FROM _pii_purge)`).run()
    const addressChanges = db.prepare(`DELETE FROM address_changes WHERE product_order_id IN (SELECT id FROM _pii_purge)`).run().changes
    db.prepare(`UPDATE product_orders SET pii_deleted_at = ? WHERE product_order_id IN (SELECT id FROM _pii_purge)`).run(at)
    // 송장용 배송메시지: 그 포장의 모든 주문에 개인정보가 더 없을 때만 지운다
    db.prepare(
      `UPDATE packages SET delivery_memo = NULL
       WHERE delivery_memo IS NOT NULL
         AND package_no IN (SELECT pi.package_no FROM package_items pi WHERE pi.product_order_id IN (SELECT id FROM _pii_purge))
         AND NOT EXISTS (
           SELECT 1 FROM package_items pi2 JOIN order_pii p ON p.product_order_id = pi2.product_order_id
           WHERE pi2.package_no = packages.package_no
         )`
    ).run()
    // 주문 이력의 배송지 변경 문구에는 주소가 들어 있을 수 있어 일반 문구로 바꾼다
    db.prepare(
      `UPDATE order_history SET text = '배송지 변경 (보관 기간이 지나 상세 내용 삭제됨)'
       WHERE kind = 'address' AND product_order_id IN (SELECT id FROM _pii_purge)`
    ).run()
    db.exec(`DELETE FROM _pii_purge`)
    return { orders, addressChanges }
  })()
}

/** 보관 기간이 지난 처리 내역(작업 + 건별) 삭제. 진행 중 작업은 남긴다 */
export function purgeOldJobs(days: number, now = Date.now()): number {
  const db = getDb()
  const cutoff = cutoffIso(days, now)
  return db.transaction(() => {
    db.prepare(`DELETE FROM job_items WHERE job_id IN (SELECT job_id FROM jobs WHERE started_at < ? AND status <> 'running')`).run(cutoff)
    return db.prepare(`DELETE FROM jobs WHERE started_at < ? AND status <> 'running'`).run(cutoff).changes
  })()
}

/**
 * 개인정보·처리 내역·오래된 백업 정리 한 번 실행.
 * manual이면 결과가 0건이어도 처리 내역에 남기고, 자동이면 지운 것이 있을 때만 남긴다.
 */
export function runRetention(mode: 'auto' | 'manual', now = Date.now()): PurgeResult {
  const s = getSettings()
  const days = clampRetentionDays(s.privacy.piiRetentionDays)
  const pii = purgePii(days, now)
  const jobs = purgeOldJobs(s.privacy.jobRetentionDays, now)
  let backups = 0
  try {
    backups = deleteBackupsOlderThan(days, now)
  } catch (e) {
    log.warn('보관 기간 지난 백업 삭제 실패', (e as Error).message)
  }
  let jobId: number | null = null
  const any = pii.orders + pii.addressChanges + jobs + backups > 0
  if (mode === 'manual' || any) {
    const parts = [`상품주문 ${pii.orders.toLocaleString()}건`]
    if (pii.addressChanges) parts.push(`배송지 변경 기록 ${pii.addressChanges.toLocaleString()}건`)
    if (backups) parts.push(`오래된 백업 ${backups}개`)
    if (jobs) parts.push(`처리 내역 ${jobs.toLocaleString()}건`)
    const memo = `${mode === 'manual' ? '개인정보 지금 정리' : '개인정보 자동 정리'}: ${parts.join(', ')} (보관 ${days}일)`
    jobId = recordJob('PII_PURGE', memo, {
      total: pii.orders,
      success: pii.orders,
      meta: { mode, retentionDays: days, jobRetentionDays: s.privacy.jobRetentionDays, ...pii, jobs, backups, at: nowIso() }
    })
  }
  if (pii.orders) notifyChanged('orders', 'packages')
  if (jobs) notifyChanged('jobs')
  return { ...pii, jobs, backups, jobId }
}
