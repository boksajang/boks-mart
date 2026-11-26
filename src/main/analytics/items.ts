// 상품(품목) 관리 (8장) — 표시명·송장 물품명·피킹 순서·사용 여부, 엑셀 내보내기·가져오기
import { inList, type DB } from '../db'
import type { ItemPatch, ItemRow, ItemsImportResult } from '@shared/ipc/analytics'
import { addDays, cutChars } from '@shared/format'

const EXCLUDED_SQL = `('CANCELED','CANCELED_BY_NOPAYMENT','RETURNED','PAYMENT_WAITING')`

interface RawItem {
  item_key: string
  level: 'product' | 'option' | 'addon'
  parent_key: string | null
  naver_product_id: string | null
  naver_name: string
  display_name: string | null
  label_name: string | null
  pick_order: number | null
  active: number
  last_price: number | null
  last_ordered_at: string | null
}

/** 품목 목록 + 최근 30일 수량 + 90일 판매 여부 + 이름 이력 */
export function listItems(db: DB, today: string, keys?: string[]): ItemRow[] {
  const d30 = addDays(today, -29)
  const d90 = addDays(today, -89)
  const where = keys?.length ? `WHERE i.item_key IN ${inList(keys)}` : ''
  const raw = db
    .prepare(
      `SELECT i.item_key, i.level, i.parent_key, i.naver_product_id, i.naver_name, i.display_name, i.label_name, i.pick_order,
              i.active, i.last_price, i.last_ordered_at
       FROM items i ${where}`
    )
    .all(...(keys ?? [])) as RawItem[]

  // 품목 키별 판매 (옵션·추가상품은 자기 키, 상품은 단일·옵션 행 합계 — 추가상품 제외)
  const byKey = new Map<string, { q30: number; last: string | null; sold90: boolean }>()
  const add = (k: string, q30: number, last: string | null, s90: number) => {
    const cur = byKey.get(k) ?? { q30: 0, last: null, sold90: false }
    cur.q30 += q30
    if (last && (!cur.last || last > cur.last)) cur.last = last
    cur.sold90 = cur.sold90 || s90 > 0
    byKey.set(k, cur)
  }
  const sales = db
    .prepare(
      `SELECT po.item_key AS k, po.product_id AS pid, po.item_level AS lv,
              SUM(CASE WHEN po.pay_ymd >= ? THEN po.quantity ELSE 0 END) AS q30,
              SUM(CASE WHEN po.pay_ymd >= ? THEN 1 ELSE 0 END) AS s90,
              MAX(po.payment_at) AS last
       FROM product_orders po
       WHERE po.status NOT IN ${EXCLUDED_SQL}
       GROUP BY po.item_key, po.product_id, po.item_level`
    )
    .all(d30, d90) as { k: string | null; pid: string | null; lv: string | null; q30: number; s90: number; last: string | null }[]
  for (const s of sales) {
    if (s.k) add(s.k, s.q30, s.last, s.s90)
    // 상품 행: 옵션 행 합계를 상품에도 반영 (단일상품은 키가 상품 키라 이미 반영됨)
    if (s.pid && s.lv === 'option') add(`P:${s.pid}`, s.q30, s.last, s.s90)
  }

  const hist = new Map<string, { oldName: string; changedAt: string }[]>()
  for (const h of db.prepare(`SELECT item_key, old_name, changed_at FROM item_name_history ORDER BY changed_at DESC, id DESC`).all() as {
    item_key: string
    old_name: string
    changed_at: string
  }[]) {
    const arr = hist.get(h.item_key) ?? []
    if (arr.length < 20) arr.push({ oldName: h.old_name, changedAt: h.changed_at })
    hist.set(h.item_key, arr)
  }

  return raw.map((r) => {
    const s = byKey.get(r.item_key)
    const lastOrderedAt = maxIso(r.last_ordered_at, s?.last ?? null)
    return {
      itemKey: r.item_key,
      level: r.level,
      parentKey: r.parent_key,
      naverProductId: r.naver_product_id,
      naverName: r.naver_name,
      displayName: r.display_name,
      labelName: r.label_name,
      pickOrder: r.pick_order,
      active: r.active === 1,
      lastPrice: r.last_price,
      lastOrderedAt,
      qty30: s?.q30 ?? 0,
      sold90: s?.sold90 ?? false,
      history: hist.get(r.item_key) ?? []
    }
  })
}

