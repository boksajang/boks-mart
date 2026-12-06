// 포장 그룹 서비스 (5장) — 불러오기·번호 발급·목록·합포장·인라인 편집
import { getDb, nowIso, selectIn, tx } from '../db'
import { getSettings } from '../services/config'
import { addOrderHistory } from '../services/jobs'
import { UserError } from '../ipc'
import { charLen, josa, stampTokens } from '@shared/format'
import type { CarrierKey } from '@shared/constants'
import { FARE_TYPES, type FareType } from '@shared/settings'
import type { LoadResult, PackageLine, PackageListResult, PackagePatch, PackageRow, PackageStatus, PackageWarning } from '@shared/ipc/invoice'
import { bundleKeyOf } from '../services/addressHash'
import { contentsSummary, formatPackageNo, joinMemos, lineText, packageLabelName, remoteArea, type LineSource } from './rules'

const SHIPPED_UI = ['DELIVERING', 'DELIVERED', 'DECIDED']
const CANCEL_UI = 'CANCEL_REQ'

interface PackageDbRow {
  package_no: string
  created_at: string
  status: PackageStatus
  carrier: string | null
  box_qty: number
  fare_type: string | null
  fare: number | null
  label_name: string | null
  delivery_memo: string | null
  bundled: number
  exported_file: string | null
  exported_at: string | null
  export_count: number
  export_template_id: number | null
  export_box_qty: number | null
  needs_reexport: number
  tracking_applied: string | null
  dispatched_at: string | null
  dissolved_at: string | null
}

interface MemberDbRow {
  package_no: string
  pi_rowid: number
  product_order_id: string
  order_id: string
  ui_status: string
  claim_status: string | null
  item_level: string | null
  product_name: string | null
  option_display: string | null
  line_display: string | null
  item_label_name: string | null
  quantity: number
  receiver_name: string | null
  receiver_tel1: string | null
  receiver_tel2: string | null
  zip: string | null
  addr1: string | null
  addr2: string | null
  delivery_memo: string | null
  address_conflict: number
  payment_at: string | null
  product_id: string | null
  tracking_no: string | null
  last_addr_change: string | null
}

// ── 번호 발급 ─────────────────────────────────────────────

/** 포장번호 발급 YYMMDD-NNN (KST 날짜, 트랜잭션 안에서 호출) */
export function nextPackageNo(now: Date = new Date()): string {
  const db = getDb()
  const ymd = stampTokens(now).YYMMDD
  const st = db.prepare(`INSERT INTO package_seq(ymd, last) VALUES(?, 1) ON CONFLICT(ymd) DO UPDATE SET last = last + 1 RETURNING last`)
  const exists = db.prepare(`SELECT 1 FROM packages WHERE package_no = ?`)
  for (let guard = 0; guard < 10000; guard++) {
    const { last } = st.get(ymd) as { last: number }
    const no = formatPackageNo(ymd, last)
    if (!exists.get(no)) return no
  }
  throw new Error('포장번호를 발급할 수 없습니다.')
}

function insertPackage(no: string, opts: { bundled?: boolean } = {}): void {
  const s = getSettings().shipping
  getDb()
    .prepare(
      `INSERT INTO packages(package_no, created_at, status, carrier, box_qty, fare_type, fare, bundled)
       VALUES(?, ?, 'draft', ?, ?, ?, ?, ?)`
    )
    .run(no, nowIso(), s.carrier, clampBox(s.boxQty), s.fareType, s.fare ?? null, opts.bundled ? 1 : 0)
}

function clampBox(n: number | null | undefined): number {
  const v = Math.round(Number(n) || 1)
  return Math.max(1, Math.min(99, v))
}

// ── 불러오기 ──────────────────────────────────────────────

