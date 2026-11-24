// 피킹 리스트 (11-2장) — 품목별 합산 A4 세로. 취소요청·취소 건은 자동 제외
import { getDb } from '../db'
import { UserError } from '../ipc'
import { esc, openPrintPreview } from '../print/printer'
import { getSettings } from '../services/config'
import { DISPATCH_BLOCK_CLAIM_STATUS } from '@shared/constants'
import { fmtDateTime, stampTokens } from '@shared/format'
import type { PickingSort } from '@shared/settings'

export interface PickingSource {
  productOrderId: string
  orderId: string
  uiStatus: string
  claimStatus: string | null
  productId: string | null
  itemKey: string | null
  itemLevel: string | null
  productName: string
  parentProductName: string
  optionName: string | null
  quantity: number
  productPickOrder: number | null
  itemPickOrder: number | null
  packageNo: string | null
  boxQty: number | null
}

export interface PickingLine {
  key: string
  name: string
  option: string
  quantity: number
  remark: string
  pickOrder: number | null
}

export interface PickingGroup {
  key: string
  name: string
  pickOrder: number | null
  /** 옵션이 없는 단일 상품이면 한 줄로 */
  single: boolean
  lines: PickingLine[]
  total: number
}

export interface PickingData {
  groups: PickingGroup[]
  addons: PickingLine[]
  orderCount: number
  packageCount: number
  boxCount: number
  totalQty: number
  excludedCancel: number
}

const EXCLUDE_UI = new Set(['CANCEL_REQ', 'CANCELED'])

export function isPickingExcluded(r: Pick<PickingSource, 'uiStatus' | 'claimStatus'>): boolean {
  return EXCLUDE_UI.has(r.uiStatus) || (!!r.claimStatus && DISPATCH_BLOCK_CLAIM_STATUS.includes(r.claimStatus))
}

export function loadPickingSources(productOrderIds: string[]): PickingSource[] {
  const ids = [...new Set(productOrderIds)]
  const db = getDb()
  const out: PickingSource[] = []
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500)
    const rows = db
      .prepare(
        `SELECT v.product_order_id, v.order_id, v.ui_status, v.claim_status, v.product_id, v.item_key, v.item_level,
                v.line_display, v.product_display, v.option_display, v.product_name, v.quantity,
                prod.pick_order AS product_pick, it.pick_order AS item_pick,
                pk.package_no, pk.box_qty
           FROM v_orders v
           LEFT JOIN items prod ON prod.item_key = 'P:' || v.product_id
           LEFT JOIN items it ON it.item_key = v.item_key
           LEFT JOIN packages pk ON pk.package_no = (
             SELECT a.package_no FROM v_active_package_items a WHERE a.product_order_id = v.product_order_id ORDER BY a.package_no DESC LIMIT 1
           )
          WHERE v.product_order_id IN (${part.map(() => '?').join(',')})`
      )
      .all(...part) as {
      product_order_id: string
      order_id: string
      ui_status: string
      claim_status: string | null
      product_id: string | null
      item_key: string | null
      item_level: string | null
      line_display: string | null
      product_display: string | null
      option_display: string | null
      product_name: string | null
      quantity: number
      product_pick: number | null
      item_pick: number | null
      package_no: string | null
      box_qty: number | null
    }[]
    for (const r of rows) {
      out.push({
        productOrderId: r.product_order_id,
        orderId: r.order_id,
        uiStatus: r.ui_status,
        claimStatus: r.claim_status,
        productId: r.product_id,
        itemKey: r.item_key,
        itemLevel: r.item_level,
        productName: r.line_display ?? r.product_name ?? '',
        parentProductName: r.product_display ?? r.product_name ?? '',
        optionName: r.option_display,
        quantity: r.quantity ?? 0,
        productPickOrder: r.product_pick,
        itemPickOrder: r.item_pick,
        packageNo: r.package_no,
        boxQty: r.box_qty
      })
    }
  }
  return out
}

const nullsLast = (a: number | null, b: number | null) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : a - b)
const ko = (a: string, b: string) => a.localeCompare(b, 'ko')

