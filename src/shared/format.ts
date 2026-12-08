// 표시 형식 — 금액·날짜 (main·renderer 공용). 시각은 모두 한국 시간(KST, UTC+9) 기준.
import { carrierLabel, type CarrierKey } from './constants'

const KST_OFFSET_MS = 9 * 60 * 60 * 1000

export function won(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return ''
  return Math.round(n).toLocaleString('ko-KR')
}

export function pct(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '–'
  const s = n.toFixed(digits)
  return `${n > 0 ? '+' : ''}${s}%`
}

/** ISO 문자열(또는 Date)을 KST 기준 필드로 분해 */
export function kstParts(v: string | number | Date): {
  y: number
  m: number
  d: number
  hh: number
  mm: number
  ss: number
  dow: number
} {
  const t = typeof v === 'string' || typeof v === 'number' ? new Date(v).getTime() : v.getTime()
  const k = new Date(t + KST_OFFSET_MS)
  return {
    y: k.getUTCFullYear(),
    m: k.getUTCMonth() + 1,
    d: k.getUTCDate(),
    hh: k.getUTCHours(),
    mm: k.getUTCMinutes(),
    ss: k.getUTCSeconds(),
    dow: k.getUTCDay()
  }
}

/** 두 자리 0 채움 */
export const p2 = (n: number): string => String(n).padStart(2, '0')

/** YYYY-MM-DD HH:mm (withSec면 :ss까지), 한국 시간 */
export function fmtDateTime(v: string | null | undefined, withSec = false): string {
  if (!v) return ''
  const t = new Date(v).getTime()
  if (Number.isNaN(t)) return ''
  const k = kstParts(t)
  return `${k.y}-${p2(k.m)}-${p2(k.d)} ${p2(k.hh)}:${p2(k.mm)}${withSec ? `:${p2(k.ss)}` : ''}`
}

/** YYYY-MM-DD HH:mm:ss */
export const fmtDateTimeSec = (v: string | null | undefined): string => fmtDateTime(v, true)

/** YYYY-MM-DD */
export function fmtDate(v: string | null | undefined): string {
  if (!v) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v
  const t = new Date(v).getTime()
  if (Number.isNaN(t)) return ''
  const k = kstParts(t)
  return `${k.y}-${p2(k.m)}-${p2(k.d)}`
}

const DOW = ['일', '월', '화', '수', '목', '금', '토']
export function dowLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
}

/** 오늘 날짜(KST) YYYY-MM-DD */
export function todayKst(now: Date = new Date()): string {
  return fmtDate(now.toISOString())
}

/** YYYY-MM-DD ± n일 */
export function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())}`
}

/** YYYY-MM ± n개월 */
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1 + n, 1))
  return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}`
}

