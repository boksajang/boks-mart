// 주문 내역서 — 포장 1개당 A4 1장, 포장 전 체크리스트. 흰 바탕·검은 글자(PRINT_BASE_CSS)
// 주문 화면(배송준비·발송완료)에서 출력한다. 포장 전 주문은 주문번호 단위로 한 장.
// 배송비는 품목별이 아니라 상단에 한 번만 표시한다. 금액은 결제금액(할인 후, 남은 금액).
import { selectIn } from '../db'
import { UserError } from '../ipc'
import { openPrintPreview } from '../print/printer'
import { getSettings } from '../services/config'
import { sheetPackageRows } from './packages'
import { escHtml as esc, fmtDateTime, fmtTel, stampTokens, won as wonNum } from '@shared/format'
import { DELIVERY_ATTRIBUTE } from '@shared/constants'
import type { PackageLine, PackageRow } from '@shared/ipc/invoice'

interface ExtraRow {
  product_order_id: string
  order_id: string
  order_at: string | null
  orderer_name: string | null
  orderer_tel: string | null
  payment_amount: number
  delivery_fee: number
  shipping_fee_type: string | null
  naver_package_number: string | null
  option_code: string | null
  seller_product_code: string | null
  hope_delivery_ymd: string | null
  hope_delivery_hm: string | null
  delivery_attribute_type: string | null
}

export interface OrderSheetLine {
  level: PackageLine['level']
  name: string
  option: string | null
  code: string | null
  quantity: number
  amount: number
}

export interface OrderSheet {
  packageNo: string
  orderIds: string[]
  orderedAt: string | null
  ordererName: string
  ordererTel: string
  receiverName: string
  tel1: string
  tel2: string
  zip: string
  address: string
  memo: string
  /** '무료배송' / '선결제 3,000원' / '착불 4,000원' */
  fee: string
  /** 'YYYY-MM-DD HH:mm' */
  hopeDelivery: string | null
  /** 오늘출발 등 (일반배송 제외) */
  attributes: string[]
  lines: OrderSheetLine[]
  totalQty: number
  totalAmount: number
}

const won = (n: number) => `${wonNum(n)}원`

/** 배송비 — 네이버 묶음배송 번호마다 한 번만 더한다 */
function feeText(xs: ExtraRow[]): string {
  const groups = new Map<string, { fee: number; type: string | null }>()
  for (const x of xs) {
    const k = `${x.order_id}|${x.naver_package_number ?? ''}`
    const g = groups.get(k)
    if (!g) groups.set(k, { fee: x.delivery_fee, type: x.shipping_fee_type })
    else g.fee = Math.max(g.fee, x.delivery_fee)
  }
  const paid = [...groups.values()].filter((g) => g.fee > 0)
  if (!paid.length) return '무료배송'
  const types = [...new Set(paid.map((g) => g.type?.trim() || '배송비'))]
  return `${types.join('·')} ${won(paid.reduce((a, g) => a + g.fee, 0))}`
}

function toOrderSheet(r: PackageRow, extra: Map<string, ExtraRow>): OrderSheet {
  const xs = r.lines.map((l) => extra.get(l.productOrderId)).filter((x): x is ExtraRow => !!x)
  const lines: OrderSheetLine[] = r.lines.map((l) => {
    const x = extra.get(l.productOrderId)
    return { level: l.level, name: l.display, option: l.option, code: x?.option_code ?? x?.seller_product_code ?? null, quantity: l.quantity, amount: x?.payment_amount ?? 0 }
  })
  const orderedAt = xs.map((x) => x.order_at).filter((v): v is string => !!v).sort()[0] ?? null
  const orderer = xs.find((x) => x.orderer_name)
  const hope = xs.find((x) => x.hope_delivery_ymd)
  const attrs = [...new Set(xs.map((x) => (x.delivery_attribute_type ? DELIVERY_ATTRIBUTE[x.delivery_attribute_type] : undefined)).filter((v): v is string => !!v))]
  return {
    packageNo: r.packageNo,
    orderIds: r.orderIds,
    orderedAt,
    ordererName: orderer?.orderer_name ?? '',
    ordererTel: fmtTel(orderer?.orderer_tel),
    receiverName: r.receiverName,
    tel1: fmtTel(r.tel1),
    tel2: fmtTel(r.tel2),
    zip: r.zip,
    address: [r.addr1, r.addr2].map((s) => s.trim()).filter(Boolean).join(' '),
    memo: r.deliveryMemo,
    fee: feeText(xs),
    hopeDelivery: hope ? [hope.hope_delivery_ymd, hope.hope_delivery_hm].filter(Boolean).join(' ') : null,
    // 희망일이 따로 나오면 '희망일배송' 표시는 겹치므로 뺀다
    attributes: hope ? attrs.filter((a) => !a.includes('희망일')) : attrs,
    lines,
    totalQty: lines.reduce((a, l) => a + l.quantity, 0),
    totalAmount: lines.reduce((a, l) => a + l.amount, 0)
  }
}

