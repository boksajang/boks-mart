// 테스트 모드(네이버 반영 잠금) — 잠근 동안 네이버(모의 서버)에 변경 요청이 한 건도 가지 않고, 앱 안에서만 처리되는지 확인
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { closeDb, getDb, openDb } from '../src/main/db'
import { setCredentialProviderForTests } from '../src/main/naver/auth'
import { isBlockedByTestMode, setClientDelayScaleForTests } from '../src/main/naver/client'
import { MSG_TEST_MODE, runSync, stopAutoSync } from '../src/main/naver/sync'
import { approveCancel, confirmOrders, delayDispatch, dispatchGroups, refreshProductOrders } from '../src/main/naver/actions'
import { getSettings, invalidateSettings, updateSettings } from '../src/main/services/config'
import { setBackupEnvForTest, type BackupEnv } from '../src/main/services/backup'
import { isNaverLocked, setTestMode } from '../src/main/services/testMode'
import { addDays, todayKst } from '../src/shared/format'
import { startMockServer, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET, type MockServer } from '../dev/mock-naver/server.mjs'

const db = () => getDb()
const all = <T>(sql: string, ...p: unknown[]) => db().prepare(sql).all(...p) as T[]
const one = <T>(sql: string, ...p: unknown[]) => db().prepare(sql).get(...p) as T

describe('isBlockedByTestMode', () => {
  it('blocks every non-GET call except the read-only detail query while locked', () => {
    const PO = '/external/v1/pay-order/seller/product-orders'
    expect(isBlockedByTestMode('POST', `${PO}/confirm`, true)).toBe(true)
    expect(isBlockedByTestMode('POST', `${PO}/dispatch`, true)).toBe(true)
    expect(isBlockedByTestMode('POST', `${PO}/2026120612345678/delay`, true)).toBe(true)
    expect(isBlockedByTestMode('POST', `${PO}/2026120612345678/claim/cancel/approve`, true)).toBe(true)
    expect(isBlockedByTestMode('POST', `${PO}/query`, true)).toBe(false)
    expect(isBlockedByTestMode('GET', `${PO}/last-changed-statuses?x=1`, true)).toBe(false)
    expect(isBlockedByTestMode('POST', `${PO}/confirm`, false)).toBe(false)
  })
})