export function daysInMonth(ym: string): number {
  const [y, m] = ym.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** 그 달 말일 'YYYY-MM-DD' */
export const monthEnd = (ym: string): string => `${ym}-${p2(daysInMonth(ym))}`

/** KST 날짜의 00:00을 ISO(+09:00) 문자열로 */
export function kstStartIso(ymd: string): string {
  return `${ymd}T00:00:00.000+09:00`
}
export function kstEndIso(ymd: string): string {
  return `${ymd}T23:59:59.999+09:00`
}

/** 현재 시각을 네이버 API 형식(+09:00)으로 */
export function toNaverIso(v: Date | number | string): string {
  const k = kstParts(typeof v === 'object' ? v : new Date(v))
  const ms = new Date(typeof v === 'object' ? v : new Date(v)).getUTCMilliseconds()
  return `${k.y}-${p2(k.m)}-${p2(k.d)}T${p2(k.hh)}:${p2(k.mm)}:${p2(k.ss)}.${String(ms).padStart(3, '0')}+09:00`
}

/** 파일명용 시각 토큰 */
export function stampTokens(now: Date = new Date()): Record<string, string> {
  const k = kstParts(now)
  return {
    YYYY: String(k.y),
    YY: String(k.y).slice(2),
    MM: p2(k.m),
    DD: p2(k.d),
    HH: p2(k.hh),
    mm: p2(k.mm),
    ss: p2(k.ss),
    YYMMDD: `${String(k.y).slice(2)}${p2(k.m)}${p2(k.d)}`,
    YYYYMMDD: `${k.y}${p2(k.m)}${p2(k.d)}`,
    HHmm: `${p2(k.hh)}${p2(k.mm)}`,
    HHmmss: `${p2(k.hh)}${p2(k.mm)}${p2(k.ss)}`
  }
}

/** 상대 시각 (예: '3분 전') */
export function ago(v: string | null | undefined, now = Date.now()): string {
  if (!v) return '–'
  const diff = Math.max(0, now - new Date(v).getTime())
  const m = Math.floor(diff / 60000)
  if (m < 1) return '방금'
  if (m < 60) return `${m}분 전`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}시간 전`
  return fmtDateTime(v)
}

/** 영업일 계산: 토·일 제외 (공휴일은 미반영) */
export function addBusinessDays(fromIso: string, n: number): Date {
  const k = kstParts(fromIso)
  let t = Date.UTC(k.y, k.m - 1, k.d, k.hh, k.mm) - KST_OFFSET_MS
  let left = n
  while (left > 0) {
    t += 24 * 60 * 60 * 1000
    const dow = kstParts(t).dow
    if (dow !== 0 && dow !== 6) left--
  }
  return new Date(t)
}

/** 주소·이름 정규화(공백·특수문자 제거) */
export function normalizeForCompare(s: string | null | undefined): string {
  return (s ?? '').normalize('NFC').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
}

/** 휴대폰 번호 표시 정규화 */
export function normalizeTel(s: string | null | undefined): string {
  return (s ?? '').replace(/[^0-9]/g, '')
}

/** 전화번호 표시 — 숫자만 온 번호에 하이픈을 넣는다 (이미 구분자가 있거나 모르는 형식이면 그대로) */
export function fmtTel(s: string | null | undefined): string {
  const raw = (s ?? '').trim()
  if (!/^\d+$/.test(raw)) return raw
  const m =
    raw.match(/^(02)(\d{3,4})(\d{4})$/) ??
    raw.match(/^(1[5-9]\d{2})(\d{4})$/) ??
    raw.match(/^(050\d)(\d{4})(\d{4})$/) ??
    raw.match(/^(0\d{2})(\d{3,4})(\d{4})$/)
  return m ? m.slice(1).join('-') : raw
}

/** 마지막 글자 받침 여부 (한글 아니면 숫자·영문 읽는 소리 기준으로 근사) */
function hasFinalConsonant(word: string): boolean {
  const s = word.replace(/[\s'"’‘”“)\]}>.]+$/u, '')
  const ch = s.charAt(s.length - 1)
  if (!ch) return false
  const code = ch.charCodeAt(0)
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0
  if (/[0-9]/.test(ch)) return '013678'.includes(ch) // 영·일·삼·육·칠·팔
  if (/[a-z]/i.test(ch)) return 'lmnr'.includes(ch.toLowerCase())
  return false
}

/** 조사 붙이기 — josa('양식', '을/를') → '양식을' */
export function josa(word: string, pair: '을/를' | '이/가' | '은/는' | '과/와' | '으로/로'): string {
  const [withF, withoutF] = pair.split('/')
  if (pair === '으로/로') {
    const s = word.replace(/[\s'"’‘”“)\]}>.]+$/u, '')
    const code = s.charCodeAt(s.length - 1)
    // ㄹ 받침은 '로'
    if (code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 === 8) return word + withoutF
  }
  return word + (hasFinalConsonant(word) ? withF : withoutF)
}

/** 글자 수(코드포인트) */
export const charLen = (s: string): number => Array.from(s).length

/** 글자 수(코드포인트) 기준 자르기 */
export function cutChars(s: string, max: number): string {
  const arr = Array.from(s)
  return arr.length <= max ? s : arr.slice(0, Math.max(0, max)).join('')
}

/** 'YYYY-MM-DD' */
export const YMD_RE = /^\d{4}-\d{2}-\d{2}$/

/** 엑셀 열 제목 비교용 — 공백·기호 제거, 소문자 (main 감지와 renderer 미리보기가 같은 규칙) */
export const normTitle = (s: string): string =>
  s
    .normalize('NFC')
    .replace(/[\s_\-()[\].·:]/g, '')
    .toLowerCase()

/** 파일명 한글 정규화(macOS NFD 대응) + 금지문자 제거 */
export function safeFileName(name: string): string {
  return name
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
}

/** 택배 엑셀 파일명 — 패턴의 {택배사}·{양식}·{YYMMDD}… 치환 (저장과 설정 화면 미리보기 공용) */
export function makeExportFileName(pattern: string, t: { carrier: CarrierKey; name: string; carrierText?: string }, now: Date = new Date()): string {
  const tk = stampTokens(now)
  const map: Record<string, string> = { 택배사: t.carrierText ?? (carrierLabel(t.carrier).replace(/택배$/, '') || t.name), 양식: t.name, ...tk }
  const out = (pattern || '{택배사}_{YYMMDD}_{HHmm}').trim().replace(/\{([^{}]+)\}/g, (m, k: string) => map[k.trim()] ?? m)
  return safeFileName(out) || `택배접수_${tk.YYMMDD}_${tk.HHmm}`
}

/** HTML 이스케이프 — 출력물 템플릿 */
export function escHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 0부터 센 열 번호 → 엑셀 열 이름 (0 → A, 26 → AA) */
export function colLetter(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

/** DB의 item_level → 상품 줄 종류 (옵션·추가상품이 아니면 단일상품) */
export function lineLevel(v: string | null | undefined): 'single' | 'option' | 'addon' {
  return v === 'option' ? 'option' : v === 'addon' ? 'addon' : 'single'
}

/** 경로에서 파일 이름만 (윈도우 '\' · 맥 '/' 구분 모두) */
export function fileBaseName(p: string | null | undefined): string {
  if (!p) return ''
  const parts = p.split(/[\\/]/)
  return parts[parts.length - 1] || p
}
