import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb, openDb, type DB } from '../src/main/db'
import { applyItemsImport, itemsSheetRows, listItems, updateItem } from '../src/main/analytics/items'
import { jobDetail, listJobs } from '../src/main/analytics/jobs'
import { buildPrintTableHtml } from '../src/main/analytics/print'
import { insertItem, insertPo, kst, resetTables } from './analytics-fixtures'

let db: DB
beforeAll(() => {
  openDb(':memory:')
  db = getDb()
})
beforeEach(() => {
  resetTables(db)
  insertItem(db, { key: 'P:1', level: 'product', name: '티셔츠', productId: '1' })
  insertItem(db, { key: 'O:1:1', level: 'option', parent: 'P:1', name: '블랙 / L', productId: '1', display: '블랙L', pick: 3 })
  insertItem(db, { key: 'A:1:9', level: 'addon', parent: 'P:1', name: '선물 포장', productId: '1' })
  insertItem(db, { key: 'P:2', level: 'product', name: '양말', productId: '2', active: false })
})

describe('상품 목록', () => {
  it('최근 30일 수량·90일 판매 여부·이름 이력', () => {
    const today = '2026-11-24'
    insertPo(db, { id: 'a', order: 'A', productId: '1', level: 'option', itemKey: 'O:1:1', qty: 2, payAt: kst('2026-11-20') })
    insertPo(db, { id: 'b', order: 'B', productId: '1', level: 'option', itemKey: 'O:1:1', qty: 5, payAt: kst('2026-09-30') })
    insertPo(db, { id: 'c', order: 'C', productId: '1', level: 'option', itemKey: 'O:1:1', qty: 9, payAt: kst('2026-11-21'), status: 'CANCELED' })
    insertPo(db, { id: 'd', order: 'D', productId: '1', level: 'addon', itemKey: 'A:1:9', qty: 1, payAt: kst('2026-06-01') })
    db.prepare(`INSERT INTO item_name_history(item_key, old_name, changed_at) VALUES ('P:1','옛 티셔츠','2026-10-01T00:00:00.000Z')`).run()
    const rows = new Map(listItems(db, today).map((r) => [r.itemKey, r]))
    expect(rows.get('O:1:1')).toMatchObject({ qty30: 2, sold90: true, displayName: '블랙L', pickOrder: 3 })
    expect(rows.get('P:1')).toMatchObject({ qty30: 2, sold90: true })
    expect(rows.get('P:1')?.history).toEqual([{ oldName: '옛 티셔츠', changedAt: '2026-10-01T00:00:00.000Z' }])
    expect(rows.get('A:1:9')).toMatchObject({ qty30: 0, sold90: false })
    expect(rows.get('P:2')).toMatchObject({ active: false, sold90: false })
  })

  it('인라인 수정: 공백 정리, 빈 값은 비움, 피킹 순서 검증', () => {
    expect(updateItem(db, 'P:1', { displayName: '  반팔   티  ', labelName: '', pickOrder: 7, active: false })).toBe(true)
    const r = listItems(db, '2026-11-24', ['P:1'])[0]
    expect(r).toMatchObject({ displayName: '반팔 티', labelName: null, pickOrder: 7, active: false })
    expect(() => updateItem(db, 'P:1', { pickOrder: 'abc' as unknown as number })).toThrow(RangeError)
    expect(updateItem(db, 'NOPE', { displayName: 'x' })).toBe(false)
  })
})

