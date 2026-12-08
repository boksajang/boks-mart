// 계약 택배사 없음 — 택배사 목록(네이버 코드 전체), 송장 입력 엑셀 만들기 → 송장번호 채우기 → 다시 읽어 행마다 택배사로 매칭
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { getDb, nowIso, openDb } from '../src/main/db'
import { getSettings, updateSettings } from '../src/main/services/config'
import { getPackageRows, loadReadyOrders } from '../src/main/invoice/packages'
import { buildSelfSheet, SELF_SHEET_NAME } from '../src/main/invoice/selfSheet'
import { exportFormat } from '../src/main/invoice/exportExcel'
import { readResultInfo } from '../src/main/invoice/resultTemplates'
import { matchResultFile } from '../src/main/invoice/matching'
import { CARRIER_KEYS, CARRIERS, carrierFromText, carrierMatches, isValidTracking, normTracking, trackingRule } from '../src/shared/constants'
import { mergeSettings, DEFAULT_SETTINGS } from '../src/shared/settings'
import { makeExportFileName } from '../src/shared/format'

const OUT = path.resolve(__dirname, '..', '.dev', 'test-output')
const DOC = path.resolve(__dirname, '..', '.dev', 'api-text', '발송 처리 _ 커머스API.txt')

function seed(po: string, order: string, name: string): void {
  const db = getDb()
  const now = nowIso()
  db.prepare(
    `INSERT INTO product_orders(product_order_id, order_id, status, place_order_status, claim_status, quantity, payment_amount, first_seen_at, synced_at, payment_at, product_id, item_key, item_level, product_name)
     VALUES(?, ?, 'PAYED', 'OK', NULL, 1, 10000, ?, ?, ?, '100', 'P:100', 'single', '수건')`
  ).run(po, order, now, now, now)
  db.prepare(`INSERT INTO order_pii(product_order_id, receiver_name, receiver_tel1, zip, addr1, addr2) VALUES(?, ?, '010-1234-5678', '06236', ?, '1층')`).run(po, name, `서울 강남구 ${order}길 1`)
}

describe('택배사 목록', () => {
  it('네이버 발송처리 문서의 택배사 코드를 모두 담고, 코드·표시명이 겹치지 않는다', () => {
    const codes = CARRIER_KEYS.map((k) => CARRIERS[k].naverCode)
    expect(new Set(codes).size).toBe(codes.length)
    expect(new Set(CARRIER_KEYS.map((k) => CARRIERS[k].label)).size).toBe(CARRIER_KEYS.length)
    expect(codes.every((c) => /^[0-9A-Z]+$/.test(c))).toBe(true)
    for (const c of ['ILYANG', 'DAESIN', 'CVSNET', 'CUPARCEL', 'KUNYOUNG', 'CHUNIL', 'HDEXP', 'EMS', 'CH1']) expect(codes).toContain(c)
    // 문서가 있으면 문서의 코드가 모두 들어 있는지 (문서 표의 'GS더프레시 | GSTHEFRESH'는 칸이 뒤바뀐 오기)
    if (fs.existsSync(DOC)) {
      const doc = fs.readFileSync(DOC, 'utf8')
      const seg = doc.slice(doc.indexOf('deliveryCompanyCode'), doc.indexOf('trackingNumberstring'))
      const docCodes = [...seg.matchAll(/^\s*\|\s*([^|]+?)\s*\|\s*[^|]+?\s*\|/gm)].map((m) => m[1]).filter((c) => /^[0-9A-Z]+$/.test(c))
      expect(docCodes.length).toBeGreaterThan(190)
      expect(docCodes.filter((c) => !codes.includes(c))).toEqual([])
    }
  })

  it('예전 키·순서를 유지하고 기타택배는 맨 끝', () => {
    expect(CARRIER_KEYS.slice(0, 6)).toEqual(['LOGEN', 'CJ', 'LOTTE', 'HANJIN', 'EPOST', 'KDEXP'])
    expect(CARRIER_KEYS[CARRIER_KEYS.length - 1]).toBe('ETC')
    expect(CARRIERS.ETC.naverCode).toBe('CH1')
    expect(CARRIERS.LOGEN.naverCode).toBe('KGB')
  })

  it('찾기·글자 → 택배사', () => {
    expect(carrierMatches('CVSNET', 'gs25')).toBe(true)
    expect(carrierMatches('CUPARCEL', '편의점')).toBe(true)
    expect(carrierMatches('ILYANG', '일양')).toBe(true)
    expect(carrierMatches('DAESIN', 'cu')).toBe(false)
    expect(carrierFromText('일양로지스')).toBe('ILYANG')
    expect(carrierFromText(' CU편의점택배 ')).toBe('CUPARCEL')
    expect(carrierFromText('GS편의점택배(GSPostbox)')).toBe('CVSNET')
    expect(carrierFromText('KGB')).toBe('LOGEN')
    expect(carrierFromText('로젠택배')).toBe('LOGEN')
    expect(carrierFromText('없는택배')).toBeNull()
    expect(carrierFromText('')).toBeNull()
  })

  it('송장번호 규칙 — 예전 택배사 10~14자리, 그 밖 8~20자리, 국제 배송은 영문 포함', () => {
    expect(isValidTracking('1234-5678-90', trackingRule('LOGEN'))).toBe(true)
    expect(isValidTracking('123456789', trackingRule('LOGEN'))).toBe(false)
    expect(isValidTracking('123456789', trackingRule('CVSNET'))).toBe(true)
    expect(isValidTracking('EE123456789KR', trackingRule('CVSNET'))).toBe(false)
    expect(isValidTracking('ee 123456789 kr', trackingRule('EMS'))).toBe(true)
    expect(normTracking('ee 123456789 kr', trackingRule('EMS'))).toBe('EE123456789KR')
    expect(isValidTracking('ABCDEFGHIJ', trackingRule('EMS'))).toBe(false)
  })

  it('설정 보정 — 모르는 택배사 키는 기본값, 계약 없음이면 택배사 프로그램 합포장 불가', () => {
    const s = mergeSettings(DEFAULT_SETTINGS, { shipping: { carrier: 'NOPE', contract: false, bundleMode: 'carrier' } })
    expect(s.shipping.carrier).toBe('LOGEN')
    expect(s.shipping.bundleMode).toBe('app')
    expect(mergeSettings(DEFAULT_SETTINGS, {}).shipping.contract).toBe(true)
  })
})