/** 배송준비 주문 불러오기 — 포장에 없는 주문은 주문번호별로 새 포장, 취소완료 건 정리 */
export function loadReadyOrders(): LoadResult {
  const db = getDb()
  return tx(() => {
    const res: LoadResult = { created: 0, added: 0, removedCanceled: 0, dissolved: 0 }

    // 1) 활성 포장(발송 전)에서 취소완료된 상품주문 빼기
    const canceled = db
      .prepare(
        `SELECT pi.package_no, pi.product_order_id
         FROM package_items pi
         JOIN packages p ON p.package_no = pi.package_no
         JOIN v_orders o ON o.product_order_id = pi.product_order_id
         WHERE p.dissolved_at IS NULL AND p.status IN ('draft','exported') AND o.ui_status = 'CANCELED'`
      )
      .all() as { package_no: string; product_order_id: string }[]
    const del = db.prepare(`DELETE FROM package_items WHERE package_no = ? AND product_order_id = ?`)
    for (const c of canceled) {
      del.run(c.package_no, c.product_order_id)
      addOrderHistory(c.product_order_id, 'app', `포장 ${c.package_no}에서 제외(취소완료)`)
      res.removedCanceled++
    }

    // 2) 빈 포장 폐기
    const empty = db
      .prepare(
        `SELECT package_no FROM packages p
         WHERE p.dissolved_at IS NULL AND p.status IN ('draft','exported')
           AND NOT EXISTS (SELECT 1 FROM package_items pi WHERE pi.package_no = p.package_no)`
      )
      .all() as { package_no: string }[]
    const dissolve = db.prepare(`UPDATE packages SET dissolved_at = ? WHERE package_no = ?`)
    for (const e of empty) {
      dissolve.run(nowIso(), e.package_no)
      res.dissolved++
    }

    // 3) 포장에 없는 배송준비 주문 → 주문번호별 포장
    const loose = db
      .prepare(
        `SELECT o.product_order_id, o.order_id FROM v_orders o
         WHERE o.ui_status = 'READY'
           AND NOT EXISTS (SELECT 1 FROM v_active_package_items a WHERE a.product_order_id = o.product_order_id)
         ORDER BY o.payment_at, o.order_id, o.product_order_id`
      )
      .all() as { product_order_id: string; order_id: string }[]
    const byOrder = new Map<string, string[]>()
    for (const r of loose) {
      const arr = byOrder.get(r.order_id) ?? []
      arr.push(r.product_order_id)
      byOrder.set(r.order_id, arr)
    }
    const findDraft = db.prepare(
      `SELECT p.package_no FROM packages p
       JOIN package_items pi ON pi.package_no = p.package_no
       JOIN product_orders po ON po.product_order_id = pi.product_order_id
       WHERE p.dissolved_at IS NULL AND p.status = 'draft' AND po.order_id = ?
       ORDER BY p.created_at LIMIT 1`
    )
    const addItem = db.prepare(`INSERT OR IGNORE INTO package_items(package_no, product_order_id) VALUES(?, ?)`)
    for (const [orderId, pos] of byOrder) {
      const existing = findDraft.get(orderId) as { package_no: string } | undefined
      let no: string
      if (existing) {
        no = existing.package_no
        res.added += pos.length
      } else {
        no = nextPackageNo()
        insertPackage(no)
        res.created++
      }
      for (const po of pos) addItem.run(no, po)
    }
    return res
  })
}

// ── 목록 ──────────────────────────────────────────────────

