// 엑셀로 양식 등록 — 택배사 프로그램의 업로드 엑셀(xlsx·xls·csv) 열 제목 행 → 택배 엑셀 양식 열 (항목 자동 추정, 제목 행 직접 지정 가능)
import path from 'node:path'
import { UserError } from '../ipc'
import { TOP_ROWS, type ExportFileType, type SampleColumn, type SampleTemplateResult, type TemplateField } from '@shared/ipc/invoice'
import { detectHeaderRow, readResultGrid } from './resultFile'
import { colLetter, normTitle } from '@shared/format'
import { PACKAGE_NO_RE, carrierFromFileName } from '@shared/constants'

const norm = (s: string) => normTitle(s).replace(/[/*]/g, '')

/** 한 번만 쓰는 항목이 이미 쓰였을 때 대신 쓸 항목 */
const ALTERNATE: Partial<Record<TemplateField, TemplateField>> = { key: 'orderIds', receiverMobile: 'receiverTel', receiverTel: 'receiverMobile', address: 'addr1', addr1: 'addr2' }

type Rule = [RegExp, TemplateField | null]

/**
 * 열 제목 규칙 — 위에서부터 먼저 맞는 것. null = 알 수 없는 열(고정값 '').
 * 보내는 사람·가격·송장번호처럼 받는 사람 항목과 헷갈리는 제목을 먼저 거른다.
 */
const TITLE_RULES: Rule[] = [
  [/^(보내는|송하인|발송인|송화인|출하인|발송자|sender)/, null], // 아래 senderField에서 처리
  [/운송장|송장번호|등기번호|invoice|tracking/, null],
  [/주문자|구매자|주문인/, null],
  [/가격|금액|단가|가액/, null],
  [/우편|zip|postcode|postal/, 'zip'],
  [/상세주소|주소2|나머지주소|addr2|address2/, 'addr2'],
  [/기본주소|주소1|도로명|지번|addr1|address1/, 'addr1'],
  [/주소|배송지|address|addr/, 'address'],
  [/휴대|핸드폰|hp$|^hp|mobile|cell|연락처1/, 'receiverMobile'],
  [/전화|tel|phone|연락처2|기타연락처/, 'receiverTel'],
  [/연락처/, 'receiverMobile'],
  [/운임구분|운임타입|운임종류|지불|결제방법|선착불|신용구분/, 'fareType'],
  [/운임|운송료|배송비|택배비|요금|fare/, 'fare'],
  [/내품수량|상품수량|총수량|주문수량|내품개수/, 'totalQty'],
  [/박스|수량|개수|qty|quantity/, 'boxQty'],
  [/고유번호|주문번호|참조번호|관리번호|orderno|refno|reference|주문no/, 'key'],
  [/내용물|상세내역|주문상세|내품상세|구성/, 'contents'],
  [/물품|품목|품명|상품명|내품명|상품|item|product|goods/, 'labelName'],
  [/메시지|메세지|메모|비고|요청|특기|memo|note|remark|comment/, 'deliveryMemo'],
  [/수하인|받는|수취인|수령|고객명|성명|이름|수신인|^name|receiver/, 'receiverName']
]

function senderField(t: string): TemplateField | null {
  if (/전화|휴대|연락|tel|phone|hp/.test(t)) return 'senderTel'
  if (/주소|addr/.test(t)) return 'senderAddress'
  if (/우편|zip/.test(t)) return null
  return 'senderName'
}

/** 열 제목 → 항목 (모르면 null) */
export function guessFieldFromTitle(title: string): TemplateField | null {
  const t = norm(title)
  if (!t) return null
  for (const [re, field] of TITLE_RULES) {
    if (!re.test(t)) continue
    if (re === TITLE_RULES[0][0]) return senderField(t)
    return field
  }
  return null
}

/** 값 → 항목 (제목 행이 없는 샘플용, 모르면 null) */
export function guessFieldFromValue(v: string): TemplateField | null {
  const s = v.trim()
  if (!s) return null
  if (PACKAGE_NO_RE.test(s)) return 'key'
  if (/^01\d[-\s]?\d{3,4}[-\s]?\d{4}$/.test(s)) return 'receiverMobile'
  if (/^0\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4}$/.test(s)) return 'receiverTel'
  if (/^\d{5}$/.test(s)) return 'zip'
  if (/^(신용|선불|착불)$/.test(s)) return 'fareType'
  if (/^\d{14,20}$/.test(s)) return 'key'
  if (/[가-힣]+(시|도)\s/.test(s) && /(로|길|동|읍|면|리)\s*\d/.test(s)) return 'address'
  if (/^[1-9]$/.test(s)) return 'boxQty'
  if (/^\d{3,6}$/.test(s) && Number(s) >= 1000) return 'fare'
  if (/^[가-힣]{2,4}$/.test(s)) return 'receiverName'
  return null
}

const NUMERIC = /^[\d\s\-.,:/+]+$/

/** 첫 행이 제목인지 — 위 10행 중 제목 낱말 행이 있으면 그 행, 아니면 첫 행이 알려진 제목/글자 위주인지로 판단 */
export function findSampleHeader(rows: string[][]): number {
  const first = rows.findIndex((r) => r.some((c) => c))
  if (first < 0) return -1
  const scoreRow = (r: string[]) => r.filter((c) => c && guessFieldFromTitle(c) !== null).length
  const hr = detectHeaderRow(rows)
  if (hr >= 0) return hr
  for (let i = first; i < Math.min(rows.length, first + 10); i++) {
    if (scoreRow(rows[i]) >= 2) return i
  }
  const r0 = rows[first].filter((c) => c)
  const textual = r0.filter((c) => !NUMERIC.test(c)).length
  const known = scoreRow(rows[first])
  if (known >= 1 && textual === r0.length) return first
  if (rows.filter((r) => r.some((c) => c)).length === 1 && textual === r0.length) return first
  return -1
}

/**
 * 표 → 양식 열 (순수 함수).
 * forcedHeader: 사용자가 고른 열 제목 행 (0부터, -1 = 제목 행 없음, null·undefined·범위 밖 = 자동 감지)
 */
export function buildSampleColumns(
  rows: string[][],
  fileType: ExportFileType,
  forcedHeader?: number | null
): Omit<SampleTemplateResult, 'fileName' | 'sheetName' | 'carrierGuess'> {
  const nonEmpty = rows.filter((r) => r.some((c) => c))
  if (!nonEmpty.length) throw new UserError('파일에 내용이 없습니다.')
  const forcedOk = forcedHeader === -1 || (typeof forcedHeader === 'number' && forcedHeader >= 0 && forcedHeader < rows.length && rows[forcedHeader].some((c) => c))
  const headerIdx = forcedOk ? (forcedHeader as number) : findSampleHeader(rows)
  const firstIdx = rows.findIndex((r) => r.some((c) => c))
  const isHeader = headerIdx >= 0
  const base = isHeader ? rows[headerIdx] : rows[firstIdx]
  let width = base.length
  while (width > 0 && !base[width - 1]) width--
  if (!isHeader) width = Math.max(width, ...nonEmpty.slice(0, 50).map((r) => r.length))
  if (!width) throw new UserError('파일에서 열을 찾지 못했습니다.')
  if (width > 100) throw new UserError('열이 100개를 넘는 파일은 가져올 수 없습니다. 택배사 업로드용 엑셀 파일인지 확인해 주세요.')
  const dataStart = isHeader ? headerIdx + 1 : firstIdx
  const data = rows.slice(dataStart).filter((r) => r.some((c) => c))

  const used = new Set<TemplateField>()
  const take = (f: TemplateField | null): TemplateField | null => {
    if (!f) return null
    if (!used.has(f)) return used.add(f), f
    const alt = ALTERNATE[f]
    if (alt && !used.has(alt)) return used.add(alt), alt
    return null
  }

  const columns: SampleColumn[] = []
  for (let i = 0; i < width; i++) {
    const title = isHeader ? (base[i] ?? '').trim() : ''
    const sample = data.find((r) => (r[i] ?? '').trim())?.[i]?.trim() ?? ''
    // 같은 항목이 두 번 나오면(예: 연락처 2개) 두 번째는 짝 항목(전화)으로
    const guess = isHeader ? guessFieldFromTitle(title) : guessFieldFromValue(sample)
    const field = take(guess)
    const shown = isHeader ? title : `${colLetter(i)}열`
    columns.push(field ? { title: shown, field, guessed: true, sample } : { title: shown, field: 'fixed', fixed: '', guessed: false, sample })
  }
  return {
    fileType,
    headerRow: isHeader,
    headerIndex: isHeader ? headerIdx : -1,
    topRows: rows.slice(0, TOP_ROWS).map((r) => r.slice(0, 60)),
    columns,
    guessedCount: columns.filter((c) => c.guessed).length,
    dataRowCount: data.length
  }
}

/** 파일 확장자 → 택배 엑셀 파일 형식 */
export function sampleFileType(filePath: string): ExportFileType {
  const e = path.extname(filePath).toLowerCase().replace('.', '')
  return e === 'xls' ? 'xls' : e === 'csv' || e === 'txt' ? 'csv' : 'xlsx'
}

/** IPC: 엑셀 파일 → 양식 열. headerRow: 사용자가 고른 열 제목 행 */
export function readSampleTemplate(filePath: string, headerRow?: number | null): SampleTemplateResult {
  const grid = readResultGrid(filePath)
  const r = buildSampleColumns(grid.rows, sampleFileType(filePath), headerRow)
  const fileName = path.basename(filePath)
  return { fileName, sheetName: grid.sheetName, carrierGuess: carrierFromFileName(fileName), ...r }
}
