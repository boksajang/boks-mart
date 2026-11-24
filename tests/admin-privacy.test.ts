// 개인정보 정리·처리 내역 보관
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { closeDb, getDb, nowIso, openDb } from '../src/main/db'
import { invalidateSettings, updateSettings } from '../src/main/services/config'
import { setBackupEnvForTest } from '../src/main/services/backup'
import { previewPurge, purgeOldJobs, runRetention } from '../src/main/admin/privacy'

const ROOT = path.resolve(__dirname, '..', '.dev', 'test-output', 'admin', 'privacy')
const DAY = 86400000
const NOW = Date.parse('2026-11-24T03:00:00.000Z')
const ago = (d: number) => new Date(NOW - d * DAY).toISOString()

function addOrder(id: string, f: { status: string; dispatched?: number; delivered?: number; changed?: number; payment?: number }): void {
  const now = nowIso()
  getDb()
    .prepare(
      `INSERT INTO product_orders(product_order_id, order_id, status, quantity, first_seen_at, synced_at, payment_at, dispatched_at, delivered_at, last_changed_at, product_name, payment_amount)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, '상품', 10000)`
    )
    .run(
      id,
      `O-${id}`,
      f.status,
      now,
      now,
      ago(f.payment ?? 300),
      f.dispatched === undefined ? null : ago(f.dispatched),
      f.delivered === undefined ? null : ago(f.delivered),
      f.changed === undefined ? null : ago(f.changed)
    )
  getDb().prepare(`INSERT INTO order_pii(product_order_id, orderer_name, receiver_name, receiver_tel1, addr1, delivery_memo) VALUES (?, '주문자', '수취인', '010-0000-0000', '서울시', '문 앞')`).run(id)
}

const piiIds = () => (getDb().prepare(`SELECT product_order_id id FROM order_pii ORDER BY 1`).all() as { id: string }[]).map((r) => r.id)

beforeAll(() => {
  const appDir = path.join(ROOT, 'app')
  fs.rmSync(appDir, { recursive: true, force: true })
  const dataDir = path.join(appDir, 'data')
  const env = { appDir, dataDir, db: path.join(dataDir, 'app.db'), config: path.join(dataDir, 'config.json'), backupDir: path.join(dataDir, 'backup'), tempDir: path.join(dataDir, 'temp') }
  for (const d of [dataDir, env.backupDir, env.tempDir]) fs.mkdirSync(d, { recursive: true })
  setBackupEnvForTest(env)
  closeDb()
  openDb(env.db)
  invalidateSettings()

  addOrder('A', { status: 'DELIVERED', dispatched: 100 }) // 발송 100일 전 → 대상
  addOrder('B', { status: 'DELIVERING', dispatched: 10 }) // 발송 10일 전 → 보관
  addOrder('C', { status: 'CANCELED', changed: 200 }) // 발송 없이 취소, 200일 전 → 대상
  addOrder('D', { status: 'PAYED', payment: 400 }) // 아직 미발송 → 보관
  addOrder('E', { status: 'PURCHASE_DECIDED', delivered: 120 }) // 발송일 없음, 배송완료 120일 전 → 대상
  addOrder('F', { status: 'CANCELED', changed: 30 }) // 최근 취소 → 보관

  const db = getDb()
  db.prepare(`INSERT INTO address_changes(product_order_id, before, after, reason, changed_at) VALUES ('A', '{"addr1":"옛 주소"}', '{"addr1":"새 주소"}', '고객 요청', ?)`).run(ago(105))
  db.prepare(`INSERT INTO address_changes(product_order_id, before, after, reason, changed_at) VALUES ('B', '{}', '{}', NULL, ?)`).run(ago(12))
  db.prepare(`INSERT INTO order_history(product_order_id, at, kind, text) VALUES ('A', ?, 'address', '배송지 변경: 서울시 → 부산시')`).run(ago(105))
  db.prepare(`INSERT INTO order_history(product_order_id, at, kind, text) VALUES ('A', ?, 'status', '발송처리')`).run(ago(100))
  db.prepare(`INSERT INTO packages(package_no, created_at, delivery_memo) VALUES ('P1', ?, '경비실')`).run(ago(101))
  db.prepare(`INSERT INTO package_items(package_no, product_order_id) VALUES ('P1', 'A')`).run()
  db.prepare(`INSERT INTO packages(package_no, created_at, delivery_memo) VALUES ('P2', ?, '문 앞')`).run(ago(101))
  db.prepare(`INSERT INTO package_items(package_no, product_order_id) VALUES ('P2', 'E'), ('P2', 'B')`).run()

  // 처리 내역: 400일 전(삭제), 100일 전(1년 보관이면 유지)
  const insJob = db.prepare(`INSERT INTO jobs(type, status, started_at, finished_at, total, success) VALUES ('CONFIRM', 'done', ?, ?, 1, 1)`)
  const old = Number(insJob.run(ago(400), ago(400)).lastInsertRowid)
  db.prepare(`INSERT INTO job_items(job_id, product_order_id, result) VALUES (?, 'A', 'success')`).run(old)
  insJob.run(ago(100), ago(100))
  db.prepare(`INSERT INTO jobs(type, status, started_at, total) VALUES ('DISPATCH', 'running', ?, 1)`).run(ago(500))
})

