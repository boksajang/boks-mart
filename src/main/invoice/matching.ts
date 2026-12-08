// 매칭 미리보기 (6장 3단계, 6-1 판정) — 결과 파일 행 → 포장 그룹별 판정
import { getDb, selectIn } from '../db'
import { getSettings } from '../services/config'
import { type CarrierKey, DISPATCH_BLOCK_CLAIM_STATUS, PACKAGE_NO_RE, carrierFromText, isValidTracking, normTracking, trackingRule, trackingRuleText } from '@shared/constants'
import type { MultiBoxRule } from '@shared/settings'
import type { MatchRequest, MatchResult, MatchRow, MatchTracking, MatchVerdict, PackageRow, TrackingRole } from '@shared/ipc/invoice'
import { MATCH_VERDICT_LABEL } from '@shared/ipc/invoice'
import { getPackageRows } from './packages'
import { readResultGrid, detectColumns, digitsOnly, namesMatch } from './resultFile'

export interface FileRow {
  /** 원본 행 번호(1부터) */
  seq: number
  key: string
  tracking: string
  printedAt: string | null
  /** 이름 열 값 (이름 열이 없으면 null) */
  name?: string | null
  /** 택배사 열 값 (앱이 만든 송장 입력 엑셀 — 행마다 택배사). 택배사 열이 없으면 undefined */
  carrierText?: string
}

const PO_SPLIT = /[\s,;/|]+/

/** 표 → 파일 행 목록 */
export function extractFileRows(rows: string[][], headerRow: number, trackingCol: number, keyCol: number, printedAtCol: number | null | undefined, nameCol?: number | null, carrierCol?: number | null): FileRow[] {
  const out: FileRow[] = []
  const has = (c: number | null | undefined): c is number => c !== null && c !== undefined && c >= 0
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i]
    if (!r || !r.some((c) => c)) continue
    // 합계·소계 줄, 고유번호와 송장번호가 모두 빈 줄은 건너뛴다
    if (r.some((c) => /^(합\s*계|소\s*계|총\s*계)$/.test(c.trim()))) continue
    if (!(r[keyCol] ?? '').trim() && !(r[trackingCol] ?? '').trim()) continue
    const p = has(printedAtCol) ? (r[printedAtCol] ?? '').trim() : ''
    const fr: FileRow = { seq: i + 1, key: (r[keyCol] ?? '').trim().normalize('NFC'), tracking: (r[trackingCol] ?? '').trim(), printedAt: p || null }
    if (has(nameCol)) fr.name = (r[nameCol] ?? '').trim().normalize('NFC') || null
    if (has(carrierCol)) fr.carrierText = (r[carrierCol] ?? '').trim().normalize('NFC')
    out.push(fr)
  }
  return out
}

function parseTime(s: string | null): number | null {
  if (!s) return null
  const t = Date.parse(s.replace(/\./g, '-').replace(' ', 'T'))
  return Number.isNaN(t) ? null : t
}

/** 파일 안 순서(출력 시각이 있으면 시각 순) */
function orderTrackings(ts: MatchTracking[]): MatchTracking[] {
  const allTimed = ts.length > 1 && ts.every((t) => parseTime(t.printedAt) !== null)
  return [...ts].sort((a, b) => (allTimed ? parseTime(a.printedAt)! - parseTime(b.printedAt)! : 0) || a.seq - b.seq)
}

export interface PackageLookup {
  byNo(no: string): PackageRow | null
  /** 상품주문번호 → 활성 포장번호 */
  byProductOrder(po: string): string | null
  isDissolved(no: string): boolean
}

function dbLookup(keys: string[]): PackageLookup {
  const db = getDb()
  const nos = [...new Set(keys.filter((k) => PACKAGE_NO_RE.test(k)))]
  const rows = new Map(getPackageRows(nos).map((r) => [r.packageNo, r]))
  const dissolved = new Set(selectIn<{ package_no: string }>(nos, (ph) => `SELECT package_no FROM packages WHERE dissolved_at IS NOT NULL AND package_no IN ${ph}`).map((r) => r.package_no))
  const poStmt = db.prepare(`SELECT package_no FROM v_active_package_items WHERE product_order_id = ? LIMIT 1`)
  return {
    byNo(no) {
      if (rows.has(no)) return rows.get(no)!
      const r = getPackageRows([no])[0] ?? null
      if (r) rows.set(no, r)
      return r
    },
    byProductOrder(po) {
      return (poStmt.get(po) as { package_no: string } | undefined)?.package_no ?? null
    },
    isDissolved(no) {
      if (dissolved.has(no)) return true
      const p = db.prepare(`SELECT dissolved_at FROM packages WHERE package_no = ?`).get(no) as { dissolved_at: string | null } | undefined
      return !!p?.dissolved_at
    }
  }
}

