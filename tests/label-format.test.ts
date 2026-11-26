// 송장 물품명 조합(shared/label) · 설정 값 보정 · 복제 이름
import { describe, expect, it } from 'vitest'
import { formatLabel, parseLines, showLines, type LabelOptions } from '../src/shared/label'
import { DEFAULT_SETTINGS, mergeSettings } from '../src/shared/settings'
import { copyName, uniqueImportName } from '../src/main/invoice/templateFile'

const o = (p: Partial<LabelOptions> = {}): LabelOptions => ({ labelMaxLength: 30, labelMulti: 'join', labelQty: 'none', labelSeparator: ' / ', ...p })
const items = [
  { name: '수건', qty: 2 },
  { name: '텀블러', qty: 1 }
]

describe('formatLabel', () => {
  it('구분자: 제어 문자는 공백, 비어 있으면 기본값, 공백 한 칸도 그대로', () => {
    expect(formatLabel(items, o({ labelSeparator: '\t|\r\n' }))).toBe('수건 |  텀블러')
    expect(formatLabel(items, o({ labelSeparator: '' }))).toBe('수건 / 텀블러')
    expect(formatLabel(items, o({ labelSeparator: ' ' }))).toBe('수건 텀블러')
  })

  it('글자수가 수량 표기보다 짧으면 전체를 자른다', () => {
    expect(formatLabel([{ name: '수건', qty: 123 }], o({ labelMaxLength: 4, labelQty: 'bracket' }))).toBe('수건 [')
    expect(formatLabel(items, o({ labelMaxLength: 3, labelMulti: 'suffix' }))).toBe('수건 ')
  })

  it("구분자로 나열: 딱 맞으면 전부, 넘치면 ' 외 n건', 둘도 안 들어가면 첫 품목 외 n건", () => {
    expect(formatLabel(items, o({ labelMaxLength: 8 }))).toBe('수건 / 텀블러')
    expect(formatLabel(items, o({ labelMaxLength: 7 }))).toBe('수건 외 1건')
    expect(formatLabel([], o())).toBe('')
  })

  it('줄바꿈 표시 ⏎ 왕복 — 품명 안의 /는 그대로', () => {
    const v = '수건 블루 / 대형\n텀블러'
    expect(showLines(v)).toBe('수건 블루 / 대형 ⏎ 텀블러')
    expect(parseLines(showLines(v)).join('\n')).toBe(v)
    expect(parseLines(' ⏎ 수건 ⏎  ⏎ ')).toEqual(['수건'])
  })
})

describe('설정 값 보정', () => {
  it("예전 이름 'slash'는 'join'으로, 목록에 없는 값은 기본값으로", () => {
    expect(mergeSettings(DEFAULT_SETTINGS, { print: { labelMulti: 'slash' } }).print.labelMulti).toBe('join')
    const bad = mergeSettings(DEFAULT_SETTINGS, { print: { labelMulti: 'zzz', labelQty: 7, labelSeparator: 3 } }).print
    expect(bad.labelMulti).toBe(DEFAULT_SETTINGS.print.labelMulti)
    expect(bad.labelQty).toBe(DEFAULT_SETTINGS.print.labelQty)
    expect(bad.labelSeparator).toBe(DEFAULT_SETTINGS.print.labelSeparator)
  })
})

describe('복제·가져오기 이름', () => {
  it('글자수 제한 안에서 이름을 줄이고 번호를 붙인다', () => {
    const long = '가'.repeat(40)
    const a = copyName(long, new Set())
    expect(a.endsWith(' 복사본')).toBe(true)
    expect(Array.from(a).length).toBe(40)
    const b = copyName(long, new Set([a]))
    expect(b.endsWith(' 복사본 2')).toBe(true)
    expect(Array.from(b).length).toBe(40)
    expect(copyName('A', new Set())).toBe('A 복사본')
    expect(uniqueImportName('A', new Set())).toBe('A')
  })
})
