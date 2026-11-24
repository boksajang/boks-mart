// 배송지 변경(4-1장) — 앱 변경값(override_*) 기록, 네이버 반영 체크, 동기화 충돌 해결, 합포장 비교 키
import { getDb, nowIso, tx } from '../db'
import { UserError } from '../ipc'
import { addJobItems, addOrderHistory, finishJob, startJob } from '../services/jobs'
import { normalizeTel } from '@shared/format'
import type { AddressFields, AddressInfoRes, AddressState, ChangeAddressRes } from '@shared/ipc/orders'
import type { OrderUiStatus } from '@shared/constants'

export const EMPTY_ADDRESS: AddressFields = { receiverName: '', tel1: '', tel2: '', zip: '', addr1: '', addr2: '', deliveryMemo: '' }

const ADDRESS_KEYS = Object.keys(EMPTY_ADDRESS) as (keyof AddressFields)[]

// 해시 함수는 공용 모듈(services/addressHash)에 둔다 — 수집 모듈과 같은 값이 나와야 한다
import { addressFieldsHash, bundleKeyOf, bundleAddressHash } from '../services/addressHash'
export { addressFieldsHash, bundleKeyOf, bundleAddressHash }

export function cleanAddress(f: Partial<AddressFields> | null | undefined): AddressFields {
  const out = { ...EMPTY_ADDRESS }
  if (!f) return out
  for (const k of ADDRESS_KEYS) out[k] = String(f[k] ?? '').trim()
  return out
}

/**
 * conflict_naver_json 해석 — 앱 형식(receiverName…), DB 형식(receiver_name…), 네이버 형식(name, baseAddress…) 모두 허용
 */
export function parseAddressJson(json: string | null | undefined): AddressFields | null {
  if (!json) return null
  let o: Record<string, unknown>
  try {
    o = JSON.parse(json) as Record<string, unknown>
  } catch {
    return null
  }
  if (!o || typeof o !== 'object') return null
  const src = (o.shippingAddress && typeof o.shippingAddress === 'object' ? { ...(o.shippingAddress as Record<string, unknown>), shippingMemo: o.shippingMemo } : o) as Record<string, unknown>
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = src[k]
      if (v !== undefined && v !== null) return String(v)
    }
    return ''
  }
  return cleanAddress({
    receiverName: pick('receiverName', 'receiver_name', 'name'),
    tel1: pick('tel1', 'receiver_tel1', 'receiverTel1'),
    tel2: pick('tel2', 'receiver_tel2', 'receiverTel2'),
    zip: pick('zip', 'zipCode', 'zipcode'),
    addr1: pick('addr1', 'baseAddress'),
    addr2: pick('addr2', 'detailedAddress'),
    deliveryMemo: pick('deliveryMemo', 'delivery_memo', 'shippingMemo')
  })
}

interface PiiRow {
  product_order_id: string
  order_id: string
  status: string
  ui_status: OrderUiStatus
  line_display: string | null
  option_display: string | null
  pii_deleted_at: string | null
  address_conflict: number
  has_pii: number | null
  receiver_name: string | null
  receiver_tel1: string | null
  receiver_tel2: string | null
  zip: string | null
  addr1: string | null
  addr2: string | null
  delivery_memo: string | null
  override_receiver_name: string | null
  override_tel1: string | null
  override_tel2: string | null
  override_zip: string | null
  override_addr1: string | null
  override_addr2: string | null
  override_delivery_memo: string | null
  override_active: number | null
  override_synced: number | null
  override_at: string | null
  conflict_naver_json: string | null
}

