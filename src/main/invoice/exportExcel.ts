// 택배 접수 엑셀 (11-1) — 양식대로 표 만들기 → xlsx(ExcelJS) / xls(SheetJS biff8) / csv(UTF-8 BOM)
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import fs from 'node:fs'
import path from 'node:path'
import { getDb, nowIso, tx } from '../db'
import { getSettings } from '../services/config'
import { addJobItems, finishJob, startJob, type JobItemInput } from '../services/jobs'
import { resolveOutputDir, safeFileName, toAppRelative } from '../appPaths'
import { UserError } from '../ipc'
import { carrierLabel } from '@shared/constants'
import { stampTokens } from '@shared/format'
import type { Settings } from '@shared/settings'
import type { ExportFileType, ExportResult, ExportTemplate, PackageRow, TemplateField } from '@shared/ipc/invoice'
import { getPackageRows } from './packages'
import { getTemplate } from './templates'
import { cutChars } from './rules'

export type Cell = string | number
export interface ExportTable {
  header: string[] | null
  rows: Cell[][]
  /** 숫자로 쓸 열 위치 */
  numericCols: number[]
}

const NUMERIC_FIELDS: TemplateField[] = ['boxQty', 'fare', 'totalQty']
/** 내용물 상세 길이 제한 */
export const CONTENTS_MAX = 100

function fieldValue(field: TemplateField, r: PackageRow, t: ExportTemplate, s: Settings, fixed: string | undefined): Cell {
  const sender = s.shipping.sender
  switch (field) {
    case 'key':
      return t.keyMode === 'productOrders' ? r.productOrderIds.join(t.keySeparator || ',') : r.packageNo
    case 'orderIds':
      return r.orderIds.join(',')
    case 'receiverName':
      return r.receiverName
    case 'receiverTel':
      return r.tel2?.trim() ? r.tel2 : r.tel1
    case 'receiverMobile':
      return r.tel1
    case 'zip':
      return r.zip
    case 'address':
      return [r.addr1, r.addr2].filter((x) => x && x.trim()).join(' ')
    case 'addr1':
      return r.addr1
    case 'addr2':
      return r.addr2
    case 'labelName':
      return r.labelName
    case 'contents':
      return cutChars(r.contentsFull.join(', '), CONTENTS_MAX)
    case 'totalQty':
      return r.totalQty
    case 'boxQty':
      return r.boxQty
    case 'fareType':
      return t.fareTypeMap[r.fareType] ?? r.fareType
    case 'fare':
      return r.fare ?? ''
    case 'deliveryMemo':
      return r.deliveryMemo
    case 'senderName':
      return sender.include ? sender.name : ''
    case 'senderTel':
      return sender.include ? sender.tel : ''
    case 'senderAddress':
      return sender.include ? sender.address : ''
    case 'fixed':
      return fixed ?? ''
    default:
      return ''
  }
}

/**
 * 셀 값을 한 줄로 — 택배사 프로그램 상당수가 셀 안 줄바꿈(Enter)을 받지 못하거나 행이 밀리므로
 * 줄바꿈·탭은 공백 하나로 바꾸고 그 밖의 제어 문자는 지운다. (네이버 배송메시지·주소에 줄바꿈이 들어오는 경우 대비)
 */
export function oneLine(v: Cell): Cell {
  if (typeof v !== 'string') return v
  return (
    v
      .replace(/[\r\n\t\v\f\u0085\u2028\u2029]+/g, ' ')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/ {2,}/g, ' ')
      .trim()
  )
}

/** 여러 줄 물품명 — 줄마다 한 줄로 정리하고 줄 사이는 줄바꿈(\n) 하나로 */
function multiLine(v: Cell): Cell {
  if (typeof v !== 'string') return v
  return v
    .split(/\r\n|\r|\n/)
    .map((l) => String(oneLine(l)))
    .filter(Boolean)
    .join('\n')
}

/**
 * 양식 + 포장 행 → 표 (순수 함수). 글자 셀은 모두 한 줄로 만든다.
 * 단, 환경설정 '여러 품목 표시'가 줄바꿈이면 물품명 칸만 품목 사이 줄바꿈을 남긴다.
 */
