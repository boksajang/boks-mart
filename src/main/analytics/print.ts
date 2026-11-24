// 현황 표 A4 출력 — 화면에서 보낸 표 데이터를 흰 바탕 출력물 HTML로 만든다.
import type { PrintTableRequest } from '@shared/ipc/analytics'
import { fmtDateTime } from '@shared/format'

/** HTML 이스케이프 (printer.esc와 동일 — 단위 테스트에서 electron 없이 쓰기 위해 분리) */
function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export const STATS_PRINT_CSS = `
.print-doc table.stats { font-size: 8.6pt; }
.print-doc table.stats th, .print-doc table.stats td { padding: 1.1mm 1.4mm; white-space: nowrap; }
.print-doc table.stats tr.total td { font-weight: 700; background: #f3f3f3; border-bottom: 0.5mm solid #000; }
.print-doc table.stats td.left { text-align: left; }
.print-doc table.stats td.right { text-align: right; font-variant-numeric: tabular-nums; }
.print-doc table.stats td.center { text-align: center; }
.print-doc .foot { margin-top: 3mm; font-size: 8.5pt; color: #333; }
`

export function buildPrintTableHtml(req: PrintTableRequest, now = new Date()): string {
  const cls = (i: number) => req.columns[i]?.align ?? 'left'
  const head = req.columns.map((c) => `<th>${esc(c.title)}</th>`).join('')
  const sum = req.summary
    ? `<tr class="total">${req.summary.map((v, i) => `<td class="${cls(i)}">${esc(v)}</td>`).join('')}</tr>`
    : ''
  const body = req.rows.map((r) => `<tr>${r.map((v, i) => `<td class="${cls(i)}">${esc(v)}</td>`).join('')}</tr>`).join('')
  const meta = [{ label: '출력 일시', value: fmtDateTime(now.toISOString()) }, ...(req.meta ?? [])]
    .map((m) => `<span><b>${esc(m.label)}</b> ${esc(m.value)}</span>`)
    .join('')
  return `<div class="stats-print">
  <h1>${esc(req.title)}</h1>
  <div class="meta">${meta}</div>
  <table class="stats"><thead><tr>${head}</tr></thead><tbody>${sum}${body}</tbody></table>
  <div class="foot">금액 단위: 원 · 매출액은 취소완료·반품완료를 제외하고 부분 취소는 남은 금액만 반영했습니다.</div>
</div>`
}