function loadPiiRows(ids: string[]): PiiRow[] {
  if (!ids.length) return []
  const db = getDb()
  const out: PiiRow[] = []
  // SQLite 변수 한도를 넘지 않게 나눠 조회
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500)
    const rows = db
      .prepare(
        `SELECT v.product_order_id, v.order_id, v.status, v.ui_status, v.line_display, v.option_display, v.pii_deleted_at, v.address_conflict,
                CASE WHEN p.product_order_id IS NULL THEN 0 ELSE 1 END AS has_pii,
                p.receiver_name, p.receiver_tel1, p.receiver_tel2, p.zip, p.addr1, p.addr2, p.delivery_memo,
                p.override_receiver_name, p.override_tel1, p.override_tel2, p.override_zip, p.override_addr1, p.override_addr2, p.override_delivery_memo,
                p.override_active, p.override_synced, p.override_at, p.conflict_naver_json
           FROM v_orders v LEFT JOIN order_pii p ON p.product_order_id = v.product_order_id
          WHERE v.product_order_id IN (${part.map(() => '?').join(',')})`
      )
      .all(...part) as PiiRow[]
    out.push(...rows)
  }
  const order = new Map(ids.map((id, i) => [id, i]))
  return out.sort((a, b) => (order.get(a.product_order_id) ?? 0) - (order.get(b.product_order_id) ?? 0))
}

function naverOf(r: PiiRow): AddressFields {
  return cleanAddress({
    receiverName: r.receiver_name ?? '',
    tel1: r.receiver_tel1 ?? '',
    tel2: r.receiver_tel2 ?? '',
    zip: r.zip ?? '',
    addr1: r.addr1 ?? '',
    addr2: r.addr2 ?? '',
    deliveryMemo: r.delivery_memo ?? ''
  })
}

function overrideOf(r: PiiRow): AddressFields {
  return cleanAddress({
    receiverName: r.override_receiver_name ?? '',
    tel1: r.override_tel1 ?? '',
    tel2: r.override_tel2 ?? '',
    zip: r.override_zip ?? '',
    addr1: r.override_addr1 ?? '',
    addr2: r.override_addr2 ?? '',
    deliveryMemo: r.override_delivery_memo ?? ''
  })
}

function stateOf(r: PiiRow): AddressState {
  const naver = naverOf(r)
  const overridden = r.override_active === 1
  return {
    current: overridden ? overrideOf(r) : naver,
    naver,
    conflictNaver: r.address_conflict === 1 ? (parseAddressJson(r.conflict_naver_json) ?? naver) : null,
    overridden,
    synced: overridden && r.override_synced === 1,
    conflict: r.address_conflict === 1,
    overrideAt: r.override_at
  }
}

export function getAddressState(productOrderId: string): AddressState | null {
  const [r] = loadPiiRows([productOrderId])
  if (!r || !r.has_pii || r.pii_deleted_at) return null
  return stateOf(r)
}

const EDITABLE: OrderUiStatus[] = ['NEW', 'READY']

function lineOf(r: { line_display: string | null; option_display: string | null }): string {
  return [r.line_display, r.option_display].filter(Boolean).join(' · ')
}

function blockReason(rows: PiiRow[], requested: string[]): string | null {
  if (rows.length !== requested.length) return '주문 정보를 찾을 수 없습니다. 주문을 다시 가져온 뒤 시도해 주세요.'
  if (rows.some((r) => !EDITABLE.includes(r.ui_status))) return '발송 전(신규·배송준비) 주문만 배송지를 변경할 수 있습니다.'
  if (rows.some((r) => !r.has_pii || r.pii_deleted_at)) return '개인정보 보관 기간이 지나 배송지 정보가 삭제된 주문입니다.'
  return null
}

function activePackagesOf(ids: string[]): { packageNo: string; exportedAt: string | null; bundled: number; status: string; members: string[] }[] {
  if (!ids.length) return []
  const db = getDb()
  const pkgNos = new Set<string>()
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500)
    const rows = db
      .prepare(`SELECT DISTINCT package_no FROM v_active_package_items WHERE product_order_id IN (${part.map(() => '?').join(',')})`)
      .all(...part) as { package_no: string }[]
    rows.forEach((r) => pkgNos.add(r.package_no))
  }
  return [...pkgNos].sort().map((no) => {
    const p = db.prepare(`SELECT package_no, exported_at, bundled, status FROM packages WHERE package_no = ?`).get(no) as {
      package_no: string
      exported_at: string | null
      bundled: number
      status: string
    }
    const members = (db.prepare(`SELECT product_order_id FROM package_items WHERE package_no = ?`).all(no) as { product_order_id: string }[]).map((m) => m.product_order_id)
    return { packageNo: p.package_no, exportedAt: p.exported_at, bundled: p.bundled, status: p.status, members }
  })
}