export function buildExportTable(t: ExportTemplate, rows: PackageRow[], s: Settings): ExportTable {
  const numericCols = t.columns.map((c, i) => (NUMERIC_FIELDS.includes(c.field) ? i : -1)).filter((i) => i >= 0)
  const keepLabelBreaks = s.print.labelMulti === 'newline'
  return {
    header: t.headerRow ? t.columns.map((c) => String(oneLine(c.title))) : null,
    rows: rows.map((r) =>
      t.columns.map((c) => {
        const v = fieldValue(c.field, r, t, s, c.fixed)
        return keepLabelBreaks && c.field === 'labelName' ? multiLine(v) : oneLine(v)
      })
    ),
    numericCols
  }
}

function csvEscape(v: Cell): string {
  const s = String(v ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** 표 → 파일 내용 */
export async function writeExportBuffer(table: ExportTable, fileType: ExportFileType): Promise<Buffer> {
  const all: Cell[][] = table.header ? [table.header, ...table.rows] : table.rows
  if (fileType === 'csv') {
    const text = all.map((r) => r.map(csvEscape).join(',')).join('\r\n') + '\r\n'
    return Buffer.from('﻿' + text, 'utf8')
  }
  if (fileType === 'xls') {
    const ws = XLSX.utils.aoa_to_sheet(all.map((r) => r.map((v, i) => (table.numericCols.includes(i) && typeof v === 'number' ? v : String(v ?? '')))))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1')
    return XLSX.write(wb, { bookType: 'biff8', type: 'buffer' }) as Buffer
  }
  const wb = new ExcelJS.Workbook()
  wb.creator = 'boks-mart'
  const ws = wb.addWorksheet('Sheet1')
  const colCount = Math.max(table.header?.length ?? 0, ...table.rows.map((r) => r.length), 1)
  for (let i = 0; i < colCount; i++) {
    const col = ws.getColumn(i + 1)
    if (!table.numericCols.includes(i)) col.numFmt = '@'
    // 여러 줄 셀은 가장 긴 줄 기준
    const longest = Math.max(4, ...all.flatMap((r) => String(r[i] ?? '').split('\n').map((l) => Array.from(l).length)))
    col.width = Math.max(8, Math.min(60, Math.round(longest * 1.6) + 2))
  }
  for (const r of all) {
    const row = ws.addRow(r.map((v, i) => (table.numericCols.includes(i) && typeof v === 'number' ? v : String(v ?? ''))))
    // 셀 안 줄바꿈(물품명 '줄바꿈' 표시)은 엑셀에서 줄이 보이도록 자동 줄 바꿈을 켠다
    r.forEach((v, i) => {
      if (typeof v === 'string' && v.includes('\n')) row.getCell(i + 1).alignment = { wrapText: true, vertical: 'top' }
    })
  }
  if (table.header) ws.getRow(1).font = { bold: true }
  const buf = await wb.xlsx.writeBuffer()
  return Buffer.from(buf as ArrayBuffer)
}

/** 파일명 패턴 → 파일명(확장자 제외). 토큰: {택배사} {양식} {YYMMDD} {HHmm} {YYYY} {MM} {DD} {HH} {mm} {ss} */
export function makeExportFileName(pattern: string, t: Pick<ExportTemplate, 'carrier' | 'name'>, now: Date = new Date()): string {
  const tk = stampTokens(now)
  const label = carrierLabel(t.carrier).replace(/택배$/, '') || t.name
  const map: Record<string, string> = { 택배사: label, 양식: t.name, ...tk }
  const p = (pattern || '{택배사}_{YYMMDD}_{HHmm}').trim()
  const out = p.replace(/\{([^{}]+)\}/g, (m, k: string) => map[k.trim()] ?? m)
  return safeFileName(out) || `택배접수_${tk.YYMMDD}_${tk.HHmm}`
}

/** 같은 이름이 있으면 _2, _3 … */
export function uniquePath(dir: string, base: string, ext: string): string {
  let p = path.join(dir, `${base}.${ext}`.normalize('NFC'))
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base}_${i}.${ext}`.normalize('NFC'))
  return p
}

/** 저장 대상 포장 고르기 — 취소요청·발송완료 포장은 제외. 남는 게 없으면 UserError */
export function selectExportRows(packageNos: string[]): { all: PackageRow[]; rows: PackageRow[]; excludedCancel: number; excludedDispatched: number } {
  const all = getPackageRows([...new Set(packageNos)])
  const excludedCancel = all.filter((r) => r.cancelRequested).length
  const excludedDispatched = all.filter((r) => !r.cancelRequested && (r.displayStatus === 'dispatched' || r.status === 'partial')).length
  const rows = all.filter((r) => !r.cancelRequested && r.displayStatus !== 'dispatched' && r.status !== 'partial' && r.productOrderIds.length > 0)
  if (!rows.length) {
    if (excludedCancel) throw new UserError('선택한 포장이 모두 취소요청 상태라 엑셀을 만들 수 없습니다.')
    throw new UserError('엑셀로 만들 포장이 없습니다.')
  }
  return { all, rows, excludedCancel, excludedDispatched }
}

/** 설정 기준 기본 저장 경로 (폴더 + 파일명 패턴). 같은 이름이 있으면 _2, _3 … */
export function defaultExportPath(templateId: number | null | undefined, dirOverride?: string | null): { abs: string; fellBack: boolean; fileType: ExportFileType } {
  const s = getSettings()
  const t = getTemplate(templateId)
  const resolved = resolveOutputDir(s.export.outputDir)
  const dir = dirOverride && fs.existsSync(dirOverride) ? dirOverride : resolved.dir
  return { abs: uniquePath(dir, makeExportFileName(s.export.fileNamePattern, t), t.fileType), fellBack: !dirOverride && resolved.fellBack, fileType: t.fileType }
}

/** 저장 위치를 고른 경우 확장자를 양식 파일 형식에 맞춘다 */
export function withExportExt(filePath: string, fileType: ExportFileType): string {
  const ext = path.extname(filePath).toLowerCase().replace('.', '')
  return ext === fileType ? filePath : `${filePath}.${fileType}`
}

/** 택배 엑셀 저장 — 선택 포장(요청 순서대로), 취소요청·발송완료 포장은 제외. targetPath가 있으면 그 경로에 저장(덮어쓰기) */
export async function exportPackages(packageNos: string[], templateId: number | null | undefined, targetPath?: string | null): Promise<ExportResult> {
  const s = getSettings()
  const t = getTemplate(templateId)
  const { all, rows, excludedCancel, excludedDispatched } = selectExportRows(packageNos)

  const table = buildExportTable(t, rows, s)
  const buf = await writeExportBuffer(table, t.fileType)
  let abs: string
  let fellBack = false
  if (targetPath) {
    abs = withExportExt(targetPath, t.fileType)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
  } else {
    const d = defaultExportPath(t.id)
    abs = d.abs
    fellBack = d.fellBack
  }
  try {
    fs.writeFileSync(abs, buf)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') throw new UserError(`파일을 저장할 수 없습니다. 같은 파일이 엑셀에서 열려 있거나 쓰기 권한이 없는 위치입니다. (${path.basename(abs)})`)
    throw e
  }
  const rel = toAppRelative(abs)
  const fileName = path.basename(abs)

  const bundledCount = rows.filter((r) => r.bundled).length
  const poCount = rows.reduce((a, r) => a + r.productOrderIds.length, 0)
  const memo = `${t.name} 양식, ${rows.length}건${bundledCount ? `, 합포장 ${bundledCount}건` : ''}${excludedCancel ? `, 취소요청 제외 ${excludedCancel}건` : ''}`
  const excludedPo = all.filter((r) => r.cancelRequested).reduce((a, r) => a + r.productOrderIds.length, 0)
  const jobId = startJob('EXPORT', { total: poCount + excludedPo, totalPackages: rows.length + excludedCancel, memo, file: rel, meta: { templateId: t.id, carrier: t.carrier, fileType: t.fileType } })

  const now = nowIso()
  tx(() => {
    const st = getDb().prepare(
      `UPDATE packages SET status = 'exported', carrier = ?, exported_file = ?, exported_at = ?, export_count = export_count + 1,
         export_box_qty = box_qty, export_template_id = ?, needs_reexport = 0
       WHERE package_no = ?`
    )
    for (const r of rows) st.run(t.carrier, rel, now, t.id, r.packageNo)
  })
  const items: JobItemInput[] = [
    ...rows.flatMap((r) => r.productOrderIds.map((po): JobItemInput => ({ productOrderId: po, packageNo: r.packageNo, result: 'success', message: fileName }))),
    ...all
      .filter((r) => r.cancelRequested)
      .flatMap((r) => r.productOrderIds.map((po): JobItemInput => ({ productOrderId: po, packageNo: r.packageNo, result: 'excluded', message: '취소요청 포함 포장' })))
  ]
  addJobItems(jobId, items)
  finishJob(jobId)

  return { file: rel, fileName, count: rows.length, bundledCount, excludedCancel, excludedDispatched, fellBack, jobId }
}
