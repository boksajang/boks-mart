// 발송완료 탭 '최종 발송건만' — 마지막 발송처리 작업(재시도 포함)에서 성공한 상품주문만, 기간 무시
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { closeDb, getDb, openDb } from '../src/main/db'
import { setCredentialProviderForTests } from '../src/main/naver/auth'
import { setClientDelayScaleForTests } from '../src/main/naver/client'
import { runSync, stopAutoSync } from '../src/main/naver/sync'
import { dispatchGroups } from '../src/main/naver/actions'
import { invalidateSettings, updateSettings } from '../src/main/services/config'
import { lastDispatchBatch, listOrders } from '../src/main/orders/query'
import { startMockServer, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET, type MockServer } from '../dev/mock-naver/server.mjs'

const all = <T>(sql: string, ...p: unknown[]) => getDb().prepare(sql).all(...p) as T[]

describe('last dispatch batch', () => {
  let mock: MockServer
  const prevBase = process.env.BOKS_NAVER_BASE
  let ready: string[] = []

  beforeAll(async () => {
    mock = await startMockServer({ port: 0, quiet: true })
    process.env.BOKS_NAVER_BASE = mock.baseUrl
    setCredentialProviderForTests(() => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }))
    setClientDelayScaleForTests(0)
    openDb(':memory:')
    invalidateSettings()
    expect((await runSync('manual')).error).toBeUndefined()
    // 네이버(모의)에 보내지 않고 앱 안에서만 발송 — 묶음 판정만 본다
    updateSettings({ testMode: { naverLock: true, since: new Date().toISOString(), backupFile: null } })
    ready = all<{ product_order_id: string }>(
      `SELECT product_order_id FROM v_orders WHERE ui_status='READY' AND product_order_id NOT IN (SELECT product_order_id FROM v_active_package_items) ORDER BY product_order_id LIMIT 4`
    ).map((r) => r.product_order_id)
    expect(ready.length).toBe(4)
  })
  afterAll(async () => {
    stopAutoSync()
    setCredentialProviderForTests(null)
    setClientDelayScaleForTests(1)
    if (prevBase === undefined) delete process.env.BOKS_NAVER_BASE
    else process.env.BOKS_NAVER_BASE = prevBase
    await mock.close()
    closeDb()
  })

  const send = async (no: string, ids: string[], tracking: string) => {
    getDb().prepare(`INSERT INTO packages(package_no, created_at, status, carrier, exported_at) VALUES (?, datetime('now'), 'exported', 'LOGEN', datetime('now'))`).run(no)
    for (const id of ids) getDb().prepare(`INSERT INTO package_items(package_no, product_order_id) VALUES (?, ?)`).run(no, id)
    return dispatchGroups([{ packageNo: no, productOrderIds: ids, carrier: 'LOGEN', trackingNo: tracking }])
  }

  it('shows only the latest dispatch job, ignoring the period filter', async () => {
    expect(lastDispatchBatch()).toBeNull()
    await send('261206-801', ready.slice(0, 2), '700000008001')
    const second = await send('261206-802', [ready[2]], '700000008002')
    const b = lastDispatchBatch()!
    expect(b).toMatchObject({ jobId: second.jobId, count: 1 })
    // 기간을 과거로 줘도 최종 발송건만은 기간을 쓰지 않음
    const res = listOrders({ tab: 'shipped', from: '2000-01-01', to: '2000-01-02', lastDispatch: true })
    expect(res.rows.map((r) => r.productOrderId)).toEqual([ready[2]])
    expect(res.lastDispatch).toMatchObject({ jobId: second.jobId, count: 1 })
    // 끄면 기간 조건 그대로
    expect(listOrders({ tab: 'shipped', from: '2000-01-01', to: '2000-01-02' }).rows.length).toBe(0)
    expect(listOrders({ tab: 'shipped', from: null, to: null }).rows.map((r) => r.productOrderId)).toEqual(expect.arrayContaining(ready.slice(0, 3)))
  })

  it('includes retries of the latest job (retry_of chain)', async () => {
    const root = lastDispatchBatch()!.jobId
    const retry = await send('261206-803', [ready[3]], '700000008003')
    getDb().prepare(`UPDATE jobs SET retry_of = ? WHERE job_id = ?`).run(root, retry.jobId)
    const b = lastDispatchBatch()!
    expect(b.jobId).toBe(root)
    expect(b.jobIds).toEqual([root, retry.jobId])
    expect(b.count).toBe(2)
    expect(listOrders({ tab: 'shipped', lastDispatch: true }).rows.map((r) => r.productOrderId).sort()).toEqual([ready[2], ready[3]].sort())
  })

  it('other tabs ignore the flag', () => {
    const r = listOrders({ tab: 'all', from: null, to: null, lastDispatch: true })
    expect(r.lastDispatch).toBeUndefined()
    expect(r.rows.length).toBeGreaterThan(4)
  })
})