function distinctOrderCount(members: string[]): number {
  if (!members.length) return 0
  const r = getDb()
    .prepare(`SELECT COUNT(DISTINCT order_id) n FROM product_orders WHERE product_order_id IN (${members.map(() => '?').join(',')})`)
    .get(...members) as { n: number }
  return r.n
}

export function getAddressInfo(productOrderIds: string[]): AddressInfoRes {
  const ids = [...new Set(productOrderIds)]
  if (!ids.length) throw new UserError('배송지를 변경할 주문을 선택해 주세요.')
  const rows = loadPiiRows(ids)
  if (!rows.length) throw new UserError('주문 정보를 찾을 수 없습니다.')
  const first = rows[0]
  const orderIds = [...new Set(rows.map((r) => r.order_id))]
  const siblingRows = getDb()
    .prepare(
      `SELECT product_order_id, line_display, option_display FROM v_orders
        WHERE order_id IN (${orderIds.map(() => '?').join(',')}) AND ui_status IN ('NEW','READY')
        ORDER BY product_order_id`
    )
    .all(...orderIds) as { product_order_id: string; line_display: string | null; option_display: string | null }[]
  const idSet = new Set(ids)
  const pk = activePackagesOf(ids)
  const blocked = blockReason(rows, ids)
  return {
    targets: rows.map((r) => ({ productOrderId: r.product_order_id, orderId: r.order_id, uiStatus: r.ui_status, line: lineOf(r) })),
    siblings: siblingRows.filter((s) => !idSet.has(s.product_order_id)).map((s) => ({ productOrderId: s.product_order_id, line: lineOf(s) })),
    address: stateOf(first),
    editable: !blocked,
    blockedReason: blocked,
    packages: pk.map((p) => ({
      packageNo: p.packageNo,
      exported: !!p.exportedAt,
      bundled: p.bundled === 1 || distinctOrderCount(p.members) > 1,
      memberCount: p.members.length,
      affectedCount: p.members.filter((m) => idSet.has(m)).length
    }))
  }
}

function validate(a: AddressFields): void {
  if (!a.receiverName) throw new UserError('수취인 이름을 입력해 주세요.')
  const t1 = normalizeTel(a.tel1)
  if (t1.length < 8 || t1.length > 12) throw new UserError('연락처1을 정확히 입력해 주세요. (숫자 8~12자리)')
  const t2 = normalizeTel(a.tel2)
  if (a.tel2 && (t2.length < 8 || t2.length > 12)) throw new UserError('연락처2를 정확히 입력하거나 비워 주세요.')
  if (!/^\d{5}$/.test(a.zip)) throw new UserError('우편번호는 숫자 5자리로 입력해 주세요.')
  if (!a.addr1) throw new UserError('기본주소를 입력해 주세요.')
  if (a.receiverName.length > 50 || a.addr1.length > 200 || a.addr2.length > 200 || a.deliveryMemo.length > 300) {
    throw new UserError('입력한 내용이 너무 깁니다.')
  }
}

