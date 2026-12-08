// 모의 서버를 같은 프로세스에서 띄워 수집 → 발주확인 → 발송처리 → 증분 수집 → 취소승인·발송지연까지 확인
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getDb, openDb } from '../src/main/db'
import { setCredentialProviderForTests } from '../src/main/naver/auth'
import { setClientDelayScaleForTests } from '../src/main/naver/client'
import { runSync, isSyncRunning, stopAutoSync } from '../src/main/naver/sync'
import { approveCancel, confirmOrders, delayDispatch, dispatchGroups, refreshProductOrders, type DispatchGroupInput } from '../src/main/naver/actions'
import { getSyncStatus } from '../src/main/naver/connection'
import { onAppReady } from '../src/main/naver/register'
import { addressFieldsHash } from '../src/main/services/addressHash'
import { MSG_UNKNOWN_RESULT } from '../src/main/naver/errors'
import { addDays, todayKst } from '../src/shared/format'
import { startMockServer, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET, type MockServer } from '../dev/mock-naver/server.mjs'

let mock: MockServer
const prevBase = process.env.BOKS_NAVER_BASE
const db = () => getDb()
const all = <T>(sql: string, ...p: unknown[]) => db().prepare(sql).all(...p) as T[]
const one = <T>(sql: string, ...p: unknown[]) => db().prepare(sql).get(...p) as T
const admin = (path: string, body: unknown = {}) =>
  fetch(`http://127.0.0.1:${mock.port}/__mock/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) =>
    r.json()
  )

function makePackage(no: string, ids: string[]): void {
  db().prepare(`INSERT INTO packages(package_no, created_at, status, carrier, exported_at) VALUES (?, datetime('now'), 'exported', 'CJ', datetime('now'))`).run(no)
  for (const id of ids) db().prepare(`INSERT INTO package_items(package_no, product_order_id) VALUES (?, ?)`).run(no, id)
}

/** 주문번호별 상품주문 목록 (결제 시각 순) */
function ordersByStatus(ui: string): { order_id: string; ids: string[]; receiver: string }[] {
  const rows = all<{ order_id: string; product_order_id: string; receiver_name: string }>(
    `SELECT order_id, product_order_id, receiver_name FROM v_orders WHERE ui_status = ? ORDER BY payment_at, product_order_id`,
    ui
  )
  const map = new Map<string, { order_id: string; ids: string[]; receiver: string }>()
  for (const r of rows) {
    const g = map.get(r.order_id) ?? { order_id: r.order_id, ids: [], receiver: r.receiver_name }
    g.ids.push(r.product_order_id)
    map.set(r.order_id, g)
  }
  return [...map.values()]
}

describe('naver e2e with mock server', () => {
  beforeAll(async () => {
    mock = await startMockServer({ port: 0, quiet: true, changeListLimit: 7, pageLimit: 4 })
    process.env.BOKS_NAVER_BASE = mock.baseUrl
    setCredentialProviderForTests(() => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }))
    setClientDelayScaleForTests(0)
    openDb(':memory:')
  })
  afterAll(async () => {
    stopAutoSync()
    setCredentialProviderForTests(null)
    setClientDelayScaleForTests(1)
    if (prevBase === undefined) delete process.env.BOKS_NAVER_BASE
    else process.env.BOKS_NAVER_BASE = prevBase
    await mock.close()
  })

  it('initial sync collects all orders (paginated conditional query)', async () => {
    const r = await runSync('manual')
    expect(r.error).toBeUndefined()
    expect(isSyncRunning()).toBe(false)
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM product_orders`).n).toBe(mock.state.records.size)
    expect(mock.state.records.size).toBeGreaterThanOrEqual(38)
    expect(one<{ initial_done: number }>(`SELECT initial_done FROM sync_state`).initial_done).toBe(1)
    expect(getSyncStatus().lastSyncAt).toBeTruthy()
    const counts = Object.fromEntries(all<{ ui_status: string; n: number }>(`SELECT ui_status, COUNT(*) n FROM v_orders GROUP BY ui_status`).map((x) => [x.ui_status, x.n]))
    expect(counts.NEW).toBe(9)
    expect(counts.READY).toBe(4)
    expect(counts.CANCEL_REQ).toBe(2)
    expect(counts.CANCELED).toBe(1)
    expect(counts.RETURNED).toBe(1)
    // 개인정보 분리
    const leaked = one<{ n: number }>(`SELECT COUNT(*) n FROM product_orders WHERE raw_json LIKE '%shippingAddress%' OR raw_json LIKE '%ordererName%'`).n
    expect(leaked).toBe(0)
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM order_pii WHERE receiver_name IS NOT NULL`).n).toBe(mock.state.records.size)
    // 품목: 상품 6 + 옵션 + 추가상품
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM items WHERE level='addon'`).n).toBe(2)
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM items WHERE level='product'`).n).toBe(6)
    // 수수료: 확정·추정 모두 존재
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM product_orders WHERE fee_actual IS NOT NULL`).n).toBeGreaterThan(0)
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM product_orders WHERE fee_actual IS NULL AND fee_estimated > 0`).n).toBeGreaterThan(0)
    // 합포장 후보 (같은 주소의 서로 다른 주문)
    const dup = all(`SELECT address_hash FROM v_orders WHERE ui_status='NEW' GROUP BY address_hash HAVING COUNT(DISTINCT order_id) > 1`)
    expect(dup.length).toBeGreaterThanOrEqual(1)
    const job = one<{ type: string; memo: string }>(`SELECT type, memo FROM jobs WHERE type='SYNC' ORDER BY job_id DESC LIMIT 1`)
    expect(job.memo).toContain('최초 수집')
  })

  it('confirms selected orders; cancel-request one fails with code', async () => {
    const newIds = ordersByStatus('NEW').flatMap((o) => o.ids)
    const cancelReq = ordersByStatus('CANCEL_REQ')[0].ids[0]
    const out = await confirmOrders([...newIds, cancelReq])
    expect(out.results.filter((r) => r.result === 'success')).toHaveLength(newIds.length)
    const fail = out.results.find((r) => r.productOrderId === cancelReq)!
    expect(fail.result).toBe('fail')
    expect(fail.code).toBe('104442')
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM v_orders WHERE ui_status='NEW'`).n).toBe(0)
    const job = one<{ success: number; failed: number; status: string }>(`SELECT success, failed, status FROM jobs WHERE job_id=?`, out.jobId)
    expect(job).toEqual({ success: newIds.length, failed: 1, status: 'done' })
    const ji = one<{ error_code: string; message: string }>(`SELECT error_code, message FROM job_items WHERE job_id=? AND result='fail'`, out.jobId)
    expect(ji.error_code).toBe('104442')
    expect(ji.message).toContain('상품주문 상태 확인 필요')
  })

  it('dispatches groups with recheck exclusions and partial failure', async () => {
    const ready = ordersByStatus('READY')
    const byReceiver = new Map<string, { order_id: string; ids: string[] }[]>()
    for (const o of ready) byReceiver.set(o.receiver, [...(byReceiver.get(o.receiver) ?? []), o])
    const pair = [...byReceiver.values()].find((v) => v.length >= 2)!
    expect(pair).toBeTruthy()
    const singles = ready.filter((o) => !pair.includes(o))
    const groupA = singles.find((o) => o.ids.length === 3)! // 본상품 + 추가상품 2
    const groupD = singles.find((o) => o.ids.length === 2)!
    const groupE = singles.find((o) => o !== groupA && o !== groupD)!
    const cancelReqOrder = ordersByStatus('CANCEL_REQ')[1]

    makePackage('261124-001', groupA.ids)
    makePackage('261124-002', [...pair[0].ids, ...pair[1].ids])
    makePackage('261124-003', cancelReqOrder.ids)
    makePackage('261124-004', groupD.ids)
    makePackage('261124-005', groupE.ids)
    db().prepare(`INSERT INTO tracking_numbers(package_no, carrier, tracking_no, source, role, received_at) VALUES ('261124-001','CJ','600000000001','file','extra',datetime('now'))`).run()

    // 앱은 모르는 사이 취소요청 발생 → 재확인에서 제외되어야 함
    await admin(`cancel-request/${groupD.ids[1]}`)

    const groups: DispatchGroupInput[] = [
      { packageNo: '261124-001', productOrderIds: groupA.ids, carrier: 'CJ', trackingNo: '600000000001' },
      { packageNo: '261124-002', productOrderIds: [...pair[0].ids, ...pair[1].ids], carrier: 'CJ', trackingNo: '600000000002' },
      { packageNo: '261124-003', productOrderIds: cancelReqOrder.ids, carrier: 'CJ', trackingNo: '600000000003' },
      { packageNo: '261124-004', productOrderIds: groupD.ids, carrier: 'CJ', trackingNo: '600000000004' },
      // 목록에 없는 택배사 키 — 네이버 코드가 없어 미리 제외 (기타택배 ETC는 이제 네이버 CH1로 보낸다)
      { packageNo: '261124-005', productOrderIds: groupE.ids, carrier: 'NOPE' as DispatchGroupInput['carrier'], trackingNo: '600000000005' }
    ]
    const out = await dispatchGroups(groups, { fileName: 'cj_result.xlsx' })
    const g = Object.fromEntries(out.groups.map((x) => [x.packageNo, x]))
    expect(g['261124-001'].result).toBe('success')
    expect(g['261124-002'].result).toBe('partial')
    expect(g['261124-002'].items.find((i) => i.result === 'fail')?.code).toBe('104121')
    expect(g['261124-003'].result).toBe('excluded')
    expect(g['261124-003'].reason).toBe('재확인 중 취소요청 발생')
    expect(g['261124-004'].result).toBe('excluded')
    expect(g['261124-004'].reason).toBe('재확인 중 취소요청 발생')
    expect(g['261124-005'].result).toBe('excluded')
    expect(out.excludedOnRecheck).toBe(2)

    // DB 반영
    for (const id of groupA.ids) {
      expect(one(`SELECT status, tracking_no, delivery_company FROM product_orders WHERE product_order_id=?`, id)).toEqual({
        status: 'DELIVERING',
        tracking_no: '600000000001',
        delivery_company: 'CJGLS'
      })
    }
    expect(one(`SELECT status, tracking_applied FROM packages WHERE package_no='261124-001'`)).toEqual({ status: 'dispatched', tracking_applied: '600000000001' })
    expect(one<{ status: string }>(`SELECT status FROM packages WHERE package_no='261124-002'`).status).toBe('partial')
    expect(one<{ status: string }>(`SELECT status FROM packages WHERE package_no='261124-004'`).status).toBe('exported')
    expect(one<{ role: string }>(`SELECT role FROM tracking_numbers WHERE package_no='261124-001'`).role).toBe('use')
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM tracking_numbers WHERE package_no='261124-002' AND role='use'`).n).toBe(1)
    // 재조회로 앱 DB에도 취소요청 반영
    expect(one<{ claim_status: string }>(`SELECT claim_status FROM product_orders WHERE product_order_id=?`, groupD.ids[1]).claim_status).toBe('CANCEL_REQUEST')

    const job = one<{ type: string; total: number; total_packages: number; success: number; failed: number; excluded: number; file: string }>(
      `SELECT type, total, total_packages, success, failed, excluded, file FROM jobs WHERE job_id=?`,
      out.jobId
    )
    const totalPo = groups.reduce((n, x) => n + x.productOrderIds.length, 0)
    expect(job).toMatchObject({ type: 'DISPATCH', total: totalPo, total_packages: 5, file: 'cj_result.xlsx' })
    expect(job.success + job.failed + job.excluded).toBe(totalPo)
    expect(job.failed).toBe(pair[1].ids.length)
    const failMsg = one<{ message: string }>(`SELECT message FROM job_items WHERE job_id=? AND result='fail' LIMIT 1`, out.jobId).message
    expect(failMsg).toContain('104121')
    expect(failMsg).toContain('기사용')
  })

  it('network drop mid-dispatch → result unknown, then retry succeeds', async () => {
    const target = all<{ product_order_id: string }>(
      `SELECT product_order_id FROM v_orders WHERE ui_status='READY' AND product_order_id NOT IN (SELECT product_order_id FROM v_active_package_items) LIMIT 1`
    )[0].product_order_id
    makePackage('261124-006', [target])
    await admin('fail-next', { match: '/dispatch', mode: 'drop' })
    const first = await dispatchGroups([{ packageNo: '261124-006', productOrderIds: [target], carrier: 'LOGEN', trackingNo: '700000000001' }])
    expect(first.groups[0].result).toBe('fail')
    expect(first.groups[0].items[0].message).toBe(MSG_UNKNOWN_RESULT)
    expect(one<{ status: string }>(`SELECT status FROM product_orders WHERE product_order_id=?`, target).status).toBe('PAYED')
    const retry = await dispatchGroups([{ packageNo: '261124-006', productOrderIds: [target], carrier: 'LOGEN', trackingNo: '700000000001' }], { retryOf: first.jobId })
    expect(retry.groups[0].result).toBe('success')
    expect(one<{ retry_of: number }>(`SELECT retry_of FROM jobs WHERE job_id=?`, retry.jobId).retry_of).toBe(first.jobId)
    expect(one<{ delivery_company: string }>(`SELECT delivery_company FROM product_orders WHERE product_order_id=?`, target).delivery_company).toBe('KGB')
  })

  it('incremental sync picks up new orders via change list pagination', async () => {
    const before = one<{ last_changed_from: string }>(`SELECT last_changed_from FROM sync_state`).last_changed_from
    const created = (await admin('new-order', { count: 9, productIndex: 3, withAddon: true })) as { orders: { productOrderIds: string[] }[] }
    const newIds = created.orders.flatMap((o) => o.productOrderIds)
    const r = await runSync('timer')
    expect(r.error).toBeUndefined()
    expect(r.newOrders).toBe(newIds.length)
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM product_orders WHERE product_order_id IN (${newIds.map(() => '?').join(',')})`, ...newIds).n).toBe(newIds.length)
    const row = one<{ last_changed_type: string; item_level: string }>(`SELECT last_changed_type, item_level FROM product_orders WHERE product_order_id=?`, newIds[0])
    expect(row.last_changed_type).toBe('PAYED')
    expect(one<{ last_changed_from: string }>(`SELECT last_changed_from FROM sync_state`).last_changed_from > before).toBe(true)
    // 변화 없는 타이머 수집은 처리 내역을 남기지 않음
    const jobsBefore = one<{ n: number }>(`SELECT COUNT(*) n FROM jobs WHERE type='SYNC'`).n
    const r2 = await runSync('timer')
    expect(r2.changed).toBe(0)
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM jobs WHERE type='SYNC'`).n).toBe(jobsBefore)
  })

  it('approves cancel request and refreshes status', async () => {
    const id = all<{ product_order_id: string }>(`SELECT product_order_id FROM product_orders WHERE claim_status='CANCEL_REQUEST' ORDER BY payment_at LIMIT 1`)[0].product_order_id
    const out = await approveCancel([id])
    expect(out.results[0].result).toBe('success')
    expect(one(`SELECT status, claim_status FROM product_orders WHERE product_order_id=?`, id)).toEqual({ status: 'CANCELED', claim_status: 'CANCEL_DONE' })
    const again = await approveCancel([id])
    expect(again.results[0]).toMatchObject({ result: 'fail', code: '104442' })
  })

  it('delays dispatch with KST end-of-day due date', async () => {
    const id = all<{ product_order_id: string }>(`SELECT product_order_id FROM v_orders WHERE ui_status IN ('NEW','READY') ORDER BY payment_at DESC LIMIT 1`)[0].product_order_id
    const due = addDays(todayKst(), 3)
    await expect(delayDispatch([id], 'WRONG', '사유', due)).rejects.toThrow('발송지연 사유')
    const out = await delayDispatch([id], 'PRODUCT_PREPARE', '상품 준비 중입니다.', due)
    expect(out.results[0].result).toBe('success')
    const row = one<{ delay_reason: string; delay_due_at: string }>(`SELECT delay_reason, delay_due_at FROM product_orders WHERE product_order_id=?`, id)
    expect(row.delay_reason).toBe('PRODUCT_PREPARE')
    expect(row.delay_due_at).toBe(new Date(`${due}T23:59:59.000+09:00`).toISOString())
    await refreshProductOrders([id])
    expect(one<{ delay_due_at: string }>(`SELECT delay_due_at FROM product_orders WHERE product_order_id=?`, id).delay_due_at).toBe(row.delay_due_at)
  })

  it('sync flags address conflict and auto-completes tracking fix queue', async () => {
    const ready = all<{ product_order_id: string; receiver_name: string; receiver_tel1: string; receiver_tel2: string; zip: string; addr1: string; addr2: string; delivery_memo: string }>(
      `SELECT product_order_id, receiver_name, receiver_tel1, receiver_tel2, zip, addr1, addr2, delivery_memo FROM v_orders WHERE ui_status='READY' ORDER BY payment_at LIMIT 1`
    )[0]
    const baseHash = addressFieldsHash({
      receiverName: ready.receiver_name,
      tel1: ready.receiver_tel1,
      tel2: ready.receiver_tel2,
      zip: ready.zip,
      addr1: ready.addr1,
      addr2: ready.addr2,
      deliveryMemo: ready.delivery_memo
    })
    db()
      .prepare(
        `UPDATE order_pii SET override_active=1, override_receiver_name=receiver_name, override_tel1=receiver_tel1, override_zip='03900',
           override_addr1='서울특별시 마포구 월드컵로 240', override_addr2='2층', override_base_hash=? WHERE product_order_id=?`
      )
      .run(baseHash, ready.product_order_id)
    await admin(`address-change/${ready.product_order_id}`, { baseAddress: '경기도 고양시 일산동구 중앙로 1', detailedAddress: '301호' })

    const shipped = one<{ product_order_id: string; tracking_no: string }>(`SELECT product_order_id, tracking_no FROM product_orders WHERE tracking_no='600000000001' LIMIT 1`)
    db()
      .prepare(`INSERT INTO tracking_fix_queue(product_order_id, package_no, old_tracking, new_tracking, reason, created_at) VALUES (?, '261124-001', ?, '600000000099', '재출력', datetime('now'))`)
      .run(shipped.product_order_id, shipped.tracking_no)
    await admin(`set-tracking/${shipped.product_order_id}`, { trackingNumber: '600000000099' })

    const r = await runSync('manual')
    expect(r.error).toBeUndefined()
    const po = one<{ address_conflict: number; naver_address_changed: number }>(`SELECT address_conflict, naver_address_changed FROM product_orders WHERE product_order_id=?`, ready.product_order_id)
    expect(po).toEqual({ address_conflict: 1, naver_address_changed: 1 })
    const pii = one<{ override_addr1: string; addr1: string }>(`SELECT override_addr1, addr1 FROM order_pii WHERE product_order_id=?`, ready.product_order_id)
    expect(pii).toEqual({ override_addr1: '서울특별시 마포구 월드컵로 240', addr1: '경기도 고양시 일산동구 중앙로 1' })
    expect(one<{ done_by: string }>(`SELECT done_by FROM tracking_fix_queue WHERE product_order_id=?`, shipped.product_order_id).done_by).toBe('auto')
  })

  it('daily resync runs once the last full resync is older than 24h', async () => {
    db().prepare(`UPDATE sync_state SET last_full_resync_at = ?`).run(new Date(Date.now() - 25 * 3600 * 1000).toISOString())
    const r = await runSync('manual')
    expect(r.error).toBeUndefined()
    const last = one<{ last_full_resync_at: string }>(`SELECT last_full_resync_at FROM sync_state`).last_full_resync_at
    expect(Date.now() - new Date(last).getTime()).toBeLessThan(60_000)
    expect(one<{ memo: string }>(`SELECT memo FROM jobs WHERE type='SYNC' ORDER BY job_id DESC LIMIT 1`).memo).toContain('재동기화')
  })

  it('onAppReady reconciles interrupted change jobs once', async () => {
    const id = all<{ product_order_id: string }>(`SELECT product_order_id FROM product_orders LIMIT 1`)[0].product_order_id
    const r = db()
      .prepare(`INSERT INTO jobs(type, status, started_at, finished_at, total, memo, meta) VALUES ('CONFIRM','interrupted',datetime('now'),datetime('now'),1,'발주확인',?)`)
      .run(JSON.stringify({ productOrderIds: [id] }))
    await onAppReady()
    stopAutoSync()
    const job = one<{ memo: string; meta: string }>(`SELECT memo, meta FROM jobs WHERE job_id=?`, Number(r.lastInsertRowid))
    expect(job.memo).toContain('재조회로 상태를 정리')
    expect(JSON.parse(job.meta).reconciledAt).toBeTruthy()
  })

  it('reports sync error without throwing on network failure', async () => {
    const saved = process.env.BOKS_NAVER_BASE
    process.env.BOKS_NAVER_BASE = 'http://127.0.0.1:1/external'
    setCredentialProviderForTests(() => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }))
    try {
      const errBefore = one<{ n: number }>(`SELECT COUNT(*) n FROM jobs WHERE type='ERROR' AND memo LIKE '주문 수집 실패%'`).n
      const r = await runSync('timer')
      expect(r.error).toContain('연결하지 못했습니다')
      expect(getSyncStatus().lastError).toContain('연결하지 못했습니다')
      expect(one<{ n: number }>(`SELECT COUNT(*) n FROM jobs WHERE type='ERROR' AND memo LIKE '주문 수집 실패%'`).n).toBe(errBefore + 1)
      await runSync('timer')
      // 같은 오류는 한 번만 기록·알림
      expect(one<{ n: number }>(`SELECT COUNT(*) n FROM jobs WHERE type='ERROR' AND memo LIKE '주문 수집 실패%'`).n).toBe(errBefore + 1)
    } finally {
      process.env.BOKS_NAVER_BASE = saved
    }
    const ok = await runSync('manual')
    expect(ok.error).toBeUndefined()
    expect(getSyncStatus().lastError).toBeNull()
  })
})
