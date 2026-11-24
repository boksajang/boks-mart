// 처리 내역(jobs/job_items) 기록 헬퍼 — 모든 작업은 여기로 기록한다.
import { getDb, nowIso } from '../db'
import type { JobType } from '@shared/constants'
import { notifyChanged } from '../ipc'

export type JobItemResult = 'success' | 'fail' | 'excluded'

export interface JobItemInput {
  productOrderId?: string | null
  packageNo?: string | null
  trackingNo?: string | null
  result: JobItemResult
  errorCode?: string | null
  message?: string | null
}

export function startJob(type: JobType, opts: { total?: number; totalPackages?: number | null; memo?: string; file?: string | null; meta?: unknown; retryOf?: number | null } = {}): number {
  const r = getDb()
    .prepare(
      `INSERT INTO jobs(type, status, started_at, total, total_packages, memo, file, meta, retry_of)
       VALUES(?, 'running', ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      type,
      nowIso(),
      opts.total ?? 0,
      opts.totalPackages ?? null,
      opts.memo ?? null,
      opts.file ?? null,
      opts.meta === undefined ? null : JSON.stringify(opts.meta),
      opts.retryOf ?? null
    )
  notifyChanged('jobs')
  return Number(r.lastInsertRowid)
}

const insertItemSql = `INSERT INTO job_items(job_id, product_order_id, package_no, tracking_no, result, error_code, message)
  VALUES(?, ?, ?, ?, ?, ?, ?)`

export function addJobItems(jobId: number, items: JobItemInput[]): void {
  if (!items.length) return
  const db = getDb()
  const st = db.prepare(insertItemSql)
  db.transaction(() => {
    for (const it of items) {
      st.run(jobId, it.productOrderId ?? null, it.packageNo ?? null, it.trackingNo ?? null, it.result, it.errorCode ?? null, it.message ?? null)
    }
  })()
}

/** 작업 종료 — 성공/실패/제외 건수는 인자로 주거나, 생략하면 job_items에서 집계 */
export function finishJob(
  jobId: number,
  opts: { success?: number; failed?: number; excluded?: number; total?: number; memo?: string | null; file?: string | null; meta?: unknown; status?: 'done' | 'interrupted' } = {}
): void {
  const db = getDb()
  const agg = db
    .prepare(
      `SELECT
         SUM(result='success') AS s, SUM(result='fail') AS f, SUM(result='excluded') AS x, COUNT(*) AS n
       FROM job_items WHERE job_id = ?`
    )
    .get(jobId) as { s: number | null; f: number | null; x: number | null; n: number }
  const cur = db.prepare(`SELECT total, memo, file, meta FROM jobs WHERE job_id = ?`).get(jobId) as
    | { total: number; memo: string | null; file: string | null; meta: string | null }
    | undefined
  db.prepare(
    `UPDATE jobs SET status = ?, finished_at = ?, success = ?, failed = ?, excluded = ?, total = ?, memo = ?, file = ?, meta = ?
     WHERE job_id = ?`
  ).run(
    opts.status ?? 'done',
    nowIso(),
    opts.success ?? agg.s ?? 0,
    opts.failed ?? agg.f ?? 0,
    opts.excluded ?? agg.x ?? 0,
    opts.total ?? (cur?.total || agg.n || 0),
    opts.memo !== undefined ? opts.memo : (cur?.memo ?? null),
    opts.file !== undefined ? opts.file : (cur?.file ?? null),
    opts.meta !== undefined ? JSON.stringify(opts.meta) : (cur?.meta ?? null),
    jobId
  )
  notifyChanged('jobs')
}

/** 단발 기록 (설정 변경·오류 등) */
export function recordJob(type: JobType, memo: string, opts: { total?: number; success?: number; failed?: number; excluded?: number; file?: string | null; meta?: unknown } = {}): number {
  const id = startJob(type, { total: opts.total ?? 0, memo, file: opts.file, meta: opts.meta })
  finishJob(id, { success: opts.success ?? 0, failed: opts.failed ?? 0, excluded: opts.excluded ?? 0 })
  return id
}

/** 앱이 비정상 종료되어 running으로 남은 작업 정리 */
export function markInterruptedJobs(): number {
  const r = getDb()
    .prepare(`UPDATE jobs SET status = 'interrupted', finished_at = COALESCE(finished_at, ?) WHERE status = 'running'`)
    .run(nowIso())
  return r.changes
}

export function hasRunningJobs(): boolean {
  const r = getDb().prepare(`SELECT COUNT(*) AS n FROM jobs WHERE status = 'running' AND type IN ('CONFIRM','DELAY','DISPATCH','CANCEL_APPROVE')`).get() as { n: number }
  return r.n > 0
}

/** 주문 이력 한 줄 추가 */
export function addOrderHistory(productOrderId: string, kind: 'status' | 'claim' | 'address' | 'app', text: string, at = nowIso()): void {
  getDb().prepare(`INSERT INTO order_history(product_order_id, at, kind, text) VALUES(?, ?, ?, ?)`).run(productOrderId, at, kind, text)
}