function blockedClaim(r: PackageRow): boolean {
  if (r.cancelRequested) return true
  if (!r.productOrderIds.length) return false
  const db = getDb()
  const st = db.prepare(`SELECT claim_status FROM product_orders WHERE product_order_id = ?`)
  return r.productOrderIds.some((po) => DISPATCH_BLOCK_CLAIM_STATUS.includes(((st.get(po) as { claim_status: string | null } | undefined)?.claim_status ?? '') as string))
}

interface Group {
  id: string
  rawKey: string
  packageNo: string | null
  unmatchedReason: string | null
  notOrder: boolean
  rows: FileRow[]
}

/** 결과 파일 행 → 판정 (DB 조회는 lookup으로) */
export function matchFileRows(
  fileRows: FileRow[],
  opts: {
    /** 기본 택배사 (택배사 열이 없을 때 모든 행에 적용) */
    carrier: CarrierKey
    multiBoxRule: MultiBoxRule
    manualLinks?: Record<string, string>
    manualTracking?: Record<string, string>
    lookup: PackageLookup
    isBlocked?: (r: PackageRow) => boolean
  }
): MatchResult {
  const { lookup } = opts
  const isBlocked = opts.isBlocked ?? ((r: PackageRow) => r.cancelRequested)
  const groups = new Map<string, Group>()
  const order: string[] = []
  const push = (g: Omit<Group, 'rows'>, fr: FileRow) => {
    let cur = groups.get(g.id)
    if (!cur) {
      cur = { ...g, rows: [] }
      groups.set(g.id, cur)
      order.push(g.id)
    }
    cur.rows.push(fr)
  }

  for (const fr of fileRows) {
    const key = fr.key.replace(/\s+/g, ' ').trim()
    const linked = opts.manualLinks?.[key]
    if (linked) {
      push({ id: `P:${linked}`, rawKey: key, packageNo: linked, unmatchedReason: null, notOrder: false }, fr)
      continue
    }
    if (PACKAGE_NO_RE.test(key)) {
      const pkg = lookup.byNo(key)
      if (pkg && !lookup.isDissolved(key)) push({ id: `P:${key}`, rawKey: key, packageNo: key, unmatchedReason: null, notOrder: false }, fr)
      else
        push(
          { id: `K:${key}`, rawKey: key, packageNo: null, unmatchedReason: pkg ? '묶기·풀기로 폐기된 포장번호입니다. 행을 더블클릭해 포장을 직접 연결하세요.' : '앱에 없는 포장번호입니다. 행을 더블클릭해 포장을 직접 연결하세요.', notOrder: false },
          fr
        )
      continue
    }
    const pos = key.split(PO_SPLIT).filter(Boolean)
    if (pos.length && pos.every((p) => /^\d{10,20}$/.test(p)) && digitsOnly(key).length >= 14) {
      const pkgs = new Set(pos.map((p) => lookup.byProductOrder(p)))
      if (pkgs.size === 1 && !pkgs.has(null)) {
        const no = [...pkgs][0]!
        push({ id: `P:${no}`, rawKey: key, packageNo: no, unmatchedReason: null, notOrder: false }, fr)
      } else {
        push(
          {
            id: `K:${key}`,
            rawKey: key,
            packageNo: null,
            unmatchedReason: pkgs.has(null) ? '상품주문번호가 앱의 포장에 없습니다.' : '상품주문번호가 여러 포장에 나뉘어 있습니다.',
            notOrder: false
          },
          fr
        )
      }
      continue
    }
    // 주문 아님 — 고유번호가 비어 있거나 형식이 다름 (단건 임의 출력)
    push({ id: `N:${fr.seq}`, rawKey: key, packageNo: null, unmatchedReason: null, notOrder: true }, fr)
  }

  const counts = Object.fromEntries(Object.keys(MATCH_VERDICT_LABEL).map((k) => [k, 0])) as Record<MatchVerdict, number>
  const out: MatchRow[] = []
  const notOrders: MatchRow[] = []

  const defaultRule = trackingRule(opts.carrier)
  for (const id of order) {
    const g = groups.get(id)!
    // 택배사 열(송장 입력 엑셀)이 있으면 송장번호가 든 첫 행의 택배사, 없으면 기본 택배사
    const perRow = g.rows.some((fr) => fr.carrierText !== undefined)
    const carrierRow = g.rows.find((fr) => fr.tracking.trim()) ?? g.rows[0]
    const fileCarrier = perRow ? carrierFromText(carrierRow.carrierText) : null
    const carrier = fileCarrier ?? opts.carrier
    const rule = perRow ? trackingRule(carrier) : defaultRule
    const manual = opts.manualTracking?.[id]
    const rawTrackings: MatchTracking[] = manual
      ? [{ no: normTracking(manual, rule), seq: g.rows[0].seq, printedAt: null, valid: isValidTracking(manual, rule), role: 'use' }]
      : g.rows.map((fr) => ({ no: normTracking(fr.tracking, rule), seq: fr.seq, printedAt: fr.printedAt, valid: isValidTracking(fr.tracking, rule), role: 'discard' as TrackingRole }))
    // 같은 번호 중복 제거
    const seen = new Set<string>()
    const trackings = orderTrackings(rawTrackings.filter((t) => (t.no && seen.has(t.no) ? false : (seen.add(t.no), true))))
    const valid = trackings.filter((t) => t.valid)
    const invalidCount = trackings.length - valid.length

    const pkg = g.packageNo ? lookup.byNo(g.packageNo) : null
    const row: MatchRow = {
      id,
      verdict: 'ok',
      rawKey: g.rawKey,
      packageNo: g.packageNo,
      receiverName: pkg?.receiverName ?? '',
      contentsText: pkg?.contentsText ?? '',
      trackings,
      applied: null,
      boxFile: valid.length,
      boxExport: pkg ? (pkg.exportBoxQty ?? pkg.boxQty) : null,
      carrier,
      productOrderIds: pkg?.productOrderIds ?? [],
      orderIds: pkg?.orderIds ?? [],
      reason: '',
      selectable: false,
      defaultChecked: false,
      currentTracking: pkg?.trackingNo ?? null,
      fileReceiverName: g.rows.find((fr) => fr.name)?.name ?? null,
      nameMismatch: false
    }

    const finish = (v: MatchVerdict, reason = '', selectable = false, checked = false) => {
      row.verdict = v
      row.reason = reason
      row.selectable = selectable
      row.defaultChecked = checked
      // 이름 대조 — 다르면 보이되 기본 체크하지 않는다
      if (pkg && selectable && row.fileReceiverName && !namesMatch(row.fileReceiverName, pkg.receiverName)) {
        const names = [...new Set(g.rows.map((fr) => fr.name).filter((x): x is string => !!x))]
        if (names.every((n) => !namesMatch(n, pkg.receiverName))) {
          row.nameMismatch = true
          row.defaultChecked = false
          const msg = `수취인 이름이 다릅니다: 파일 ${row.fileReceiverName} / 주문 ${pkg.receiverName || '(이름 없음)'}`
          row.reason = reason ? `${msg} · ${reason}` : msg
        }
      }
      counts[v]++
      ;(v === 'notOrder' ? notOrders : out).push(row)
    }

    if (g.notOrder) {
      finish('notOrder', g.rawKey ? '포장번호 형식이 아닙니다.' : '고유번호가 비어 있습니다.')
      continue
    }
    if (!pkg) {
      finish('unmatched', g.unmatchedReason ?? '앱에 없는 포장번호입니다.')
      continue
    }
    if (!pkg.productOrderIds.length) {
      finish('unmatched', '포장에 남은 상품주문이 없습니다.')
      continue
    }
    if (!valid.length) {
      finish('invalid', trackings.length && trackings.some((t) => t.no) ? `송장번호가 ${trackingRuleText(rule)}가 아닙니다. 셀을 더블클릭해 직접 입력하세요.` : '송장번호가 비어 있습니다. 셀을 더블클릭해 직접 입력하세요.')
      continue
    }
    const invalidNote = invalidCount ? ` (잘못된 번호 ${invalidCount}개 제외)` : ''

    const dispatched = pkg.displayStatus === 'dispatched' || pkg.status === 'partial'
    if (dispatched) {
      const cur = pkg.trackingNo
      if (cur && valid.some((t) => t.no === cur) && valid.length === 1) {
        for (const t of trackings) t.role = t.no === cur ? 'use' : 'discard'
        row.applied = cur
        finish('dispatched', '이미 발송처리된 포장입니다.')
        continue
      }
      const fresh = valid.filter((t) => t.no !== cur)
      if (!cur || !fresh.length) {
        for (const t of trackings) t.role = t.no === cur ? 'use' : 'discard'
        row.applied = cur
        finish('dispatched', '이미 발송처리된 포장입니다.')
        continue
      }
      const pick = fresh[fresh.length - 1]
      for (const t of trackings) t.role = t.no === pick.no ? 'use' : 'discard'
      row.applied = pick.no
      finish('change', `발송 후 다른 송장번호가 들어왔습니다(기존 ${cur}). 반영하면 네이버 송장 수정 대기 목록에 올라갑니다.${invalidNote}`, true, true)
      continue
    }
    if (isBlocked(pkg)) {
      for (const t of trackings) t.role = 'discard'
      finish('cancel', '포장 안에 취소요청 상품주문이 있어 그룹 전체를 제외합니다. 스마트스토어센터에서 처리하세요.')
      continue
    }
    if (perRow && !fileCarrier) {
      for (const t of trackings) t.role = 'discard'
      const text = carrierRow.carrierText?.trim()
      finish('invalid', text ? `택배사 ‘${text}’를 알 수 없습니다. 엑셀의 택배사 칸에서 목록의 택배사를 고른 뒤 다시 매칭하세요.` : '택배사 칸이 비어 있습니다. 엑셀의 택배사 칸에서 택배사를 고른 뒤 다시 매칭하세요.')
      continue
    }

    const expected = Math.max(1, row.boxExport ?? 1)
    if (valid.length === 1) {
      valid[0].role = 'use'
      row.applied = valid[0].no
      finish('ok', invalidNote.trim(), true, true)
      continue
    }
    if (valid.length <= expected) {
      // 여러 박스 — 규칙으로 1개 선택, 나머지는 추가 박스
      const pick = opts.multiBoxRule === 'last' ? valid[valid.length - 1] : valid[0]
      for (const t of valid) t.role = t === pick ? 'use' : 'extra'
      row.applied = pick.no
      finish('multi', `${valid.length}박스${opts.multiBoxRule === 'ask' ? ' — 적용 송장번호를 골라 주세요' : ''}${invalidNote}`, true, true)
      continue
    }
    // 재출력 의심 — 기본 선택은 마지막 번호, 그 앞 (박스수량-1)개는 추가 박스, 나머지 폐기
    const pick = valid[valid.length - 1]
    const extras = new Set(valid.slice(Math.max(0, valid.length - expected), valid.length - 1).map((t) => t.no))
    for (const t of trackings) t.role = t === pick ? 'use' : extras.has(t.no) && t.valid ? 'extra' : 'discard'
    row.applied = pick.no
    finish('reprint', `송장 ${valid.length}개 / 엑셀 박스수량 ${expected} — 재출력한 것으로 보입니다. 행을 더블클릭해 쓸 번호를 확인하세요.${invalidNote}`, true, false)
  }

  return { rows: [...out, ...notOrders], counts, digitsMin: defaultRule.digitsMin, digitsMax: defaultRule.digitsMax, multiBoxRule: opts.multiBoxRule }
}