function loadMembers(packageNos: string[] | null): MemberDbRow[] {
  const db = getDb()
  const base = `
    SELECT pi.package_no, pi.rowid AS pi_rowid, o.product_order_id, o.order_id, o.ui_status, o.claim_status, o.item_level,
           o.product_name, o.option_display, o.line_display, o.item_label_name, o.quantity,
           o.receiver_name, o.receiver_tel1, o.receiver_tel2, o.zip, o.addr1, o.addr2, o.delivery_memo,
           o.address_conflict, o.payment_at, o.product_id, o.tracking_no,
           (SELECT MAX(ac.changed_at) FROM address_changes ac WHERE ac.product_order_id = o.product_order_id) AS last_addr_change
    FROM package_items pi
    JOIN packages p ON p.package_no = pi.package_no
    JOIN v_orders o ON o.product_order_id = pi.product_order_id`
  if (packageNos === null) {
    return db.prepare(`${base} WHERE p.dissolved_at IS NULL ORDER BY pi.package_no, pi.rowid`).all() as MemberDbRow[]
  }
  return selectIn<MemberDbRow>(packageNos, (ph) => `${base} WHERE pi.package_no IN ${ph} ORDER BY pi.package_no, pi.rowid`)
}

function loadPackages(packageNos: string[] | null): PackageDbRow[] {
  if (packageNos === null) return getDb().prepare(`SELECT * FROM packages WHERE dissolved_at IS NULL ORDER BY package_no`).all() as PackageDbRow[]
  return selectIn<PackageDbRow>(packageNos, (ph) => `SELECT * FROM packages WHERE package_no IN ${ph}`)
}

function levelOf(v: string | null): PackageLine['level'] {
  return v === 'addon' ? 'addon' : v === 'option' ? 'option' : 'single'
}

/** 내용물 줄 정렬: 주문 → 상품 → (단일·옵션 먼저, 추가상품 나중) → 포장 등록 순 */
function sortMembers(ms: MemberDbRow[]): MemberDbRow[] {
  const firstSeen = new Map<string, number>()
  for (const m of ms) if (!firstSeen.has(m.order_id)) firstSeen.set(m.order_id, m.pi_rowid)
  return [...ms].sort((a, b) => {
    const oa = firstSeen.get(a.order_id)! - firstSeen.get(b.order_id)!
    if (oa) return oa
    const pa = (a.product_id ?? '').localeCompare(b.product_id ?? '')
    if (pa) return pa
    const la = (a.item_level === 'addon' ? 1 : 0) - (b.item_level === 'addon' ? 1 : 0)
    if (la) return la
    return a.pi_rowid - b.pi_rowid
  })
}

/** 합포장 비교 키 — 공용 addressHash.bundleKeyOf (수집·배송지 변경과 같은 규칙) */
function keyOf(m: MemberDbRow): string | null {
  return bundleKeyOf({ receiverName: m.receiver_name, tel1: m.receiver_tel1, zip: m.zip, addr1: m.addr1, addr2: m.addr2 })
}

