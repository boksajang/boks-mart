// 송장 만들기 규칙 — 내용물 줄, 송장 물품명(8장 결정 순서), 배송메시지, 합포장 키, 도서산간 판정
// DB·Electron에 의존하지 않는 순수 함수 (단위 테스트 대상)
import type { LabelMulti, LabelRule } from '@shared/settings'

export interface LineSource {
  productOrderId: string
  orderId: string
  level: 'single' | 'option' | 'addon'
  productName: string
  /** 상품 표시명 (추가상품은 추가상품 표시명) */
  display: string
  /** 옵션 표시명 */
  option: string | null
  quantity: number
  /** 옵션·추가상품의 송장 물품명 → 상품의 송장 물품명 */
  itemLabel: string | null
}

/** '표시명 옵션 ×수량' (추가상품은 ↳ 접두) */
export function lineText(l: Pick<LineSource, 'level' | 'display' | 'option' | 'quantity'>): string {
  const name = [l.display, l.option].filter((s) => !!s && String(s).trim()).join(' ')
  return `${l.level === 'addon' ? '↳ ' : ''}${name} ×${l.quantity}`
}

/** 표 표시용 — 3줄 넘으면 앞 2줄 + '외 n건' (총 3줄) */
export function contentsSummary(lines: string[], maxLines = 3): string {
  if (lines.length <= maxLines) return lines.join('\n')
  const keep = lines.slice(0, maxLines - 1)
  return [...keep, `외 ${lines.length - keep.length}건`].join('\n')
}

/** 글자 수(코드포인트) 기준 자르기 */
export function cutChars(s: string, max: number): string {
  const arr = Array.from(s)
  return arr.length <= max ? s : arr.slice(0, Math.max(0, max)).join('')
}

/** 품목 하나의 송장 물품명 (품목 지정값 → 환경설정 규칙) */
export function itemLabelName(l: LineSource, rule: LabelRule, fixedText: string): string {
  if (l.itemLabel && l.itemLabel.trim()) return l.itemLabel.trim()
  switch (rule) {
    case 'productName':
      return (l.productName || l.display || '').trim()
    case 'displayNameOption':
      return [l.display, l.option].filter((s) => !!s && String(s).trim()).join(' ').trim()
    case 'fixed':
      return fixedText.trim()
    case 'displayName':
    default:
      return (l.display || l.productName || '').trim()
  }
}

/** 첫 이름 + ' 외 n건'을 글자수 제한 안에 */
function firstWithSuffix(names: string[], max: number): string {
  const suffix = ` 외 ${names.length - 1}건`
  const room = max - Array.from(suffix).length
  if (room <= 0) return cutChars(names[0] + suffix, max)
  return cutChars(names[0], room) + suffix
}

const charLen = (s: string) => Array.from(s).length

/**
 * 포장의 송장 물품명 (서로 다른 이름 기준). 고정 문구 규칙에서 품목 지정값이 없으면 고정 문구만 넣는다.
 * 여러 품목일 때 multi:
 *  - suffix  : 첫 품목 + ' 외 n건' — 전체를 글자수 제한으로 자름
 *  - slash   : '수건 / 텀블러 / 칫솔' — 제한을 넘으면 들어가는 만큼 나열하고 ' 외 n건'
 *  - newline : 품목마다 줄바꿈(엑셀 셀 안 Enter) — 줄마다 글자수 제한
 */
export function packageLabelName(lines: LineSource[], rule: LabelRule, fixedText: string, maxLength: number, multi: LabelMulti = 'suffix'): string {
  if (!lines.length) return ''
  const names: string[] = []
  for (const l of lines) {
    const n = itemLabelName(l, rule, fixedText)
    if (n && !names.includes(n)) names.push(n)
  }
  if (!names.length) return ''
  const allFixed = rule === 'fixed' && lines.every((l) => !(l.itemLabel && l.itemLabel.trim()))
  const max = Math.max(1, maxLength || 30)
  if (allFixed || names.length === 1) return cutChars(names[0], max)
  if (multi === 'newline') return names.map((n) => cutChars(n, max)).join('\n')
  if (multi === 'slash') {
    for (let k = names.length; k >= 2; k--) {
      const text = names.slice(0, k).join(' / ') + (k < names.length ? ` 외 ${names.length - k}건` : '')
      if (charLen(text) <= max) return text
    }
  }
  return firstWithSuffix(names, max)
}

/** 배송메시지 — 서로 다른 메시지를 ' / '로 연결 */
export function joinMemos(memos: (string | null | undefined)[]): string {
  const out: string[] = []
  for (const m of memos) {
    const t = (m ?? '').trim()
    if (t && !out.includes(t)) out.push(t)
  }
  return out.join(' / ')
}

/**
 * 도서산간 우편번호 구간 (택배사 공통 도서·산간 지역표의 대표 구간).
 * 정확한 할증 여부는 택배사 기준을 따르므로 경고 표시 용도로만 쓴다.
 */
const REMOTE_ZIP_RANGES: [number, number, string][] = [
  [63000, 63644, '제주'],
  [22386, 22388, '인천 중구 섬(무의·실미 등)'],
  [23004, 23010, '인천 강화 섬(교동·서도 등)'],
  [23100, 23136, '인천 옹진군'],
  [31708, 31708, '충남 당진 섬'],
  [32133, 32133, '충남 태안 섬'],
  [33411, 33411, '충남 보령 섬(원산도 등)'],
  [40200, 40240, '경북 울릉군'],
  [46768, 46771, '부산 강서 섬(가덕도 등)'],
  [52570, 52571, '경남 사천 섬'],
  [53031, 53033, '경남 통영 섬(욕지 등)'],
  [53089, 53104, '경남 통영 섬(한산·사량 등)'],
  [54000, 54000, '전북 군산 섬(어청도 등)'],
  [56347, 56349, '전북 부안 섬(위도)'],
  [57068, 57069, '전남 영광 섬(낙월·송이)'],
  [58760, 58762, '전남 목포 섬'],
  [58800, 58866, '전남 신안군'],
  [58953, 58958, '전남 진도 섬(조도 등)'],
  [59102, 59103, '전남 완도 섬'],
  [59106, 59106, '전남 완도 섬'],
  [59127, 59127, '전남 완도 섬'],
  [59129, 59129, '전남 완도 섬'],
  [59137, 59166, '전남 완도 섬(노화·보길·청산 등)'],
  [59421, 59421, '전남 보성 섬'],
  [59531, 59531, '전남 고흥 섬'],
  [59551, 59551, '전남 고흥 섬'],
  [59563, 59563, '전남 고흥 섬'],
  [59568, 59568, '전남 고흥 섬'],
  [59650, 59650, '전남 여수 섬'],
  [59766, 59766, '전남 여수 섬(거문도 등)'],
  [59781, 59790, '전남 여수 섬(금오·개도 등)']
]

/** 도서산간이면 지역명, 아니면 null */
export function remoteArea(zip: string | null | undefined): string | null {
  const z = (zip ?? '').replace(/[^0-9]/g, '')
  if (z.length !== 5) return null
  const n = Number(z)
  for (const [a, b, name] of REMOTE_ZIP_RANGES) if (n >= a && n <= b) return name
  return null
}

/** 포장번호 형식 YYMMDD-NNN */
export const PACKAGE_NO_RE = /^\d{6}-\d{3,4}$/

export function formatPackageNo(ymd: string, seq: number): string {
  return `${ymd}-${String(seq).padStart(3, '0')}`
}
