// 계약 택배사가 없을 때 쓰는 '송장 입력 엑셀' — 앱이 정한 고정 양식 (양식 설정 없음)
// 사용자는 편의점·우체국 등에 접수한 뒤 송장번호(필요하면 택배사)만 채워 송장정보 등록에 다시 올린다.
import ExcelJS from 'exceljs'
import { APP_NAME, CARRIER_KEYS, CARRIERS, carrierLabel, type CarrierKey } from '@shared/constants'
import { charLen, normTitle } from '@shared/format'
import type { Settings } from '@shared/settings'
import type { PackageRow } from '@shared/ipc/invoice'
import { oneLine } from './exportExcel'

export const SELF_SHEET_NAME = '송장입력'
const GUIDE_SHEET = '사용 방법'
const LIST_SHEET = '택배사목록'

/** 열 — 순서·제목이 곧 다시 읽을 때의 기준이다 (제목을 바꾸면 selfSheetColumns도 맞춰야 함) */
const COLS = [
  { title: '포장번호', width: 13 },
  { title: '받는 분', width: 10 },
  { title: '휴대폰', width: 15 },
  { title: '전화', width: 15 },
  { title: '우편번호', width: 9 },
  { title: '주소', width: 48 },
  { title: '물품', width: 30 },
  { title: '수량', width: 6 },
  { title: '박스', width: 6 },
  { title: '배송메시지', width: 28 },
  { title: '택배사', width: 22 },
  { title: '송장번호', width: 18 }
] as const
type ColTitle = (typeof COLS)[number]['title']
const COL = Object.fromEntries(COLS.map((c, i) => [c.title, i + 1])) as Record<ColTitle, number>
const NUMERIC: ColTitle[] = ['수량', '박스']

const NAVY = 'FF1F2A44'
const INPUT_HEAD = 'FF2F6FD6'
const INPUT_FILL = 'FFFFF7D6'
const BORDER = { style: 'thin' as const, color: { argb: 'FFD5DAE1' } }

/** 고정 양식 파일인지 — 열 제목으로 판단 (csv로 다시 저장해도 알아보도록 시트 이름은 보지 않는다) */
export function selfSheetColumns(titles: string[]): { keyCol: number; nameCol: number; carrierCol: number; trackingCol: number } | null {
  const ns = titles.map(normTitle)
  const at = (t: ColTitle) => ns.indexOf(normTitle(t))
  const keyCol = at('포장번호')
  const carrierCol = at('택배사')
  const trackingCol = at('송장번호')
  const nameCol = at('받는 분')
  if ([keyCol, carrierCol, trackingCol, nameCol].some((i) => i < 0)) return null
  return { keyCol, nameCol, carrierCol, trackingCol }
}

function rowValues(r: PackageRow, s: Settings): (string | number)[] {
  const keepBreaks = s.print.labelMulti === 'newline'
  const label = keepBreaks
    ? r.labelName
        .split(/\r\n|\r|\n/)
        .map((l) => String(oneLine(l)))
        .filter(Boolean)
        .join('\n')
    : String(oneLine(r.labelName))
  const v: Record<ColTitle, string | number> = {
    포장번호: r.packageNo,
    '받는 분': r.receiverName,
    휴대폰: r.tel1,
    전화: r.tel2?.trim() && r.tel2 !== r.tel1 ? r.tel2 : '',
    우편번호: r.zip,
    주소: [r.addr1, r.addr2].filter((x) => x && x.trim()).join(' '),
    물품: label,
    수량: r.totalQty,
    박스: r.boxQty,
    배송메시지: r.deliveryMemo,
    택배사: carrierLabel(s.shipping.carrier),
    송장번호: ''
  }
  return COLS.map((c) => (typeof v[c.title] === 'string' && c.title !== '물품' ? oneLine(v[c.title]) : v[c.title]))
}