/** 포장 행 만들기 (DB 행 + 소속 상품주문) */
function buildRow(p: PackageDbRow, membersRaw: MemberDbRow[]): PackageRow {
  const s = getSettings()
  const members = sortMembers(membersRaw)
  const lines: PackageLine[] = []
  const sources: LineSource[] = []
  for (const m of members) {
    const level = levelOf(m.item_level)
    const display = (m.line_display ?? m.product_name ?? '').trim()
    const option = m.option_display && m.option_display.trim() ? m.option_display.trim() : null
    const src: LineSource = {
      productOrderId: m.product_order_id,
      orderId: m.order_id,
      level,
      productName: m.product_name ?? display,
      display,
      option,
      quantity: m.quantity,
      itemLabel: m.item_label_name
    }
    sources.push(src)
    lines.push({ productOrderId: m.product_order_id, orderId: m.order_id, level, display, option, quantity: m.quantity, uiStatus: m.ui_status, text: lineText(src) })
  }
  const first = members[0]
  const orderIds: string[] = []
  for (const m of members) if (!orderIds.includes(m.order_id)) orderIds.push(m.order_id)
  const labelAuto = packageLabelName(sources, s.print)
  const memoAuto = joinMemos(members.map((m) => m.delivery_memo))
  const cancelRequested = members.some((m) => m.ui_status === CANCEL_UI)
  const allShipped = members.length > 0 && members.every((m) => SHIPPED_UI.includes(m.ui_status))
  const displayStatus: PackageStatus = p.status !== 'dispatched' && allShipped ? 'dispatched' : p.status
  const addrChangedAfterExport = p.status === 'exported' && !!p.exported_at && members.some((m) => !!m.last_addr_change && m.last_addr_change > p.exported_at!)
  const needsReexport = displayStatus !== 'dispatched' && (p.needs_reexport === 1 || addrChangedAfterExport)
  const keys = new Set(members.map((m) => keyOf(m) ?? ''))

  const warnings: PackageWarning[] = []
  if (!first?.addr1?.trim()) warnings.push('noAddress')
  if (!first?.receiver_tel1?.trim() && !first?.receiver_tel2?.trim()) warnings.push('noPhone')
  if (remoteArea(first?.zip)) warnings.push('remote')
  if (cancelRequested) warnings.push('cancelReq')
  if (needsReexport) warnings.push('reexport')
  if (members.some((m) => m.address_conflict === 1)) warnings.push('addressConflict')
  if (keys.size > 1) warnings.push('bundleMismatch')

  const fullLines = lines.map((l) => l.text)
  return {
    packageNo: p.package_no,
    status: p.status,
    displayStatus,
    createdAt: p.created_at,
    carrier: (p.carrier as CarrierKey | null) ?? null,
    bundled: p.bundled === 1 || orderIds.length > 1,
    orderIds,
    productOrderIds: members.map((m) => m.product_order_id),
    receiverName: first?.receiver_name ?? '',
    tel1: first?.receiver_tel1 ?? '',
    tel2: first?.receiver_tel2 ?? '',
    zip: first?.zip ?? '',
    addr1: first?.addr1 ?? '',
    addr2: first?.addr2 ?? '',
    lines,
    contentsText: contentsSummary(fullLines),
    contentsFull: fullLines,
    totalQty: members.reduce((a, m) => a + (m.quantity || 0), 0),
    labelName: p.label_name ?? labelAuto,
    labelAuto,
    labelOverridden: p.label_name !== null,
    boxQty: p.box_qty,
    fareType: (FARE_TYPES.includes(p.fare_type as FareType) ? p.fare_type : s.shipping.fareType) as FareType,
    fare: p.fare,
    deliveryMemo: p.delivery_memo ?? memoAuto,
    memoAuto,
    memoOverridden: p.delivery_memo !== null,
    exportedFile: p.exported_file,
    exportedAt: p.exported_at,
    exportCount: p.export_count,
    exportBoxQty: p.export_box_qty,
    needsReexport,
    trackingNo: p.tracking_applied ?? (allShipped ? (first?.tracking_no ?? null) : null),
    dispatchedAt: p.dispatched_at,
    cancelRequested,
    candidateCount: 0,
    bundleKey: first ? keyOf(first) : null,
    warnings
  }
}

/** 포장 행 조회 (요청 순서 유지). packageNos=null이면 활성 포장 전부 */
export function getPackageRows(packageNos: string[] | null): PackageRow[] {
  const pkgs = loadPackages(packageNos)
  const members = loadMembers(packageNos === null ? null : pkgs.map((p) => p.package_no))
  const byPkg = new Map<string, MemberDbRow[]>()
  for (const m of members) {
    const arr = byPkg.get(m.package_no) ?? []
    arr.push(m)
    byPkg.set(m.package_no, arr)
  }
  const rows = pkgs.map((p) => buildRow(p, byPkg.get(p.package_no) ?? []))
  if (packageNos === null) return rows
  const map = new Map(rows.map((r) => [r.packageNo, r]))
  return packageNos.map((n) => map.get(n)).filter((r): r is PackageRow => !!r)
}

/** 주문 내역서에 넣지 않는 상품주문 상태 (취소완료·결제대기) */
const SHEET_SKIP_UI = ['CANCELED', 'WAITING']