export function loadOrderSheets(rows: PackageRow[]): OrderSheet[] {
  const rowsDb = selectIn<ExtraRow>(
    rows.flatMap((r) => r.productOrderIds),
    (ph) =>
      `SELECT product_order_id, order_id, order_at, orderer_name, orderer_tel, payment_amount, delivery_fee, shipping_fee_type, naver_package_number,
              option_code, seller_product_code, hope_delivery_ymd, hope_delivery_hm, delivery_attribute_type
         FROM v_orders WHERE product_order_id IN ${ph}`
  )
  const extra = new Map(rowsDb.map((x) => [x.product_order_id, x]))
  return rows.map((r) => toOrderSheet(r, extra))
}

export const ORDER_SHEET_CSS = `
.osheet .os-top { display: flex; justify-content: space-between; font-size: 9pt; color: #333; }
.osheet h1 { text-align: center; font-size: 20pt; letter-spacing: 1.5mm; margin: 1mm 0 4mm; }
.osheet table.os-info th { width: 17mm; white-space: nowrap; font-size: 9.5pt; vertical-align: middle; }
.osheet table.os-info td { vertical-align: middle; overflow-wrap: anywhere; }
.osheet table.os-info td.big { font-size: 12pt; font-weight: 700; }
.osheet table.os-info td.ids div { font-variant-numeric: tabular-nums; }
.osheet table.os-info td.fee { font-size: 11.5pt; font-weight: 700; }
.osheet .bundle { display: inline-block; border: 0.3mm solid #000; border-radius: 1mm; padding: 0 1.2mm; font-size: 8.5pt; font-weight: 700; margin-left: 1mm; }
.osheet .os-addr { display: flex; gap: 4mm; align-items: center; margin-top: 3mm; }
.osheet .os-addr .addr { flex: 1; font-size: 12.5pt; font-weight: 700; overflow-wrap: anywhere; }
.osheet .os-addr .zip { border: 0.4mm solid #000; padding: 1mm 4mm; font-size: 14pt; font-weight: 700; font-variant-numeric: tabular-nums; }
.osheet .os-memo { border: 0.3mm dashed #444; min-height: 8mm; padding: 1.5mm 2mm; margin: 2mm 0 4mm; white-space: pre-wrap; overflow-wrap: anywhere; }
.osheet .os-memo.empty { color: #777; }
.osheet table.os-items th { white-space: nowrap; }
.osheet table.os-items td { vertical-align: middle; }
.osheet table.os-items .no { width: 12mm; text-align: center; }
.osheet table.os-items .qty { width: 17mm; text-align: center; }
.osheet table.os-items .amt { width: 27mm; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.osheet .nm { font-weight: 700; overflow-wrap: anywhere; }
.osheet .opt { font-size: 9.5pt; margin-top: 0.6mm; overflow-wrap: anywhere; }
.osheet .code { font-size: 8.5pt; color: #444; margin-top: 0.4mm; }
.osheet .q { display: inline-block; min-width: 9mm; padding: 0.8mm 1.5mm; font-size: 14pt; font-weight: 800; font-variant-numeric: tabular-nums; }
.osheet .q.multi { background: #000; color: #fff; }
.osheet .os-foot { display: flex; justify-content: space-between; align-items: center; margin-top: 4mm; padding-top: 2mm; border-top: 0.6mm solid #000; font-size: 12pt; font-weight: 700; break-inside: avoid; }
.osheet .thanks { text-align: right; margin-top: 4mm; font-size: 10.5pt; }
@media screen { .osheet + .osheet { margin-top: 12mm; padding-top: 10mm; border-top: 0.5mm dashed #999; } }
`