/** 배송지 변경 저장 — 같은 주문·포장 단위 상품주문 목록 */
export function changeAddress(productOrderIds: string[], input: AddressFields, reason: string): ChangeAddressRes {
  const ids = [...new Set(productOrderIds)]
  if (!ids.length) throw new UserError('배송지를 변경할 주문을 선택해 주세요.')
  const next = cleanAddress(input)
  validate(next)
  const memo = (reason ?? '').trim().slice(0, 300)

  const rows = loadPiiRows(ids)
  const blocked = blockReason(rows, ids)
  if (blocked) throw new UserError(blocked)

  const at = nowIso()
  const idSet = new Set(ids)
  const packages = activePackagesOf(ids)
  const reexport = packages.filter((p) => p.exportedAt && p.status !== 'dispatched')
  const partial = packages.filter((p) => (p.bundled === 1 || distinctOrderCount(p.members) > 1) && p.members.some((m) => !idSet.has(m)))
  const newHash = bundleAddressHash({ receiverName: next.receiverName, tel1: next.tel1, zip: next.zip, addr1: next.addr1, addr2: next.addr2 })

  const db = getDb()
  const upd = db.prepare(
    `UPDATE order_pii SET
       override_receiver_name = ?, override_tel1 = ?, override_tel2 = ?, override_zip = ?, override_addr1 = ?, override_addr2 = ?, override_delivery_memo = ?,
       override_active = 1, override_synced = 0, override_at = ?, override_base_hash = ?, conflict_naver_json = NULL, address_hash = ?
     WHERE product_order_id = ?`
  )
  const insChange = db.prepare(`INSERT INTO address_changes(product_order_id, before, after, reason, changed_at) VALUES(?, ?, ?, ?, ?)`)
  const clearConflict = db.prepare(`UPDATE product_orders SET address_conflict = 0 WHERE product_order_id = ?`)
  const markPkg = db.prepare(`UPDATE packages SET needs_reexport = 1 WHERE package_no = ?`)

  tx(() => {
    for (const r of rows) {
      const before = stateOf(r).current
      const naverHash = addressFieldsHash(naverOf(r))
      upd.run(next.receiverName, next.tel1, next.tel2, next.zip, next.addr1, next.addr2, next.deliveryMemo, at, naverHash, newHash, r.product_order_id)
      insChange.run(r.product_order_id, JSON.stringify(before), JSON.stringify(next), memo || null, at)
      if (r.address_conflict) clearConflict.run(r.product_order_id)
      addOrderHistory(r.product_order_id, 'address', `앱에서 배송지를 변경했습니다.${memo ? ` (사유: ${memo})` : ''}`, at)
    }
    for (const p of reexport) markPkg.run(p.packageNo)
  })

  const orderIds = [...new Set(rows.map((r) => r.order_id))]
  const jobId = startJob('ADDRESS', {
    total: rows.length,
    memo: `배송지 변경 ${rows.length}건 (주문 ${orderIds.join(', ')})${memo ? ` · ${memo}` : ''}`,
    meta: { orderIds, reexportPackages: reexport.map((p) => p.packageNo), partialBundlePackages: partial.map((p) => p.packageNo) }
  })
  addJobItems(
    jobId,
    rows.map((r) => {
      const pkg = packages.find((p) => p.members.includes(r.product_order_id))
      return {
        productOrderId: r.product_order_id,
        packageNo: pkg?.packageNo ?? null,
        result: 'success' as const,
        message: pkg && reexport.includes(pkg) ? '택배 엑셀 재작성 필요' : null
      }
    })
  )
  finishJob(jobId)

  return { changed: rows.length, jobId, reexportPackages: reexport.map((p) => p.packageNo), partialBundlePackages: partial.map((p) => p.packageNo) }
}

/** '네이버에도 수정함' 체크/해제 — 앱 변경값이 있는 건만 */
export function markAddressSynced(productOrderIds: string[], synced: boolean): number {
  const ids = [...new Set(productOrderIds)]
  if (!ids.length) return 0
  const at = nowIso()
  let n = 0
  tx(() => {
    const st = getDb().prepare(`UPDATE order_pii SET override_synced = ? WHERE product_order_id = ? AND override_active = 1 AND override_synced <> ?`)
    for (const id of ids) {
      const r = st.run(synced ? 1 : 0, id, synced ? 1 : 0)
      if (r.changes) {
        n++
        addOrderHistory(id, 'address', synced ? '스마트스토어센터에도 배송지를 수정했다고 표시했습니다.' : '네이버 반영 표시를 해제했습니다.', at)
      }
    }
  })
  return n
}