describe('test mode with mock server', () => {
  let mock: MockServer
  const prevBase = process.env.BOKS_NAVER_BASE
  const writeCalls = () =>
    Object.entries(mock.stats.byPath as Record<string, number>)
      .filter(([k]) => k.startsWith('POST') && !k.endsWith('/product-orders/query') && !k.includes('oauth2'))
      .reduce((n, [, v]) => n + v, 0)

  beforeAll(async () => {
    mock = await startMockServer({ port: 0, quiet: true })
    process.env.BOKS_NAVER_BASE = mock.baseUrl
    setCredentialProviderForTests(() => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }))
    setClientDelayScaleForTests(0)
    openDb(':memory:')
    invalidateSettings()
    const r = await runSync('manual')
    expect(r.error).toBeUndefined()
    updateSettings({ testMode: { naverLock: true, since: new Date().toISOString(), backupFile: null } })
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

  it('confirm is simulated locally — nothing reaches Naver', async () => {
    expect(isNaverLocked()).toBe(true)
    const before = mock.stats.requests
    const ids = all<{ product_order_id: string }>(`SELECT product_order_id FROM v_orders WHERE ui_status='NEW'`).map((r) => r.product_order_id)
    expect(ids.length).toBeGreaterThan(0)
    const out = await confirmOrders(ids)
    expect(out.results.every((r) => r.result === 'success')).toBe(true)
    expect(one<{ n: number }>(`SELECT COUNT(*) n FROM v_orders WHERE ui_status='NEW'`).n).toBe(0)
    expect(one<{ memo: string }>(`SELECT memo FROM jobs WHERE job_id=?`, out.jobId).memo).toMatch(/^\[테스트\] 발주확인/)
    // 모의 서버 쪽 상태는 그대로
    for (const id of ids) expect(mock.state.records.get(id)!.detail.productOrder.placeOrderStatus).not.toBe('OK')
    expect(mock.stats.requests).toBe(before)
  })

  it('dispatch, delay and cancel approve are simulated; local state changes only', async () => {
    const before = mock.stats.requests
    const ready = all<{ product_order_id: string }>(
      `SELECT product_order_id FROM v_orders WHERE ui_status='READY' AND product_order_id NOT IN (SELECT product_order_id FROM v_active_package_items) LIMIT 2`
    ).map((r) => r.product_order_id)
    db().prepare(`INSERT INTO packages(package_no, created_at, status, carrier, exported_at) VALUES ('261206-901', datetime('now'), 'exported', 'LOGEN', datetime('now'))`).run()
    for (const id of ready) db().prepare(`INSERT INTO package_items(package_no, product_order_id) VALUES ('261206-901', ?)`).run(id)
    const d = await dispatchGroups([{ packageNo: '261206-901', productOrderIds: ready, carrier: 'LOGEN', trackingNo: '700000009999' }])
    expect(d.groups[0].result).toBe('success')
    for (const id of ready) {
      expect(one<{ status: string }>(`SELECT status FROM product_orders WHERE product_order_id=?`, id).status).toBe('DELIVERING')
      expect(mock.state.records.get(id)!.detail.productOrder.productOrderStatus).toBe('PAYED')
    }

    const delayId = all<{ product_order_id: string }>(`SELECT product_order_id FROM v_orders WHERE ui_status='READY' ORDER BY payment_at DESC LIMIT 1`)[0].product_order_id
    const due = addDays(todayKst(), 2)
    const dl = await delayDispatch([delayId], 'PRODUCT_PREPARE', '상품 준비 중입니다.', due)
    expect(dl.results[0].result).toBe('success')
    expect(one<{ delay_reason: string }>(`SELECT delay_reason FROM product_orders WHERE product_order_id=?`, delayId).delay_reason).toBe('PRODUCT_PREPARE')

    const cancelId = all<{ product_order_id: string }>(`SELECT product_order_id FROM product_orders WHERE claim_status='CANCEL_REQUEST' LIMIT 1`)[0].product_order_id
    const ca = await approveCancel([cancelId])
    expect(ca.results[0].result).toBe('success')
    expect(one(`SELECT status, claim_status FROM product_orders WHERE product_order_id=?`, cancelId)).toEqual({ status: 'CANCELED', claim_status: 'CANCEL_DONE' })
    expect(mock.state.records.get(cancelId)!.detail.productOrder.claimStatus).toBe('CANCEL_REQUEST')

    expect(mock.stats.requests).toBe(before)
    expect(writeCalls()).toBe(0)
  })

  it('sync and refresh are paused so simulated state is not overwritten', async () => {
    const before = mock.stats.requests
    const r = await runSync('manual')
    expect(r.error).toBe(MSG_TEST_MODE)
    expect((await runSync('timer')).error).toBe(MSG_TEST_MODE)
    const id = all<{ product_order_id: string }>(`SELECT product_order_id FROM product_orders WHERE status='DELIVERING' LIMIT 1`)[0].product_order_id
    await expect(refreshProductOrders([id])).rejects.toThrow('테스트 모드')
    expect(mock.stats.requests).toBe(before)
  })

  it('after unlocking, the lock no longer applies', async () => {
    updateSettings({ testMode: { naverLock: false } })
    expect(isNaverLocked()).toBe(false)
    expect(isBlockedByTestMode('POST', '/x/confirm')).toBe(false)
  })
})

describe('setTestMode', () => {
  const ROOT = path.resolve(__dirname, '..', '.dev', 'test-output', 'testmode')
  afterAll(() => {
    setBackupEnvForTest(null)
    closeDb()
  })

  it('creates a backup before locking and keeps its path', async () => {
    fs.rmSync(ROOT, { recursive: true, force: true })
    const dataDir = path.join(ROOT, 'data')
    const env: BackupEnv = {
      appDir: ROOT,
      dataDir,
      db: path.join(dataDir, 'app.db'),
      config: path.join(dataDir, 'config.json'),
      backupDir: path.join(dataDir, 'backup'),
      tempDir: path.join(dataDir, 'temp')
    }
    for (const d of [dataDir, env.backupDir, env.tempDir]) fs.mkdirSync(d, { recursive: true })
    setBackupEnvForTest(env)
    closeDb()
    openDb(env.db)
    invalidateSettings()
    const on = await setTestMode(true)
    expect(on.on).toBe(true)
    expect(on.backup && fs.existsSync(path.resolve(ROOT, on.backup))).toBeTruthy()
    expect(getSettings().testMode).toMatchObject({ naverLock: true, backupFile: on.backup })
    // 다시 켜도 백업을 또 만들지 않음
    expect((await setTestMode(true)).backup).toBe(on.backup)
    const off = await setTestMode(false)
    expect(off).toEqual({ on: false, backup: on.backup })
    expect(getSettings().testMode.naverLock).toBe(false)
  })
})
