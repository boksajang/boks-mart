import { describe, expect, it, beforeAll } from 'vitest'
import { openDb, getDb, nowIso } from '../src/main/db'
import { SCHEMA_VERSION } from '../src/main/db/schema'
import { getSettings, updateSettings } from '../src/main/services/config'
import { startJob, addJobItems, finishJob } from '../src/main/services/jobs'
import { addBusinessDays, fmtDateTime, normalizeForCompare } from '../src/shared/format'

describe('foundation', () => {
  beforeAll(() => {
    openDb(':memory:')
  })

  it('schema migrates and v_orders computes ui_status', () => {
    const db = getDb()
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    const now = nowIso()
    db.prepare(
      `INSERT INTO product_orders(product_order_id, order_id, status, place_order_status, payment_amount, quantity, first_seen_at, synced_at, payment_at, product_id, item_key, product_name)
       VALUES ('PO1','O1','PAYED','NOT_YET',10000,1,?,?,?,'111','P:111','상품A')`
    ).run(now, now, '2026-11-23T15:30:00.000Z')
    db.prepare(`INSERT INTO order_pii(product_order_id, receiver_name, addr1) VALUES ('PO1','홍길동','서울시')`).run()
    const r = db.prepare(`SELECT ui_status, receiver_name, pay_ymd, fee, settle, product_display FROM v_orders`).get() as Record<string, unknown>
    expect(r.ui_status).toBe('NEW')
    expect(r.receiver_name).toBe('홍길동')
    expect(r.pay_ymd).toBe('2026-11-24')
    expect(r.product_display).toBe('상품A')
    db.prepare(`UPDATE order_pii SET override_active=1, override_receiver_name='김철수' WHERE product_order_id='PO1'`).run()
    expect((db.prepare(`SELECT receiver_name FROM v_orders`).get() as { receiver_name: string }).receiver_name).toBe('김철수')
  })

  it('settings merge + jobs', () => {
    expect(getSettings().shipping.carrier).toBe('LOGEN')
    updateSettings({ shipping: { fare: 3000 } })
    expect(getSettings().shipping.fare).toBe(3000)
    expect(getSettings().shipping.boxQty).toBe(1)
    const id = startJob('CONFIRM', { total: 2 })
    addJobItems(id, [{ productOrderId: 'PO1', result: 'success' }, { productOrderId: 'PO2', result: 'fail', errorCode: '104120' }])
    finishJob(id)
    const j = getDb().prepare(`SELECT success, failed, status FROM jobs WHERE job_id=?`).get(id) as Record<string, unknown>
    expect(j).toEqual({ success: 1, failed: 1, status: 'done' })
  })

  it('format helpers', () => {
    expect(fmtDateTime('2026-11-23T15:30:00.000Z')).toBe('2026-11-24 00:30')
    // 2026-11-27(금) 10:00 KST + 2영업일 = 12-01(화)
    expect(fmtDateTime(addBusinessDays('2026-11-27T01:00:00.000Z', 2).toISOString())).toBe('2026-12-01 10:00')
    expect(normalizeForCompare('서울시 강남구, 101-2호')).toBe('서울시강남구1012호')
  })
})

describe('josa', () => {
  it('받침에 따라 조사를 고른다', async () => {
    const { josa } = await import('../src/shared/format')
    expect(josa('양식', '을/를')).toBe('양식을')
    expect(josa('‘로젠 관리번호 양식’', '을/를')).toBe('‘로젠 관리번호 양식’을')
    expect(josa('‘로젠 기본 양식’', '과/와')).toBe('‘로젠 기본 양식’과')
    expect(josa('파일', '으로/로')).toBe('파일로')
    expect(josa('송장', '으로/로')).toBe('송장으로')
    expect(josa('리포트', '이/가')).toBe('리포트가')
    expect(josa('261124-001', '은/는')).toBe('261124-001은')
    expect(josa('261124-002', '은/는')).toBe('261124-002는')
  })
})
