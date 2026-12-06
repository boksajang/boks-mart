// 택배사 결과 파일 읽기 (6장 2단계) — SheetJS로 xls·xlsx·csv(UTF-8 / CP949) 읽기, 제목 행·열 자동 감지
import * as XLSX from 'xlsx'
import * as cptable from 'xlsx/dist/cpexcel'
import fs from 'node:fs'
import path from 'node:path'
import { UserError } from '../ipc'
import { type CarrierKey, CARRIERS, PACKAGE_NO_RE } from '@shared/constants'
import type { DetectSource, ResultFileColumn } from '@shared/ipc/invoice'
import { normTitle } from '@shared/format'

XLSX.set_cptable(cptable)

export interface Grid {
  sheetName: string
  rows: string[][]
}

const MAX_ROWS = 20000

function cellText(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return ''
    return Number.isInteger(v) ? v.toFixed(0) : String(v)
  }
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return ''
    const p = (n: number) => String(n).padStart(2, '0')
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())} ${p(v.getHours())}:${p(v.getMinutes())}:${p(v.getSeconds())}`
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  return String(v).normalize('NFC').replace(/ /g, ' ').trim()
}

function isValidUtf8(buf: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return true
  } catch {
    return false
  }
}

/**
 * 위쪽(제목 영역)의 병합 셀 값을 병합 범위 전체에 채운다.
 * 예) 로젠 '주문등록 출력' 파일: '수하인'이 G1:K1에 병합 → 아래 행의 '이름·주소…'와 합쳐 '수하인 이름'으로 읽기 위함.
 * 표 전체 폭의 60% 이상을 덮는 병합(파일 제목 줄)은 채우지 않는다.
 */
function fillHeaderMerges(ws: XLSX.WorkSheet): void {
  const merges = ws['!merges']
  const ref = ws['!ref']
  if (!merges?.length || !ref) return
  const range = XLSX.utils.decode_range(ref)
  const totalCols = range.e.c - range.s.c + 1
  for (const m of merges) {
    if (m.s.r - range.s.r > 15) continue
    if (m.e.c - m.s.c + 1 >= Math.max(3, totalCols * 0.6)) continue
    const top = ws[XLSX.utils.encode_cell(m.s)]
    if (!top || top.v === undefined || top.v === '') continue
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (r === m.s.r && c === m.s.c) continue
        ws[XLSX.utils.encode_cell({ r, c })] = { ...top }
      }
    }
  }
}

const SUB_HEADER_WORD = /이름|성명|명$|주소|상세|전화|휴대|연락|우편|번호|코드|수량|금액|운임|일자|일시|시간|메시지|메세지/

/**
 * 두 줄 제목(위: 묶음 이름, 아래: 세부 이름)을 한 줄로 합친다. 예) '수하인' + '이름' → '수하인 이름'
 * 아래 줄이 제목처럼 보일 때만(짧은 글자·숫자 없음·세부 이름 단어) 합친다. 순수 함수 (테스트용)
 */
export function collapseTwoRowHeader(rows: string[][]): string[][] {
  const h = detectHeaderRow(rows)
  if (h < 0) return rows
  // 병합을 채우면 아래 줄 점수가 더 높을 수 있어 (h, h+1)과 (h-1, h)를 모두 본다
  for (const top of [h, h - 1]) {
    if (top < 0 || top + 1 >= rows.length) continue
    const merged = mergeHeaderPair(rows[top], rows[top + 1])
    if (merged) return [...rows.slice(0, top), merged, ...rows.slice(top + 2)]
  }
  return rows
}

/** 위 줄(묶음 이름)과 아래 줄(세부 이름)이 두 줄 제목이면 합친 한 줄, 아니면 null */
function mergeHeaderPair(a: string[], b: string[]): string[] | null {
  const subIdx = b.map((v, i) => (v ? i : -1)).filter((i) => i >= 0)
  if (subIdx.length < 2) return null
  if (!subIdx.every((i) => b[i].length <= 15 && !/\d{3,}/.test(b[i]))) return null
  const diff = subIdx.filter((i) => b[i] !== a[i])
  // 세부 이름 위에 묶음 이름이 있어야 한다 (파일 제목 줄 + 제목 줄 조합은 제외)
  const withParent = diff.filter((i) => (a[i] ?? '').trim() && (a[i] ?? '').length <= 15)
  if (withParent.length < 2 || withParent.length * 2 < diff.length) return null
  if (withParent.filter((i) => SUB_HEADER_WORD.test(b[i])).length * 2 < withParent.length) return null
  const width = Math.max(a.length, b.length)
  return Array.from({ length: width }, (_, i) => {
    const top = (a[i] ?? '').trim()
    const sub = (b[i] ?? '').trim()
    if (!sub || sub === top) return top
    if (!top) return sub
    return `${top} ${sub}`
  })
}

function workbookToGrid(wb: XLSX.WorkBook): Grid {
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name]
    if (!ws || !ws['!ref']) continue
    fillHeaderMerges(ws)
    const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '', blankrows: false })
    const rows = raw.slice(0, MAX_ROWS).map((r) => (Array.isArray(r) ? r.map(cellText) : []))
    while (rows.length && rows[rows.length - 1].every((c) => !c)) rows.pop()
    if (rows.some((r) => r.some((c) => c))) return { sheetName: name, rows: collapseTwoRowHeader(rows) }
  }
  return { sheetName: wb.SheetNames[0] ?? 'Sheet1', rows: [] }
}

/** 파일 내용 → 표 (순수 함수: 테스트용) */
export function parseResultBuffer(buf: Buffer, ext: string): Grid {
  const e = ext.toLowerCase().replace(/^\./, '')
  if (e === 'csv' || e === 'txt') {
    const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
    // UTF-8이 아니면(글자 깨짐) CP949로 다시 읽는다
    if (hasBom || isValidUtf8(buf)) {
      const text = buf.toString('utf8').replace(/^﻿/, '')
      return workbookToGrid(XLSX.read(text, { type: 'string', raw: true }))
    }
    return workbookToGrid(XLSX.read(buf, { type: 'buffer', codepage: 949, raw: true }))
  }
  return workbookToGrid(XLSX.read(buf, { type: 'buffer', cellDates: true }))
}

const cache = new Map<string, { mtime: number; size: number; grid: Grid }>()

export function readResultGrid(filePath: string): Grid {
  let st: fs.Stats
  try {
    st = fs.statSync(filePath)
  } catch {
    throw new UserError('파일을 찾을 수 없습니다. 이동되었거나 삭제되었을 수 있습니다.')
  }
  const ext = path.extname(filePath).toLowerCase().replace('.', '')
  if (!['xls', 'xlsx', 'csv', 'txt'].includes(ext)) throw new UserError('xls, xlsx, csv 파일만 읽을 수 있습니다.')
  const hit = cache.get(filePath)
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.grid
  let grid: Grid
  try {
    grid = parseResultBuffer(fs.readFileSync(filePath), ext)
  } catch (e) {
    throw new UserError(`파일을 읽을 수 없습니다. 엑셀에서 열리는 파일인지 확인하세요. (${(e as Error).message})`)
  }
  cache.clear()
  cache.set(filePath, { mtime: st.mtimeMs, size: st.size, grid })
  return grid
}

// ── 감지 ──────────────────────────────────────────────────

const norm = normTitle

const HEADER_WORDS = /운송장|송장|고유번호|주문번호|참조|수하인|수취인|받는|보내는|주소|전화|휴대|우편|품목|물품|상품|수량|박스|운임|메시지|메세지|출력|접수|등록|일자|번호/

const TRACKING_TITLES = ['운송장번호', '송장번호', '운송장', '운송장no', '송장no', '등기번호', '화물번호', 'invoiceno', 'trackingno', 'tracking', 'invoice']
const KEY_TITLES = ['고유번호', '포장번호', '참조번호', '고객주문번호', '관리번호', '주문관리번호', '주문번호', '상품주문번호', 'orderno', 'refno']
const NAME_TITLES = ['수하인명', '수하인이름', '수취인명', '수취인이름', '받는분성명', '받는분이름', '받는분', '받는사람', '받는사람이름', '수령인', '수령자', '수취인', '수하인', '고객명', '수신인']
const NAME_EXCLUDE = /보내는|송하인|발송인|주문자|구매자|전화|휴대|연락|주소|우편/
const PRINTED_TITLES = ['출력일시', '출력일자', '출력시각', '출력시간', '송장출력일시', '발행일시', '인쇄일시', '접수일시', '등록일시', '출력일']
const PHONE_TITLE = /전화|휴대|연락|tel|phone|hp|우편|zip/i

export function colLetter(i: number): string {
  let s = ''
  let n = i + 1
  while (n > 0) {
    const m = (n - 1) % 26
    s = String.fromCharCode(65 + m) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

/** 제목 행 찾기 — 위 10행 중 제목 낱말이 2개 이상 있는 첫 행. 없으면 -1 */
export function detectHeaderRow(rows: string[][]): number {
  let best = -1
  let bestScore = 1
  for (let i = 0; i < Math.min(10, rows.length); i++) {
    const cells = rows[i].filter((c) => c)
    const score = cells.filter((c) => c.length <= 30 && HEADER_WORDS.test(c) && !/^\d[\d\s-]*$/.test(c)).length
    if (score > bestScore) {
      best = i
      bestScore = score
    }
  }
  return best
}

export function digitsOnly(v: string): string {
  return v.replace(/[\s-]/g, '')
}

export function isTrackingValue(v: string, min = 10, max = 14): boolean {
  const d = digitsOnly(v)
  return /^\d+$/.test(d) && d.length >= min && d.length <= max
}

const PO_LIST_RE = /^\d{10,20}([\s,;/|]+\d{10,20})*$/

/** 제목으로 열 찾기 — 정확히 같은 제목 먼저, 없으면 포함하는 제목. skip이 true인 열은 건너뛴다 */
function titleMatch(titles: string[], wants: string[], skip: (idx: number) => boolean = () => false): number | null {
  const ns = titles.map(norm)
  for (const exact of [true, false]) {
    for (const w of wants) {
      const i = ns.findIndex((t, idx) => (exact ? t === w : t.includes(w)) && !skip(idx))
      if (i >= 0) return i
    }
  }
  return null
}

function ratio(data: string[][], col: number, pred: (v: string) => boolean): number {
  const vals = data.map((r) => r[col] ?? '').filter((v) => v)
  if (!vals.length) return 0
  return vals.filter(pred).length / vals.length
}

/** 양식의 열 지정('#번호' 또는 제목) → 열 위치 */
export function resolveRuleCol(spec: string | null | undefined, titles: string[]): number | null {
  if (!spec) return null
  const m = /^#(\d+)$/.exec(spec.trim())
  if (m) {
    const i = Number(m[1]) - 1
    return i >= 0 && i < Math.max(titles.length, 1) ? i : null
  }
  const want = norm(spec)
  if (!want) return null
  const i = titles.map(norm).indexOf(want)
  return i >= 0 ? i : null
}

/** 결과 양식의 열 지정 (감지에 쓰는 부분) */
export interface ColumnSpecs {
  keyCol: string | null
  trackingCol: string | null
  nameCol?: string | null
}

export interface Detection {
  headerRow: number
  columns: ResultFileColumn[]
  trackingCol: number | null
  keyCol: number | null
  printedAtCol: number | null
  nameCol: number | null
  trackingBy: DetectSource | null
  keyBy: DetectSource | null
  nameBy: DetectSource | null
  /** 양식에 지정됐지만 이 파일에서 찾지 못한 열 (고유번호·송장번호·이름) */
  missing: string[]
}

/** 수취인 이름 열 — 열 제목으로만 찾는다 (보내는 사람·주문자 열 제외) */
export function detectNameCol(titles: string[], exclude: (number | null)[] = []): number | null {
  return titleMatch(titles, NAME_TITLES, (idx) => exclude.includes(idx) || NAME_EXCLUDE.test(titles[idx]))
}

export interface HeaderInfo {
  headerRow: number
  width: number
  titles: string[]
}

/** 사용자가 고른 제목 행 → 실제 행 (null·undefined = 자동 감지, -1 = 제목 행 없음, 범위를 벗어나면 자동 감지) */
export function pickHeaderRow(rows: string[][], forced?: number | null): number {
  if (forced === -1) return -1
  if (typeof forced === 'number' && Number.isInteger(forced) && forced >= 0 && forced < rows.length) return forced
  return detectHeaderRow(rows)
}

/** 제목 행 위치·열 수·열 제목 (제목 행이 없으면 제목은 빈 문자열). forced: 사용자가 고른 제목 행 */
export function headerInfo(rows: string[][], forced?: number | null): HeaderInfo {
  const headerRow = pickHeaderRow(rows, forced)
  const width = Math.max(0, ...rows.slice(0, 200).map((r) => r.length))
  const titles = Array.from({ length: width }, (_, i) => (headerRow >= 0 ? (rows[headerRow][i] ?? '') : ''))
  return { headerRow, width, titles }
}

/** 제목 행·송장번호 열·고유번호 열·출력시각 열·이름 열 감지 (순수 함수). specs가 있으면 그 열을 먼저 쓴다 */
export function detectColumns(
  rows: string[][],
  specs: ColumnSpecs | null,
  digits: { digitsMin: number; digitsMax: number } | null = null,
  forcedHeader?: number | null
): Detection {
  const { headerRow, width, titles } = headerInfo(rows, forcedHeader)
  const data = rows.slice(headerRow + 1, headerRow + 1 + 500).filter((r) => r.some((c) => c))
  const min = digits?.digitsMin ?? 10
  const max = digits?.digitsMax ?? 14
  const columns: ResultFileColumn[] = titles.map((t, i) => ({ index: i, letter: colLetter(i), title: t }))
  const missing: string[] = []

  let trackingCol: number | null = null
  let trackingBy: Detection['trackingBy'] = null
  let keyCol: number | null = null
  let keyBy: Detection['keyBy'] = null
  let nameCol: number | null = null
  let nameBy: Detection['nameBy'] = null

  const resolve = (spec: string | null | undefined, label: string): number | null => {
    if (!spec) return null
    const i = resolveRuleCol(spec, titles)
    if (i !== null && i < width) return i
    missing.push(label)
    return null
  }
  const rk = resolve(specs?.keyCol, '고유번호')
  if (rk !== null) {
    keyCol = rk
    keyBy = 'template'
  }
  const rt = resolve(specs?.trackingCol, '송장번호')
  if (rt !== null && rt !== keyCol) {
    trackingCol = rt
    trackingBy = 'template'
  }
  const rn = resolve(specs?.nameCol, '이름')
  if (rn !== null && rn !== keyCol && rn !== trackingCol) {
    nameCol = rn
    nameBy = 'template'
  }

  if (headerRow >= 0) {
    if (trackingCol === null) {
      const i = titleMatch(titles, TRACKING_TITLES, (idx) => /출력|일시|일자|개수|수량|건수/.test(titles[idx]))
      if (i !== null && i !== keyCol) {
        trackingCol = i
        trackingBy = 'title'
      }
    }
    if (keyCol === null) {
      const i = titleMatch(titles, KEY_TITLES)
      if (i !== null && i !== trackingCol) {
        keyCol = i
        keyBy = 'title'
      }
    }
  }

  if (keyCol === null) {
    let best = -1
    let bestR = 0.3
    for (let i = 0; i < width; i++) {
      if (i === trackingCol) continue
      const r = ratio(data, i, (v) => PACKAGE_NO_RE.test(v.trim()))
      if (r > bestR) {
        best = i
        bestR = r
      }
    }
    if (best < 0) {
      for (let i = 0; i < width; i++) {
        if (i === trackingCol || PHONE_TITLE.test(titles[i])) continue
        const r = ratio(data, i, (v) => PO_LIST_RE.test(v.trim()) && digitsOnly(v).length >= 14)
        if (r > 0.6 && r > bestR) {
          best = i
          bestR = r
        }
      }
    }
    if (best >= 0) {
      keyCol = best
      keyBy = 'pattern'
    }
  }

  if (trackingCol === null) {
    let best = -1
    let bestScore = 0.6
    for (let i = 0; i < width; i++) {
      if (i === keyCol || PHONE_TITLE.test(titles[i])) continue
      const r = ratio(data, i, (v) => isTrackingValue(v, min, max))
      // 휴대폰 번호처럼 0으로 시작하는 값이 대부분이면 제외
      const zeroLead = ratio(data, i, (v) => digitsOnly(v).startsWith('0'))
      if (zeroLead > 0.8) continue
      if (r > bestScore) {
        best = i
        bestScore = r
      }
    }
    if (best >= 0) {
      trackingCol = best
      trackingBy = 'pattern'
    }
  }

  if (nameCol === null && headerRow >= 0 && !specs?.nameCol) {
    const i = detectNameCol(titles, [keyCol, trackingCol])
    if (i !== null) {
      nameCol = i
      nameBy = 'title'
    }
  }

  const p = headerRow >= 0 ? titleMatch(titles, PRINTED_TITLES) : null
  const printedAtCol = p !== null && p !== trackingCol && p !== keyCol && p !== nameCol ? p : null

  return { headerRow, columns, trackingCol, keyCol, printedAtCol, nameCol, trackingBy, keyBy, nameBy, missing }
}

/** 택배사 송장번호 자리수 (택배사 기본값) */
export function carrierDigits(carrier: CarrierKey | null | undefined): { digitsMin: number; digitsMax: number } {
  const def = (carrier && CARRIERS[carrier]) || CARRIERS.ETC
  return { digitsMin: def.digitsMin, digitsMax: def.digitsMax }
}

// ── 이름 대조 ─────────────────────────────────────────────

const MASK_CHARS = new Set(['*', '＊', '○', '◯', '●', '〇'])

function nameChars(s: string): string[] {
  return Array.from(s.normalize('NFC').replace(/[\s 　]/g, '').toLowerCase())
}

/**
 * 결과 파일 이름 ↔ 주문 수취인 이름 대조 — 공백 무시, 마스킹 문자(* ○ 등)는 아무 글자 1개.
 * 둘 중 하나라도 비어 있거나 전부 마스킹이면 대조하지 않는다(true).
 */
export function namesMatch(fileName: string | null | undefined, orderName: string | null | undefined): boolean {
  const a = nameChars(fileName ?? '')
  const b = nameChars(orderName ?? '')
  if (!a.length || !b.length) return true
  if (a.every((c) => MASK_CHARS.has(c))) return true
  if (a.length !== b.length) return false
  return a.every((c, i) => MASK_CHARS.has(c) || MASK_CHARS.has(b[i]) || c === b[i])
}