function maxIso(a: string | null, b: string | null): string | null {
  if (!a) return b
  if (!b) return a
  return a > b ? a : b
}

function cleanText(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v).normalize('NFC').replace(/\s+/g, ' ').trim()
  return s ? cutChars(s, 200) : null
}

/** 피킹 순서: 빈 값 → null, 정수 아니면 undefined(잘못된 값) */
function cleanPickOrder(v: unknown): number | null | undefined {
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : undefined
  const s = String(v).replace(/,/g, '').trim()
  if (!s) return null
  if (!/^-?\d+(\.0+)?$/.test(s)) return undefined
  const n = Math.trunc(Number(s))
  return Math.abs(n) <= 999999 ? n : undefined
}

export function updateItem(db: DB, itemKey: string, patch: ItemPatch): boolean {
  const sets: string[] = []
  const vals: unknown[] = []
  if ('displayName' in patch) {
    sets.push('display_name = ?')
    vals.push(cleanText(patch.displayName))
  }
  if ('labelName' in patch) {
    sets.push('label_name = ?')
    vals.push(cleanText(patch.labelName))
  }
  if ('pickOrder' in patch) {
    const p = cleanPickOrder(patch.pickOrder)
    if (p === undefined) throw new RangeError('피킹 순서는 숫자로 입력하세요.')
    sets.push('pick_order = ?')
    vals.push(p)
  }
  if ('active' in patch) {
    sets.push('active = ?')
    vals.push(patch.active ? 1 : 0)
  }
  if (!sets.length) return false
  const r = db.prepare(`UPDATE items SET ${sets.join(', ')} WHERE item_key = ?`).run(...vals, itemKey)
  return r.changes > 0
}

// ── 엑셀 ────────────────────────────────────────────────

export const ITEMS_SHEET_COLUMNS = [
  { id: 'key', title: '키', width: 30 },
  { id: 'level', title: '구분', width: 10 },
  { id: 'parent', title: '상위 상품', width: 34 },
  { id: 'naverName', title: '네이버 이름', width: 44 },
  { id: 'displayName', title: '표시명', width: 28 },
  { id: 'labelName', title: '송장 물품명', width: 24 },
  { id: 'pickOrder', title: '피킹 순서', width: 11 },
  { id: 'active', title: '사용', width: 7 }
] as const

const LEVEL_LABEL: Record<string, string> = { product: '상품', option: '옵션', addon: '추가상품' }

/** 내보낼 행 (상품 → 그 아래 옵션·추가상품 순서) */
export function itemsSheetRows(db: DB): Record<string, string | number | null>[] {
  const all = db
    .prepare(`SELECT item_key, level, parent_key, naver_name, display_name, label_name, pick_order, active FROM items ORDER BY naver_name`)
    .all() as Pick<RawItem, 'item_key' | 'level' | 'parent_key' | 'naver_name' | 'display_name' | 'label_name' | 'pick_order' | 'active'>[]
  const byKey = new Map(all.map((r) => [r.item_key, r]))
  const kids = new Map<string, typeof all>()
  const roots: typeof all = []
  for (const r of all) {
    if (r.parent_key && byKey.has(r.parent_key) && r.level !== 'product') {
      const arr = kids.get(r.parent_key) ?? []
      arr.push(r)
      kids.set(r.parent_key, arr)
    } else roots.push(r)
  }
  const out: Record<string, string | number | null>[] = []
  const push = (r: (typeof all)[number]) =>
    out.push({
      key: r.item_key,
      level: LEVEL_LABEL[r.level] ?? r.level,
      parent: r.parent_key ? (byKey.get(r.parent_key)?.naver_name ?? '') : '',
      naverName: r.naver_name,
      displayName: r.display_name ?? '',
      labelName: r.label_name ?? '',
      pickOrder: r.pick_order,
      active: r.active ? 'Y' : 'N'
    })
  roots.sort((a, b) => a.naver_name.localeCompare(b.naver_name, 'ko'))
  for (const r of roots) {
    push(r)
    for (const c of (kids.get(r.item_key) ?? []).sort((a, b) => (a.level === b.level ? a.naver_name.localeCompare(b.naver_name, 'ko') : a.level === 'option' ? -1 : 1))) push(c)
  }
  return out
}

