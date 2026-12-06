// 송장정보 등록 — 결과 파일 열 감지(xlsx·xls·CP949 csv), 판정(정상·여러 박스·재출력 의심·매칭 실패·취소요청·송장 변경), 저장
import { beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as XLSX from 'xlsx'
import * as cptable from 'xlsx/dist/cpexcel'
import { getDb, nowIso, openDb } from '../src/main/db'
import { updateSettings } from '../src/main/services/config'
import { getPackageRows, listPackages, loadReadyOrders, bundlePackages } from '../src/main/invoice/packages'
import { detectColumns, namesMatch, parseResultBuffer } from '../src/main/invoice/resultFile'
import { extractFileRows, matchFileRows, type PackageLookup } from '../src/main/invoice/matching'
import { buildReportLines, dispatchUpload, getRetryJob, saveUpload, writeReportXlsx } from '../src/main/invoice/upload'
import { startJob, addJobItems, finishJob } from '../src/main/services/jobs'

// 네이버 호출은 다른 모듈 담당 — 계약대로 결과만 돌려주는 대역
vi.mock('../src/main/naver/actions', () => ({
  dispatchGroups: vi.fn(async (groups: { packageNo: string; productOrderIds: string[]; trackingNo: string }[]) => ({
    jobId: 999,
    excludedOnRecheck: 0,
    groups: groups.map((g, i) => ({
      packageNo: g.packageNo,
      trackingNo: g.trackingNo,
      result: i === 0 ? 'success' : 'fail',
      reason: i === 0 ? undefined : '104121 이미 사용된 송장번호',
      items: g.productOrderIds.map((po) => ({ productOrderId: po, result: i === 0 ? 'success' : 'fail', code: i === 0 ? undefined : '104121', message: i === 0 ? undefined : '기사용 송장' }))
    }))
  }))
}))
import { changeTracking, listFixQueue, markFixDone } from '../src/main/invoice/tracking'
import type { MatchResult, PackageRow } from '../src/shared/ipc/invoice'

const OUT = path.resolve(__dirname, '..', '.dev', 'test-output')

function seed(po: string, order: string, opts: { name?: string; addr?: string; claim?: string | null; status?: string; tracking?: string | null } = {}): void {
  const db = getDb()
  const now = nowIso()
  db.prepare(
    `INSERT INTO product_orders(product_order_id, order_id, status, place_order_status, claim_status, quantity, payment_amount, first_seen_at, synced_at, payment_at, product_id, item_key, item_level, product_name, tracking_no)
     VALUES(?, ?, ?, 'OK', ?, 1, 10000, ?, ?, ?, '100', 'P:100', 'single', '수건', ?)`
  ).run(po, order, opts.status ?? 'PAYED', opts.claim ?? null, now, now, now, opts.tracking ?? null)
  db.prepare(`INSERT INTO order_pii(product_order_id, receiver_name, receiver_tel1, zip, addr1, addr2) VALUES(?, ?, '010-1234-5678', '06236', ?, '1층')`).run(
    po,
    opts.name ?? `수취인${order}`,
    opts.addr ?? `서울 강남구 ${order}길 1`
  )
}

function lookup(): PackageLookup {
  const db = getDb()
  return {
    byNo: (no) => getPackageRows([no])[0] ?? null,
    byProductOrder: (po) => (db.prepare(`SELECT package_no FROM v_active_package_items WHERE product_order_id = ?`).get(po) as { package_no: string } | undefined)?.package_no ?? null,
    isDissolved: (no) => !!(db.prepare(`SELECT dissolved_at FROM packages WHERE package_no = ?`).get(no) as { dissolved_at: string | null } | undefined)?.dissolved_at
  }
}

let pk: Record<string, PackageRow> = {}

function match(rows: { key: string; tracking: string; printedAt?: string }[], extra: Partial<Parameters<typeof matchFileRows>[1]> = {}): MatchResult {
  return matchFileRows(
    rows.map((r, i) => ({ seq: i + 2, key: r.key, tracking: r.tracking, printedAt: r.printedAt ?? null })),
    { carrier: 'LOGEN', digitsMin: 10, digitsMax: 14, multiBoxRule: 'first', lookup: lookup(), ...extra }
  )
}

describe('invoice upload', () => {
  beforeAll(() => {
    openDb(':memory:')
    fs.mkdirSync(OUT, { recursive: true })
    updateSettings({ shipping: { fare: 3000 } })
    for (const o of ['A', 'B', 'C', 'D', 'E', 'F']) seed(`${o}1`, `O${o}`)
    loadReadyOrders()
    const rows = listPackages(true).rows
    for (const r of rows) pk[r.orderIds[0].slice(1)] = r
    // B: 2박스로 엑셀 작성 / C: 1박스 / D: 나중에 취소요청 / E: 발송완료
    const db = getDb()
    db.prepare(`UPDATE packages SET status = 'exported', box_qty = 2, export_box_qty = 2 WHERE package_no = ?`).run(pk.B.packageNo)
    db.prepare(`UPDATE packages SET status = 'exported', export_box_qty = 1 WHERE package_no IN (?, ?, ?)`).run(pk.A.packageNo, pk.C.packageNo, pk.F.packageNo)
    db.prepare(`UPDATE product_orders SET claim_status = 'CANCEL_REQUEST' WHERE product_order_id = 'D1'`).run()
    db.prepare(`UPDATE product_orders SET status = 'DELIVERING', tracking_no = '11112222333' WHERE product_order_id = 'E1'`).run()
    db.prepare(`UPDATE packages SET status = 'dispatched', tracking_applied = '11112222333', carrier = 'LOGEN', dispatched_at = ? WHERE package_no = ?`).run(nowIso(), pk.E.packageNo)
    pk = Object.fromEntries(Object.entries(pk).map(([k, v]) => [k, getPackageRows([v.packageNo])[0]]))
  })

  it('detects header, tracking and key columns from titles (xlsx) and saved rules', () => {
    const aoa = [
      ['로젠택배 운송장 출력 결과'],
      ['운송장번호', '고유번호', '수하인명', '수하인휴대폰', '출력일시'],
      ['31234567890', pk.A.packageNo, '홍길동', '01012345678', '2026-11-24 10:00:00'],
      ['31234567891', pk.B.packageNo, '김철수', '01012345679', '2026-11-24 10:00:01']
    ]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '결과')
    const file = path.join(OUT, '로젠_결과.xlsx')
    fs.writeFileSync(file, XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }))
    const grid = parseResultBuffer(fs.readFileSync(file), 'xlsx')
    const d = detectColumns(grid.rows, null)
    expect(d.headerRow).toBe(1)
    expect(d.trackingCol).toBe(0)
    expect(d.trackingBy).toBe('title')
    expect(d.keyCol).toBe(1)
    expect(d.printedAtCol).toBe(4)
    expect(d.nameCol).toBe(2)
    expect(d.nameBy).toBe('title')
    // 양식의 열 지정이 우선
    const d2 = detectColumns(grid.rows, { trackingCol: '수하인휴대폰', keyCol: '#2', nameCol: null })
    expect(d2.trackingCol).toBe(3)
    expect(d2.trackingBy).toBe('template')
    expect(d2.keyCol).toBe(1)
    expect(d2.keyBy).toBe('template')
    expect(d2.missing).toEqual([])
  })

  it('detects by value pattern without header (xls) and reads CP949 csv', () => {
    const aoa = [
      ['홍길동', '01011112222', pk.A.packageNo, 412345678901],
      ['김영희', '01033334444', pk.C.packageNo, 412345678902]
    ]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Sheet1')
    const file = path.join(OUT, '결과_제목없음.xls')
    fs.writeFileSync(file, XLSX.write(wb, { bookType: 'biff8', type: 'buffer' }))
    const grid = parseResultBuffer(fs.readFileSync(file), 'xls')
    expect(grid.rows[0][3]).toBe('412345678901')
    const d = detectColumns(grid.rows, null)
    expect(d.headerRow).toBe(-1)
    expect(d.keyCol).toBe(2)
    expect(d.keyBy).toBe('pattern')
    expect(d.trackingCol).toBe(3)
    expect(d.trackingBy).toBe('pattern')

    const csv = `송장번호,참조번호,받는분\r\n512345678901,${pk.A.packageNo},홍길동\r\n`
    XLSX.set_cptable(cptable)
    const cpUtils = (cptable as unknown as { utils: { encode: (cp: number, s: string) => number[] | Uint8Array } }).utils
    const cp949 = Buffer.from(cpUtils.encode(949, csv))
    fs.writeFileSync(path.join(OUT, '결과_cp949.csv'), cp949)
    const g2 = parseResultBuffer(cp949, 'csv')
    expect(g2.rows[0]).toEqual(['송장번호', '참조번호', '받는분'])
    expect(g2.rows[1][2]).toBe('홍길동')
    const d3 = detectColumns(g2.rows, null)
    expect([d3.trackingCol, d3.keyCol]).toEqual([0, 1])
    const fr = extractFileRows(g2.rows, d3.headerRow, d3.trackingCol!, d3.keyCol!, null)
    expect(fr).toEqual([{ seq: 2, key: pk.A.packageNo, tracking: '512345678901', printedAt: null }])
  })

  it('compares receiver names tolerant of masking and spaces', () => {
    expect(namesMatch('홍길동', '홍길동')).toBe(true)
    expect(namesMatch('홍*동', '홍길동')).toBe(true)
    expect(namesMatch('홍○동', '홍길동')).toBe(true)
    expect(namesMatch('홍**', '홍길동')).toBe(true)
    expect(namesMatch('***', '홍길동')).toBe(true)
    expect(namesMatch(' 홍 길 동 ', '홍길동')).toBe(true)
    expect(namesMatch('John  Smith', 'john smith')).toBe(true)
    expect(namesMatch('김*수', '홍길동')).toBe(false)
    expect(namesMatch('홍길', '홍길동')).toBe(false)
    expect(namesMatch('홍*', '홍길동')).toBe(false)
    // 한쪽이 비어 있으면 대조하지 않는다
    expect(namesMatch('', '홍길동')).toBe(true)
    expect(namesMatch(null, '홍길동')).toBe(true)
    expect(namesMatch('홍길동', '')).toBe(true)

    const nameA = pk.A.receiverName
    const masked = Array.from(nameA).map((ch, i) => (i === 1 ? '*' : ch)).join('')
    const r = matchFileRows(
      [
        { seq: 2, key: pk.A.packageNo, tracking: '320000000001', printedAt: null, name: masked },
        { seq: 3, key: pk.C.packageNo, tracking: '320000000002', printedAt: null, name: '김철수' },
        { seq: 4, key: pk.F.packageNo, tracking: '320000000003', printedAt: null, name: null }
      ],
      { carrier: 'LOGEN', digitsMin: 10, digitsMax: 14, multiBoxRule: 'first', lookup: lookup() }
    )
    const a = r.rows.find((x) => x.packageNo === pk.A.packageNo)!
    expect(a.verdict).toBe('ok')
    expect(a.nameMismatch).toBe(false)
    expect(a.defaultChecked).toBe(true)
    expect(a.fileReceiverName).toBe(masked)
    const c = r.rows.find((x) => x.packageNo === pk.C.packageNo)!
    expect(c.verdict).toBe('ok')
    expect(c.selectable).toBe(true)
    expect(c.nameMismatch).toBe(true)
    expect(c.defaultChecked).toBe(false)
    expect(c.reason).toBe(`수취인 이름이 다릅니다: 파일 김철수 / 주문 ${pk.C.receiverName}`)
    const f = r.rows.find((x) => x.packageNo === pk.F.packageNo)!
    expect(f.nameMismatch).toBe(false)
    expect(f.defaultChecked).toBe(true)
    expect(f.fileReceiverName).toBeNull()
  })

  it('verdicts: normal, multi-box, reprint suspect, mismatch, cancel, already dispatched, tracking change, invalid, not order', () => {
    const r = match([
      { key: pk.A.packageNo, tracking: '310000000001' },
      { key: pk.B.packageNo, tracking: '310000000002' },
      { key: pk.B.packageNo, tracking: '310000000003' },
      { key: pk.C.packageNo, tracking: '310000000004', printedAt: '2026-11-24 10:00:00' },
      { key: pk.C.packageNo, tracking: '310000000005', printedAt: '2026-11-24 10:05:00' },
      { key: '991231-999', tracking: '310000000006' },
      { key: pk.D.packageNo, tracking: '310000000007' },
      { key: pk.E.packageNo, tracking: '11112222333' },
      { key: pk.F.packageNo, tracking: '12-34' },
      { key: '', tracking: '310000000009' },
      { key: '테스트 출력', tracking: '310000000010' }
    ])
    const by = (no: string) => r.rows.find((x) => x.packageNo === no)!
    expect(by(pk.A.packageNo).verdict).toBe('ok')
    expect(by(pk.A.packageNo).defaultChecked).toBe(true)
    const b = by(pk.B.packageNo)
    expect(b.verdict).toBe('multi')
    expect(b.applied).toBe('310000000002')
    expect(b.trackings.map((t) => t.role)).toEqual(['use', 'extra'])
    const c = by(pk.C.packageNo)
    expect(c.verdict).toBe('reprint')
    expect(c.defaultChecked).toBe(false)
    expect(c.selectable).toBe(true)
    expect(c.applied).toBe('310000000005')
    expect(c.trackings.map((t) => t.role)).toEqual(['discard', 'use'])
    expect(r.rows.find((x) => x.rawKey === '991231-999')!.verdict).toBe('unmatched')
    expect(by(pk.D.packageNo).verdict).toBe('cancel')
    expect(by(pk.D.packageNo).selectable).toBe(false)
    expect(by(pk.E.packageNo).verdict).toBe('dispatched')
    expect(by(pk.F.packageNo).verdict).toBe('invalid')
    expect(r.counts.notOrder).toBe(2)
    // 주문 아님은 맨 아래
    expect(r.rows.slice(-2).every((x) => x.verdict === 'notOrder')).toBe(true)

    // 다른 번호가 들어오면 송장 변경
    const ch = match([{ key: pk.E.packageNo, tracking: '11112222999' }])
    expect(ch.rows[0].verdict).toBe('change')
    expect(ch.rows[0].applied).toBe('11112222999')
    expect(ch.rows[0].currentTracking).toBe('11112222333')

    // 여러 박스 규칙: 마지막 번호
    const last = match(
      [
        { key: pk.B.packageNo, tracking: '310000000002' },
        { key: pk.B.packageNo, tracking: '310000000003' }
      ],
      { multiBoxRule: 'last' }
    )
    expect(last.rows[0].applied).toBe('310000000003')

    // 매칭 실패 직접 연결 + 송장번호 직접 입력
    const linked = match([{ key: '991231-999', tracking: '310000000006' }], { manualLinks: { '991231-999': pk.A.packageNo } })
    expect(linked.rows[0].verdict).toBe('ok')
    expect(linked.rows[0].packageNo).toBe(pk.A.packageNo)
    const fixed = match([{ key: pk.F.packageNo, tracking: '12-34' }], { manualTracking: { [`P:${pk.F.packageNo}`]: '310000000099' } })
    expect(fixed.rows[0].verdict).toBe('ok')
    expect(fixed.rows[0].applied).toBe('310000000099')
  })

  it('matches product-order key mode and dissolved package numbers', () => {
    const r = match([{ key: `${pk.A.productOrderIds.join(',')}`, tracking: '310000000001' }])
    expect(r.rows[0].verdict).toBe('notOrder')
    // 16자리 상품주문번호 형식
    seed('2026112400000001', 'OX', { addr: '부산 해운대구 1' })
    seed('2026112400000002', 'OX', { addr: '부산 해운대구 1' })
    loadReadyOrders()
    const r2 = match([{ key: '2026112400000001;2026112400000002', tracking: '310000000077' }])
    expect(r2.rows[0].verdict).toBe('ok')
    expect(r2.rows[0].productOrderIds.sort()).toEqual(['2026112400000001', '2026112400000002'])

    // 묶기로 폐기된 번호 → 매칭 실패
    seed('G1', 'OG', { name: '같은사람', addr: '대구 중구 1' })
    seed('H1', 'OH', { name: '같은사람', addr: '대구 중구 1' })
    loadReadyOrders()
    const rows = listPackages(false).rows.filter((x) => x.orderIds[0] === 'OG' || x.orderIds[0] === 'OH')
    const res = bundlePackages(rows.map((x) => x.packageNo))
    const gone = rows.find((x) => x.packageNo !== res.packageNo)!.packageNo
    const r3 = match([{ key: gone, tracking: '310000000088' }])
    expect(r3.rows[0].verdict).toBe('unmatched')
    expect(r3.rows[0].reason).toContain('폐기')
  })

  it('saves tracking numbers with roles, applies tracking change to fix queue, manual change', () => {
    const r = match([
      { key: pk.B.packageNo, tracking: '310000000002' },
      { key: pk.B.packageNo, tracking: '310000000003' },
      { key: pk.E.packageNo, tracking: '11112222999' }
    ])
    const res = saveUpload(
      { name: '로젠_결과.xlsx', stored: path.join(OUT, '로젠_결과.xlsx') },
      'LOGEN',
      r.rows.filter((x) => x.packageNo).map((x) => ({ packageNo: x.packageNo!, verdict: x.verdict, trackings: x.trackings, applyChange: true }))
    )
    expect(res.changes).toBe(1)
    expect(res.fixQueued).toBe(1)
    const db = getDb()
    const tB = db.prepare(`SELECT tracking_no, role, source, file_seq FROM tracking_numbers WHERE package_no = ? ORDER BY id`).all(pk.B.packageNo)
    expect(tB).toEqual([
      { tracking_no: '310000000002', role: 'use', source: 'file', file_seq: 2 },
      { tracking_no: '310000000003', role: 'extra', source: 'file', file_seq: 3 }
    ])
    expect((db.prepare(`SELECT tracking_applied FROM packages WHERE package_no = ?`).get(pk.E.packageNo) as { tracking_applied: string }).tracking_applied).toBe('11112222999')
    const q = listFixQueue(false)
    expect(q).toHaveLength(1)
    expect(q[0]).toMatchObject({ productOrderId: 'E1', oldTracking: '11112222333', newTracking: '11112222999' })
    expect((db.prepare(`SELECT type, status FROM jobs WHERE job_id = ?`).get(res.jobId) as { type: string }).type).toBe('UPLOAD')

    // 같은 상품주문 재변경 → 대기 건 갱신(새 행 없음)
    const c = changeTracking({ packageNo: pk.E.packageNo, trackingNo: '11112222444' })
    expect(c.dispatched).toBe(true)
    expect(listFixQueue(false)).toHaveLength(1)
    expect(listFixQueue(false)[0].newTracking).toBe('11112222444')
    // 네이버 번호로 되돌리면 자동 완료
    changeTracking({ packageNo: pk.E.packageNo, trackingNo: '11112222333' })
    expect(listFixQueue(false)).toHaveLength(0)
    expect(listFixQueue(true)[0].doneBy).toBe('auto')
    markFixDone([listFixQueue(true)[0].id], false)
    expect(listFixQueue(false)).toHaveLength(1)
    markFixDone([listFixQueue(false)[0].id], true)
    expect(listFixQueue(true)[0].doneBy).toBe('manual')

    // 발송 전: 앱 번호만 교체 (기존 사용 번호는 폐기)
    const pre = changeTracking({ packageNo: pk.B.packageNo, trackingNo: '310000000055' })
    expect(pre).toEqual({ dispatched: false, fixQueued: 0 })
    const roles = db.prepare(`SELECT tracking_no, role FROM tracking_numbers WHERE package_no = ? ORDER BY id`).all(pk.B.packageNo) as { tracking_no: string; role: string }[]
    expect(roles.find((x) => x.tracking_no === '310000000002')!.role).toBe('discard')
    expect(roles.find((x) => x.tracking_no === '310000000055')!.role).toBe('use')
    expect(() => changeTracking({ packageNo: pk.B.packageNo, trackingNo: '12' })).toThrow()
  })

  it('dispatches via dispatchGroups contract, builds report (fail → excluded → success) and retry info', async () => {
    const view = await dispatchUpload({
      carrier: 'LOGEN',
      fileName: null,
      groups: [
        { packageNo: pk.A.packageNo, trackingNo: '310000000001' },
        { packageNo: pk.C.packageNo, trackingNo: '310000000005' }
      ]
    })
    expect(view.jobId).toBe(999)
    expect(view.groups.map((g) => g.result)).toEqual(['success', 'fail'])
    expect(view.groups[0].receiverName).toBe(pk.A.receiverName)
    expect(view.groups[0].items[0].display).toContain('수건')
    await expect(dispatchUpload({ carrier: 'LOGEN', groups: [{ packageNo: pk.A.packageNo, trackingNo: '12' }] })).rejects.toThrow()

    const req = { view, excluded: [{ packageNo: pk.D.packageNo, rawKey: pk.D.packageNo, verdict: 'cancel' as const, reason: '취소요청', trackings: ['310000000007'] }] }
    const lines = buildReportLines(req)
    expect(lines.map((l) => l.result)).toEqual(['fail', 'excluded', 'success'])
    expect(lines[2].tracking).toBe('310000000001')
    const file = path.join(OUT, '발송결과_테스트.xlsx')
    await writeReportXlsx(req, file)
    const wb = XLSX.read(fs.readFileSync(file), { type: 'buffer' })
    const aoa = XLSX.utils.sheet_to_json<string[]>(wb.Sheets['발송결과'], { header: 1, defval: '' })
    expect(aoa[0][0]).toBe('발송 결과 리포트')
    const head = aoa.findIndex((r) => r[0] === '결과')
    expect(aoa[head]).toEqual(['결과', '포장번호', '주문번호', '상품주문번호', '수취인', '표시명·옵션', '적용 송장번호', '추가 송장번호', '사유'])
    expect(aoa[head + 1][0]).toBe('실패')
    expect(aoa[head + 3][0]).toBe('성공')

    // 처리 내역의 실패 작업 → 다시 시도 대상
    const jobId = startJob('DISPATCH', { total: 2, meta: { groups: [{ packageNo: pk.C.packageNo, carrier: 'LOGEN', trackingNo: '310000000005', productOrderIds: pk.C.productOrderIds }, { packageNo: pk.A.packageNo, carrier: 'LOGEN', trackingNo: '310000000001', productOrderIds: pk.A.productOrderIds }] } })
    addJobItems(jobId, [
      { productOrderId: pk.C.productOrderIds[0], packageNo: pk.C.packageNo, trackingNo: '310000000005', result: 'fail', errorCode: '104121', message: '기사용 송장' },
      { productOrderId: pk.A.productOrderIds[0], packageNo: pk.A.packageNo, trackingNo: '310000000001', result: 'success' }
    ])
    finishJob(jobId)
    const retry = getRetryJob(jobId)
    expect(retry.carrier).toBe('LOGEN')
    expect(retry.groups).toHaveLength(1)
    expect(retry.groups[0]).toMatchObject({ packageNo: pk.C.packageNo, trackingNo: '310000000005', productOrderIds: pk.C.productOrderIds })
    expect(retry.groups[0].reason).toContain('104121')
  })
})
