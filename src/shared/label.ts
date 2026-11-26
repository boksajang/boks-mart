// 송장 물품명 조합 — 품목 이름·수량을 환경설정(여러 품목 방식·구분자·수량 표기·글자수)에 맞춰 한 칸 글자로
// main(포장 물품명)과 renderer(설정 화면 예시)가 같은 함수를 쓴다
import { charLen, cutChars } from './format'
import type { LabelQty, Settings } from './settings'

export type LabelOptions = Pick<Settings['print'], 'labelMaxLength' | 'labelMulti' | 'labelQty' | 'labelSeparator'>

export interface LabelItem {
  name: string
  qty: number
}

export const DEFAULT_LABEL_SEPARATOR = ' / '

/** 줄바꿈 물품명을 한 줄 입력칸·예시에 보여 줄 때의 표시 (품명에 나오지 않는 글자) */
const LINE_MARK = '⏎'
export const showLines = (s: string): string => s.replace(/\n/g, ` ${LINE_MARK} `)
export const parseLines = (s: string): string[] =>
  s
    .split(LINE_MARK)
    .map((x) => x.trim())
    .filter(Boolean)

/** 수량 표기 — ' [2]' / ' x 2' / ' - 2' (표기 안 함이면 '') */
function qtyMark(qty: number, mode: LabelQty): string {
  if (mode === 'bracket') return ` [${qty}]`
  if (mode === 'times') return ` x ${qty}`
  if (mode === 'dash') return ` - ${qty}`
  return ''
}

/** 구분자 — 줄바꿈·제어 문자는 공백으로, 비어 있으면 기본값. 앞뒤 공백은 사용자가 넣은 그대로 */
function labelSeparator(sep: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex
  const s = (sep ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
  return s === '' ? DEFAULT_LABEL_SEPARATOR : s
}

/** 이름 + 수량 표기 + 꼬리말을 글자수 안에 — 이름 쪽을 줄여 수량·꼬리말은 남긴다 */
function fitItem(it: LabelItem, qty: LabelQty, max: number, tail = ''): string {
  const keep = qtyMark(it.qty, qty) + tail
  const room = max - charLen(keep)
  return room <= 0 ? cutChars(it.name + keep, max) : cutChars(it.name, room) + keep
}

/**
 * 품목 목록 → 송장 물품명
 *  - suffix  : 첫 품목 + ' 외 n건'
 *  - join    : 구분자로 나열 — 글자수를 넘으면 들어가는 만큼 나열하고 ' 외 n건'
 *  - newline : 품목마다 줄바꿈(엑셀 셀 안 Enter) — 줄마다 글자수 제한
 */
export function formatLabel(items: LabelItem[], o: LabelOptions): string {
  if (!items.length) return ''
  const max = Math.max(1, o.labelMaxLength || 30)
  if (items.length === 1) return fitItem(items[0], o.labelQty, max)
  if (o.labelMulti === 'newline') return items.map((it) => fitItem(it, o.labelQty, max)).join('\n')
  if (o.labelMulti === 'join') {
    const sep = labelSeparator(o.labelSeparator)
    const named = items.map((it) => it.name + qtyMark(it.qty, o.labelQty))
    for (let k = items.length; k >= 2; k--) {
      const text = named.slice(0, k).join(sep) + (k < items.length ? ` 외 ${items.length - k}건` : '')
      if (charLen(text) <= max) return text
    }
  }
  return fitItem(items[0], o.labelQty, max, ` 외 ${items.length - 1}건`)
}