/** IPC: 파일 다시 읽어 매칭 */
export function matchResultFile(req: MatchRequest): MatchResult {
  const grid = readResultGrid(req.path)
  // 이름 열: 생략하면 열 제목으로 찾는다 (null이면 대조 안 함)
  let nameCol = req.nameCol
  if (nameCol === undefined) {
    const d = detectColumns(grid.rows, { keyCol: `#${req.keyCol + 1}`, trackingCol: `#${req.trackingCol + 1}` }, null, req.headerRow)
    nameCol = d.headerRow >= 0 ? d.nameCol : null
  }
  if (nameCol === req.keyCol || nameCol === req.trackingCol) nameCol = null
  const carrierCol = req.carrierCol ?? null
  const fileRows = extractFileRows(grid.rows, req.headerRow, req.trackingCol, req.keyCol, req.printedAtCol, nameCol, carrierCol)
  const keys = fileRows.map((r) => r.key).concat(Object.values(req.manualLinks ?? {}))
  return matchFileRows(fileRows, {
    carrier: req.carrier,
    multiBoxRule: req.multiBoxRule ?? getSettings().upload.multiBoxRule,
    manualLinks: req.manualLinks,
    manualTracking: req.manualTracking,
    lookup: dbLookup(keys),
    isBlocked: blockedClaim
  })
}
