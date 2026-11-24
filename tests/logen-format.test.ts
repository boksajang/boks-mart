// 로젠 '주문등록 출력완료' 엑셀 형식 — 제목 줄 + 두 줄 제목(병합) + 합계 줄 읽기, 로젠 기본 결과 양식, 로젠 송장 엑셀 프리셋
// 실제 고객 정보 없이 같은 구조의 가짜 데이터로 만든다.
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as XLSX from 'xlsx'
import { getDb, openDb } from '../src/main/db'
import { collapseTwoRowHeader, parseResultBuffer } from '../src/main/invoice/resultFile'
import { extractFileRows } from '../src/main/invoice/matching'
import { getDefaultResultTemplate, listResultTemplates, readResultInfo } from '../src/main/invoice/resultTemplates'
import { ensurePresets, listTemplates } from '../src/main/invoice/templates'

const OUT = path.resolve(__dirname, '..', '.dev', 'test-output', 'logen')

const TOP = ['No.', '차수', '순번', '운송장번호', '관내물품', '내품수량', '수하인', '', '', '', '', '박스\n수량', '택배운임', '운임구분\n(선착불)', '물품명', '물품옵션', '추가옵션', '배송메시지', '주문번호', '배송지점', '분류코드', '배송터미널', '송하인', '', '', '', '', '주의사항', '물품중량\n(kg)', '제주운임', '연륙도서', '산간지역', '할증운임', '물품가액', '물품코드', '원송장번호', '주관고객', '파일명', '프린터', '출력송장', '발행횟수', '출력시간']
const PARTS = ['이름', '주소', '상세주소', '전화', '휴대폰']
const SUB = TOP.map((_, i) => (i >= 6 && i <= 10 ? PARTS[i - 6] : i >= 22 && i <= 26 ? PARTS[i - 22] : ''))

function row(no: number, tracking: string, name: string, orderNo: string): string[] {
  const r = TOP.map(() => '')
  r[0] = String(no)
  r[3] = tracking
  r[6] = name
  r[7] = '서울 강남구 테헤란로 1'
  r[8] = '101호'
  r[11] = '1'
  r[12] = '2500'
  r[13] = '신용'
  r[18] = orderNo
  r[22] = '테스트상점'
  r[41] = '11:58:32'
  return r
}

function logenFile(name: string, rows: string[][]): string {
  const total = TOP.map(() => '')
  total[0] = '합계'
  total[11] = String(rows.length)
  total[12] = String(rows.length * 2500)
  const aoa = [['주문등록_출력(복수건)_출력완료(2)건', ...TOP.slice(1).map(() => '')], TOP, SUB, ...rows, total]
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  const lastCol = TOP.length - 1
  const vertical = TOP.map((t, c) => (t && !(c >= 6 && c <= 10) && !(c >= 22 && c <= 26) ? { s: { r: 1, c }, e: { r: 2, c } } : null)).filter((m): m is XLSX.Range => !!m)
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: lastCol } }, // 파일 제목
    { s: { r: 1, c: 6 }, e: { r: 1, c: 10 } }, // 수하인
    { s: { r: 1, c: 22 }, e: { r: 1, c: 26 } }, // 송하인
    ...vertical
  ]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, '출력완료')
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, name)
  fs.writeFileSync(file, XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }))
  return file
}