function writeGuide(wb: ExcelJS.Workbook, carrier: CarrierKey): void {
  const ws = wb.addWorksheet(GUIDE_SHEET)
  ws.getColumn(1).width = 110
  const lines: [string, 'title' | 'head' | 'text'][] = [
    ['송장 입력 엑셀 사용 방법', 'title'],
    ['', 'text'],
    ['1. 택배 접수', 'head'],
    ['‘송장입력’ 시트의 받는 분·주소·물품을 보고 편의점·우체국 창구·택배사 앱 등에서 택배를 접수하세요.', 'text'],
    ['', 'text'],
    ['2. 송장번호 입력', 'head'],
    ['접수하고 받은 송장번호를 노란 칸(송장번호)에 적습니다. 숫자만 적으면 되고, 하이픈(-)이나 띄어쓰기는 있어도 됩니다.', 'text'],
    [`택배사 칸에는 ‘${carrierLabel(carrier)}’가 미리 들어 있습니다. 다른 택배사로 보낸 건은 칸을 눌러 목록에서 고르세요.`, 'text'],
    ['한 포장을 박스 여러 개로 보냈다면 그 행을 복사해 아래에 붙이고 송장번호만 바꿔 적으세요. (포장번호가 같아야 합니다)', 'text'],
    ['', 'text'],
    ['3. 파일 저장 후 다시 올리기', 'head'],
    ['파일을 저장한 뒤 boks-mart의 ‘송장정보 등록’에서 이 파일을 올리면 포장번호로 주문을 찾아 네이버에 발송처리합니다.', 'text'],
    ['송장번호를 아직 적지 않은 행은 ‘송장번호 오류’로 표시되고 발송처리하지 않으니, 받은 건만 적어 올려도 됩니다.', 'text'],
    ['', 'text'],
    ['주의', 'head'],
    ['포장번호·택배사·송장번호 열의 제목과 시트 이름(송장입력)은 바꾸지 마세요. 열 제목으로 이 파일을 알아봅니다.', 'text'],
    ['고객 개인정보가 들어 있으니 다 쓴 파일은 안전하게 보관하거나 지워 주세요.', 'text']
  ]
  for (const [text, kind] of lines) {
    const row = ws.addRow([text])
    if (kind === 'title') row.font = { bold: true, size: 15, color: { argb: NAVY } }
    else if (kind === 'head') row.font = { bold: true, size: 11.5, color: { argb: INPUT_HEAD } }
    row.getCell(1).alignment = { wrapText: true, vertical: 'top' }
  }
}

/** 송장 입력 엑셀(xlsx) 만들기 */
export async function buildSelfSheet(rows: PackageRow[], s: Settings): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = APP_NAME
  const ws = wb.addWorksheet(SELF_SHEET_NAME, {
    views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 }
  })
  const data = rows.map((r) => rowValues(r, s))
  COLS.forEach((c, i) => {
    const col = ws.getColumn(i + 1)
    if (!NUMERIC.includes(c.title)) col.numFmt = '@'
    const longest = Math.max(charLen(c.title), ...data.map((r) => Math.max(...String(r[i] ?? '').split('\n').map(charLen))))
    col.width = Math.max(c.width, Math.min(60, Math.round(longest * 1.15) + 2))
  })

  const head = ws.addRow(COLS.map((c) => c.title))
  head.height = 22
  head.eachCell((cell, n) => {
    const input = n === COL['택배사'] || n === COL['송장번호']
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: input ? INPUT_HEAD : NAVY } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
    cell.border = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER }
  })

  // 택배사 목록 (숨긴 시트) — 택배사 칸 드롭다운에 쓴다
  const list = wb.addWorksheet(LIST_SHEET, { state: 'hidden' })
  CARRIER_KEYS.forEach((k) => list.addRow([CARRIERS[k].label]))
  const listRef = `'${LIST_SHEET}'!$A$1:$A$${CARRIER_KEYS.length}`

  for (const vals of data) {
    const row = ws.addRow(vals)
    row.eachCell({ includeEmpty: true }, (cell, n) => {
      cell.border = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER }
      cell.alignment = { vertical: 'top', wrapText: n === COL['물품'] && String(cell.value ?? '').includes('\n') }
    })
    const carrierCell = row.getCell(COL['택배사'])
    carrierCell.dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: [listRef],
      showErrorMessage: true,
      errorStyle: 'stop',
      errorTitle: '택배사',
      error: '목록에 있는 택배사를 골라 주세요.'
    }
    const trk = row.getCell(COL['송장번호'])
    trk.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INPUT_FILL } }
    trk.font = { bold: true }
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLS.length } }

  writeGuide(wb, s.shipping.carrier)
  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 0, visibility: 'visible' }]
  const buf = await wb.xlsx.writeBuffer()
  return Buffer.from(buf as ArrayBuffer)
}
