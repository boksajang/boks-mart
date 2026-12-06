// 주문 화면 조회 — 목록·탭 건수·상품 필터·주문 상세·일괄 처리 대상 집계
import { getDb, inList, selectIn } from '../db'
import { UserError } from '../ipc'
import { carrierFromNaverCode, carrierLabel, DISPATCH_BLOCK_CLAIM_STATUS, type OrderUiStatus } from '@shared/constants'
import { addBusinessDays, addDays, fmtDate, todayKst } from '@shared/format'
import type {
  AddressChangeEntry,
  LastDispatchInfo,
  OrderActionKind,
  OrderDetailRes,
  OrderHistoryEntry,
  OrderRow,
  OrdersListReq,
  OrdersListRes,
  OrdersTab,
  PackageBrief,
  PrepareActionRes,
  ProductFilterOption
} from '@shared/ipc/orders'
import { TAB_STATUSES } from '@shared/ipc/orders'
import { bundleKeyOf, getAddressState } from './address'

/** v_orders + 포장 정보에서 읽는 열 (raw_json 제외) */
const SELECT_COLS = /* sql */ `
  v.product_order_id, v.order_id, v.ui_status, v.status, v.place_order_status,
  v.claim_type, v.claim_status, v.claim_requested_at, v.claim_reason, v.claim_detail,
  v.payment_at, v.order_at, v.dispatch_due_at, v.delay_reason, v.delay_detail, v.delay_due_at,
  v.orderer_name, v.orderer_tel, v.receiver_name, v.receiver_tel1, v.receiver_tel2, v.zip, v.addr1, v.addr2, v.delivery_memo,
  v.address_overridden, v.address_override_synced, v.address_conflict, v.pii_deleted_at,
  v.product_id, v.item_key, v.item_level, v.product_name, v.line_display, v.product_display, v.option_display,
  v.quantity, v.product_amount, v.discount_amount, v.payment_amount, v.delivery_fee, v.naver_package_number,
  v.fee, v.fee_estimated_flag, v.settle,
  v.delivery_company, v.tracking_no, v.dispatched_at, v.delivered_at,
  pk.package_no AS pkg_no, pk.status AS pkg_status, pk.bundled AS pkg_bundled, pk.exported_at AS pkg_exported_at,
  pk.needs_reexport AS pkg_needs_reexport, pk.carrier AS pkg_carrier,
  (SELECT t.tracking_no FROM tracking_numbers t WHERE t.package_no = pk.package_no AND t.role = 'use'
    ORDER BY t.received_at DESC, t.id DESC LIMIT 1) AS pkg_tracking_no
`

const FROM_JOIN = /* sql */ `
  FROM v_orders v
  LEFT JOIN packages pk ON pk.package_no = (
    SELECT a.package_no FROM v_active_package_items a WHERE a.product_order_id = v.product_order_id ORDER BY a.package_no DESC LIMIT 1
  )
`

interface RawRow {
  product_order_id: string
  order_id: string
  ui_status: OrderUiStatus
  status: string
  place_order_status: string | null
  claim_type: string | null
  claim_status: string | null
  claim_requested_at: string | null
  claim_reason: string | null
  claim_detail: string | null
  payment_at: string | null
  order_at: string | null
  dispatch_due_at: string | null
  delay_reason: string | null
  delay_detail: string | null
  delay_due_at: string | null
  orderer_name: string | null
  orderer_tel: string | null
  receiver_name: string | null
  receiver_tel1: string | null
  receiver_tel2: string | null
  zip: string | null
  addr1: string | null
  addr2: string | null
  delivery_memo: string | null
  address_overridden: number
  address_override_synced: number
  address_conflict: number
  pii_deleted_at: string | null
  product_id: string | null
  item_key: string | null
  item_level: string | null
  product_name: string | null
  line_display: string | null
  product_display: string | null
  option_display: string | null
  quantity: number
  product_amount: number
  discount_amount: number
  payment_amount: number
  delivery_fee: number
  naver_package_number: string | null
  fee: number
  fee_estimated_flag: number
  settle: number
  delivery_company: string | null
  tracking_no: string | null
  dispatched_at: string | null
  delivered_at: string | null
  pkg_no: string | null
  pkg_status: string | null
  pkg_bundled: number | null
  pkg_exported_at: string | null
  pkg_needs_reexport: number | null
  pkg_carrier: string | null
  pkg_tracking_no: string | null
}