describe('송장 입력 엑셀', () => {
  beforeAll(() => {
    openDb(':memory:')
    fs.mkdirSync(OUT, { recursive: true })
    seed('9100000001', '9000000001', '김하나')
    seed('9100000002', '9000000002', '이두리')
    seed('9100000003', '9000000003', '박세나')
    seed('9100000004', '9000000004', '최네라')
    loadReadyOrders()
    updateSettings({ shipping: { contract: false, carrier: 'CUPARCEL' } })
  })

  it('계약 없음이면 양식 대신 송장 입력 엑셀 형식으로 저장한다', () => {
    const f = exportFormat(null)
    expect(f.template).toBeNull()
    expect(f.fileType).toBe('xlsx')
    expect(f.carrier).toBe('CUPARCEL')
    expect(makeExportFileName('{택배사}_{YYMMDD}', f, new Date(2026, 11, 8))).toBe('송장입력_261208')
  })

  it('만들고 → 송장번호·택배사를 채워 → 다시 읽으면 행마다 택배사로 매칭한다', async () => {
    const rows = getPackageRows(
      (getDb().prepare(`SELECT package_no FROM packages WHERE dissolved_at IS NULL ORDER BY package_no`).all() as { package_no: string }[]).map((r) => r.package_no)
    )
    expect(rows).toHaveLength(4)
    const buf = await buildSelfSheet(rows, getSettings())

    // 엑셀 구조: 시트 순서·열 제목·택배사 기본값·드롭다운
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buf as unknown as ArrayBuffer)
    const ws = wb.getWorksheet(SELF_SHEET_NAME)!
    expect(wb.worksheets[0].name).toBe(SELF_SHEET_NAME)
    const head = (ws.getRow(1).values as unknown[]).slice(1)
    expect(head).toEqual(['포장번호', '받는 분', '휴대폰', '전화', '우편번호', '주소', '물품', '수량', '박스', '배송메시지', '택배사', '송장번호'])
    expect(ws.getRow(2).getCell(11).value).toBe('CU편의점택배')
    expect(ws.getRow(2).getCell(11).dataValidation?.type).toBe('list')
    expect(wb.getWorksheet('택배사목록')?.state).toBe('hidden')
    expect(wb.getWorksheet('택배사목록')!.rowCount).toBe(CARRIER_KEYS.length)

    // 사용자가 채운 것처럼: 1행 CU 그대로, 2행 일양로지스, 3행 송장번호 비움, 4행 모르는 택배사
    const nos = rows.map((r) => r.packageNo)
    ws.getRow(2).getCell(12).value = '3612-3456-7890'
    ws.getRow(3).getCell(11).value = '일양로지스'
    ws.getRow(3).getCell(12).value = '55512345678'
    ws.getRow(5).getCell(11).value = '아무택배'
    ws.getRow(5).getCell(12).value = '77712345678'
    const file = path.join(OUT, '송장입력_테스트.xlsx')
    await wb.xlsx.writeFile(file)

    const info = readResultInfo(file, 'LOGEN')
    expect(info.selfSheet).not.toBeNull()
    expect(info.template).toBeNull()
    expect(info.detected.keyCol).toBe(0)
    expect(info.detected.trackingCol).toBe(11)
    expect(info.selfSheet!.carrierCol).toBe(10)

    const m = matchResultFile({
      path: file,
      carrier: 'LOGEN',
      headerRow: info.headerRow,
      trackingCol: info.detected.trackingCol!,
      keyCol: info.detected.keyCol!,
      nameCol: info.detected.nameCol,
      carrierCol: info.selfSheet!.carrierCol
    })
    const by = Object.fromEntries(m.rows.map((r) => [r.packageNo, r]))
    expect(by[nos[0]].verdict).toBe('ok')
    expect(by[nos[0]].carrier).toBe('CUPARCEL')
    expect(by[nos[0]].applied).toBe('361234567890')
    expect(by[nos[0]].nameMismatch).toBe(false)
    expect(by[nos[1]].verdict).toBe('ok')
    expect(by[nos[1]].carrier).toBe('ILYANG')
    expect(by[nos[2]].verdict).toBe('invalid')
    expect(by[nos[2]].reason).toContain('비어 있습니다')
    expect(by[nos[3]].verdict).toBe('invalid')
    expect(by[nos[3]].reason).toContain('아무택배')
    expect(by[nos[3]].selectable).toBe(false)
  })

  it('csv로 다시 저장해도 열 제목으로 알아본다', () => {
    const file = path.join(OUT, '송장입력_테스트.csv')
    fs.writeFileSync(file, '﻿포장번호,받는 분,휴대폰,택배사,송장번호\r\n261208-001,김하나,010,우체국택배,1234567890123\r\n', 'utf8')
    const info = readResultInfo(file, 'LOGEN')
    expect(info.selfSheet).toEqual({ carrierCol: 3 })
    expect(info.detected.trackingCol).toBe(4)
  })
})
