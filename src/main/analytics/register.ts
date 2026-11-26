// [D] 대시보드·현황·상품·처리 내역 IPC 등록
import { dialog } from 'electron'
import ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import fs from 'node:fs'
import path from 'node:path'
import { handle, notifyChanged, UserError } from '../ipc'
import { getDb } from '../db'
import { getSettings } from '../services/config'
import { computeBadges } from '../services/status'
import { recordJob } from '../services/jobs'
import { openPrintPreview } from '../print/printer'
import { resolveOutputDir } from '../appPaths'
import { safeFileName } from '@shared/format'
import { stampTokens, todayKst, YMD_RE } from '@shared/format'
import type { SalesBasis } from '@shared/settings'
import type { StatsRequest } from '@shared/ipc/analytics'
import { dashboard, productOptions, statsDaily, statsItems, statsMonthly, type SalesConfig } from './sales'
import { applyItemsImport, ITEMS_SHEET_COLUMNS, itemsSheetRows, listItems, updateItem } from './items'
import { jobDetail, listJobs } from './jobs'
import { buildPrintTableHtml, STATS_PRINT_CSS } from './print'
import { APP_NAME } from '@shared/constants'


function salesConfig(basisOverride?: SalesBasis): SalesConfig {
  const s = getSettings().sales
  return {
    basis: basisOverride === 'dispatch' || basisOverride === 'payment' ? basisOverride : s.basis,
    includeShipping: !!s.includeShippingFee,
    weekStart: s.weekStart === 'sun' ? 'sun' : 'mon',
    today: todayKst()
  }
}

/** 계산 단계의 RangeError(잘못된 입력)를 사용자 메시지로 바꾼다 */
function userErrors<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof RangeError) throw new UserError(e.message)
    throw e
  }
}

function checkRange(req: StatsRequest): void {
  if (!req || !YMD_RE.test(req.from) || !YMD_RE.test(req.to)) throw new UserError('기간을 다시 지정하세요.')
  if (req.from > req.to) throw new UserError('시작일이 종료일보다 늦습니다.')
}

