// 현재 표 엑셀 저장 (공통) — ExcelJS로 쓰기
import ExcelJS from 'exceljs'
import { dialog, type BrowserWindow } from 'electron'
import path from 'node:path'
import type { ExportTableRequest } from '@shared/ipc'
import { resolveOutputDir } from '../appPaths'
import { safeFileName } from '@shared/format'
import { getSettings } from '../services/config'
import { stampTokens } from '@shared/format'
import { APP_NAME } from '@shared/constants'

export async function writeTableXlsx(req: ExportTableRequest, filePath: string): Promise<void> {
  const wb = new ExcelJS.Workbook()
  wb.creator = APP_NAME
  const ws = wb.addWorksheet(safeSheetName(req.sheetName || '목록'), { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = req.columns.map((c) => ({
    header: c.title,
    key: c.id,
    width: c.width ? Math.max(6, Math.min(80, Math.round(c.width / 7))) : Math.max(8, Math.min(40, c.title.length * 2 + 4))
  }))
  const header = ws.getRow(1)
  header.font = { bold: true }
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EBEF' } }
  header.alignment = { vertical: 'middle' }
  for (const r of req.rows) {
    const row: Record<string, unknown> = {}
    for (const c of req.columns) {
      const v = r[c.id]
      row[c.id] = v === null || v === undefined ? '' : c.type === 'number' && typeof v === 'string' && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : v
    }
    ws.addRow(row)
  }
  req.columns.forEach((c, i) => {
    if (c.type === 'number') ws.getColumn(i + 1).numFmt = '#,##0'
  })
  await wb.xlsx.writeFile(filePath)
}

function safeSheetName(s: string): string {
  return s.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet1'
}

export async function exportTableWithDialog(win: BrowserWindow | null, req: ExportTableRequest): Promise<{ saved: boolean; filePath?: string }> {
  const { dir } = resolveOutputDir(getSettings().export.outputDir)
  const t = stampTokens()
  const defaultPath = path.join(dir, safeFileName(`${req.fileName}_${t.YYMMDD}_${t.HHmm}.xlsx`))
  const opts = { title: '엑셀 저장', defaultPath, filters: [{ name: 'Excel', extensions: ['xlsx'] }] }
  const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (res.canceled || !res.filePath) return { saved: false }
  await writeTableXlsx(req, res.filePath)
  return { saved: true, filePath: res.filePath }
}
