// 송장번호 기록·변경 (6-1) — tracking_numbers, 네이버 송장 수정 대기(tracking_fix_queue)
import { getDb, nowIso, tx } from '../db'
import { addJobItems, addOrderHistory, finishJob, startJob } from '../services/jobs'
import { UserError } from '../ipc'
import { carrierFromNaverCode, carrierLabel, isCarrierKey, isValidTracking, normTracking, ORDER_UI_STATUS_LABEL, trackingRuleText, type CarrierKey, type OrderUiStatus } from '@shared/constants'
import type { FixRow, TrackingChangeRequest, TrackingInfo, TrackingRole } from '@shared/ipc/invoice'
import { activePackageOf, getPackageRows } from './packages'
import { carrierDigits, digitsOnly } from './resultFile'

export interface TrackingInput {
  no: string
  role: TrackingRole
  source: 'file' | 'manual'
  seq?: number | null
  printedAt?: string | null
}

/** 포장의 송장번호 기록 (같은 번호는 갱신). role='use'가 들어오면 기존 'use'는 폐기로 */
export function recordTrackings(packageNo: string, carrier: CarrierKey | null, items: TrackingInput[], jobId: number | null): number {
  const db = getDb()
  const now = nowIso()
  const find = db.prepare(`SELECT id FROM tracking_numbers WHERE package_no = ? AND tracking_no = ? ORDER BY id DESC LIMIT 1`)
  const upd = db.prepare(`UPDATE tracking_numbers SET role = ?, source = ?, file_seq = COALESCE(?, file_seq), printed_at = COALESCE(?, printed_at), carrier = COALESCE(?, carrier), job_id = COALESCE(?, job_id), received_at = ? WHERE id = ?`)
  const ins = db.prepare(
    `INSERT INTO tracking_numbers(package_no, carrier, tracking_no, source, role, file_seq, printed_at, received_at, job_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const newUse = items.find((i) => i.role === 'use')?.no
  if (newUse) db.prepare(`UPDATE tracking_numbers SET role = 'discard' WHERE package_no = ? AND role = 'use' AND tracking_no <> ?`).run(packageNo, newUse)
  let n = 0
  for (const it of items) {
    const no = digitsOnly(it.no)
    if (!no) continue
    const hit = find.get(packageNo, no) as { id: number } | undefined
    if (hit) upd.run(it.role, it.source, it.seq ?? null, it.printedAt ?? null, carrier, jobId, now, hit.id)
    else ins.run(packageNo, carrier, no, it.source, it.role, it.seq ?? null, it.printedAt ?? null, now, jobId)
    n++
  }
  return n
}

/** 네이버 송장 수정 대기 등록 — 같은 상품주문의 대기 건은 새 번호로 갱신, 네이버 번호와 같아지면 자동 완료 */
export function enqueueTrackingFix(productOrderId: string, packageNo: string | null, carrier: string | null, newTracking: string, reason: string): boolean {
  const db = getDb()
  const po = db.prepare(`SELECT tracking_no, delivery_company FROM product_orders WHERE product_order_id = ?`).get(productOrderId) as
    | { tracking_no: string | null; delivery_company: string | null }
    | undefined
  const naverNo = po?.tracking_no ?? null
  const pending = db.prepare(`SELECT id FROM tracking_fix_queue WHERE product_order_id = ? AND done_at IS NULL ORDER BY id DESC LIMIT 1`).get(productOrderId) as { id: number } | undefined
  const now = nowIso()
  if (naverNo && naverNo === newTracking) {
    if (pending) db.prepare(`UPDATE tracking_fix_queue SET done_at = ?, done_by = 'auto' WHERE id = ?`).run(now, pending.id)
    return false
  }
  const c = carrier ?? carrierFromNaverCode(po?.delivery_company) ?? null
  if (pending) {
    db.prepare(`UPDATE tracking_fix_queue SET new_tracking = ?, carrier = COALESCE(?, carrier), package_no = COALESCE(?, package_no), reason = ?, created_at = ? WHERE id = ?`).run(
      newTracking,
      c,
      packageNo,
      reason,
      now,
      pending.id
    )
  } else {
    db.prepare(
      `INSERT INTO tracking_fix_queue(product_order_id, package_no, carrier, old_tracking, new_tracking, reason, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)`
    ).run(productOrderId, packageNo, c, naverNo, newTracking, reason, now)
  }
  addOrderHistory(productOrderId, 'app', `송장번호 변경 ${naverNo ?? '-'} → ${newTracking} (네이버 송장 수정 필요)`)
  return true
}

/** 발송완료 포장의 송장번호 교체 + 수정 대기 등록 */
export function applyTrackingChangeAfterDispatch(packageNo: string, newNo: string, source: 'file' | 'manual', jobId: number | null, reason: string): number {
  const db = getDb()
  const r = getPackageRows([packageNo])[0]
  if (!r) throw new UserError('포장을 찾을 수 없습니다.')
  const carrier = r.carrier
  recordTrackings(packageNo, carrier, [{ no: newNo, role: 'use', source }], jobId)
  db.prepare(`UPDATE packages SET tracking_applied = ? WHERE package_no = ?`).run(newNo, packageNo)
  let queued = 0
  for (const po of r.productOrderIds) if (enqueueTrackingFix(po, packageNo, carrier, newNo, reason)) queued++
  return queued
}

function poShipped(productOrderIds: string[]): boolean {
  if (!productOrderIds.length) return false
  const st = getDb().prepare(`SELECT status, tracking_no FROM product_orders WHERE product_order_id = ?`)
  return productOrderIds.every((po) => {
    const r = st.get(po) as { status: string; tracking_no: string | null } | undefined
    return !!r && ['DELIVERING', 'DELIVERED', 'PURCHASE_DECIDED'].includes(r.status)
  })
}

/** 송장번호 변경 대화상자용 정보 */
export function getTrackingInfo(req: { packageNo?: string | null; productOrderId?: string | null }): TrackingInfo | null {
  const db = getDb()
  let packageNo = req.packageNo ?? null
  if (!packageNo && req.productOrderId) {
    packageNo =
      activePackageOf(req.productOrderId) ??
      ((
        db
          .prepare(
            `SELECT pi.package_no FROM package_items pi JOIN packages p ON p.package_no = pi.package_no
             WHERE pi.product_order_id = ? AND p.status IN ('dispatched','partial') ORDER BY p.dispatched_at DESC LIMIT 1`
          )
          .get(req.productOrderId) as { package_no: string } | undefined
      )?.package_no ??
        null)
  }
  if (packageNo) {
    const r = getPackageRows([packageNo])[0]
    if (!r) return null
    const carrier = r.carrier
    const rule = carrierDigits(carrier ?? 'ETC')
    const trackings = db
      .prepare(`SELECT tracking_no AS no, role, source, received_at AS receivedAt FROM tracking_numbers WHERE package_no = ? ORDER BY id`)
      .all(packageNo) as TrackingInfo['trackings']
    const use = trackings.filter((t) => t.role === 'use').pop()?.no ?? null
    return {
      packageNo,
      status: r.status,
      dispatched: r.displayStatus === 'dispatched' || r.status === 'partial',
      carrier,
      currentTracking: r.trackingNo ?? use,
      receiverName: r.receiverName,
      contentsText: r.contentsText,
      productOrderIds: r.productOrderIds,
      trackings,
      digitsMin: rule.digitsMin,
      digitsMax: rule.digitsMax,
      alnum: rule.alnum
    }
  }
  // 앱 포장 없이 발송된 상품주문 (스마트스토어센터에서 직접 발송 등) — 같은 주문·같은 송장 건을 함께
  if (!req.productOrderId) return null
  const po = db
    .prepare(`SELECT o.product_order_id, o.order_id, o.tracking_no, o.delivery_company, o.receiver_name, o.line_display, o.option_display, o.quantity, o.status FROM v_orders o WHERE o.product_order_id = ?`)
    .get(req.productOrderId) as
    | { product_order_id: string; order_id: string; tracking_no: string | null; delivery_company: string | null; receiver_name: string | null; line_display: string | null; option_display: string | null; quantity: number; status: string }
    | undefined
  if (!po) return null
  const siblings = po.tracking_no
    ? (db.prepare(`SELECT product_order_id FROM product_orders WHERE order_id = ? AND tracking_no = ?`).all(po.order_id, po.tracking_no) as { product_order_id: string }[]).map((x) => x.product_order_id)
    : [po.product_order_id]
  const carrier = carrierFromNaverCode(po.delivery_company)
  const rule = carrierDigits(carrier ?? 'ETC')
  return {
    packageNo: null,
    status: null,
    dispatched: poShipped(siblings),
    carrier,
    currentTracking: po.tracking_no,
    receiverName: po.receiver_name ?? '',
    contentsText: `${po.line_display ?? ''}${po.option_display ? ' ' + po.option_display : ''} ×${po.quantity}`,
    productOrderIds: siblings,
    trackings: [],
    digitsMin: rule.digitsMin,
    digitsMax: rule.digitsMax,
    alnum: rule.alnum
  }
}

/** 송장번호 직접 변경 — 발송 전: 앱 번호만 교체 / 발송 후: 수정 대기 등록 */
export function changeTracking(req: TrackingChangeRequest): { dispatched: boolean; fixQueued: number } {
  const info = getTrackingInfo({ packageNo: req.packageNo ?? null, productOrderId: req.productOrderIds?.[0] ?? null })
  if (!info) throw new UserError('대상 포장이나 주문을 찾을 수 없습니다.')
  const carrier = (isCarrierKey(req.carrier) ? req.carrier : info.carrier) ?? null
  const rule = carrierDigits(carrier ?? 'ETC')
  const no = normTracking(req.trackingNo, rule)
  if (!isValidTracking(no, rule)) throw new UserError(`송장번호는 ${trackingRuleText(rule)}로 입력하세요.`)
  if (info.currentTracking && info.currentTracking === no) throw new UserError('지금 송장번호와 같습니다.')
  const reason = req.reason?.trim() || '송장번호 직접 변경'
  const jobId = startJob('TRACKING_CHANGE', {
    total: info.productOrderIds.length,
    totalPackages: info.packageNo ? 1 : null,
    memo: `${info.packageNo ?? info.productOrderIds[0]}: ${info.currentTracking ?? '-'} → ${no}${info.dispatched ? ' (네이버 송장 수정 필요)' : ''}`
  })
  let fixQueued = 0
  tx(() => {
    if (info.packageNo) {
      if (info.dispatched) fixQueued = applyTrackingChangeAfterDispatch(info.packageNo, no, 'manual', jobId, reason)
      else {
        recordTrackings(info.packageNo, carrier, [{ no, role: 'use', source: 'manual' }], jobId)
        getDb().prepare(`UPDATE packages SET carrier = COALESCE(?, carrier) WHERE package_no = ?`).run(carrier, info.packageNo)
        for (const po of info.productOrderIds) addOrderHistory(po, 'app', `송장번호 변경(발송 전) ${info.currentTracking ?? '-'} → ${no}`)
      }
    } else {
      if (!info.dispatched) throw new UserError('앱에서 만든 포장이 없는 주문은 발송 후에만 송장번호를 바꿀 수 있습니다.')
      for (const po of info.productOrderIds) if (enqueueTrackingFix(po, null, carrier, no, reason)) fixQueued++
    }
  })
  addJobItems(
    jobId,
    info.productOrderIds.map((po) => ({ productOrderId: po, packageNo: info.packageNo, trackingNo: no, result: 'success' as const, message: info.dispatched ? '네이버 송장 수정 대기 등록' : '앱 송장번호 변경' }))
  )
  finishJob(jobId)
  return { dispatched: info.dispatched, fixQueued }
}

// ── 수정 대기 목록 ───────────────────────────────────────

export function listFixQueue(includeDone: boolean): FixRow[] {
  const rows = getDb()
    .prepare(
      `SELECT q.*, o.order_id, o.receiver_name, o.ui_status
       FROM tracking_fix_queue q LEFT JOIN v_orders o ON o.product_order_id = q.product_order_id
       ${includeDone ? '' : 'WHERE q.done_at IS NULL'}
       ORDER BY (q.done_at IS NOT NULL), q.created_at DESC, q.id DESC`
    )
    .all() as {
    id: number
    product_order_id: string
    package_no: string | null
    carrier: string | null
    old_tracking: string | null
    new_tracking: string
    reason: string | null
    created_at: string
    done_at: string | null
    done_by: string | null
    order_id: string | null
    receiver_name: string | null
    ui_status: string | null
  }[]
  return rows.map((r) => ({
    id: r.id,
    productOrderId: r.product_order_id,
    orderId: r.order_id ?? '',
    packageNo: r.package_no,
    carrier: r.carrier,
    carrierLabel: carrierLabel(r.carrier),
    receiverName: r.receiver_name ?? '',
    oldTracking: r.old_tracking,
    newTracking: r.new_tracking,
    uiStatus: r.ui_status ?? '',
    statusLabel: r.ui_status ? (ORDER_UI_STATUS_LABEL[r.ui_status as OrderUiStatus] ?? r.ui_status) : '',
    reason: r.reason,
    createdAt: r.created_at,
    doneAt: r.done_at,
    doneBy: r.done_by
  }))
}

export function markFixDone(ids: number[], done: boolean): { updated: number } {
  const db = getDb()
  let updated = 0
  tx(() => {
    const st = done
      ? db.prepare(`UPDATE tracking_fix_queue SET done_at = ?, done_by = 'manual' WHERE id = ? AND done_at IS NULL`)
      : db.prepare(`UPDATE tracking_fix_queue SET done_at = NULL, done_by = NULL WHERE id = ? AND done_at IS NOT NULL`)
    for (const id of ids) updated += (done ? st.run(nowIso(), id) : st.run(id)).changes
  })
  return { updated }
}
