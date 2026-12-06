// 양식 — DB v1 결과 파일 규칙 → 결과 양식 변환, 결과 양식 CRUD·기본 1개, 샘플 열 추정, 양식 자동 선택, 열 제목 행 지정·택배사 추정
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import * as XLSX from 'xlsx'
import { getDb, openDb } from '../src/main/db'
import { MIGRATIONS, SCHEMA_VERSION } from '../src/main/db/schema'
import {
  autoPickTemplate,
  chooseTemplate,
  cleanResultTemplateInput,
  deleteResultTemplate,
  duplicateResultTemplate,
  getDefaultResultTemplate,
  listResultTemplates,
  readResultInfo,
  saveResultTemplate,
  setDefaultResultTemplate
} from '../src/main/invoice/resultTemplates'
import { headerInfo } from '../src/main/invoice/resultFile'
import { buildSampleColumns, findSampleHeader, guessFieldFromTitle, guessFieldFromValue } from '../src/main/invoice/sampleColumns'
import { carrierFromFileName } from '../src/shared/constants'
import type { ResultTemplate } from '../src/shared/ipc/invoice'

const OUT = path.resolve(__dirname, '..', '.dev', 'test-output', 'templates')

function writeXlsx(name: string, aoa: unknown[][]): string {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '결과')
  const file = path.join(OUT, name)
  fs.writeFileSync(file, XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }))
  return file
}