/**
 * 주문 내역서용 포장 행 — 주문 화면에서 고른 상품주문 기준.
 * 고른 상품주문이 포장(송장 만들기)에 들어 있으면 그 포장 그대로(합포장 포함), 아직 포장 전이거나 앱 밖에서 발송한 주문은
 * 주문번호 단위로 묶는다(송장 만들기가 포장을 처음 만드는 기준과 같음). 같은 주문의 다른 상품주문도 함께 넣는다.
 * 취소요청이 있는 묶음은 빼고 개수만 돌려준다. 순서: 요청 순서(주문 화면 정렬)
 */
export function sheetPackageRows(productOrderIds: string[]): { rows: PackageRow[]; excludedCancel: number } {
  const ids = [...new Set(productOrderIds)]
  if (!ids.length) return { rows: [], excludedCancel: 0 }
  // 같은 주문의 상품주문까지 넓힌다
  const orderOf = selectIn<{ product_order_id: string; order_id: string }>(ids, (ph) => `SELECT product_order_id, order_id FROM v_orders WHERE product_order_id IN ${ph}`)
  const orderRank = new Map<string, number>()
  const rankOfPo = new Map(ids.map((id, i) => [id, i]))
  for (const r of orderOf) {
    const i = rankOfPo.get(r.product_order_id)!
    if (!orderRank.has(r.order_id) || orderRank.get(r.order_id)! > i) orderRank.set(r.order_id, i)
  }
  const orderIds = [...orderRank.keys()]
  if (!orderIds.length) return { rows: [], excludedCancel: 0 }
  const memberSql = (ph: string) => `
    SELECT '' AS package_no, 0 AS pi_rowid, o.product_order_id, o.order_id, o.ui_status, o.claim_status, o.item_level,
           o.product_name, o.option_display, o.line_display, o.item_label_name, o.quantity,
           o.receiver_name, o.receiver_tel1, o.receiver_tel2, o.zip, o.addr1, o.addr2, o.delivery_memo,
           o.address_conflict, o.payment_at, o.product_id, o.tracking_no, NULL AS last_addr_change
    FROM v_orders o WHERE o.order_id IN ${ph}
    ORDER BY o.payment_at, o.order_id, o.product_order_id`
  const all = selectIn<MemberDbRow>(orderIds, memberSql).filter((m) => !SHEET_SKIP_UI.includes(m.ui_status))
  // 상품주문 → 소속 포장 (해체되지 않은 것 중 가장 최근)
  const pkgOf = new Map<string, string>()
  const links = selectIn<{ product_order_id: string; package_no: string }>(
    all.map((m) => m.product_order_id),
    (ph) => `SELECT pi.product_order_id, pi.package_no FROM package_items pi JOIN packages p ON p.package_no = pi.package_no
             WHERE p.dissolved_at IS NULL AND pi.product_order_id IN ${ph} ORDER BY p.created_at, p.package_no`
  )
  for (const l of links) pkgOf.set(l.product_order_id, l.package_no)

  type Unit = { rank: number; row: PackageRow }
  const units: Unit[] = []
  const pkgNos = [...new Set(all.map((m) => pkgOf.get(m.product_order_id)).filter((v): v is string => !!v))]
  const pkgRows = new Map(getPackageRows(pkgNos).map((r) => [r.packageNo, r]))
  for (const no of pkgNos) {
    const row = pkgRows.get(no)
    if (!row || !row.productOrderIds.length) continue
    const rank = Math.min(...row.orderIds.map((o) => orderRank.get(o) ?? Number.MAX_SAFE_INTEGER))
    units.push({ rank, row })
  }
  // 포장에 없는 상품주문 → 주문번호 단위 (포장 전 표시: 포장번호 비움)
  const loose = new Map<string, MemberDbRow[]>()
  all.forEach((m, i) => {
    if (pkgOf.has(m.product_order_id)) return
    const arr = loose.get(m.order_id) ?? []
    arr.push({ ...m, pi_rowid: i })
    loose.set(m.order_id, arr)
  })
  const s = getSettings()
  for (const [orderId, members] of loose) {
    const virtual: PackageDbRow = {
      package_no: '',
      created_at: members[0].payment_at ?? '',
      status: 'draft',
      carrier: null,
      box_qty: 1,
      fare_type: s.shipping.fareType,
      fare: null,
      label_name: null,
      delivery_memo: null,
      bundled: 0,
      exported_file: null,
      exported_at: null,
      export_count: 0,
      export_template_id: null,
      export_box_qty: null,
      needs_reexport: 0,
      tracking_applied: null,
      dispatched_at: null,
      dissolved_at: null
    }
    units.push({ rank: orderRank.get(orderId) ?? Number.MAX_SAFE_INTEGER, row: buildRow(virtual, members) })
  }
  units.sort((a, b) => a.rank - b.rank)
  const excludedCancel = units.filter((u) => u.row.cancelRequested).length
  return { rows: units.filter((u) => !u.row.cancelRequested).map((u) => u.row), excludedCancel }
}