function sortLines<T extends { name: string; option?: string; pickOrder: number | null; quantity?: number; total?: number }>(arr: T[], sort: PickingSort, label: (x: T) => string): T[] {
  return [...arr].sort((a, b) => {
    if (sort === 'quantity') {
      const qa = a.total ?? a.quantity ?? 0
      const qb = b.total ?? b.quantity ?? 0
      if (qa !== qb) return qb - qa
    } else if (sort === 'pickOrder') {
      const p = nullsLast(a.pickOrder, b.pickOrder)
      if (p !== 0) return p
    }
    return ko(label(a), label(b))
  })
}

/** 대상 상품주문 → 품목별 합산 (순수 함수, 단위 테스트 대상) */
export function buildPickingData(sources: PickingSource[], sort: PickingSort): PickingData {
  const kept = sources.filter((s) => !isPickingExcluded(s))
  const excludedCancel = sources.length - kept.length

  const groups = new Map<string, PickingGroup>()
  const addons = new Map<string, PickingLine>()
  for (const s of kept) {
    if (s.itemLevel === 'addon') {
      const key = s.itemKey ?? `A:${s.productId}:${s.productName}`
      let line = addons.get(key)
      if (!line) {
        line = { key, name: s.productName, option: s.optionName ?? '', quantity: 0, remark: s.parentProductName, pickOrder: s.itemPickOrder ?? s.productPickOrder }
        addons.set(key, line)
      }
      line.quantity += s.quantity
      continue
    }
    const gKey = s.productId ? `P:${s.productId}` : `N:${s.productName}`
    let g = groups.get(gKey)
    if (!g) {
      g = { key: gKey, name: s.parentProductName || s.productName, pickOrder: s.productPickOrder, single: true, lines: [], total: 0 }
      groups.set(gKey, g)
    }
    const isOption = s.itemLevel === 'option' || (!!s.optionName && s.itemLevel !== 'single')
    const lKey = isOption ? (s.itemKey ?? `${gKey}:${s.optionName}`) : gKey
    let line = g.lines.find((l) => l.key === lKey)
    if (!line) {
      line = { key: lKey, name: g.name, option: isOption ? (s.optionName ?? '') : '', quantity: 0, remark: '', pickOrder: isOption ? s.itemPickOrder : null }
      g.lines.push(line)
    }
    line.quantity += s.quantity
    g.total += s.quantity
  }
  for (const g of groups.values()) {
    g.single = g.lines.length === 1 && !g.lines[0].option
    g.lines = sortLines(g.lines, sort, (l) => l.option)
  }

  // 포장 수·박스 수: 활성 포장이 있으면 포장 단위(박스수량), 없으면 주문번호당 1
  const pkgBoxes = new Map<string, number>()
  const looseOrders = new Set<string>()
  for (const s of kept) {
    if (s.packageNo) pkgBoxes.set(s.packageNo, Math.max(1, s.boxQty ?? 1))
    else looseOrders.add(s.orderId)
  }
  // 포장에 들어간 주문이 일부만 포장된 경우에도 같은 주문의 나머지는 따로 센다
  const boxCount = [...pkgBoxes.values()].reduce((a, b) => a + b, 0) + looseOrders.size

  return {
    groups: sortLines([...groups.values()], sort, (g) => g.name),
    addons: sortLines([...addons.values()], sort, (l) => `${l.name} ${l.option}`),
    orderCount: new Set(kept.map((s) => s.orderId)).size,
    packageCount: pkgBoxes.size + looseOrders.size,
    boxCount,
    totalQty: kept.reduce((a, s) => a + s.quantity, 0),
    excludedCancel
  }
}