describe('DB v2 migration: result_rules → result_templates', () => {
  it('moves rules with both columns into default templates and drops result_rules', () => {
    fs.mkdirSync(OUT, { recursive: true })
    const file = path.join(OUT, 'migrate-v1.db')
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true })
    const v1 = new Database(file)
    v1.exec(MIGRATIONS[0].sql)
    v1.pragma('user_version = 1')
    const ins = v1.prepare(`INSERT INTO result_rules(carrier, tracking_col, key_col, digits_min, digits_max) VALUES(?, ?, ?, ?, ?)`)
    ins.run('LOGEN', '운송장번호', ' 고유번호 ', 10, 14)
    ins.run('CJ', '#3', '#1', 10, 12)
    ins.run('HANJIN', '운송장번호', null, 10, 14) // 한쪽만 지정 → 옮기지 않음
    ins.run('LOTTE', null, null, 11, 13) // 자리수만 → 옮기지 않음
    v1.close()

    const db = openDb(file)
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(2)
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'result_rules'`).get()).toBeUndefined()
    const list = listResultTemplates()
    // v3: 로젠 '주문등록 출력완료' 양식이 추가되지만, 이미 기본이 있으면 기본으로 지정하지 않는다
    expect(list.map((t) => [t.carrier, t.name, t.keyCol, t.trackingCol, t.nameCol, t.isDefault])).toEqual([
      ['LOGEN', '로젠 주문등록 출력완료', '주문번호', '운송장번호', '수하인 이름', false],
      ['LOGEN', '로젠 결과 양식', '고유번호', '운송장번호', null, true],
      ['CJ', 'CJ대한통운 결과 양식', '#1', '#3', null, true]
    ])
    expect(list[0].createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    db.close()
  })
})

describe('result templates', () => {
  beforeAll(() => {
    openDb(':memory:')
    fs.mkdirSync(OUT, { recursive: true })
  })

  it('validates input', () => {
    expect(() => cleanResultTemplateInput({ name: '', carrier: 'LOGEN', keyCol: 'a', trackingCol: 'b' })).toThrow('양식 이름')
    expect(() => cleanResultTemplateInput({ name: 'x', carrier: 'NOPE', keyCol: 'a', trackingCol: 'b' })).toThrow('택배사')
    expect(() => cleanResultTemplateInput({ name: 'x', carrier: 'LOGEN', keyCol: '', trackingCol: 'b' })).toThrow('고유번호 열')
    expect(() => cleanResultTemplateInput({ name: 'x', carrier: 'LOGEN', keyCol: 'a', trackingCol: ' ' })).toThrow('송장번호 열')
    expect(() => cleanResultTemplateInput({ name: 'x', carrier: 'LOGEN', keyCol: '운송장 번호', trackingCol: '운송장번호' })).toThrow('서로 다른 열')
    expect(() => cleanResultTemplateInput({ name: 'x', carrier: 'LOGEN', keyCol: 'a', trackingCol: 'b', nameCol: 'a' })).toThrow('이름 열')
    expect(() => cleanResultTemplateInput({ name: 'x', carrier: 'LOGEN', keyCol: '#0', trackingCol: 'b' })).toThrow('#1 ~ #500')
    expect(() => cleanResultTemplateInput({ name: 'x', carrier: 'LOGEN', keyCol: '#a', trackingCol: 'b' })).toThrow('#열번호')
    expect(cleanResultTemplateInput({ name: ' 양식 ', carrier: 'LOGEN', keyCol: '# 03', trackingCol: ' 운송장번호 ', nameCol: '' })).toEqual({
      name: '양식',
      carrier: 'LOGEN',
      keyCol: '#3',
      trackingCol: '운송장번호',
      nameCol: null,
      headerRow: null
    })
  })

  it('CRUD keeps exactly one default per carrier', () => {
    const a = saveResultTemplate({ name: 'A', carrier: 'LOGEN', keyCol: '고유번호', trackingCol: '운송장번호', isDefault: true })
    expect(a.isDefault).toBe(true)
    const b = saveResultTemplate({ name: 'B', carrier: 'LOGEN', keyCol: '참조번호', trackingCol: '송장번호', nameCol: '받는분', isDefault: true })
    expect(b.isDefault).toBe(true)
    expect(listResultTemplates('LOGEN').filter((t) => t.isDefault).map((t) => t.id)).toEqual([b.id])
    // 다른 택배사의 기본은 따로
    const c = saveResultTemplate({ name: 'A', carrier: 'CJ', keyCol: '고객주문번호', trackingCol: '운송장번호', isDefault: true })
    expect(getDefaultResultTemplate('CJ')?.id).toBe(c.id)
    expect(getDefaultResultTemplate('LOGEN')?.id).toBe(b.id)
    // DB 수준에서도 택배사별 기본 1개
    expect(() => getDb().prepare(`UPDATE result_templates SET is_default = 1 WHERE id = ?`).run(a.id)).toThrow()
    // 같은 택배사 안에서 이름 중복 불가
    expect(() => saveResultTemplate({ name: 'B', carrier: 'LOGEN', keyCol: 'x', trackingCol: 'y' })).toThrow('이미 있습니다')
    // 편집: 기본 여부 생략 = 유지
    const b2 = saveResultTemplate({ id: b.id, name: 'B2', carrier: 'LOGEN', keyCol: '참조번호', trackingCol: '송장번호', nameCol: null })
    expect(b2.isDefault).toBe(true)
    expect(b2.name).toBe('B2')
    expect(b2.nameCol).toBeNull()
    // 기본 양식을 다른 택배사로 옮기면 그쪽 기본(c)은 그대로, 옮긴 양식은 기본 해제
    const moved = saveResultTemplate({ id: b.id, name: 'B2', carrier: 'CJ', keyCol: '참조번호', trackingCol: '송장번호' })
    expect(moved.isDefault).toBe(false)
    expect(getDefaultResultTemplate('CJ')?.id).toBe(c.id)
    expect(getDefaultResultTemplate('LOGEN')).toBeNull()
    // 복제: 이름 '복사본', 기본 아님
    const dup = duplicateResultTemplate(c.id)
    expect(dup.name).toBe('A 복사본')
    expect(dup.isDefault).toBe(false)
    expect(duplicateResultTemplate(c.id).name).toBe('A 복사본 2')
    // 기본 지정·해제
    expect(setDefaultResultTemplate(dup.id).isDefault).toBe(true)
    expect(getDefaultResultTemplate('CJ')?.id).toBe(dup.id)
    expect(setDefaultResultTemplate(dup.id, false).isDefault).toBe(false)
    expect(getDefaultResultTemplate('CJ')).toBeNull()
    // 삭제
    deleteResultTemplate(dup.id)
    expect(() => deleteResultTemplate(dup.id)).toThrow('찾을 수 없습니다')
    for (const t of listResultTemplates()) deleteResultTemplate(t.id)
    expect(listResultTemplates()).toEqual([])
  })

  it('picks a template: carrier default → titles all present → auto detect', () => {
    const file = writeXlsx('결과_자동선택.xlsx', [
      ['운송장번호', '주문관리번호', '받는분', '출력일시'],
      ['412300000001', '261124-001', '홍길동', '2026-11-24 10:00'],
      ['412300000002', '261124-002', '김*수', '2026-11-24 10:01']
    ])
    const def = saveResultTemplate({ name: '로젠 기본', carrier: 'LOGEN', keyCol: '고유번호', trackingCol: '운송장번호', isDefault: true })
    const fit = saveResultTemplate({ name: '로젠 관리번호', carrier: 'LOGEN', keyCol: '주문관리번호', trackingCol: '운송장번호', nameCol: '받는분' })
    saveResultTemplate({ name: '로젠 번호만', carrier: 'LOGEN', keyCol: '#2', trackingCol: '#1' })
    saveResultTemplate({ name: '다른 택배사', carrier: 'CJ', keyCol: '주문관리번호', trackingCol: '운송장번호', isDefault: true })

    // 생략: 기본 양식이 안 맞으면 열 제목이 모두 맞는 양식 (번호만 쓴 양식은 제목 행 있는 파일에 고르지 않음)
    const auto = readResultInfo(file, 'LOGEN')
    expect(auto.template).toEqual({ id: fit.id, name: '로젠 관리번호', isDefault: false, how: 'auto' })
    expect(auto.templateNote).toContain('로젠 기본')
    expect(auto.detected).toEqual({ trackingCol: 0, keyCol: 1, printedAtCol: 3, nameCol: 2 })
    expect(auto.detectedBy).toEqual({ tracking: 'template', key: 'template', name: 'template' })
    expect([auto.digitsMin, auto.digitsMax]).toEqual([10, 14])

    // 기본 양식이 맞으면 기본
    setDefaultResultTemplate(fit.id)
    const viaDefault = readResultInfo(file, 'LOGEN')
    expect(viaDefault.template?.how).toBe('default')
    expect(viaDefault.templateNote).toBeNull()

    // null: 자동 감지만
    const pure = readResultInfo(file, 'LOGEN', null)
    expect(pure.template).toBeNull()
    expect(pure.detectedBy.tracking).toBe('title')
    expect(pure.detected.keyCol).toBe(1)
    expect(pure.detected.nameCol).toBe(2)

    // 직접 고른 양식: 못 찾은 열은 자동 감지로 채우고 알려 준다
    const sel = readResultInfo(file, 'LOGEN', def.id)
    expect(sel.template).toMatchObject({ id: def.id, how: 'selected' })
    expect(sel.detected.trackingCol).toBe(0)
    expect(sel.detectedBy.key).toBe('title')
    expect(sel.templateNote).toContain('고유번호')

    // 없는 양식 번호
    const gone = readResultInfo(file, 'LOGEN', 99999)
    expect(gone.template).toBeNull()
    expect(gone.templateNote).toContain('찾을 수 없어')
  })

  it('auto-picks #number templates only for files without a header row', () => {
    const rowsNoHeader = [
      ['412300000001', '261124-001', '홍길동'],
      ['412300000002', '261124-002', '김영희']
    ]
    const mk = (id: number, keyCol: string, trackingCol: string, extra: Partial<ResultTemplate> = {}): ResultTemplate => ({
      id,
      name: `T${id}`,
      carrier: 'LOGEN',
      keyCol,
      trackingCol,
      nameCol: null,
      headerRow: null,
      isDefault: false,
      sortOrder: id,
      createdAt: '',
      updatedAt: '',
      ...extra
    })
    const titled = mk(1, '고유번호', '운송장번호')
    const numbered = mk(2, '#2', '#1')
    const tooWide = mk(3, '#2', '#9')
    expect(autoPickTemplate([titled, numbered, tooWide], rowsNoHeader)?.id).toBe(2)
    const withHeader = [['운송장번호', '고유번호', '수하인명'], ...rowsNoHeader]
    expect(autoPickTemplate([numbered, titled], withHeader)?.id).toBe(1)
    // 이름 열까지 맞는 양식이 더 잘 맞는다
    const named = mk(4, '고유번호', '운송장번호', { nameCol: '수하인명' })
    expect(autoPickTemplate([titled, named], withHeader)?.id).toBe(4)
    // 기본이 맞으면 기본, 아무것도 안 맞으면 자동 감지
    expect(chooseTemplate(withHeader, undefined, [{ ...numbered, isDefault: true }, titled], null)).toMatchObject({ template: { id: 2 }, how: 'default' })
    expect(chooseTemplate([['송장', '키'], ['1', '2']], undefined, [titled], null)).toEqual({ template: null, how: null, note: null })
  })

  it('uses the header row stored on a template when picking and detecting', () => {
    // 위에 안내 줄 2개 + 제목 행, 제목 낱말이 없어 자동 감지로는 제목 행을 못 찾는 파일
    const rows = [
      ['2026-12-06 출력분'],
      ['총 2건'],
      ['A코드', 'B코드', '받을이'],
      ['412300000001', '261124-001', '홍길동'],
      ['412300000002', '261124-002', '김영희']
    ]
    const mk = (id: number, headerRow: number | null): ResultTemplate => ({
      id, name: `H${id}`, carrier: 'LOGEN', keyCol: 'B코드', trackingCol: 'A코드', nameCol: '받을이', headerRow, isDefault: false, sortOrder: id, createdAt: '', updatedAt: ''
    })
    expect(headerInfo(rows).headerRow).toBe(-1)
    expect(headerInfo(rows, 2)).toMatchObject({ headerRow: 2, titles: ['A코드', 'B코드', '받을이'] })
    expect(headerInfo(rows, -1).headerRow).toBe(-1)
    expect(headerInfo(rows, 99).headerRow).toBe(-1) // 범위 밖 = 자동 감지
    expect(autoPickTemplate([mk(1, null)], rows)).toBeNull()
    expect(autoPickTemplate([mk(1, null), mk(2, 2)], rows)?.id).toBe(2)
    expect(chooseTemplate(rows, undefined, [{ ...mk(3, 2), isDefault: true }], null)).toMatchObject({ template: { id: 3 }, how: 'default' })
  })

  it('saves header row on result templates and applies it when reading files', () => {
    fs.mkdirSync(OUT, { recursive: true })
    const file = writeXlsx('header-forced.xlsx', [
      ['2026-12-06 출력분'],
      ['총 2건'],
      ['A코드', 'B코드', '받을이'],
      ['412300000001', '261124-001', '홍길동'],
      ['412300000002', '261124-002', '김영희']
    ])

    expect(() => cleanResultTemplateInput({ name: 'x', carrier: 'LOGEN', keyCol: 'a', trackingCol: 'b', headerRow: -2 })).toThrow('열 제목 행')
    expect(cleanResultTemplateInput({ name: 'x', carrier: 'LOGEN', keyCol: 'a', trackingCol: 'b', headerRow: '' }).headerRow).toBeNull()
    const t = saveResultTemplate({ name: '제목 3행 양식', carrier: 'HANJIN', keyCol: 'B코드', trackingCol: 'A코드', nameCol: '받을이', headerRow: 2 })
    expect(t.headerRow).toBe(2)
    expect(duplicateResultTemplate(t.id).headerRow).toBe(2)

    const info = readResultInfo(file, 'HANJIN')
    expect(info.template).toMatchObject({ id: t.id })
    expect(info.headerRow).toBe(2)
    expect(info.headerForced).toBe(true)
    expect(info.detected).toMatchObject({ trackingCol: 0, keyCol: 1, nameCol: 2 })
    expect(info.dataRowCount).toBe(2)
    expect(info.topRows).toHaveLength(5)
    // 사용자가 고른 제목 행이 양식 값보다 먼저
    const user = readResultInfo(file, 'HANJIN', null, 2)
    expect(user.template).toBeNull()
    expect(user.headerRow).toBe(2)
    expect(user.headerForced).toBe(true)
    const auto = readResultInfo(file, 'HANJIN', null)
    expect(auto.headerForced).toBe(false)
    expect(auto.carrierGuess).toBeNull()
  })

  it('guesses the carrier from a file name', () => {
    expect(carrierFromFileName('로젠_주문등록출력완료.xlsx')).toBe('LOGEN')
    expect(carrierFromFileName('LOGEN-result.xls')).toBe('LOGEN')
    expect(carrierFromFileName('CJ대한통운 일괄접수.xlsx')).toBe('CJ')
    expect(carrierFromFileName('대한통운.csv')).toBe('CJ')
    expect(carrierFromFileName('롯데택배_양식.xlsx')).toBe('LOTTE')
    expect(carrierFromFileName('한진 업로드.xlsx')).toBe('HANJIN')
    expect(carrierFromFileName('우체국 접수.xlsx')).toBe('EPOST')
    expect(carrierFromFileName('경동 화물.xlsx')).toBe('KDEXP')
    // 맥에서 받은 파일 이름(NFD)도
    expect(carrierFromFileName('로젠.xlsx'.normalize('NFD'))).toBe('LOGEN')
    expect(carrierFromFileName('주문목록.xlsx')).toBeNull()
    expect(carrierFromFileName(null)).toBeNull()
  })
})

describe('sample file → export template columns', () => {
  it('guesses fields from header titles', () => {
    const cases: [string, string | null][] = [
      ['수하인명', 'receiverName'],
      ['받는분', 'receiverName'],
      ['받는사람', 'receiverName'],
      ['수취인', 'receiverName'],
      ['받는분전화번호', 'receiverTel'],
      ['수하인휴대폰', 'receiverMobile'],
      ['연락처', 'receiverMobile'],
      ['우편번호', 'zip'],
      ['받는분우편번호', 'zip'],
      ['주소', 'address'],
      ['받는분주소(전체, 분할)', 'address'],
      ['기본주소', 'addr1'],
      ['상세주소', 'addr2'],
      ['물품명', 'labelName'],
      ['품목', 'labelName'],
      ['상품명', 'labelName'],
      ['수량', 'boxQty'],
      ['박스수량', 'boxQty'],
      ['내품수량', 'totalQty'],
      ['운임', 'fare'],
      ['택배운임', 'fare'],
      ['운임구분', 'fareType'],
      ['지불방법', 'fareType'],
      ['배송메시지', 'deliveryMemo'],
      ['배송메세지1', 'deliveryMemo'],
      ['메모', 'deliveryMemo'],
      ['비고', 'deliveryMemo'],
      ['고유번호', 'key'],
      ['주문번호', 'key'],
      ['상품주문번호', 'key'],
      ['고객주문번호', 'key'],
      ['보내는분성명', 'senderName'],
      ['보내는분전화번호', 'senderTel'],
      ['보내는분주소', 'senderAddress'],
      ['운송장번호', null],
      ['물품가격', null],
      ['주문자명', null],
      ['알수없는열', null]
    ]
    for (const [title, field] of cases) expect([title, guessFieldFromTitle(title)]).toEqual([title, field])
  })

  it('builds columns from a header sample (CJ-like) and marks unknown columns as fixed blanks', () => {
    const rows = [
      ['고객주문번호', '받는분성명', '받는분전화번호', '받는분기타연락처', '받는분우편번호', '받는분주소(전체, 분할)', '품목명', '박스수량', '운임구분', '기본운임', '배송메세지1', '운송장번호', '특수코드', ''],
      ['ORD-1', '홍길동', '010-1234-5678', '02-123-4567', '06236', '서울 강남구 테헤란로 1', '수건', '1', '신용', '3000', '문 앞', '', 'A1', '']
    ]
    const r = buildSampleColumns(rows, 'xlsx')
    expect(r.headerRow).toBe(true)
    expect(r.dataRowCount).toBe(1)
    expect(r.columns).toHaveLength(13) // 끝의 빈 제목 열은 버림
    expect(r.columns.map((c) => c.field)).toEqual(['key', 'receiverName', 'receiverTel', 'receiverMobile', 'zip', 'address', 'labelName', 'boxQty', 'fareType', 'fare', 'deliveryMemo', 'fixed', 'fixed'])
    expect(r.columns[11]).toEqual({ title: '운송장번호', field: 'fixed', fixed: '', guessed: false, sample: '' })
    expect(r.columns[12].sample).toBe('A1')
    expect(r.columns[0]).toMatchObject({ title: '고객주문번호', guessed: true, sample: 'ORD-1' })
    expect(r.guessedCount).toBe(11)
  })

  it('detects a title row above the header and samples without a header', () => {
    const titled = [['CJ대한통운 일괄접수 양식'], ['받는분', '주소', '연락처', '연락처', '수량'], ['홍길동', '서울 강남구 테헤란로 1', '010-1', '02-1', '1']]
    expect(findSampleHeader(titled)).toBe(1)
    const r = buildSampleColumns(titled, 'xls')
    expect(r.headerIndex).toBe(1)
    expect(r.topRows).toHaveLength(3)
    expect(r.columns.map((c) => c.field)).toEqual(['receiverName', 'address', 'receiverMobile', 'receiverTel', 'boxQty'])
    // 사용자가 제목 행을 직접 고르면 그 행 기준으로 다시 맞춘다
    const f0 = buildSampleColumns(titled, 'xls', 0)
    expect(f0.headerIndex).toBe(0)
    expect(f0.columns.map((c) => c.title)).toEqual(['CJ대한통운 일괄접수 양식'])
    const none = buildSampleColumns(titled, 'xls', -1)
    expect(none.headerRow).toBe(false)
    expect(none.headerIndex).toBe(-1)
    expect(none.columns.map((c) => c.title)).toEqual(['A열', 'B열', 'C열', 'D열', 'E열'])
    // 범위 밖·빈 행은 자동 감지
    expect(buildSampleColumns(titled, 'xls', 50).headerIndex).toBe(1)
    expect(buildSampleColumns([[], ...titled], 'xls', 0).headerIndex).toBe(2)

    const noHeader = [
      ['261124-001', '홍길동', '010-1234-5678', '06236', '서울특별시 강남구 테헤란로 1', '1', '신용'],
      ['261124-002', '김영희', '010-2222-3333', '04524', '서울특별시 중구 세종대로 110', '2', '신용']
    ]
    expect(findSampleHeader(noHeader)).toBe(-1)
    const n = buildSampleColumns(noHeader, 'csv')
    expect(n.headerRow).toBe(false)
    expect(n.fileType).toBe('csv')
    expect(n.dataRowCount).toBe(2)
    expect(n.columns.map((c) => c.title)).toEqual(['A열', 'B열', 'C열', 'D열', 'E열', 'F열', 'G열'])
    expect(n.columns.map((c) => c.field)).toEqual(['key', 'receiverName', 'receiverMobile', 'zip', 'address', 'boxQty', 'fareType'])
    expect(guessFieldFromValue('02-123-4567')).toBe('receiverTel')
    expect(guessFieldFromValue('3500')).toBe('fare')
    expect(() => buildSampleColumns([[''], []], 'xlsx')).toThrow('내용이 없습니다')
  })
})