/** 묶을 수 있는 포장인가 (발송 전·취소요청 없음) */
function bundlable(r: PackageRow): boolean {
  return r.displayStatus !== 'dispatched' && r.status !== 'partial' && !r.cancelRequested && r.productOrderIds.length > 0
}

/** 송장 만들기 목록 */
export function listPackages(showAll: boolean): PackageListResult {
  const db = getDb()
  const all = getPackageRows(null).filter((r) => r.productOrderIds.length > 0)

  // 합포장 후보: 발송 전 포장 중 같은 키
  const groups = new Map<string, PackageRow[]>()
  for (const r of all) {
    if (!r.bundleKey || !bundlable(r)) continue
    const arr = groups.get(r.bundleKey) ?? []
    arr.push(r)
    groups.set(r.bundleKey, arr)
  }
  for (const arr of groups.values()) for (const r of arr) r.candidateCount = arr.length - 1

  const rows = all.filter((r) => {
    if (showAll) return true
    if (r.displayStatus === 'dispatched') return false
    if (r.status === 'exported' && !r.needsReexport && !r.cancelRequested) return false
    return true
  })

  const excludedCancel = (
    db
      .prepare(
        `SELECT COUNT(*) n FROM v_orders o
         WHERE o.ui_status = 'CANCEL_REQ' AND o.status = 'PAYED' AND o.place_order_status = 'OK'
           AND NOT EXISTS (SELECT 1 FROM v_active_package_items a WHERE a.product_order_id = o.product_order_id)`
      )
      .get() as { n: number }
  ).n

  let candidateGroups = 0
  for (const arr of groups.values()) if (arr.filter((r) => r.status === 'draft').length > 1) candidateGroups++

  return {
    rows,
    excludedCancel,
    reexportCount: all.filter((r) => r.needsReexport).length,
    candidateGroups
  }
}

// ── 합포장 ────────────────────────────────────────────────

function ensureMutable(r: PackageRow): void {
  if (r.displayStatus === 'dispatched' || r.status === 'partial') throw new UserError(`포장 ${josa(r.packageNo, '은/는')} 이미 발송되어 바꿀 수 없습니다.`)
}

/** 선택 묶기 — 가장 먼저 만든 포장 번호로 합친다 */
export function bundlePackages(packageNos: string[]): { packageNo: string; merged: number } {
  const uniq = [...new Set(packageNos)]
  if (uniq.length < 2) throw new UserError('묶을 포장을 2개 이상 선택하세요.')
  return tx(() => mergeInto(uniq))
}