const TAB_WHERE: Record<OrdersTab, string> = {
  new: `v.ui_status = 'NEW'`,
  ready: `v.ui_status = 'READY'`,
  cancel: `v.ui_status = 'CANCEL_REQ'`,
  shipped: `(v.ui_status IN ('DELIVERING','DELIVERED','DECIDED') OR (v.ui_status = 'CLAIM' AND v.dispatched_at IS NOT NULL))`,
  all: `1 = 1`
}

const TAB_ORDER: Record<OrdersTab, string> = {
  new: `v.payment_at ASC`,
  ready: `COALESCE(v.delay_due_at, v.dispatch_due_at) ASC NULLS LAST, v.payment_at ASC`,
  cancel: `v.claim_requested_at ASC NULLS LAST`,
  shipped: `v.dispatched_at DESC NULLS LAST`,
  all: `v.payment_at DESC NULLS LAST`
}

const PENDING: OrderUiStatus[] = ['NEW', 'READY']

function likeEsc(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`)
}

function telExpr(col: string): string {
  return `replace(replace(replace(COALESCE(${col}, ''), '-', ''), ' ', ''), '.', '')`
}

interface Where {
  sql: string[]
  params: unknown[]
}

function buildWhere(req: OrdersListReq): Where {
  const w: Where = { sql: [TAB_WHERE[req.tab] ?? TAB_WHERE.all], params: [] }
  const dateCol = req.tab === 'shipped' ? 'v.dispatch_ymd' : 'v.pay_ymd'
  if (req.from && /^\d{4}-\d{2}-\d{2}$/.test(req.from)) {
    w.sql.push(`${dateCol} >= ?`)
    w.params.push(req.from)
  }
  if (req.to && /^\d{4}-\d{2}-\d{2}$/.test(req.to)) {
    w.sql.push(`${dateCol} <= ?`)
    w.params.push(req.to)
  }
  const terms = (req.search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6)
  for (const t of terms) {
    const like = `%${likeEsc(t)}%`
    const textCond = [
      `v.orderer_name LIKE ? ESCAPE '\\'`,
      `v.receiver_name LIKE ? ESCAPE '\\'`,
      `v.product_name LIKE ? ESCAPE '\\'`,
      `v.line_display LIKE ? ESCAPE '\\'`,
      `v.product_display LIKE ? ESCAPE '\\'`,
      `v.option_display LIKE ? ESCAPE '\\'`,
      `v.option_name LIKE ? ESCAPE '\\'`,
      `v.order_id LIKE ? ESCAPE '\\'`,
      `v.product_order_id LIKE ? ESCAPE '\\'`
    ]
    const params: unknown[] = Array(textCond.length).fill(like)
    const digits = t.replace(/[^0-9]/g, '')
    if (digits.length >= 4 && /^[\d\s.-]+$/.test(t)) {
      // 연락처는 끝자리 일치 (끝 4자리 검색)
      const suffix = `%${digits}`
      textCond.push(`${telExpr('v.receiver_tel1')} LIKE ?`, `${telExpr('v.receiver_tel2')} LIKE ?`, `${telExpr('v.orderer_tel')} LIKE ?`)
      params.push(suffix, suffix, suffix)
    }
    w.sql.push(`(${textCond.join(' OR ')})`)
    w.params.push(...params)
  }
  const keys = (req.products ?? []).filter((k) => typeof k === 'string' && k)
  if (keys.length) {
    const productIds = keys.filter((k) => k.startsWith('P:')).map((k) => k.slice(2))
    const itemKeys = keys.filter((k) => !k.startsWith('P:'))
    const conds: string[] = []
    if (productIds.length) {
      conds.push(`v.product_id IN ${inList(productIds)}`)
      w.params.push(...productIds)
    }
    if (itemKeys.length) {
      conds.push(`v.item_key IN ${inList(itemKeys)}`)
      w.params.push(...itemKeys)
    }
    w.sql.push(`(${conds.join(' OR ')})`)
  }
  return w
}

function isOverdue(r: { ui_status: OrderUiStatus; dispatch_due_at: string | null; delay_due_at: string | null }, now: number): boolean {
  if (!PENDING.includes(r.ui_status)) return false
  const due = r.delay_due_at ?? r.dispatch_due_at
  if (!due) return false
  const t = new Date(due).getTime()
  return !Number.isNaN(t) && t < now
}

function normName(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, '')
}

function mapRow(r: RawRow, now: number): OrderRow {
  const level = r.item_level === 'option' || r.item_level === 'addon' || r.item_level === 'single' ? r.item_level : null
  const carrierKey = carrierFromNaverCode(r.delivery_company)
  const naverCarrier = r.delivery_company ? (carrierKey ? carrierLabel(carrierKey) : r.delivery_company) : null
  const piiDeleted = !!r.pii_deleted_at
  return {
    productOrderId: r.product_order_id,
    orderId: r.order_id,
    uiStatus: r.ui_status,
    status: r.status,
    placeOrderStatus: r.place_order_status,
    claimType: r.claim_type,
    claimStatus: r.claim_status,
    claimRequestedAt: r.claim_requested_at,
    claimReason: r.claim_reason,
    claimDetail: r.claim_detail,
    paymentAt: r.payment_at,
    orderAt: r.order_at,
    dispatchDueAt: r.dispatch_due_at,
    delayReason: r.delay_reason,
    delayDetail: r.delay_detail,
    delayDueAt: r.delay_due_at,
    overdue: isOverdue(r, now),
    ordererName: r.orderer_name,
    ordererTel: r.orderer_tel,
    receiverName: r.receiver_name,
    receiverTel1: r.receiver_tel1,
    receiverTel2: r.receiver_tel2,
    zip: r.zip,
    addr1: r.addr1,
    addr2: r.addr2,
    deliveryMemo: r.delivery_memo,
    receiverDiffers: !!(r.orderer_name && r.receiver_name && normName(r.orderer_name) !== normName(r.receiver_name)),
    addressBadge: r.address_conflict === 1 ? 'conflict' : r.address_overridden === 1 ? (r.address_override_synced === 1 ? 'synced' : 'changed') : null,
    piiDeleted,
    productId: r.product_id,
    itemKey: r.item_key,
    itemLevel: level,
    productName: r.line_display ?? r.product_name ?? '',
    parentProductName: r.product_display ?? r.product_name ?? '',
    optionName: r.option_display,
    quantity: r.quantity ?? 0,
    productAmount: r.product_amount ?? 0,
    discountAmount: r.discount_amount ?? 0,
    paymentAmount: r.payment_amount ?? 0,
    orderDeliveryFee: 0,
    isOrderFirst: false,
    fee: r.fee ?? 0,
    feeEstimated: r.fee_estimated_flag === 1,
    settle: r.settle ?? 0,
    bundleWith: [],
    packageNo: r.pkg_no,
    packageStatus: r.pkg_status,
    packageBundled: r.pkg_bundled === 1,
    packageExportedAt: r.pkg_exported_at,
    needsReexport: r.pkg_needs_reexport === 1,
    carrierLabel: naverCarrier ?? (r.pkg_carrier ? carrierLabel(r.pkg_carrier) : null),
    trackingNo: r.tracking_no ?? r.pkg_tracking_no,
    dispatchedAt: r.dispatched_at,
    deliveredAt: r.delivered_at
  }
}

/** 주문번호별 배송비 — 네이버 묶음배송 번호마다 한 번만 더한다 */
function orderDeliveryFees(orderIds: string[]): Map<string, number> {
  const rows = selectIn<{ order_id: string; fee: number | null }>(
    orderIds,
    (ph) =>
      `SELECT order_id, SUM(fee) AS fee FROM (
         SELECT order_id, COALESCE(naver_package_number, '') AS pk, MAX(delivery_fee) AS fee
           FROM product_orders WHERE order_id IN ${ph}
          GROUP BY order_id, pk
       ) GROUP BY order_id`
  )
  return new Map(rows.map((r) => [r.order_id, r.fee ?? 0]))
}

/**
 * 합포장 후보 — 같은 수취인·연락처·주소(유효 주소 기준)의 다른 미발송(신규·배송준비) 주문.
 * 이미 같은 활성 포장에 묶인 주문은 후보에서 뺀다.
 */
function computeBundleCandidates(rows: OrderRow[]): void {
  const targets = rows.filter((r) => PENDING.includes(r.uiStatus) && !r.piiDeleted)
  if (!targets.length) return
  const pool = getDb()
    .prepare(
      `SELECT v.order_id, v.receiver_name, v.receiver_tel1, v.zip, v.addr1, v.addr2,
              (SELECT a.package_no FROM v_active_package_items a WHERE a.product_order_id = v.product_order_id LIMIT 1) AS pkg
         FROM v_orders v WHERE v.ui_status IN ('NEW','READY') AND v.pii_deleted_at IS NULL`
    )
    .all() as { order_id: string; receiver_name: string | null; receiver_tel1: string | null; zip: string | null; addr1: string | null; addr2: string | null; pkg: string | null }[]
  const byKey = new Map<string, Map<string, Set<string>>>()
  for (const p of pool) {
    const k = bundleKeyOf({ receiverName: p.receiver_name, tel1: p.receiver_tel1, zip: p.zip, addr1: p.addr1, addr2: p.addr2 })
    if (!k) continue
    let orders = byKey.get(k)
    if (!orders) byKey.set(k, (orders = new Map()))
    let pk = orders.get(p.order_id)
    if (!pk) orders.set(p.order_id, (pk = new Set()))
    if (p.pkg) pk.add(p.pkg)
  }
  for (const r of targets) {
    const k = bundleKeyOf({ receiverName: r.receiverName, tel1: r.receiverTel1, zip: r.zip, addr1: r.addr1, addr2: r.addr2 })
    if (!k) continue
    const orders = byKey.get(k)
    if (!orders) continue
    const out: string[] = []
    for (const [oid, pkgs] of orders) {
      if (oid === r.orderId) continue
      if (r.packageNo && pkgs.has(r.packageNo)) continue
      out.push(oid)
    }
    r.bundleWith = out.sort()
  }
}

function finalizeRows(raw: RawRow[]): OrderRow[] {
  const now = Date.now()
  const rows = raw.map((r) => mapRow(r, now))
  const fees = orderDeliveryFees([...new Set(rows.map((r) => r.orderId))])
  const seen = new Set<string>()
  for (const r of rows) {
    r.orderDeliveryFee = fees.get(r.orderId) ?? 0
    if (!seen.has(r.orderId)) {
      seen.add(r.orderId)
      r.isOrderFirst = true
    }
  }
  computeBundleCandidates(rows)
  return rows
}

function countWhere(where: string, params: unknown[] = []): number {
  return (getDb().prepare(`SELECT COUNT(*) n FROM v_orders v WHERE ${where}`).get(...params) as { n: number }).n
}

/**
 * 마지막 발송처리 묶음 — 성공 건이 있는 가장 최근 발송처리 작업의 처음 작업과 그 재시도들.
 * (처리 내역에서 실패 건을 다시 보낸 작업은 retry_of로 처음 작업에 이어진다)
 */
export function lastDispatchBatch(): (LastDispatchInfo & { jobIds: number[] }) | null {
  const db = getDb()
  const latest = db
    .prepare(`SELECT job_id, retry_of FROM jobs WHERE type = 'DISPATCH' AND success > 0 ORDER BY job_id DESC LIMIT 1`)
    .get() as { job_id: number; retry_of: number | null } | undefined
  if (!latest) return null
  // 처음 작업까지 거슬러 올라감 (순환 방지)
  const parent = db.prepare(`SELECT job_id, retry_of FROM jobs WHERE job_id = ?`)
  let root = latest
  for (let i = 0; i < 50 && root.retry_of; i++) {
    const p = parent.get(root.retry_of) as typeof latest | undefined
    if (!p) break
    root = p
  }
  const jobIds = (
    db
      .prepare(
        `WITH RECURSIVE b(id) AS (SELECT ? UNION SELECT j.job_id FROM jobs j JOIN b ON j.retry_of = b.id WHERE j.type = 'DISPATCH')
         SELECT id FROM b ORDER BY id`
      )
      .all(root.job_id) as { id: number }[]
  ).map((r) => r.id)
  const at = (db.prepare(`SELECT started_at FROM jobs WHERE job_id = ?`).get(root.job_id) as { started_at: string }).started_at
  const count = (
    db
      .prepare(`SELECT COUNT(DISTINCT product_order_id) n FROM job_items WHERE result = 'success' AND product_order_id IS NOT NULL AND job_id IN ${inList(jobIds)}`)
      .get(...jobIds) as { n: number }
  ).n
  return { jobId: root.job_id, at, count, jobIds }
}

export function listOrders(req: OrdersListReq): OrdersListRes {
  const tab: OrdersTab = TAB_WHERE[req.tab] ? req.tab : 'all'
  const batch = tab === 'shipped' ? lastDispatchBatch() : null
  const lastOnly = tab === 'shipped' && !!req.lastDispatch
  // 발송완료 탭은 기간을 따로 주지 않으면 최근 30일 (null은 '전체 기간'으로 명시한 것). 최종 발송건만 볼 때는 기간 무시
  const shippedDefault = tab === 'shipped' && req.from === undefined && req.to === undefined
  const w = buildWhere({ ...req, tab, ...(lastOnly ? { from: null, to: null } : shippedDefault ? { from: addDays(todayKst(), -29), to: null } : {}) })
  if (lastOnly) {
    const ids = batch?.jobIds ?? []
    w.sql.push(
      ids.length
        ? `v.product_order_id IN (SELECT product_order_id FROM job_items WHERE result = 'success' AND job_id IN ${inList(ids)})`
        : `0 = 1`
    )
    w.params.push(...ids)
  }
  const allowed = TAB_STATUSES[tab]
  const statusCounts: OrdersListRes['statusCounts'] = {}
  if (allowed) {
    const groups = getDb()
      .prepare(`SELECT v.ui_status s, COUNT(*) n FROM v_orders v WHERE ${w.sql.join(' AND ')} GROUP BY v.ui_status`)
      .all(...w.params) as { s: OrderUiStatus; n: number }[]
    for (const g of groups) if (allowed.includes(g.s)) statusCounts[g.s] = g.n
    const pick = (req.statuses ?? []).filter((s) => allowed.includes(s))
    if (pick.length) {
      w.sql.push(`v.ui_status IN ${inList(pick)}`)
      w.params.push(...pick)
    }
  }
  const raw = getDb()
    .prepare(`SELECT ${SELECT_COLS} ${FROM_JOIN} WHERE ${w.sql.join(' AND ')} ORDER BY ${TAB_ORDER[tab]}, v.order_id, v.product_order_id`)
    .all(...w.params) as RawRow[]
  const rows = finalizeRows(raw)
  const counts: Record<OrdersTab, number> = {
    new: countWhere(TAB_WHERE.new),
    ready: countWhere(TAB_WHERE.ready),
    cancel: countWhere(TAB_WHERE.cancel),
    shipped: tab === 'shipped' ? rows.length : 0,
    all: tab === 'all' ? rows.length : 0
  }
  return { tab, rows, counts, statusCounts, ...(tab === 'shipped' ? { lastDispatch: batch ? { jobId: batch.jobId, at: batch.at, count: batch.count } : null } : {}) }
}

export function getRowsByIds(ids: string[]): OrderRow[] {
  const raw = selectIn<RawRow>([...new Set(ids)], (ph) => `SELECT ${SELECT_COLS} ${FROM_JOIN} WHERE v.product_order_id IN ${ph} ORDER BY v.order_id, v.product_order_id`)
  return finalizeRows(raw)
}

/** 상품 선택 필터 — 최근 90일 결제 또는 처리 대기 중인 품목 */
export function productOptions(): ProductFilterOption[] {
  const since = addDays(todayKst(), -89)
  const rows = getDb()
    .prepare(
      `SELECT v.product_id, v.item_key, v.item_level,
              MAX(v.product_display) AS product_display, MAX(v.line_display) AS line_display, MAX(v.option_display) AS option_display,
              SUM(CASE WHEN v.ui_status IN ('NEW','READY') THEN v.quantity ELSE 0 END) AS pending_qty
         FROM v_orders v
        WHERE v.product_id IS NOT NULL AND (v.pay_ymd >= ? OR v.ui_status IN ('NEW','READY','CANCEL_REQ'))
        GROUP BY v.product_id, v.item_key, v.item_level`
    )
    .all(since) as {
    product_id: string
    item_key: string | null
    item_level: string | null
    product_display: string | null
    line_display: string | null
    option_display: string | null
    pending_qty: number
  }[]
  const products = new Map<string, ProductFilterOption>()
  const children: ProductFilterOption[] = []
  for (const r of rows) {
    const pKey = `P:${r.product_id}`
    let p = products.get(pKey)
    if (!p) {
      p = { key: pKey, name: r.product_display ?? r.line_display ?? r.product_id, level: 'product', parentKey: null, pendingQty: 0 }
      products.set(pKey, p)
    }
    p.pendingQty += r.pending_qty ?? 0
    if (r.item_key && r.item_key !== pKey && (r.item_level === 'option' || r.item_level === 'addon')) {
      children.push({
        key: r.item_key,
        name: (r.item_level === 'addon' ? r.line_display : r.option_display) ?? r.item_key,
        level: r.item_level,
        parentKey: pKey,
        pendingQty: r.pending_qty ?? 0
      })
    }
  }
  const byName = (a: ProductFilterOption, b: ProductFilterOption) => a.name.localeCompare(b.name, 'ko')
  const out: ProductFilterOption[] = []
  for (const p of [...products.values()].sort(byName)) {
    out.push(p)
    out.push(
      ...children
        .filter((c) => c.parentKey === p.key)
        .sort((a, b) => (a.level === b.level ? byName(a, b) : a.level === 'option' ? -1 : 1))
    )
  }
  return out
}

function parseJson(s: string): Record<string, string> {
  try {
    const o = JSON.parse(s) as unknown
    return o && typeof o === 'object' ? (o as Record<string, string>) : {}
  } catch {
    return {}
  }
}

export function packagesOf(productOrderIds: string[]): PackageBrief[] {
  if (!productOrderIds.length) return []
  const db = getDb()
  const nos = new Set(selectIn<{ package_no: string }>(productOrderIds, (ph) => `SELECT DISTINCT package_no FROM package_items WHERE product_order_id IN ${ph}`).map((r) => r.package_no))
  const out: PackageBrief[] = []
  for (const no of [...nos].sort()) {
    const p = db.prepare(`SELECT * FROM packages WHERE package_no = ?`).get(no) as
      | {
          package_no: string
          status: string
          carrier: string | null
          box_qty: number
          bundled: number
          exported_at: string | null
          export_count: number
          needs_reexport: number
          dispatched_at: string | null
          dissolved_at: string | null
        }
      | undefined
    if (!p) continue
    const members = (db.prepare(`SELECT product_order_id FROM package_items WHERE package_no = ? ORDER BY product_order_id`).all(no) as { product_order_id: string }[]).map(
      (m) => m.product_order_id
    )
    const trackings = db
      .prepare(`SELECT carrier, tracking_no, role, source, received_at FROM tracking_numbers WHERE package_no = ? ORDER BY received_at DESC, id DESC`)
      .all(no) as { carrier: string | null; tracking_no: string; role: string; source: string; received_at: string }[]
    out.push({
      packageNo: p.package_no,
      status: p.status,
      carrier: p.carrier,
      boxQty: p.box_qty,
      bundled: p.bundled === 1,
      exportedAt: p.exported_at,
      exportCount: p.export_count,
      needsReexport: p.needs_reexport === 1,
      dispatchedAt: p.dispatched_at,
      dissolvedAt: p.dissolved_at,
      productOrderIds: members,
      trackings: trackings.map((t) => ({ carrier: t.carrier, trackingNo: t.tracking_no, role: t.role, source: t.source, receivedAt: t.received_at }))
    })
  }
  // 활성 포장 먼저, 폐기된 포장은 뒤로
  return out.sort((a, b) => (a.dissolvedAt ? 1 : 0) - (b.dissolvedAt ? 1 : 0) || b.packageNo.localeCompare(a.packageNo))
}

export function orderDetail(productOrderId: string): OrderDetailRes {
  const db = getDb()
  const base = db.prepare(`SELECT order_id FROM product_orders WHERE product_order_id = ?`).get(productOrderId) as { order_id: string } | undefined
  if (!base) throw new UserError('주문 정보를 찾을 수 없습니다. 주문을 다시 가져온 뒤 시도해 주세요.')
  const ids = (db.prepare(`SELECT product_order_id FROM product_orders WHERE order_id = ? ORDER BY product_order_id`).all(base.order_id) as { product_order_id: string }[]).map(
    (r) => r.product_order_id
  )
  const rows = getRowsByIds(ids)
  const money = db
    .prepare(
      `SELECT SUM(product_amount) pa, SUM(discount_amount) da, SUM(seller_discount_amount) sda, SUM(payment_amount) pay,
              SUM(COALESCE(fee_payment,0)) fp, SUM(COALESCE(fee_sale,0)) fs, SUM(COALESCE(fee_channel,0)) fc, SUM(COALESCE(fee_interlock,0)) fi,
              SUM(fee) fee, MAX(fee_estimated_flag) est, SUM(settle) settle,
              SUM(expected_settlement_amount) exp_settle, COUNT(expected_settlement_amount) exp_n, COUNT(*) n
         FROM v_orders WHERE order_id = ?`
    )
    .get(base.order_id) as Record<string, number | null>
  const dfee = db
    .prepare(
      `SELECT SUM(df) df, SUM(sf) sf, SUM(dd) dd FROM (
         SELECT COALESCE(naver_package_number, '') pk, MAX(delivery_fee) df, MAX(section_delivery_fee) sf, MAX(delivery_discount) dd
           FROM product_orders WHERE order_id = ? GROUP BY pk
       )`
    )
    .get(base.order_id) as { df: number | null; sf: number | null; dd: number | null }

  const history = (
    db.prepare(`SELECT product_order_id, at, kind, text FROM order_history WHERE product_order_id IN ${inList(ids)} ORDER BY at DESC, id DESC`).all(...ids) as {
      product_order_id: string
      at: string
      kind: OrderHistoryEntry['kind']
      text: string
    }[]
  ).map((h) => ({ productOrderId: h.product_order_id, at: h.at, kind: h.kind, text: h.text }))

  const addressChanges: AddressChangeEntry[] = (
    db.prepare(`SELECT id, product_order_id, before, after, reason, changed_at FROM address_changes WHERE product_order_id IN ${inList(ids)} ORDER BY changed_at DESC, id DESC`).all(...ids) as {
      id: number
      product_order_id: string
      before: string
      after: string
      reason: string | null
      changed_at: string
    }[]
  ).map((a) => ({ id: a.id, productOrderId: a.product_order_id, before: parseJson(a.before), after: parseJson(a.after), reason: a.reason, changedAt: a.changed_at }))

  const focus = rows.find((r) => r.productOrderId === productOrderId) ?? rows[0]
  const address = focus && !focus.piiDeleted ? getAddressState(focus.productOrderId) : null
  const n = (k: string) => Number(money[k] ?? 0)
  return {
    orderId: base.order_id,
    focusProductOrderId: productOrderId,
    rows,
    amounts: {
      productAmount: n('pa'),
      discountAmount: n('da'),
      sellerDiscountAmount: n('sda'),
      paymentAmount: n('pay'),
      deliveryFee: dfee.df ?? 0,
      sectionDeliveryFee: dfee.sf ?? 0,
      deliveryDiscount: dfee.dd ?? 0,
      feePayment: n('fp'),
      feeSale: n('fs'),
      feeChannel: n('fc'),
      feeInterlock: n('fi'),
      feeTotal: n('fee'),
      feeEstimated: n('est') === 1,
      settle: n('settle'),
      expectedSettlement: n('exp_n') === n('n') && n('n') > 0 ? n('exp_settle') : null
    },
    history,
    addressChanges,
    packages: packagesOf(ids),
    address,
    addressEditable: !!address && rows.some((r) => r.productOrderId === focus?.productOrderId && PENDING.includes(r.uiStatus))
  }
}

/** 발송지연 예정일 기본값: 오늘 + 3영업일 (KST), 최소: 내일 */
function delayDates(now = new Date()): { def: string; min: string } {
  const today = todayKst(now)
  return { def: fmtDate(addBusinessDays(now.toISOString(), 3).toISOString()), min: addDays(today, 1) }
}

export function prepareAction(action: OrderActionKind, productOrderIds: string[]): PrepareActionRes {
  const rows = getRowsByIds(productOrderIds)
  const found = new Set(rows.map((r) => r.productOrderId))
  const excluded: PrepareActionRes['excluded'] = productOrderIds.filter((id) => !found.has(id)).map((id) => ({ productOrderId: id, reason: '주문 정보를 찾을 수 없습니다.' }))
  const eligible: OrderRow[] = []
  for (const r of rows) {
    let reason: string | null = null
    if (action === 'confirm') {
      if (r.uiStatus !== 'NEW') reason = r.uiStatus === 'CANCEL_REQ' ? '취소요청 주문입니다.' : '신규(발주확인 전) 주문이 아닙니다.'
    } else if (action === 'delay') {
      if (!PENDING.includes(r.uiStatus)) reason = r.uiStatus === 'CANCEL_REQ' ? '취소요청 주문입니다.' : '발송 전(신규·배송준비) 주문이 아닙니다.'
      else if (r.claimStatus && DISPATCH_BLOCK_CLAIM_STATUS.includes(r.claimStatus)) reason = '취소 진행 중인 주문입니다.'
    } else if (action === 'cancelApprove') {
      if (r.uiStatus !== 'CANCEL_REQ') reason = '취소요청 상태가 아닙니다.'
    }
    if (reason) excluded.push({ productOrderId: r.productOrderId, reason })
    else eligible.push(r)
  }
  const remainingNew = action === 'confirm' ? Math.max(0, countWhere(TAB_WHERE.new) - eligible.length) : 0
  const d = delayDates()
  return {
    eligible: eligible.map((r) => r.productOrderId),
    excluded,
    orderCount: new Set(eligible.map((r) => r.orderId)).size,
    amount: eligible.reduce((s, r) => s + r.paymentAmount, 0),
    remainingNew,
    delayDefaultDate: d.def,
    delayMinDate: d.min
  }
}