describe('로젠 주문등록 출력완료 파일', () => {
  beforeAll(() => {
    openDb(':memory:')
  })

  it('두 줄 제목을 한 줄로 합치고 제목 줄은 건너뛴다', () => {
    const file = logenFile('logen-collapse.xlsx', [row(1, '41230000001', '김*수', '261124-001')])
    const grid = parseResultBuffer(fs.readFileSync(file), 'xlsx')
    const header = grid.rows[1]
    expect(header[3]).toBe('운송장번호')
    expect(header[6]).toBe('수하인 이름')
    expect(header[7]).toBe('수하인 주소')
    expect(header[10]).toBe('수하인 휴대폰')
    expect(header[18]).toBe('주문번호')
    expect(header[22]).toBe('송하인 이름')
    // 제목 다음 줄이 바로 데이터
    expect(grid.rows[2][3]).toBe('41230000001')
  })

  it('데이터 줄은 두 줄 제목으로 잘못 합치지 않는다', () => {
    const rows = [
      ['고유번호', '수하인명', '운송장번호'],
      ['261124-001', '홍길동', '412300000001'],
      ['261124-002', '김철수', '412300000002']
    ]
    expect(collapseTwoRowHeader(rows)).toEqual(rows)
  })

  it('DB v3: 로젠 기본 결과 양식이 있고 파일을 열면 그 양식으로 열을 찾는다', () => {
    const def = getDefaultResultTemplate('LOGEN')
    expect(def).toMatchObject({ name: '로젠 주문등록 출력완료', keyCol: '주문번호', trackingCol: '운송장번호', nameCol: '수하인 이름', isDefault: true })
    expect(listResultTemplates('LOGEN')).toHaveLength(1)

    const file = logenFile('logen-read.xlsx', [row(1, '41230000001', '김*수', '261124-001'), row(2, '41230000002', '이영희', '261124-002')])
    const info = readResultInfo(file, 'LOGEN')
    expect(info.template?.name).toBe('로젠 주문등록 출력완료')
    expect(info.detected.trackingCol).toBe(3)
    expect(info.detected.keyCol).toBe(18)
    expect(info.detected.nameCol).toBe(6)

    // 합계 줄은 결과 행에서 빠진다
    const grid = parseResultBuffer(fs.readFileSync(file), 'xlsx')
    const fr = extractFileRows(grid.rows, info.headerRow, 3, 18, info.detected.printedAtCol, 6)
    expect(fr.map((r) => [r.key, r.tracking, r.name])).toEqual([
      ['261124-001', '41230000001', '김*수'],
      ['261124-002', '41230000002', '이영희']
    ])
  })

  it('로젠 송장 엑셀 프리셋은 로젠 주문등록 항목 순서이고 고유번호는 주문번호 열에 들어간다', () => {
    ensurePresets()
    const logen = listTemplates().find((t) => t.isPreset && t.carrier === 'LOGEN')!
    expect(logen.columns.map((c) => c.title)).toEqual([
      '내품수량', '수하인이름', '수하인주소', '수하인상세주소', '수하인전화', '수하인휴대폰', '박스수량', '택배운임', '운임구분', '물품명',
      '물품옵션', '추가옵션', '배송메시지', '주문번호', '송하인이름', '송하인주소', '송하인상세주소', '송하인전화', '송하인휴대폰'
    ])
    expect(logen.columns.find((c) => c.title === '주문번호')?.field).toBe('key')
    expect(logen.needsSampleCheck).toBe(false)
  })

  it('고치지 않은 예전 로젠 프리셋은 새 배치로 바뀌고, 고친 프리셋은 그대로 둔다', () => {
    const db = getDb()
    const old = JSON.stringify([
      { title: '고유번호', field: 'key' },
      { title: '수하인명', field: 'receiverName' },
      { title: '수하인전화', field: 'receiverTel' },
      { title: '수하인휴대폰', field: 'receiverMobile' },
      { title: '우편번호', field: 'zip' },
      { title: '주소', field: 'address' },
      { title: '물품명', field: 'labelName' },
      { title: '박스수량', field: 'boxQty' },
      { title: '운임구분', field: 'fareType' },
      { title: '운임', field: 'fare' },
      { title: '배송메시지', field: 'deliveryMemo' }
    ])
    const id = listTemplates().find((t) => t.isPreset && t.carrier === 'LOGEN')!.id
    db.prepare(`UPDATE export_templates SET columns = ? WHERE id = ?`).run(old, id)
    ensurePresets()
    expect(listTemplates().find((t) => t.id === id)!.columns[13].title).toBe('주문번호')

    db.prepare(`UPDATE export_templates SET columns = ? WHERE id = ?`).run(JSON.stringify([{ title: '내 열', field: 'key' }]), id)
    ensurePresets()
    expect(listTemplates().find((t) => t.id === id)!.columns).toEqual([{ title: '내 열', field: 'key' }])
  })
})