/**
 * 동기화 충돌 해결
 * - app: 앱 주소 유지 → 네이버의 새 주소를 기준 주소로 받아들이고(override_base_hash 갱신) 충돌 해제
 * - naver: 네이버 주소 사용 → 앱 변경값을 지우고 충돌 해제
 */
export function resolveAddressConflict(productOrderIds: string[], use: 'app' | 'naver'): number {
  const ids = [...new Set(productOrderIds)]
  const rows = loadPiiRows(ids).filter((r) => r.has_pii && !r.pii_deleted_at)
  if (!rows.length) throw new UserError('주소를 확인할 주문을 찾을 수 없습니다.')
  const db = getDb()
  const at = nowIso()
  const addressMoved: string[] = []
  tx(() => {
    for (const r of rows) {
      // 충돌 때 받은 네이버 새 값이 있으면 그것을 네이버 주소로 확정
      const naverNew = parseAddressJson(r.conflict_naver_json) ?? naverOf(r)
      db.prepare(
        `UPDATE order_pii SET receiver_name = ?, receiver_tel1 = ?, receiver_tel2 = ?, zip = ?, addr1 = ?, addr2 = ?, delivery_memo = ?, conflict_naver_json = NULL
          WHERE product_order_id = ?`
      ).run(naverNew.receiverName, naverNew.tel1, naverNew.tel2, naverNew.zip, naverNew.addr1, naverNew.addr2, naverNew.deliveryMemo, r.product_order_id)
      const keepApp = use === 'app' && r.override_active === 1
      if (keepApp) {
        const cur = overrideOf(r)
        db.prepare(`UPDATE order_pii SET override_base_hash = ?, address_hash = ? WHERE product_order_id = ?`).run(
          addressFieldsHash(naverNew),
          bundleAddressHash({ receiverName: cur.receiverName, tel1: cur.tel1, zip: cur.zip, addr1: cur.addr1, addr2: cur.addr2 }),
          r.product_order_id
        )
      } else {
        db.prepare(
          `UPDATE order_pii SET override_active = 0, override_synced = 0, override_base_hash = NULL,
             override_receiver_name = NULL, override_tel1 = NULL, override_tel2 = NULL, override_zip = NULL, override_addr1 = NULL, override_addr2 = NULL, override_delivery_memo = NULL,
             address_hash = ?
           WHERE product_order_id = ?`
        ).run(bundleAddressHash({ receiverName: naverNew.receiverName, tel1: naverNew.tel1, zip: naverNew.zip, addr1: naverNew.addr1, addr2: naverNew.addr2 }), r.product_order_id)
        if (r.override_active === 1) {
          db.prepare(`INSERT INTO address_changes(product_order_id, before, after, reason, changed_at) VALUES(?, ?, ?, ?, ?)`).run(
            r.product_order_id,
            JSON.stringify(overrideOf(r)),
            JSON.stringify(naverNew),
            '주소 확인: 네이버 주소 사용',
            at
          )
        }
      }
      if (!keepApp && (r.override_active === 1 || addressFieldsHash(naverNew) !== addressFieldsHash(naverOf(r)))) addressMoved.push(r.product_order_id)
      db.prepare(`UPDATE product_orders SET address_conflict = 0, naver_address_changed = 0 WHERE product_order_id = ?`).run(r.product_order_id)
      addOrderHistory(r.product_order_id, 'address', keepApp ? '주소 확인: 앱에서 변경한 주소를 계속 사용합니다.' : '주소 확인: 네이버 주소를 사용합니다.', at)
    }
    // 이미 엑셀을 만든 포장은 네이버 주소로 바뀌면 다시 만들어야 한다
    if (addressMoved.length) {
      for (const p of activePackagesOf(addressMoved)) {
        if (p.exportedAt && p.status !== 'dispatched') db.prepare(`UPDATE packages SET needs_reexport = 1 WHERE package_no = ?`).run(p.packageNo)
      }
    }
  })
  return rows.length
}