function mergeInto(packageNos: string[]): { packageNo: string; merged: number } {
  const db = getDb()
  const rows = getPackageRows(packageNos)
  if (rows.length !== packageNos.length) throw new UserError('일부 포장을 찾을 수 없습니다. 목록을 새로 고친 뒤 다시 시도하세요.')
  for (const r of rows) {
    ensureMutable(r)
    if (r.cancelRequested) throw new UserError(`포장 ${r.packageNo}에 취소요청이 있어 묶을 수 없습니다.`)
  }
  rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.packageNo.localeCompare(b.packageNo))
  const target = rows[0]
  const others = rows.slice(1)
  const addItem = db.prepare(`INSERT OR IGNORE INTO package_items(package_no, product_order_id) VALUES(?, ?)`)
  const now = nowIso()
  const anyExported = rows.some((r) => r.exportCount > 0)
  for (const o of others) {
    for (const po of o.productOrderIds) {
      addItem.run(target.packageNo, po)
      addOrderHistory(po, 'app', `합포장: ${o.packageNo} → ${target.packageNo}`)
    }
    db.prepare(`UPDATE packages SET dissolved_at = ? WHERE package_no = ?`).run(now, o.packageNo)
  }
  const fare = getSettings().shipping.fare
  db.prepare(
    `UPDATE packages SET bundled = 1, box_qty = 1, fare = ?,
       needs_reexport = CASE WHEN ? = 1 THEN 1 ELSE needs_reexport END,
       export_count = MAX(export_count, ?)
     WHERE package_no = ?`
  ).run(fare ?? null, anyExported ? 1 : 0, Math.max(...rows.map((r) => r.exportCount)), target.packageNo)
  return { packageNo: target.packageNo, merged: others.length }
}

/** 합포장 후보 모두 묶기 — 작성 전 포장만 */
export function bundleAllCandidates(): { groups: number; merged: number } {
  return tx(() => {
    const rows = getPackageRows(null).filter((r) => r.status === 'draft' && bundlable(r) && r.bundleKey)
    const groups = new Map<string, string[]>()
    for (const r of rows) {
      const arr = groups.get(r.bundleKey!) ?? []
      arr.push(r.packageNo)
      groups.set(r.bundleKey!, arr)
    }
    let g = 0
    let merged = 0
    for (const nos of groups.values()) {
      if (nos.length < 2) continue
      const r = mergeInto(nos)
      g++
      merged += r.merged
    }
    return { groups: g, merged }
  })
}

/** 묶음 풀기 — 주문번호마다 포장 하나. 첫 주문은 기존 포장번호 유지 */
export function unbundlePackages(packageNos: string[]): { created: number } {
  const db = getDb()
  return tx(() => {
    let created = 0
    const rows = getPackageRows([...new Set(packageNos)])
    for (const r of rows) {
      ensureMutable(r)
      // 포장 등록 순서로 주문 나열 (첫 주문 = 가장 먼저 들어온 주문)
      const order = db
        .prepare(
          `SELECT po.order_id, MIN(pi.rowid) AS first_rowid FROM package_items pi
           JOIN product_orders po ON po.product_order_id = pi.product_order_id
           WHERE pi.package_no = ? GROUP BY po.order_id ORDER BY first_rowid`
        )
        .all(r.packageNo) as { order_id: string }[]
      if (order.length < 2) {
        db.prepare(`UPDATE packages SET bundled = 0 WHERE package_no = ?`).run(r.packageNo)
        continue
      }
      const del = db.prepare(`DELETE FROM package_items WHERE package_no = ? AND product_order_id = ?`)
      const add = db.prepare(`INSERT INTO package_items(package_no, product_order_id) VALUES(?, ?)`)
      for (const o of order.slice(1)) {
        const no = nextPackageNo()
        insertPackage(no)
        created++
        const pos = r.lines.filter((l) => l.orderId === o.order_id).map((l) => l.productOrderId)
        for (const po of pos) {
          del.run(r.packageNo, po)
          add.run(no, po)
          addOrderHistory(po, 'app', `묶음 풀기: ${r.packageNo} → ${no}`)
        }
      }
      db.prepare(
        `UPDATE packages SET bundled = 0, needs_reexport = CASE WHEN export_count > 0 AND status = 'exported' THEN 1 ELSE needs_reexport END WHERE package_no = ?`
      ).run(r.packageNo)
    }
    return { created }
  })
}

