// 출력 공통 — 미리보기 창(앱 내) + 인쇄(시스템 대화상자) + PDF 저장. A4 세로 기본.
// 각 출력물 모듈은 openPrintPreview({ title, bodyHtml, defaultFileName })만 호출한다.
import { BrowserWindow, dialog } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { createSecondaryWindow } from '../windows'
import { resolveOutputDir, safeFileName } from '../appPaths'
import { getSettings } from '../services/config'

export interface PrintDoc {
  title: string
  /** <body> 안에 들어갈 HTML. 페이지 나눔은 .page 블록 또는 CSS break-* 사용 */
  bodyHtml: string
  /** 추가 CSS (선택) */
  css?: string
  defaultFileName: string
  landscape?: boolean
}

const docs = new Map<string, PrintDoc>()
let seq = 0

/** 출력물 공통 CSS — 테마와 관계없이 흰 바탕·검은 글자 */
export const PRINT_BASE_CSS = `
@page { size: A4 portrait; margin: 12mm 10mm 14mm 10mm; }
.print-doc { color: #000; background: #fff; font-family: 'Pretendard Variable', Pretendard, sans-serif; font-size: 10.5pt; line-height: 1.35; }
.print-doc h1 { font-size: 16pt; margin: 0 0 4mm; }
.print-doc .meta { display: flex; flex-wrap: wrap; gap: 3mm 6mm; font-size: 9.5pt; margin-bottom: 4mm; }
.print-doc .meta b { font-weight: 700; }
.print-doc table { width: 100%; border-collapse: collapse; }
.print-doc th, .print-doc td { border: 0.3mm solid #444; padding: 1.4mm 2mm; vertical-align: top; }
.print-doc th { background: #eee; font-weight: 700; text-align: center; }
.print-doc thead { display: table-header-group; }
.print-doc tr { break-inside: avoid; page-break-inside: avoid; }
.print-doc .num { text-align: right; font-variant-numeric: tabular-nums; }
.print-doc .center { text-align: center; }
.print-doc .chk { width: 7mm; text-align: center; font-size: 12pt; }
.print-doc .sub { color: #333; font-size: 9pt; }
.print-doc .group-head td { background: #f3f3f3; font-weight: 700; }
.print-doc .subtotal td { font-weight: 700; border-top: 0.5mm solid #000; }
.print-doc .page { break-after: page; page-break-after: always; }
.print-doc .page:last-child { break-after: auto; page-break-after: auto; }
.print-doc .sign { margin-top: 6mm; display: flex; justify-content: flex-end; gap: 4mm; align-items: center; }
.print-doc .sign .box { width: 40mm; height: 12mm; border: 0.3mm solid #000; }
.print-doc .block { break-inside: avoid; page-break-inside: avoid; margin-bottom: 3mm; }
`

export function openPrintPreview(doc: PrintDoc): void {
  const id = `doc${++seq}`
  docs.set(id, doc)
  const win = createSecondaryWindow({ kind: 'print', query: { doc: id }, width: 980, height: 900, minWidth: 720, minHeight: 600 })
  win.on('closed', () => docs.delete(id))
}

export function getPrintDoc(id: string): (PrintDoc & { baseCss: string }) | null {
  const d = docs.get(id)
  return d ? { ...d, baseCss: PRINT_BASE_CSS } : null
}

export async function printWindow(win: BrowserWindow, docId: string): Promise<{ ok: boolean; error?: string }> {
  const d = docs.get(docId)
  return new Promise((resolve) => {
    win.webContents.print(
      { silent: false, printBackground: true, pageSize: 'A4', landscape: !!d?.landscape, margins: { marginType: 'default' } },
      (success, reason) => resolve(success ? { ok: true } : { ok: reason === 'cancelled', error: reason === 'cancelled' ? undefined : reason })
    )
  })
}

export async function savePdf(win: BrowserWindow, docId: string): Promise<{ saved: boolean; filePath?: string }> {
  const d = docs.get(docId)
  const { dir } = resolveOutputDir(getSettings().export.outputDir)
  const res = await dialog.showSaveDialog(win, {
    title: 'PDF 저장',
    defaultPath: path.join(dir, safeFileName(`${d?.defaultFileName ?? '출력물'}.pdf`)),
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  })
  if (res.canceled || !res.filePath) return { saved: false }
  const pdf = await win.webContents.printToPDF({ pageSize: 'A4', landscape: !!d?.landscape, printBackground: true, preferCSSPageSize: true })
  fs.writeFileSync(res.filePath, pdf)
  return { saved: true, filePath: res.filePath }
}

/** HTML 이스케이프 — 출력물 템플릿에서 사용 */
export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