const PICKING_CSS = `
@page { @bottom-center { content: counter(page) ' / ' counter(pages); font-size: 9pt; color: #000; } }
.picking .meta { border: 0.3mm solid #000; padding: 2mm 3mm; }
.picking .note { font-size: 9pt; margin: -2mm 0 3mm; }
.picking td.qty { width: 18mm; text-align: right; font-weight: 700; font-size: 11.5pt; font-variant-numeric: tabular-nums; }
.picking td.opt { width: 62mm; }
.picking td.rmk { width: 38mm; font-size: 9pt; }
.picking tr.group-head td { break-after: avoid; page-break-after: avoid; }
.picking tr.opt-row td.name { color: #333; padding-left: 6mm; }
.picking tr.addon-head td { background: #f3f3f3; font-weight: 700; }
.picking .sign { break-inside: avoid; page-break-inside: avoid; }
`

export function renderPickingHtml(d: PickingData, printedAt: Date = new Date()): string {
  const rows: string[] = []
  const chk = '<td class="chk">☐</td>'
  for (const g of d.groups) {
    if (g.single) {
      const l = g.lines[0]
      rows.push(`<tr>${chk}<td class="name"><b>${esc(g.name)}</b></td><td class="opt">–</td><td class="qty">${l.quantity}</td><td class="rmk"></td></tr>`)
      continue
    }
    rows.push(`<tr class="group-head"><td colspan="5">${esc(g.name)}</td></tr>`)
    for (const l of g.lines) {
      rows.push(`<tr class="opt-row">${chk}<td class="name">${l.option ? '' : esc(g.name)}</td><td class="opt">${esc(l.option || '–')}</td><td class="qty">${l.quantity}</td><td class="rmk">${esc(l.remark)}</td></tr>`)
    }
    rows.push(`<tr class="subtotal"><td></td><td colspan="2">${esc(g.name)} 소계</td><td class="qty">${g.total}</td><td></td></tr>`)
  }
  if (d.addons.length) {
    rows.push(`<tr class="addon-head"><td colspan="5">추가상품</td></tr>`)
    for (const l of d.addons) {
      rows.push(`<tr>${chk}<td class="name">${esc(l.name)}</td><td class="opt">${esc(l.option || '–')}</td><td class="qty">${l.quantity}</td><td class="rmk">${esc(l.remark)}</td></tr>`)
    }
  }
  return `<div class="picking">
<h1>피킹 리스트</h1>
<div class="meta">
  <span>출력 일시 <b>${esc(fmtDateTime(printedAt.toISOString()))}</b></span>
  <span>주문 수 <b>${d.orderCount.toLocaleString('ko-KR')}</b></span>
  <span>포장 수 <b>${d.packageCount.toLocaleString('ko-KR')}</b></span>
  <span>박스 수 <b>${d.boxCount.toLocaleString('ko-KR')}</b></span>
  <span>총 수량 <b>${d.totalQty.toLocaleString('ko-KR')}</b></span>
</div>
${d.excludedCancel > 0 ? `<div class="note">※ 취소요청·취소 ${d.excludedCancel}건은 목록에서 제외했습니다.</div>` : ''}
<table>
  <thead><tr><th class="chk">☐</th><th>표시명</th><th>옵션</th><th>수량</th><th>비고</th></tr></thead>
  <tbody>
${rows.join('\n')}
  </tbody>
</table>
<div class="sign"><span>확인자 서명</span><div class="box"></div></div>
</div>`
}

export function printPicking(productOrderIds: string[]): { opened: boolean; excludedCancel: number } {
  if (!productOrderIds.length) throw new UserError('피킹 리스트에 넣을 주문을 선택해 주세요.')
  const sources = loadPickingSources(productOrderIds)
  if (!sources.length) throw new UserError('주문 정보를 찾을 수 없습니다.')
  const data = buildPickingData(sources, getSettings().print.pickingSort)
  if (!data.groups.length && !data.addons.length) {
    return { opened: false, excludedCancel: data.excludedCancel }
  }
  const t = stampTokens()
  openPrintPreview({
    title: '피킹 리스트',
    bodyHtml: renderPickingHtml(data),
    css: PICKING_CSS,
    defaultFileName: `피킹리스트_${t.YYMMDD}_${t.HHmm}`
  })
  return { opened: true, excludedCancel: data.excludedCancel }
}