// ── 인라인·일괄 편집 ─────────────────────────────────────

export function updatePackages(packageNos: string[], patch: PackagePatch): { updated: number; reexportMarked: number } {
  const db = getDb()
  const sets: string[] = []
  const vals: unknown[] = []
  if (patch.boxQty !== undefined) {
    const n = Number(patch.boxQty)
    if (!Number.isInteger(n) || n < 1 || n > 99) throw new UserError('박스수량은 1~99 사이 정수로 입력하세요.')
    sets.push('box_qty = ?')
    vals.push(n)
  }
  if (patch.fareType !== undefined) {
    if (!FARE_TYPES.includes(patch.fareType)) throw new UserError('운임구분은 신용·선불·착불 중 하나입니다.')
    sets.push('fare_type = ?')
    vals.push(patch.fareType)
  }
  if (patch.fare !== undefined) {
    if (patch.fare !== null && (!Number.isFinite(Number(patch.fare)) || Number(patch.fare) < 0)) throw new UserError('운임은 0 이상의 숫자로 입력하세요.')
    sets.push('fare = ?')
    vals.push(patch.fare === null ? null : Math.round(Number(patch.fare)))
  }
  if (patch.labelName !== undefined) {
    const { labelMaxLength: max, labelMulti } = getSettings().print
    const raw = patch.labelName === null ? '' : String(patch.labelName)
    // 줄바꿈 방식에서만 품목별 줄을 살리고(줄마다 제한), 그 밖에는 한 줄로 합친다
    const parts = raw.split(/\r\n|\r|\n/).map((x) => x.trim()).filter(Boolean)
    const v = labelMulti === 'newline' ? parts.join('\n') : parts.join(' ')
    if (labelMulti === 'newline' && parts.length > 20) throw new UserError('물품명 줄이 너무 많습니다. (최대 20줄)')
    const longest = Math.max(0, ...(labelMulti === 'newline' ? parts : [v]).map(charLen))
    if (longest > Math.max(max, 1) * 2) throw new UserError(`물품명이 너무 깁니다. (글자수 제한 ${max}자)`)
    sets.push('label_name = ?')
    vals.push(v || null)
  }
  if (patch.deliveryMemo !== undefined) {
    const v = patch.deliveryMemo === null ? '' : String(patch.deliveryMemo).trim()
    sets.push('delivery_memo = ?')
    vals.push(v || null)
  }
  if (!sets.length) return { updated: 0, reexportMarked: 0 }
  return tx(() => {
    const rows = getPackageRows([...new Set(packageNos)])
    const upd = db.prepare(`UPDATE packages SET ${sets.join(', ')} WHERE package_no = ?`)
    const mark = db.prepare(`UPDATE packages SET needs_reexport = 1 WHERE package_no = ?`)
    let updated = 0
    let reexportMarked = 0
    for (const r of rows) {
      ensureMutable(r)
      upd.run(...vals, r.packageNo)
      updated++
      // 이미 엑셀을 만든 포장의 송장 값이 바뀌면 재작성 필요
      if (r.status === 'exported' && !r.needsReexport) {
        mark.run(r.packageNo)
        reexportMarked++
      }
    }
    return { updated, reexportMarked }
  })
}

/** 상품주문번호 → 활성 포장번호 */
export function activePackageOf(productOrderId: string): string | null {
  const r = getDb().prepare(`SELECT package_no FROM v_active_package_items WHERE product_order_id = ? LIMIT 1`).get(productOrderId) as { package_no: string } | undefined
  return r?.package_no ?? null
}
