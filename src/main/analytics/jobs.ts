// 처리 내역 조회 (9장) — 작업 목록·건별 상세
import type { DB } from '../db'
import { JOB_TYPES, naverErrorText, type JobType } from '@shared/constants'
import { kstEndIso, kstStartIso } from '@shared/format'
import type { JobDetail, JobItemRow, JobRow, JobsListRequest } from '@shared/ipc/analytics'

const MAX_ROWS = 5000

interface RawJob {
  job_id: number
  type: string
  status: string
  started_at: string
  finished_at: string | null
  total: number
  total_packages: number | null
  success: number
  failed: number
  excluded: number
  file: string | null
  memo: string | null
  meta?: string | null
  retry_of: number | null
  item_count: number
}

function toRow(r: RawJob): JobRow {
  return {
    jobId: r.job_id,
    type: r.type as JobType,
    label: (JOB_TYPES as Record<string, string>)[r.type] ?? r.type,
    status: r.status === 'running' || r.status === 'interrupted' ? r.status : 'done',
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    total: r.total,
    totalPackages: r.total_packages,
    success: r.success,
    failed: r.failed,
    excluded: r.excluded,
    file: r.file,
    memo: r.memo,
    retryOf: r.retry_of,
    itemCount: r.item_count
  }
}

const JOB_COLS = `j.job_id, j.type, j.status, j.started_at, j.finished_at, j.total, j.total_packages, j.success, j.failed, j.excluded,
  j.file, j.memo, j.retry_of, (SELECT COUNT(*) FROM job_items x WHERE x.job_id = j.job_id) AS item_count`

export function listJobs(db: DB, req: JobsListRequest): { rows: JobRow[]; truncated: boolean } {
  const where: string[] = ['j.started_at >= ?', 'j.started_at <= ?']
  const params: unknown[] = [new Date(kstStartIso(req.from)).toISOString(), new Date(kstEndIso(req.to)).toISOString()]
  const types = (req.types ?? []).filter((t) => t in JOB_TYPES)
  if (types.length) {
    where.push(`j.type IN (${types.map(() => '?').join(',')})`)
    params.push(...types)
  }
  if (req.failedOnly) where.push('j.failed > 0')
  const q = (req.search ?? '').replace(/\s+/g, '')
  if (q) {
    where.push(`j.job_id IN (
      SELECT ji.job_id FROM job_items ji
      LEFT JOIN product_orders po ON po.product_order_id = ji.product_order_id
      WHERE instr(COALESCE(ji.product_order_id, ''), ?) > 0
         OR instr(COALESCE(ji.package_no, ''), ?) > 0
         OR instr(COALESCE(ji.tracking_no, ''), ?) > 0
         OR instr(COALESCE(po.order_id, ''), ?) > 0
    )`)
    params.push(q, q, q, q)
  }
  const raw = db
    .prepare(`SELECT ${JOB_COLS} FROM jobs j WHERE ${where.join(' AND ')} ORDER BY j.started_at DESC, j.job_id DESC LIMIT ?`)
    .all(...params, MAX_ROWS + 1) as RawJob[]
  const truncated = raw.length > MAX_ROWS
  return { rows: raw.slice(0, MAX_ROWS).map(toRow), truncated }
}

export function jobDetail(db: DB, jobId: number): JobDetail | null {
  const j = db.prepare(`SELECT ${JOB_COLS}, j.meta FROM jobs j WHERE j.job_id = ?`).get(jobId) as RawJob | undefined
  if (!j) return null
  let meta: Record<string, unknown> | null = null
  if (j.meta) {
    try {
      const m = JSON.parse(j.meta) as unknown
      meta = m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : { value: m }
    } catch {
      meta = null
    }
  }
  const items = db
    .prepare(
      `SELECT ji.id, ji.product_order_id, ji.package_no, ji.tracking_no, ji.result, ji.error_code, ji.message,
              v.product_order_id AS po_exists, v.order_id, v.receiver_name, v.ui_status, v.line_display, v.option_display,
              CASE WHEN pii.product_order_id IS NULL THEN 0 ELSE 1 END AS has_pii
       FROM job_items ji
       LEFT JOIN v_orders v ON v.product_order_id = ji.product_order_id
       LEFT JOIN order_pii pii ON pii.product_order_id = ji.product_order_id
       WHERE ji.job_id = ?
       ORDER BY CASE ji.result WHEN 'fail' THEN 0 WHEN 'excluded' THEN 1 ELSE 2 END, ji.id`
    )
    .all(jobId) as {
    id: number
    product_order_id: string | null
    package_no: string | null
    tracking_no: string | null
    result: string
    error_code: string | null
    message: string | null
    po_exists: string | null
    order_id: string | null
    receiver_name: string | null
    ui_status: string | null
    line_display: string | null
    option_display: string | null
    has_pii: number
  }[]
  const rows: JobItemRow[] = items.map((r) => ({
    id: r.id,
    productOrderId: r.product_order_id,
    orderId: r.order_id,
    packageNo: r.package_no,
    receiverName: r.has_pii ? r.receiver_name : null,
    piiDeleted: !!r.po_exists && !r.has_pii,
    trackingNo: r.tracking_no,
    result: r.result === 'fail' || r.result === 'excluded' ? r.result : 'success',
    errorCode: r.error_code,
    message: r.message,
    errorText: r.error_code ? naverErrorText(r.error_code) : '',
    uiStatus: r.ui_status,
    product: r.line_display ? `${r.line_display}${r.option_display ? ` · ${r.option_display}` : ''}` : null
  }))
  return { job: toRow(j), meta, items: rows }
}
