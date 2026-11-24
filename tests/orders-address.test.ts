import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb, openDb } from '../src/main/db'
import {
  addressFieldsHash,
  bundleAddressHash,
  changeAddress,
  getAddressInfo,
  markAddressSynced,
  parseAddressJson,
  resolveAddressConflict
} from '../src/main/orders/address'
import { listOrders } from '../src/main/orders/query'
import type { AddressFields } from '../src/shared/ipc/orders'
import { insertPackage, insertPo, resetOrders } from './orders-fixtures'

const NEW_ADDR: AddressFields = {
  receiverName: '김철수',
  tel1: '010-9999-8888',
  tel2: '',
  zip: '48058',
  addr1: '부산 해운대구 센텀중앙로 55',
  addr2: '1203호',
  deliveryMemo: '경비실에 맡겨 주세요'
}

const pii = (id: string) => getDb().prepare(`SELECT * FROM order_pii WHERE product_order_id = ?`).get(id) as Record<string, unknown>

describe('배송지 변경 (4-1)', () => {
  beforeAll(() => {
    openDb(':memory:')
  })
  beforeEach(() => {
    resetOrders()
  })

  it('writes override fields, history, job and recomputes hashes', () => {
    insertPo({ id: 'P1', order: 'O1' })
    insertPo({ id: 'P2', order: 'O1', place: 'OK' })
    const naverHash = addressFieldsHash({ receiverName: '홍길동', tel1: '010-1234-5678', tel2: '', zip: '06236', addr1: '서울 강남구 테헤란로 1', addr2: '101호', deliveryMemo: '문 앞' })

    const res = changeAddress(['P1', 'P2'], NEW_ADDR, '11/23 고객 전화')
    expect(res.changed).toBe(2)
    expect(res.reexportPackages).toEqual([])

    const p = pii('P1')
    expect(p.override_active).toBe(1)
    expect(p.override_synced).toBe(0)
    expect(p.override_receiver_name).toBe('김철수')
    expect(p.override_addr1).toBe(NEW_ADDR.addr1)
    expect(p.override_base_hash).toBe(naverHash)
    expect(p.address_hash).toBe(bundleAddressHash({ receiverName: '김철수', tel1: '01099998888', zip: '48058', addr1: NEW_ADDR.addr1, addr2: NEW_ADDR.addr2 }))
    // 네이버 원래 값은 그대로
    expect(p.receiver_name).toBe('홍길동')

    const ch = getDb().prepare(`SELECT * FROM address_changes WHERE product_order_id='P1'`).get() as { before: string; after: string; reason: string }
    expect(JSON.parse(ch.before).receiverName).toBe('홍길동')
    expect(JSON.parse(ch.after).receiverName).toBe('김철수')
    expect(ch.reason).toBe('11/23 고객 전화')
    expect((getDb().prepare(`SELECT COUNT(*) n FROM order_history WHERE kind='address'`).get() as { n: number }).n).toBe(2)
    const job = getDb().prepare(`SELECT type, success, status FROM jobs WHERE job_id = ?`).get(res.jobId)
    expect(job).toEqual({ type: 'ADDRESS', success: 2, status: 'done' })

    const row = listOrders({ tab: 'new' }).rows[0]
    expect(row.receiverName).toBe('김철수')
    expect(row.addressBadge).toBe('changed')
    expect(markAddressSynced(['P1'], true)).toBe(1)
    expect(listOrders({ tab: 'new' }).rows[0].addressBadge).toBe('synced')
    expect(markAddressSynced(['P1'], true)).toBe(0)
  })

  it('rejects shipped/cancel orders, deleted PII and invalid input', () => {
    insertPo({ id: 'S1', order: 'O1', status: 'DELIVERING', place: 'OK' })
    insertPo({ id: 'C1', order: 'O2', claimType: 'CANCEL', claimStatus: 'CANCEL_REQUEST' })
    insertPo({ id: 'D1', order: 'O3', noPii: true })
    insertPo({ id: 'N1', order: 'O4' })
    expect(() => changeAddress(['S1'], NEW_ADDR, '')).toThrow(/발송 전/)
    expect(() => changeAddress(['C1'], NEW_ADDR, '')).toThrow(/발송 전/)
    expect(() => changeAddress(['D1'], NEW_ADDR, '')).toThrow(/개인정보/)
    expect(() => changeAddress(['N1'], { ...NEW_ADDR, zip: '123' }, '')).toThrow(/우편번호/)
    expect(() => changeAddress(['N1'], { ...NEW_ADDR, receiverName: ' ' }, '')).toThrow(/수취인/)
    expect(() => changeAddress(['N1'], { ...NEW_ADDR, tel1: '12' }, '')).toThrow(/연락처1/)
    expect(getAddressInfo(['S1']).editable).toBe(false)
  })

  it('flags exported packages for re-export and warns on partial bundle changes', () => {
    insertPo({ id: 'A1', order: 'O1', place: 'OK' })
    insertPo({ id: 'B1', order: 'O2', place: 'OK' })
    insertPo({ id: 'B2', order: 'O2', place: 'OK' })
    insertPackage('261124-010', ['A1', 'B1', 'B2'], { exportedAt: '2026-11-23T00:00:00.000Z', bundled: true })

    const info = getAddressInfo(['B1'])
    expect(info.siblings.map((s) => s.productOrderId)).toEqual(['B2'])
    expect(info.packages).toEqual([{ packageNo: '261124-010', exported: true, bundled: true, memberCount: 3, affectedCount: 1 }])

    const res = changeAddress(['B1', 'B2'], NEW_ADDR, '')
    expect(res.reexportPackages).toEqual(['261124-010'])
    expect(res.partialBundlePackages).toEqual(['261124-010'])
    expect((getDb().prepare(`SELECT needs_reexport FROM packages WHERE package_no='261124-010'`).get() as { needs_reexport: number }).needs_reexport).toBe(1)
    // 묶음은 풀지 않는다
    expect((getDb().prepare(`SELECT COUNT(*) n FROM package_items WHERE package_no='261124-010'`).get() as { n: number }).n).toBe(3)
  })

  it('resolves conflicts by keeping the app address or using the naver address', () => {
    insertPo({ id: 'K1', order: 'O1' })
    insertPo({ id: 'K2', order: 'O2' })
    changeAddress(['K1'], NEW_ADDR, '')
    changeAddress(['K2'], NEW_ADDR, '')
    const naverNew = { shippingAddress: { name: '홍길동', tel1: '010-1234-5678', zipCode: '13529', baseAddress: '경기 성남시 분당구 판교역로 1', detailedAddress: '5층' }, shippingMemo: '' }
    const db = getDb()
    for (const id of ['K1', 'K2']) {
      db.prepare(`UPDATE product_orders SET address_conflict = 1 WHERE product_order_id = ?`).run(id)
      db.prepare(`UPDATE order_pii SET conflict_naver_json = ? WHERE product_order_id = ?`).run(JSON.stringify(naverNew), id)
    }
    const info = getAddressInfo(['K1'])
    expect(info.address.conflict).toBe(true)
    expect(info.address.conflictNaver?.addr1).toBe('경기 성남시 분당구 판교역로 1')
    expect(listOrders({ tab: 'new' }).rows.every((r) => r.addressBadge === 'conflict')).toBe(true)

    expect(resolveAddressConflict(['K1'], 'app')).toBe(1)
    const k1 = pii('K1')
    expect(k1.override_active).toBe(1)
    expect(k1.override_receiver_name).toBe('김철수')
    expect(k1.addr1).toBe('경기 성남시 분당구 판교역로 1')
    expect(k1.override_base_hash).toBe(addressFieldsHash(parseAddressJson(JSON.stringify(naverNew))!))
    expect(k1.conflict_naver_json).toBeNull()

    expect(resolveAddressConflict(['K2'], 'naver')).toBe(1)
    const k2 = pii('K2')
    expect(k2.override_active).toBe(0)
    expect(k2.override_receiver_name).toBeNull()
    expect(k2.addr1).toBe('경기 성남시 분당구 판교역로 1')
    const rows = listOrders({ tab: 'new' }).rows
    expect(rows.find((r) => r.productOrderId === 'K1')!.addressBadge).toBe('changed')
    expect(rows.find((r) => r.productOrderId === 'K2')!.addressBadge).toBeNull()
    expect(rows.find((r) => r.productOrderId === 'K2')!.addr2).toBe('5층')
  })

  it('parses conflict json in app, db and naver shapes', () => {
    expect(parseAddressJson(JSON.stringify({ receiverName: 'a', addr1: 'b' }))).toMatchObject({ receiverName: 'a', addr1: 'b' })
    expect(parseAddressJson(JSON.stringify({ receiver_name: 'a', receiver_tel1: '1', delivery_memo: 'm' }))).toMatchObject({ receiverName: 'a', tel1: '1', deliveryMemo: 'm' })
    expect(parseAddressJson('not json')).toBeNull()
    expect(parseAddressJson(null)).toBeNull()
  })
})