function norm(s: unknown): string {
  return String(s ?? '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** 머리글 별칭 (비교용으로 미리 정규화) */
const HEADER_ALIASES: Record<'key' | 'displayName' | 'labelName' | 'pickOrder', string[]> = {
  key: ['키', 'item_key', 'key', '품목키', '품목 키'].map(norm),
  displayName: ['표시명'].map(norm),
  labelName: ['송장 물품명', '송장물품명', '물품명'].map(norm),
  pickOrder: ['피킹 순서', '피킹순서'].map(norm)
}

/**
 * 가져오기 — 표(첫 열 행렬)를 받아 키 열로 매칭하고 표시명·송장 물품명·피킹 순서만 갱신한다.
 * 파일에 없는 열은 건드리지 않고, 있는 열의 빈 칸은 '비움'으로 처리한다(내보낸 파일 그대로 되돌리기 가능).
 */
export function applyItemsImport(db: DB, table: unknown[][]): ItemsImportResult {
  const res: ItemsImportResult = { updated: 0, unchanged: 0, skipped: 0, invalid: 0, messages: [] }
  // 머리글 행 찾기 (위 10행 안에서 '키' 열이 있는 행)
  let headerIdx = -1
  let colIdx: Partial<Record<keyof typeof HEADER_ALIASES, number>> = {}
  for (let i = 0; i < Math.min(10, table.length); i++) {
    const row = (table[i] ?? []).map(norm)
    const found: Partial<Record<keyof typeof HEADER_ALIASES, number>> = {}
    for (const [field, aliases] of Object.entries(HEADER_ALIASES) as [keyof typeof HEADER_ALIASES, string[]][]) {
      const ix = row.findIndex((c) => aliases.includes(c))
      if (ix >= 0) found[field] = ix
    }
    if (found.key !== undefined) {
      headerIdx = i
      colIdx = found
      break
    }
  }
  if (headerIdx < 0) throw new RangeError("'키' 열을 찾을 수 없습니다. 상품 화면에서 내보낸 파일을 사용하세요.")
  if (colIdx.displayName === undefined && colIdx.labelName === undefined && colIdx.pickOrder === undefined) {
    throw new RangeError('표시명·송장 물품명·피킹 순서 열이 없습니다.')
  }

  const getItem = db.prepare(`SELECT display_name, label_name, pick_order FROM items WHERE item_key = ?`)
  const note = (m: string) => {
    if (res.messages.length < 20) res.messages.push(m)
  }
  const work: { key: string; sets: string[]; vals: unknown[] }[] = []
  const seen = new Set<string>()
  for (let i = headerIdx + 1; i < table.length; i++) {
    const row = table[i] ?? []
    const key = String(row[colIdx.key!] ?? '').trim()
    if (!key) {
      if (row.some((c) => String(c ?? '').trim() !== '')) {
        res.skipped++
        note(`${i + 1}행: 키가 비어 있어 건너뜁니다.`)
      }
      continue
    }
    if (seen.has(key)) {
      res.skipped++
      note(`${i + 1}행: 같은 품목이 이미 위에 있어 건너뜁니다.`)
      continue
    }
    seen.add(key)
    const cur = getItem.get(key) as { display_name: string | null; label_name: string | null; pick_order: number | null } | undefined
    if (!cur) {
      res.skipped++
      note(`${i + 1}행: 등록되지 않은 품목입니다. (${key})`)
      continue
    }
    const sets: string[] = []
    const vals: unknown[] = []
    if (colIdx.displayName !== undefined) {
      const v = cleanText(row[colIdx.displayName])
      if (v !== cur.display_name) {
        sets.push('display_name = ?')
        vals.push(v)
      }
    }
    if (colIdx.labelName !== undefined) {
      const v = cleanText(row[colIdx.labelName])
      if (v !== cur.label_name) {
        sets.push('label_name = ?')
        vals.push(v)
      }
    }
    if (colIdx.pickOrder !== undefined) {
      const v = cleanPickOrder(row[colIdx.pickOrder])
      if (v === undefined) {
        res.invalid++
        note(`${i + 1}행: 피킹 순서가 숫자가 아니어서 건너뜁니다.`)
        continue
      }
      if (v !== cur.pick_order) {
        sets.push('pick_order = ?')
        vals.push(v)
      }
    }
    if (sets.length) work.push({ key, sets, vals })
    else res.unchanged++
  }
  db.transaction(() => {
    for (const w of work) db.prepare(`UPDATE items SET ${w.sets.join(', ')} WHERE item_key = ?`).run(...w.vals, w.key)
  })()
  res.updated = work.length
  return res
}
