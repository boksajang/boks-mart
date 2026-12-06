// 포장 확인표 (11-3) — 표 1장에 모아서 / 포장별 1장(주문 내역서). 흰 바탕·검은 글자(PRINT_BASE_CSS)
import { openPrintPreview } from '../print/printer'
import { escHtml as esc } from '@shared/format'
import { getSettings } from '../services/config'
import { fmtDateTime, stampTokens } from '@shared/format'
import type { PackageRow } from '@shared/ipc/invoice'
import { getPackageRows } from './packages'
import { buildOrderSheetHtml, loadOrderSheets, ORDER_SHEET_CSS } from './orderSheet'

const PACKING_CSS = `
.packing .lines div { white-space: pre-wrap; }
.packing .lines .addon { padding-left: 3mm; }
.packing .bundle { display: inline-block; border: 0.3mm solid #000; border-radius: 1mm; padding: 0 1.2mm; font-size: 8.5pt; font-weight: 700; }
.packing .pkgno { font-weight: 700; white-space: nowrap; }
.packing .memo { font-size: 9pt; }
`

function linesHtml(r: PackageRow): string {
  return r.lines.map((l) => `<div class="${l.level === 'addon' ? 'addon' : ''}">${esc(l.text)}</div>`).join('')
}

/** 포장 확인표(표 1장에 모아서) HTML (순수 함수) */
export function buildPackingHtml(rows: PackageRow[], opts: { storeName: string; now?: Date }): string {
  const printedAt = fmtDateTime((opts.now ?? new Date()).toISOString())
  const boxes = rows.reduce((a, r) => a + r.boxQty, 0)
  return `
<h1>포장 확인표</h1>
<div class="meta">
  <span>출력 일시 <b>${esc(printedAt)}</b></span>
  <span>포장 <b>${rows.length.toLocaleString('ko-KR')}</b>개</span>
  <span>박스 <b>${boxes.toLocaleString('ko-KR')}</b>개</span>
  ${opts.storeName ? `<span>${esc(opts.storeName)}</span>` : ''}
</div>
<table>
  <thead><tr><th class="chk">☐</th><th style="width:26mm">포장번호</th><th style="width:24mm">수취인</th><th>내용물</th><th style="width:13mm">박스</th><th style="width:40mm">배송메시지</th><th style="width:12mm">합포장</th></tr></thead>
  <tbody>
    ${rows
      .map(
        (r) => `<tr class="block">
      <td class="chk">☐</td>
      <td class="pkgno">${esc(r.packageNo)}</td>
      <td>${esc(r.receiverName)}</td>
      <td class="lines">${linesHtml(r)}</td>
      <td class="num">${r.boxQty}</td>
      <td class="memo">${esc(r.deliveryMemo)}</td>
      <td class="center">${r.orderIds.length > 1 ? `<span class="bundle">합 ${r.orderIds.length}</span>` : ''}</td>
    </tr>`
      )
      .join('')}
  </tbody>
</table>
<div class="sign"><span>확인자 서명</span><span class="box"></span></div>`
}

/** 포장 확인표 / 주문 내역서 미리보기 열기 — 취소요청이 생긴 포장은 출력하지 않는다 */
export function printPacking(packageNos: string[]): { opened: boolean; count: number; excludedCancel: number } {
  const rows = getPackageRows([...new Set(packageNos)]).filter((r) => r.productOrderIds.length > 0)
  const excludedCancel = rows.filter((r) => r.cancelRequested).length
  const target = rows.filter((r) => !r.cancelRequested)
  if (!target.length) return { opened: false, count: 0, excludedCancel }
  const s = getSettings()
  const t = stampTokens()
  const storeName = s.print.storeName.trim()
  if (s.print.packingUnit === 'perPackage') {
    openPrintPreview({
      title: '주문 내역서',
      bodyHtml: buildOrderSheetHtml(loadOrderSheets(target), { storeName, thanksMessage: s.print.thanksMessage }),
      css: ORDER_SHEET_CSS,
      defaultFileName: `주문내역서_${t.YYMMDD}_${t.HHmm}`
    })
  } else {
    openPrintPreview({
      title: '포장 확인표',
      bodyHtml: `<div class="packing">${buildPackingHtml(target, { storeName })}</div>`,
      css: PACKING_CSS,
      defaultFileName: `포장확인표_${t.YYMMDD}_${t.HHmm}`
    })
  }
  return { opened: true, count: target.length, excludedCancel }
}
