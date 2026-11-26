// shared 공용 함수 — 배송지 검사·말일·열 제목 비교
import { describe, expect, it } from 'vitest'
import { addressErrors, type AddressFields } from '../src/shared/ipc/orders'
import { monthEnd, normTitle } from '../src/shared/format'

const ok: AddressFields = { receiverName: '홍길동', tel1: '010-1234-5678', tel2: '', zip: '06236', addr1: '서울 강남구 테헤란로 1', addr2: '101호', deliveryMemo: '' }

describe('addressErrors', () => {
  it('정상 주소는 오류 없음', () => {
    expect(addressErrors(ok)).toEqual({})
  })
  it('칸별 오류와 글자수 제한', () => {
    const e = addressErrors({ ...ok, receiverName: ' ', tel1: '12', tel2: '1', zip: '1234', addr1: '', deliveryMemo: 'x'.repeat(301) })
    expect(Object.keys(e).sort()).toEqual(['addr1', 'deliveryMemo', 'receiverName', 'tel1', 'tel2', 'zip'])
    expect(e.tel1).toMatch(/연락처1/)
    expect(e.deliveryMemo).toBe('300자까지 입력할 수 있습니다.')
  })
})

describe('format', () => {
  it('monthEnd — 윤년 포함', () => {
    expect(monthEnd('2026-02')).toBe('2026-02-28')
    expect(monthEnd('2028-02')).toBe('2028-02-29')
    expect(monthEnd('2026-11')).toBe('2026-11-30')
  })
  it('normTitle — 공백·기호 무시, 소문자', () => {
    expect(normTitle(' 운송장 번호(No.) ')).toBe(normTitle('운송장번호no'))
  })
})