describe('엑셀 내보내기·가져오기', () => {
  it('내보내기 순서: 상품 → 옵션 → 추가상품, 키 열 포함', () => {
    const rows = itemsSheetRows(db)
    // 상품은 이름 가나다순(양말 → 티셔츠), 각 상품 아래 옵션 → 추가상품
    expect(rows.map((r) => r.key)).toEqual(['P:2', 'P:1', 'O:1:1', 'A:1:9'])
    expect(rows[2]).toMatchObject({ level: '옵션', parent: '티셔츠', displayName: '블랙L', pickOrder: 3, active: 'Y' })
  })

  it('키 열로 매칭해 표시명·송장 물품명·피킹 순서만 갱신', () => {
    const table: unknown[][] = [
      ['키', '구분', '상위 상품', '네이버 이름', '표시명', '송장 물품명', '피킹 순서', '사용'],
      ['P:1', '상품', '', '바뀐 네이버 이름', '티', '의류', 1, 'N'],
      ['O:1:1', '옵션', '티셔츠', '블랙 / L', '블랙L', '', '3', 'Y'], // 변경 없음
      ['A:1:9', '추가상품', '티셔츠', '선물 포장', '', '', 'x', 'Y'], // 피킹 순서 오류
      ['P:999', '상품', '', '없는 상품', 'a', '', '', 'Y'], // 모르는 키
      ['', '', '', '', '', '', '', ''], // 빈 행
      ['P:2', '상품', '', '양말', '', '', '', 'Y'],
      ['P:1', '상품', '', '', '중복', '', '', ''] // 중복 키
    ]
    db.prepare(`UPDATE items SET display_name = '양말 표시' WHERE item_key = 'P:2'`).run()
    const res = applyItemsImport(db, table)
    expect(res).toMatchObject({ updated: 2, unchanged: 1, skipped: 2, invalid: 1 })
    const rows = new Map(listItems(db, '2026-11-24').map((r) => [r.itemKey, r]))
    // 네이버 이름·사용 여부는 바뀌지 않음
    expect(rows.get('P:1')).toMatchObject({ displayName: '티', labelName: '의류', pickOrder: 1, naverName: '티셔츠', active: true })
    // 빈 칸은 비움
    expect(rows.get('P:2')).toMatchObject({ displayName: null, active: false })
    expect(rows.get('A:1:9')?.pickOrder).toBeNull()
  })

  it('머리글이 아래 행에 있어도 찾고, 없는 열은 건드리지 않음', () => {
    const table: unknown[][] = [['상품 표시명 일괄 수정'], [], ['표시명', '키'], ['새 이름', 'O:1:1']]
    const res = applyItemsImport(db, table)
    expect(res.updated).toBe(1)
    const r = listItems(db, '2026-11-24', ['O:1:1'])[0]
    expect(r).toMatchObject({ displayName: '새 이름', pickOrder: 3 })
  })

  it('키 열이 없으면 오류', () => {
    expect(() => applyItemsImport(db, [['표시명'], ['a']])).toThrow(/키/)
  })
})

