// 양식 이름·입력값 도우미 — 택배 엑셀 양식·결과 파일 양식 공용 (DB·Electron 의존 없음)
import { charLen, cutChars } from '@shared/format'

/** 겹치지 않는 이름 — 이름 + 꼬리말(1, 2, …)을 글자수 제한 안에서 (이름 쪽을 줄임) */
function uniqueName(name: string, taken: Set<string>, maxLength: number, suffix: (i: number) => string): string {
  for (let i = 1; ; i++) {
    const tail = suffix(i)
    const n = cutChars(name, Math.max(1, maxLength - charLen(tail))) + tail
    if (!taken.has(n)) return n
  }
}

/** 복제한 양식 이름 — '이름 복사본', '이름 복사본 2' … */
export function copyName(name: string, taken: Set<string>, maxLength = 40): string {
  return uniqueName(name, taken, maxLength, (i) => (i === 1 ? ' 복사본' : ` 복사본 ${i}`))
}

/** 문자열 항목 읽기 */
export function str(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
}
