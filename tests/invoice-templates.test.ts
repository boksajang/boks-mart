// 양식 — DB v1 결과 파일 규칙 → 결과 양식 변환, 결과 양식 CRUD·기본 1개, 샘플 열 추정, 양식 자동 선택, 양식 파일 가져오기 검사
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
  importResultTemplates,
  listResultTemplates,
  readResultInfo,
  resultTemplatesForFile,
  saveResultTemplate,
  setDefaultResultTemplate
} from '../src/main/invoice/resultTemplates'
import { headerInfo } from '../src/main/invoice/resultFile'
import { buildSampleColumns, findSampleHeader, guessFieldFromTitle, guessFieldFromValue } from '../src/main/invoice/sampleColumns'
import { parseTemplateFile, serializeTemplateFile, uniqueImportName } from '../src/main/invoice/templateFile'
import { cleanImportedTemplate, exportTemplatesForFile, importExportTemplates, listTemplates } from '../src/main/invoice/templates'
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
      nameCol: null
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
      isDefault: false,
      sortOrder: id,
      createdAt: '',
      updatedAt: '',
      ...extra
    })
    const titled = mk(1, '고유번호', '운송장번호')
    const numbered = mk(2, '#2', '#1')
    const tooWide = mk(3, '#2', '#9')
    expect(autoPickTemplate([titled, numbered, tooWide], headerInfo(rowsNoHeader))?.id).toBe(2)
    const withHeader = [['운송장번호', '고유번호', '수하인명'], ...rowsNoHeader]
    expect(autoPickTemplate([numbered, titled], headerInfo(withHeader))?.id).toBe(1)
    // 이름 열까지 맞는 양식이 더 잘 맞는다
    const named = mk(4, '고유번호', '운송장번호', { nameCol: '수하인명' })
    expect(autoPickTemplate([titled, named], headerInfo(withHeader))?.id).toBe(4)
    // 기본이 맞으면 기본, 아무것도 안 맞으면 자동 감지
    expect(chooseTemplate(withHeader, undefined, [{ ...numbered, isDefault: true }, titled], null)).toMatchObject({ template: { id: 2 }, how: 'default' })
    expect(chooseTemplate([['송장', '키'], ['1', '2']], undefined, [titled], null)).toEqual({ template: null, how: null, note: null })
  })

  it('exports and imports result template files with validation', () => {
    const before = listResultTemplates()
    const text = serializeTemplateFile('result', resultTemplatesForFile(before.map((t) => t.id)))
    const items = parseTemplateFile('result', text)
    expect(items).toHaveLength(before.length)
    for (const t of before) deleteResultTemplate(t.id)
    saveResultTemplate({ name: '로젠 관리번호', carrier: 'LOGEN', keyCol: '고유번호', trackingCol: '송장번호' })

    const r = importResultTemplates([
      ...items,
      { name: '잘못된 택배사', carrier: 'UPS', keyCol: 'a', trackingCol: 'b' },
      { name: '열 없음', carrier: 'LOGEN', keyCol: '', trackingCol: 'b' },
      'not-an-object'
    ])
    expect(r.imported).toHaveLength(items.length)
    expect(r.skipped.map((s) => [s.index, s.name])).toEqual([
      [items.length + 1, '잘못된 택배사'],
      [items.length + 2, '열 없음'],
      [items.length + 3, '(형식 오류)']
    ])
    expect(r.skipped[0].reason).toContain('택배사')
    expect(r.skipped[1].reason).toContain('고유번호 열')
    const names = listResultTemplates('LOGEN').map((t) => t.name)
    expect(names).toContain('로젠 관리번호 (가져옴)')
    // 파일에서 기본이던 양식: 그 택배사에 기본이 없을 때만 기본
    expect(getDefaultResultTemplate('LOGEN')?.name).toBe('로젠 관리번호 (가져옴)')
    expect(getDefaultResultTemplate('CJ')?.name).toBe('다른 택배사')
  })

  it('rejects malformed template files', () => {
    expect(() => parseTemplateFile('result', '{oops')).toThrow('JSON')
    expect(() => parseTemplateFile('result', '[]')).toThrow('양식 파일이 아닙니다')
    expect(() => parseTemplateFile('result', JSON.stringify({ format: 'something', version: 1, templates: [{}] }))).toThrow('결과 파일 양식 파일이 아닙니다')
    expect(() => parseTemplateFile('result', serializeTemplateFile('export', [{ name: 'x' }]))).toThrow('택배 엑셀 양식 파일입니다')
    expect(() => parseTemplateFile('export', serializeTemplateFile('result', [{ name: 'x' }]))).toThrow('결과 파일 양식 파일입니다')
    expect(() => parseTemplateFile('result', JSON.stringify({ format: 'boks-mart/result-templates', version: 9, templates: [{}] }))).toThrow('새 버전')
    expect(() => parseTemplateFile('result', JSON.stringify({ format: 'boks-mart/result-templates', version: 1, templates: [] }))).toThrow('가져올 양식이 없습니다')
    expect(() => parseTemplateFile('result', JSON.stringify({ format: 'boks-mart/result-templates', version: 1, templates: Array(201).fill({}) }))).toThrow('200개')
    expect(parseTemplateFile('result', '﻿' + serializeTemplateFile('result', [{ name: 'x' }]))).toEqual([{ name: 'x' }])
    expect(uniqueImportName('a', new Set(['a', 'a (가져옴)']))).toBe('a (가져옴 2)')
    expect(Array.from(uniqueImportName('가'.repeat(40), new Set(['가'.repeat(40)]))).length).toBeLessThanOrEqual(40)
  })

  it('imports export (courier excel) templates as user templates only', () => {
    const presets = listTemplates().filter((t) => t.isPreset)
    expect(presets.length).toBeGreaterThan(0)
    const items = parseTemplateFile('export', serializeTemplateFile('export', exportTemplatesForFile([presets[0].id])))
    expect(() => cleanImportedTemplate({ ...(items[0] as object), columns: [{ title: 'x', field: 'unknownField' }] })).toThrow('알 수 없습니다')
    expect(() => cleanImportedTemplate({ ...(items[0] as object), fileType: 'pdf' })).toThrow('파일 형식')
    expect(() => cleanImportedTemplate({ ...(items[0] as object), columns: [] })).toThrow('열이 없습니다')
    const r = importExportTemplates([...items, { ...(items[0] as object), isPreset: true, name: '프리셋 흉내' }, { name: '', carrier: 'LOGEN' }])
    expect(r.imported).toHaveLength(2)
    expect(r.imported.every((t) => !t.isPreset)).toBe(true)
    expect(r.imported[0].name).toBe(`${presets[0].name} (가져옴)`)
    expect(r.imported[0].columns).toEqual(presets[0].columns)
    expect(r.imported[1].name).toBe('프리셋 흉내')
    expect(r.skipped).toHaveLength(1)
    expect(listTemplates().filter((t) => t.isPreset)).toHaveLength(presets.length)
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
    expect(r.skippedTopRows).toBe(1)
    expect(r.columns.map((c) => c.field)).toEqual(['receiverName', 'address', 'receiverMobile', 'receiverTel', 'boxQty'])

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
