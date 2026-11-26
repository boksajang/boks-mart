// 포장 확인표 (11-3) — 표 1장에 모아서 / 포장별 1장(납품서형). 흰 바탕·검은 글자(PRINT_BASE_CSS)
import { openPrintPreview } from '../print/printer'
import { escHtml as esc } from '@shared/format'
import { getSettings } from '../services/config'
import { fmtDateTime, stampTokens } from '@shared/format'
import type { PackingUnit } from '@shared/settings'
import type { PackageRow } from '@shared/ipc/invoice'
import { getPackageRows } from './packages'

const PACKING_CSS = `
.packing .lines div { white-space: pre-wrap; }
.packing .lines .addon { padding-left: 3mm; }
.packing .bundle { display: inline-block; border: 0.3mm solid #000; border-radius: 1mm; padding: 0 1.2mm; font-size: 8.5pt; font-weight: 700; }
.packing .pkgno { font-weight: 700; white-space: nowrap; }
.packing .memo { font-size: 9pt; }
.slip .slip-head { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 0.6mm solid #000; padding-bottom: 2mm; margin-bottom: 4mm; }
.slip .slip-head h1 { margin: 0; }
.slip .store { font-size: 12pt; font-weight: 700; }
.slip dl { display: grid; grid-template-columns: 28mm 1fr; gap: 1.6mm 4mm; margin: 0 0 5mm; font-size: 10.5pt; }
.slip dt { font-weight: 700; }
.slip dd { margin: 0; }
.slip .thanks { margin-top: 8mm; text-align: center; font-size: 11pt; }
`

function linesHtml(r: PackageRow): string {
  return r.lines.map((l) => `<div class="${l.level === 'addon' ? 'addon' : ''}">${esc(l.text)}</div>`).join('')
}

/** 포장 확인표 HTML (순수 함수) */
export function buildPackingHtml(rows: PackageRow[], unit: PackingUnit, opts: { storeName: string; thanksMessage: string; now?: Date }): string {
  const now = opts.now ?? new Date()
  const printedAt = fmtDateTime(now.toISOString())
  const boxes = rows.reduce((a, r) => a + r.boxQty, 0)
  if (unit === 'perPackage') {
    return rows
      .map(
        (r) => `
<section class="page slip">
  <div class="slip-head">
    <h1>포장 확인표</h1>
    <div class="store">${esc(opts.storeName)}</div>
  </div>
  <dl>
    <dt>포장번호</dt><dd class="pkgno">${esc(r.packageNo)}${r.orderIds.length > 1 ? ` <span class="bundle">합 ${r.orderIds.length}</span>` : ''}</dd>
    <dt>주문번호</dt><dd>${r.orderIds.map(esc).join(', ')}</dd>
    <dt>받는 분</dt><dd>${esc(r.receiverName)}</dd>
    <dt>박스수량</dt><dd>${r.boxQty}</dd>
    ${r.deliveryMemo ? `<dt>배송메시지</dt><dd>${esc(r.deliveryMemo)}</dd>` : ''}
  </dl>
  <table>
    <thead><tr><th class="chk">☐</th><th>품목</th><th>옵션</th><th style="width:18mm">수량</th></tr></thead>
    <tbody>
      ${r.lines
        .map(
          (l) =>
            `<tr><td class="chk">☐</td><td>${l.level === 'addon' ? '↳ ' : ''}${esc(l.display)}</td><td>${esc(l.option ?? '')}</td><td class="num">${l.quantity}</td></tr>`
        )
        .join('')}
      <tr class="subtotal"><td></td><td colspan="2">합계</td><td class="num">${r.totalQty}</td></tr>
    </tbody>
  </table>
  ${opts.thanksMessage ? `<div class="thanks">${esc(opts.thanksMessage)}</div>` : ''}
  <div class="meta" style="margin-top:6mm"><span>출력 ${esc(printedAt)}</span></div>
</section>`
      )
      .join('')
  }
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

/** 포장 확인표 미리보기 열기 — 취소요청이 생긴 포장은 출력하지 않는다 */
export function printPacking(packageNos: string[]): { opened: boolean; count: number; excludedCancel: number } {
  const rows = getPackageRows([...new Set(packageNos)]).filter((r) => r.productOrderIds.length > 0)
  const excludedCancel = rows.filter((r) => r.cancelRequested).length
  const target = rows.filter((r) => !r.cancelRequested)
  if (!target.length) return { opened: false, count: 0, excludedCancel }
  const s = getSettings()
  const t = stampTokens()
  openPrintPreview({
    title: '포장 확인표',
    bodyHtml: `<div class="packing">${buildPackingHtml(target, s.print.packingUnit, { storeName: s.print.storeName, thanksMessage: s.print.thanksMessage })}</div>`,
    css: PACKING_CSS,
    defaultFileName: `포장확인표_${t.YYMMDD}_${t.HHmm}`
  })
  return { opened: true, count: target.length, excludedCancel }
}