function itemRow(l: OrderSheetLine, i: number): string {
  const name = `${l.level === 'addon' ? 'ㄴ(추가상품) ' : ''}${l.name}`
  return `<tr>
      <td class="chk">☐</td>
      <td class="no">${i + 1}</td>
      <td><div class="nm">${esc(name)}</div>${l.option ? `<div class="opt">${esc(l.option)}</div>` : ''}${l.code ? `<div class="code">코드 ${esc(l.code)}</div>` : ''}</td>
      <td class="qty"><span class="q${l.quantity > 1 ? ' multi' : ''}">${l.quantity}</span></td>
      <td class="amt">${won(l.amount)}</td>
    </tr>`
}

/** 주문 내역서 HTML (순수 함수) */
export function buildOrderSheetHtml(sheets: OrderSheet[], opts: { storeName: string; thanksMessage: string; now?: Date }): string {
  const printedAt = fmtDateTime((opts.now ?? new Date()).toISOString())
  const store = opts.storeName ? `스마트스토어(${esc(opts.storeName)})` : '스마트스토어'
  const honor = (n: string) => (n ? `${esc(n)}님` : '')
  return sheets
    .map((s, i) => {
      const delivery = [...s.attributes, s.hopeDelivery ? `희망일 ${s.hopeDelivery}` : ''].filter(Boolean)
      const tels = [s.tel1, s.tel2].filter((t) => t.trim()).map(esc).join(' / ')
      return `
<section class="page osheet">
  <div class="os-top"><span>(${i + 1} / ${sheets.length}) ${honor(s.receiverName)}</span><span>출력 ${esc(printedAt)}</span></div>
  <h1>주문 내역서</h1>
  <table class="os-info">
    <tr><th>주문일시</th><td>${esc(fmtDateTime(s.orderedAt))}</td><th>구매처</th><td>${store}</td><th>포장번호</th><td>${s.packageNo ? `<b>${esc(s.packageNo)}</b>` : '–'}${s.orderIds.length > 1 ? `<span class="bundle">합 ${s.orderIds.length}</span>` : ''}</td></tr>
    <tr><th>주문고객</th><td class="big">${honor(s.ordererName)}</td><th>연락처</th><td>${esc(s.ordererTel)}</td><th rowspan="2">주문번호</th><td rowspan="2" class="ids">${s.orderIds.map((o) => `<div>${esc(o)}</div>`).join('')}</td></tr>
    <tr><th>받는분</th><td class="big">${honor(s.receiverName)}</td><th>연락처</th><td>${tels}</td></tr>
    <tr><th>배송비</th><td class="fee"${delivery.length ? '' : ' colspan="5"'}>${esc(s.fee)}</td>${delivery.length ? `<th>배송</th><td colspan="3"><b>${esc(delivery.join(' · '))}</b></td>` : ''}</tr>
  </table>
  <div class="os-addr"><div class="addr">${esc(s.address)}</div>${s.zip ? `<div class="zip">${esc(s.zip)}</div>` : ''}</div>
  <div class="os-memo${s.memo ? '' : ' empty'}">${s.memo ? esc(s.memo) : '배송메시지 없음'}</div>
  <table class="os-items">
    <thead><tr><th class="chk">☐</th><th class="no">번호</th><th>주문 상품</th><th class="qty">수량</th><th class="amt">금액</th></tr></thead>
    <tbody>${s.lines.map(itemRow).join('')}</tbody>
  </table>
  <div class="os-foot"><span>총 ${s.lines.length}종류 / ${s.totalQty.toLocaleString('ko-KR')}개</span><span>합계 ${won(s.totalAmount)}</span></div>
  ${opts.thanksMessage ? `<div class="thanks">${esc(opts.thanksMessage)}</div>` : ''}
</section>`
    })
    .join('')
}

/** IPC: 주문 화면에서 고른 상품주문 → 주문 내역서 미리보기. 취소요청이 있는 묶음은 출력하지 않는다 */
export function printOrderSheets(productOrderIds: string[]): { opened: boolean; count: number; excludedCancel: number } {
  if (!productOrderIds.length) throw new UserError('주문 내역서에 넣을 주문을 선택해 주세요.')
  const { rows, excludedCancel } = sheetPackageRows(productOrderIds)
  if (!rows.length) return { opened: false, count: 0, excludedCancel }
  const s = getSettings()
  const t = stampTokens()
  openPrintPreview({
    title: '주문 내역서',
    bodyHtml: buildOrderSheetHtml(loadOrderSheets(rows), { storeName: s.print.storeName.trim(), thanksMessage: s.print.thanksMessage }),
    css: ORDER_SHEET_CSS,
    defaultFileName: `주문내역서_${t.YYMMDD}_${t.HHmm}`
  })
  return { opened: true, count: rows.length, excludedCancel }
}