afterAll(() => {
  closeDb()
  setBackupEnvForTest(null)
})

describe('admin privacy', () => {
  it('preview counts targets by retention period', () => {
    const p = previewPurge({ now: NOW })
    expect(p.retentionDays).toBe(90)
    expect(p.orders).toBe(3)
    expect(p.addressChanges).toBe(1)
    expect(p.jobRetentionDays).toBe(365)
    expect(p.jobs).toBe(1)
    // 기간을 바꿔 미리보기
    expect(previewPurge({ days: 7, now: NOW }).orders).toBe(5)
    expect(previewPurge({ days: 365, now: NOW }).orders).toBe(0)
  })

  it('manual purge deletes PII, address changes and clears package memo', () => {
    const r = runRetention('manual', NOW)
    expect(r.orders).toBe(3)
    expect(r.addressChanges).toBe(1)
    expect(r.jobs).toBe(1)
    expect(r.jobId).toBeTypeOf('number')
    expect(piiIds()).toEqual(['B', 'D', 'F'])
    const db = getDb()
    const deleted = (db.prepare(`SELECT product_order_id id FROM product_orders WHERE pii_deleted_at IS NOT NULL ORDER BY 1`).all() as { id: string }[]).map((x) => x.id)
    expect(deleted).toEqual(['A', 'C', 'E'])
    // 금액·품목은 보관
    expect((db.prepare(`SELECT payment_amount, product_name FROM product_orders WHERE product_order_id='A'`).get() as Record<string, unknown>)).toEqual({ payment_amount: 10000, product_name: '상품' })
    expect((db.prepare(`SELECT product_order_id FROM address_changes`).all() as { product_order_id: string }[]).map((x) => x.product_order_id)).toEqual(['B'])
    expect((db.prepare(`SELECT delivery_memo FROM packages WHERE package_no='P1'`).get() as { delivery_memo: string | null }).delivery_memo).toBeNull()
    // P2에는 아직 개인정보가 남은 B가 있어 메시지 유지
    expect((db.prepare(`SELECT delivery_memo FROM packages WHERE package_no='P2'`).get() as { delivery_memo: string | null }).delivery_memo).toBe('문 앞')
    const hist = db.prepare(`SELECT kind, text FROM order_history WHERE product_order_id='A' ORDER BY id`).all() as { kind: string; text: string }[]
    expect(hist[0].text).not.toContain('서울시')
    expect(hist[1].text).toBe('발송처리')
    // v_orders에서 수취인은 비어 있음
    expect((db.prepare(`SELECT receiver_name FROM v_orders WHERE product_order_id='A'`).get() as { receiver_name: string | null }).receiver_name).toBeNull()

    const job = db.prepare(`SELECT type, total, success, memo FROM jobs WHERE job_id = ?`).get(r.jobId) as Record<string, unknown>
    expect(job.type).toBe('PII_PURGE')
    expect(job.total).toBe(3)
    expect(String(job.memo)).toContain('상품주문 3건')
  })

  it('job retention keeps running and recent jobs; auto mode records nothing when idle', () => {
    const db = getDb()
    expect((db.prepare(`SELECT COUNT(*) n FROM job_items WHERE product_order_id='A'`).get() as { n: number }).n).toBe(0)
    expect((db.prepare(`SELECT COUNT(*) n FROM jobs WHERE status='running'`).get() as { n: number }).n).toBe(1)
    const before = (db.prepare(`SELECT COUNT(*) n FROM jobs`).get() as { n: number }).n
    const r = runRetention('auto', NOW)
    expect(r).toMatchObject({ orders: 0, jobs: 0, backups: 0, jobId: null })
    expect((db.prepare(`SELECT COUNT(*) n FROM jobs`).get() as { n: number }).n).toBe(before)

    // 90일로 줄이면 100일 전 작업도 삭제
    updateSettings({ privacy: { jobRetentionDays: 90 } })
    expect(purgeOldJobs(90, NOW)).toBe(1)
    expect((db.prepare(`SELECT COUNT(*) n FROM jobs WHERE status='running'`).get() as { n: number }).n).toBe(1)
  })
})