describe('처리 내역', () => {
  const addJob = (type: string, startedAt: string, f: { failed?: number; memo?: string } = {}) =>
    Number(
      db
        .prepare(`INSERT INTO jobs(type, status, started_at, finished_at, total, success, failed, excluded, memo) VALUES (?, 'done', ?, ?, 2, 1, ?, 0, ?)`)
        .run(type, startedAt, startedAt, f.failed ?? 0, f.memo ?? null).lastInsertRowid
    )

  it('기간·종류·실패 포함·검색(주문번호·송장번호·포장번호)', () => {
    insertPo(db, { id: 'PO1', order: 'ORD1' })
    insertPo(db, { id: 'PO2', order: 'ORD2' })
    const j1 = addJob('CONFIRM', kst('2026-11-20', '09:00'), { failed: 1 })
    const j2 = addJob('DISPATCH', kst('2026-11-21', '09:00'))
    addJob('SYNC', kst('2026-10-01', '09:00'))
    db.prepare(`INSERT INTO job_items(job_id, product_order_id, result, error_code, message) VALUES (?, 'PO1', 'fail', '104442', '상태 오류')`).run(j1)
    db.prepare(`INSERT INTO job_items(job_id, product_order_id, package_no, tracking_no, result) VALUES (?, 'PO2', '261121-003', '123456789012', 'success')`).run(j2)

    const all = listJobs(db, { from: '2026-11-01', to: '2026-11-30' })
    expect(all.rows.map((r) => r.jobId)).toEqual([j2, j1])
    expect(all.rows[1]).toMatchObject({ label: '발주확인', failed: 1, itemCount: 1 })
    expect(listJobs(db, { from: '2026-11-01', to: '2026-11-30', types: ['DISPATCH'] }).rows.map((r) => r.jobId)).toEqual([j2])
    expect(listJobs(db, { from: '2026-11-01', to: '2026-11-30', failedOnly: true }).rows.map((r) => r.jobId)).toEqual([j1])
    expect(listJobs(db, { from: '2026-11-01', to: '2026-11-30', search: 'ORD1' }).rows.map((r) => r.jobId)).toEqual([j1])
    expect(listJobs(db, { from: '2026-11-01', to: '2026-11-30', search: '6789012' }).rows.map((r) => r.jobId)).toEqual([j2])
    expect(listJobs(db, { from: '2026-11-01', to: '2026-11-30', search: '261121-003' }).rows.map((r) => r.jobId)).toEqual([j2])
    // KST 기간 경계: 11-20 00:30 KST = 11-19 15:30 UTC
    const j3 = addJob('SYNC', kst('2026-11-20', '00:30'))
    expect(listJobs(db, { from: '2026-11-20', to: '2026-11-20' }).rows.map((r) => r.jobId)).toContain(j3)
    expect(listJobs(db, { from: '2026-11-19', to: '2026-11-19' }).rows.map((r) => r.jobId)).not.toContain(j3)
  })

  it('상세: 실패 먼저, 한글 설명, 개인정보 삭제 시 (삭제됨)', () => {
    insertPo(db, { id: 'PO1', order: 'ORD1' })
    insertPo(db, { id: 'PO2', order: 'ORD2' })
    db.prepare(`INSERT INTO order_pii(product_order_id, receiver_name) VALUES ('PO2', '홍길동')`).run()
    const j = addJob('DISPATCH', kst('2026-11-21', '09:00'))
    db.prepare(`UPDATE jobs SET meta = '{"carrier":"LOGEN"}' WHERE job_id = ?`).run(j)
    db.prepare(`INSERT INTO job_items(job_id, product_order_id, tracking_no, result) VALUES (?, 'PO2', '111', 'success')`).run(j)
    db.prepare(`INSERT INTO job_items(job_id, product_order_id, tracking_no, result, error_code, message) VALUES (?, 'PO1', '222', 'fail', '104121', 'already used')`).run(j)
    const d = jobDetail(db, j)!
    expect(d.meta).toEqual({ carrier: 'LOGEN' })
    expect(d.items.map((i) => i.productOrderId)).toEqual(['PO1', 'PO2'])
    expect(d.items[0]).toMatchObject({ result: 'fail', errorText: '이미 사용된 송장번호(기사용 송장)', piiDeleted: true, receiverName: null, orderId: 'ORD1' })
    expect(d.items[1]).toMatchObject({ receiverName: '홍길동', piiDeleted: false })
    expect(jobDetail(db, 99999)).toBeNull()
  })
})

describe('출력 HTML', () => {
  it('이스케이프와 합계 행', () => {
    const html = buildPrintTableHtml(
      { title: '일자별 <현황>', columns: [{ title: '날짜' }, { title: '매출액', align: 'right' }], rows: [['2026-11-01 (일)', '1,000']], summary: ['합계', '1,000'], defaultFileName: 'x' },
      new Date('2026-11-24T00:00:00Z')
    )
    expect(html).toContain('일자별 &lt;현황&gt;')
    expect(html).toContain('<tr class="total"><td class="left">합계</td><td class="right">1,000</td></tr>')
    expect(html).toContain('2026-11-24 09:00')
  })
})