export function register(): void {
  // ── 대시보드 ──
  handle('analytics:dashboard', (req) => {
    const cfg = salesConfig()
    const date = req?.date && YMD_RE.test(req.date) ? req.date : cfg.today
    return userErrors(() => dashboard(getDb(), { date, dailyDays: req?.dailyDays ?? 14, months: req?.months ?? 12 }, cfg, computeBadges()))
  })

  // ── 현황 ──
  handle('analytics:stats:daily', (req) => {
    checkRange(req)
    const cfg = salesConfig(req.basis)
    return userErrors(() => statsDaily(getDb(), { from: req.from, to: req.to, basis: cfg.basis, productKeys: req.productKeys }, cfg))
  })
  handle('analytics:stats:monthly', (req) => {
    checkRange(req)
    const cfg = salesConfig(req.basis)
    return userErrors(() => statsMonthly(getDb(), { from: req.from, to: req.to, basis: cfg.basis, productKeys: req.productKeys }, cfg))
  })
  handle('analytics:stats:items', (req) => {
    checkRange(req)
    const cfg = salesConfig(req.basis)
    return userErrors(() => statsItems(getDb(), { from: req.from, to: req.to, basis: cfg.basis, productKeys: req.productKeys }))
  })
  handle('analytics:products', () => productOptions(getDb()))

  // ── 상품 ──
  handle('analytics:items:list', () => listItems(getDb(), todayKst()))
  handle('analytics:items:update', ({ itemKey, patch }) => {
    if (!itemKey) throw new UserError('품목을 찾을 수 없습니다.')
    const changed = userErrors(() => updateItem(getDb(), itemKey, patch ?? {}))
    if (changed) notifyChanged('items', 'orders', 'packages')
    return listItems(getDb(), todayKst(), [itemKey])[0] ?? null
  })
  handle('analytics:items:export', async (_req, { win }) => {
    const rows = itemsSheetRows(getDb())
    if (!rows.length) throw new UserError('내보낼 상품이 없습니다. 주문을 먼저 수집하세요.')
    const { dir } = resolveOutputDir(getSettings().export.outputDir)
    const t = stampTokens()
    const opts = {
      title: '상품 표시명 내보내기',
      defaultPath: path.join(dir, safeFileName(`상품표시명_${t.YYMMDD}_${t.HHmm}.xlsx`)),
      filters: [{ name: 'Excel', extensions: ['xlsx'] }]
    }
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (res.canceled || !res.filePath) return { saved: false }

    const wb = new ExcelJS.Workbook()
    wb.creator = APP_NAME
    const ws = wb.addWorksheet('상품', { views: [{ state: 'frozen', ySplit: 1 }] })
    ws.columns = ITEMS_SHEET_COLUMNS.map((c) => ({ header: c.title, key: c.id, width: c.width }))
    for (const r of rows) ws.addRow(r)
    const header = ws.getRow(1)
    header.font = { bold: true }
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EBEF' } }
    // 키 열은 숨김 (가져오기 매칭용)
    ws.getColumn(1).hidden = true
    // 편집 가능한 열 강조
    for (const id of ['displayName', 'labelName', 'pickOrder'] as const) {
      const idx = ITEMS_SHEET_COLUMNS.findIndex((c) => c.id === id) + 1
      ws.getRow(1).getCell(idx).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDF5E6' } }
    }
    ws.autoFilter = { from: { row: 1, column: 2 }, to: { row: 1, column: ITEMS_SHEET_COLUMNS.length } }
    try {
      await wb.xlsx.writeFile(res.filePath)
    } catch (e) {
      throw new UserError(`파일을 저장하지 못했습니다. 다른 프로그램에서 열려 있는지 확인하세요.\n(${(e as Error).message})`)
    }
    return { saved: true, filePath: res.filePath, count: rows.length }
  })
  handle('analytics:items:import', ({ filePath }) => {
    if (!filePath || !fs.existsSync(filePath)) throw new UserError('파일을 찾을 수 없습니다.')
    let table: unknown[][]
    try {
      const wb = XLSX.read(fs.readFileSync(filePath), { type: 'buffer', cellDates: false })
      const first = wb.SheetNames[0]
      if (!first) throw new Error('시트 없음')
      table = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[first], { header: 1, defval: '', raw: true, blankrows: false })
    } catch (e) {
      throw new UserError(`엑셀 파일을 읽지 못했습니다. (${(e as Error).message})`)
    }
    const res = userErrors(() => applyItemsImport(getDb(), table))
    if (res.updated > 0) {
      recordJob('SETTINGS', `상품 표시명 가져오기 ${res.updated}건`, {
        total: res.updated + res.unchanged + res.skipped + res.invalid,
        success: res.updated,
        excluded: res.skipped + res.invalid,
        file: path.basename(filePath)
      })
      notifyChanged('items', 'orders', 'packages')
    }
    return res
  })

  // ── 처리 내역 ──
  handle('analytics:jobs:list', (req) => {
    if (!req || !YMD_RE.test(req.from) || !YMD_RE.test(req.to)) throw new UserError('기간을 다시 지정하세요.')
    return listJobs(getDb(), req)
  })
  handle('analytics:jobs:detail', ({ jobId }) => {
    const d = jobDetail(getDb(), Number(jobId))
    if (!d) throw new UserError('처리 내역을 찾을 수 없습니다. 보관 기간이 지나 삭제되었을 수 있습니다.')
    return d
  })

  // ── 출력 ──
  handle('analytics:printTable', (req) => {
    if (!req?.columns?.length) throw new UserError('출력할 내용이 없습니다.')
    const landscape = req.landscape ?? req.columns.length > 9
    openPrintPreview({
      title: req.title,
      bodyHtml: buildPrintTableHtml(req),
      css: STATS_PRINT_CSS + (landscape ? ' @page { size: A4 landscape; }' : ''),
      defaultFileName: req.defaultFileName || req.title,
      landscape
    })
  })
}

/** 앱 준비 후 백그라운드 시작 작업 — 이 도메인은 없음 */
export async function onAppReady(): Promise<void> {}
