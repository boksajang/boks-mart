import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb, openDb } from '../src/main/db'
import { itemKeyOf, stripPii, upsertDetails } from '../src/main/naver/mapper'
import { addressFieldsHash, bundleAddressHash } from '../src/main/services/addressHash'
import type { NaverDetail } from '../src/main/naver/types'

let seq = 0
function detail(over: { po?: Record<string, unknown>; order?: Record<string, unknown>; delivery?: Record<string, unknown> | null; addr?: Record<string, unknown>; extra?: Record<string, unknown> } = {}): NaverDetail {
  seq++
  const id = (over.po?.productOrderId as string) ?? `PO${String(seq).padStart(6, '0')}`
  return {
    order: {
      orderId: 'ORD1',
      orderDate: '2026-11-23T10:00:00.000+09:00',
      paymentDate: '2026-11-23T10:01:00.000+09:00',
      ordererName: '홍길동',
      ordererTel: '01011112222',
      ordererId: 'hong',
      ...over.order
    },
    productOrder: {
      productOrderId: id,
      productOrderStatus: 'PAYED',
      placeOrderStatus: 'NOT_YET',
      productId: '1001',
      productName: '국산 순면 수건',
      productOption: '',
      productClass: '단일상품',
      quantity: 2,
      remainQuantity: 2,
      unitPrice: 10000,
      totalProductAmount: 20000,
      remainProductAmount: 20000,
      productDiscountAmount: 1000,
      remainProductDiscountAmount: 1000,
      sellerBurdenDiscountAmount: 1000,
      totalPaymentAmount: 19000,
      remainPaymentAmount: 19000,
      initialPaymentAmount: 19000,
      deliveryFeeAmount: 3000,
      shippingDueDate: '2026-11-26T23:59:59.000+09:00',
      inflowPath: '네이버 쇼핑',
      shippingMemo: '문 앞에 놓아주세요',
      shippingAddress: {
        name: '김수취',
        tel1: '010-3333-4444',
        tel2: '',
        zipCode: '06236',
        baseAddress: '서울특별시 강남구 테헤란로 152',
        detailedAddress: '12층',
        ...over.addr
      },
      takingAddress: { name: '출고지', baseAddress: '경기도 파주시' },
      ...over.po
    },
    delivery: over.delivery === undefined ? null : over.delivery,
    ...over.extra
  } as NaverDetail
}

const po = (id: string) => getDb().prepare(`SELECT * FROM product_orders WHERE product_order_id = ?`).get(id) as Record<string, unknown>
const pii = (id: string) => getDb().prepare(`SELECT * FROM order_pii WHERE product_order_id = ?`).get(id) as Record<string, unknown>

describe('naver mapper', () => {
  beforeAll(() => {
    openDb(':memory:')
  })
  beforeEach(() => {
    const db = getDb()
    db.exec(`DELETE FROM order_pii; DELETE FROM product_orders; DELETE FROM items; DELETE FROM item_name_history; DELETE FROM order_history; DELETE FROM tracking_fix_queue;`)
  })

  it('item keys follow ARCHITECTURE rules', () => {
    expect(itemKeyOf({ productId: '1', productClass: '단일상품', productOption: '' })).toEqual({ itemKey: 'P:1', level: 'single', productKey: 'P:1' })
    expect(itemKeyOf({ productId: '1', productClass: '조합형옵션상품', productOption: '색상: 블랙', itemNo: '77' }).itemKey).toBe('O:1:77')
    expect(itemKeyOf({ productId: '1', productClass: '조합형옵션상품', productOption: '색상: 블랙' }).itemKey).toBe('O:1:색상: 블랙')
    expect(itemKeyOf({ productId: '1', productClass: '추가구성상품', productName: '선물 포장', itemNo: '88' })).toEqual({ itemKey: 'A:1:88', level: 'addon', productKey: 'P:1' })
    expect(itemKeyOf({ productId: '1', productClass: '추가구성상품', productName: '선물 포장', productOption: '' }).itemKey).toBe('A:1:선물 포장')
  })

  it('maps amounts, PII separation and strips raw_json', () => {
    const d = detail({ po: { productOrderId: 'A1', paymentCommission: 400, saleCommission: 0, channelCommission: 570, knowledgeShoppingSellingInterlockCommission: 0 } })
    const s = upsertDetails([d])
    expect(s.inserted).toBe(1)
    expect(s.newOrderIds).toEqual(['A1'])
    const r = po('A1')
    expect(r).toMatchObject({
      order_id: 'ORD1',
      status: 'PAYED',
      place_order_status: 'NOT_YET',
      item_key: 'P:1001',
      item_level: 'single',
      quantity: 2,
      product_amount: 20000,
      discount_amount: 1000,
      seller_discount_amount: 1000,
      payment_amount: 19000,
      delivery_fee: 3000,
      fee_actual: 970,
      fee_is_estimated: 0,
      settlement_amount: 18030,
      payment_at: '2026-11-23T01:01:00.000Z',
      pay_ymd: '2026-11-23'
    })
    const raw = String(r.raw_json)
    for (const s of ['홍길동', '01011112222', '김수취', '테헤란로', '문 앞에', '출고지', 'hong']) expect(raw).not.toContain(s)
    expect(JSON.parse(raw).productOrder.productName).toBe('국산 순면 수건')
    const p = pii('A1')
    expect(p).toMatchObject({ orderer_name: '홍길동', receiver_name: '김수취', receiver_tel1: '010-3333-4444', zip: '06236', addr2: '12층', delivery_memo: '문 앞에 놓아주세요' })
    expect(p.address_hash).toBe(bundleAddressHash({ receiverName: '김수취', tel1: '010-3333-4444', zip: '06236', addr1: '서울특별시 강남구 테헤란로 152', addr2: '12층' }))
  })

  it('estimates fee when commissions are absent', () => {
    upsertDetails([detail({ po: { productOrderId: 'E1' } })])
    const r = po('E1')
    expect(r.fee_actual).toBeNull()
    expect(r.fee_is_estimated).toBe(1)
    // 19000 × (1.947 + 2.73 × 1.1)% = 940.5
    expect(r.fee_estimated).toBe(941)
    expect(r.settlement_amount).toBe(19000 - 941)
  })

  it('registers product/option/addon items and tracks name history', () => {
    upsertDetails([
      detail({ po: { productOrderId: 'I1', productId: '2002', productName: '텀블러', productClass: '조합형옵션상품', productOption: '색상: 블랙', itemNo: '91001', optionPrice: 1000 } }),
      detail({ po: { productOrderId: 'I2', productId: '2002', productName: '선물 포장', productClass: '추가구성상품', itemNo: '93002', unitPrice: 2000 } })
    ])
    const items = getDb().prepare(`SELECT item_key, level, parent_key, naver_name, last_price FROM items ORDER BY item_key`).all()
    expect(items).toEqual([
      { item_key: 'A:2002:93002', level: 'addon', parent_key: 'P:2002', naver_name: '선물 포장', last_price: 2000 },
      { item_key: 'O:2002:91001', level: 'option', parent_key: 'P:2002', naver_name: '색상: 블랙', last_price: 11000 },
      { item_key: 'P:2002', level: 'product', parent_key: null, naver_name: '텀블러', last_price: 10000 }
    ])
    // 더 최근 주문의 상품명이 바뀌면 갱신 + 이력
    upsertDetails([
      detail({
        po: { productOrderId: 'I3', productId: '2002', productName: '진공 텀블러 500ml', productClass: '조합형옵션상품', productOption: '색상: 블랙', itemNo: '91001' },
        order: { paymentDate: '2026-11-24T09:00:00.000+09:00' }
      })
    ])
    expect((getDb().prepare(`SELECT naver_name FROM items WHERE item_key='P:2002'`).get() as { naver_name: string }).naver_name).toBe('진공 텀블러 500ml')
    expect(getDb().prepare(`SELECT item_key, old_name FROM item_name_history`).all()).toEqual([{ item_key: 'P:2002', old_name: '텀블러' }])
    // 더 오래된 주문은 이름을 되돌리지 않음
    upsertDetails([
      detail({ po: { productOrderId: 'I4', productId: '2002', productName: '텀블러', productClass: '단일상품' }, order: { paymentDate: '2026-11-01T09:00:00.000+09:00' } })
    ])
    expect((getDb().prepare(`SELECT naver_name FROM items WHERE item_key='P:2002'`).get() as { naver_name: string }).naver_name).toBe('진공 텀블러 500ml')
  })

  it('never overwrites override_* and detects address conflict (4-1)', () => {
    upsertDetails([detail({ po: { productOrderId: 'C1' } })])
    const base = addressFieldsHash({ receiverName: '김수취', tel1: '010-3333-4444', tel2: '', zip: '06236', addr1: '서울특별시 강남구 테헤란로 152', addr2: '12층', deliveryMemo: '문 앞에 놓아주세요' })
    getDb()
      .prepare(
        `UPDATE order_pii SET override_active=1, override_receiver_name='김수취', override_tel1='010-3333-4444',
           override_tel2='', override_addr1='서울특별시 마포구 월드컵로 1', override_addr2='5층', override_zip='03900',
           override_delivery_memo='문 앞에 놓아주세요', override_base_hash=?
         WHERE product_order_id='C1'`
      )
      .run(base)
    const overrideHash = bundleAddressHash({ receiverName: '김수취', tel1: '010-3333-4444', zip: '03900', addr1: '서울특별시 마포구 월드컵로 1', addr2: '5층' })

    // 같은 값 재수집 → 변화 없음
    upsertDetails([detail({ po: { productOrderId: 'C1' } })])
    expect(po('C1').address_conflict).toBe(0)
    expect(pii('C1').address_hash).toBe(overrideHash)

    // 구매자가 제3의 주소로 변경 → 충돌
    const s = upsertDetails([detail({ po: { productOrderId: 'C1' }, addr: { baseAddress: '부산광역시 해운대구 센텀로 1', detailedAddress: '101호' } })])
    expect(s.addressConflictIds).toEqual(['C1'])
    expect(po('C1').address_conflict).toBe(1)
    const p = pii('C1')
    expect(p.override_addr1).toBe('서울특별시 마포구 월드컵로 1')
    expect(p.addr1).toBe('부산광역시 해운대구 센텀로 1')
    expect(JSON.parse(String(p.conflict_naver_json))).toEqual({
      receiverName: '김수취',
      tel1: '010-3333-4444',
      tel2: '',
      zip: '06236',
      addr1: '부산광역시 해운대구 센텀로 1',
      addr2: '101호',
      deliveryMemo: '문 앞에 놓아주세요'
    })
    expect(p.address_hash).toBe(overrideHash)

    // 셀러가 네이버에도 같은 주소로 수정 → 반영 완료, 충돌 해제
    upsertDetails([detail({ po: { productOrderId: 'C1' }, addr: { baseAddress: '서울특별시 마포구 월드컵로 1', detailedAddress: '5층', zipCode: '03900' } })])
    expect(po('C1').address_conflict).toBe(0)
    expect(pii('C1').override_synced).toBe(1)
    expect(pii('C1').override_addr2).toBe('5층')
  })

  it('records status / claim history and cancel requests', () => {
    upsertDetails([detail({ po: { productOrderId: 'H1' } })])
    const s = upsertDetails([
      detail({
        po: { productOrderId: 'H1', claimType: 'CANCEL', claimStatus: 'CANCEL_REQUEST' },
        extra: { currentClaim: { cancel: { claimRequestDate: '2026-11-23T12:00:00.000+09:00', cancelReason: 'INTENT_CHANGED', cancelDetailedReason: '단순 변심' } } }
      })
    ])
    expect(s.newCancelRequestIds).toEqual(['H1'])
    expect(po('H1')).toMatchObject({ claim_reason: 'INTENT_CHANGED', claim_detail: '단순 변심', claim_requested_at: '2026-11-23T03:00:00.000Z' })
    upsertDetails(
      [
        detail({
          po: { productOrderId: 'H1', productOrderStatus: 'CANCELED', claimType: 'CANCEL', claimStatus: 'CANCEL_DONE' },
          extra: { currentClaim: { cancel: { claimRequestDate: '2026-11-23T12:00:00.000+09:00', cancelReason: 'INTENT_CHANGED', cancelCompletedDate: '2026-11-23T13:00:00.000+09:00' } } }
        })
      ],
      { changeInfo: new Map([['H1', { lastChangedType: 'CLAIM_COMPLETED', lastChangedDate: '2026-11-23T13:00:00.000+09:00' }]]) }
    )
    const hist = getDb().prepare(`SELECT kind, text FROM order_history WHERE product_order_id='H1' ORDER BY id`).all() as { kind: string; text: string }[]
    expect(hist.map((h) => h.kind)).toEqual(['status', 'claim', 'status', 'claim'])
    expect(hist[1].text).toContain('취소요청')
    expect(hist[2].text).toBe('상태 변경: 결제완료 → 취소완료')
    expect(po('H1')).toMatchObject({ last_changed_type: 'CLAIM_COMPLETED', claim_completed_at: '2026-11-23T04:00:00.000Z' })
  })

  it('maps delivery and auto-completes tracking fix queue (6-1)', () => {
    upsertDetails([detail({ po: { productOrderId: 'T1', productOrderStatus: 'DELIVERING', placeOrderStatus: 'OK' }, delivery: { deliveryCompany: 'CJGLS', trackingNumber: '111122223333', sendDate: '2026-11-23T15:00:00.000+09:00', deliveryStatus: 'DELIVERING' } })])
    expect(po('T1')).toMatchObject({ tracking_no: '111122223333', delivery_company: 'CJGLS', dispatched_at: '2026-11-23T06:00:00.000Z', dispatch_ymd: '2026-11-23' })
    getDb()
      .prepare(`INSERT INTO tracking_fix_queue(product_order_id, old_tracking, new_tracking, reason, created_at) VALUES ('T1','111122223333','999988887777','재출력','2026-11-23T07:00:00.000Z')`)
      .run()
    const s = upsertDetails([detail({ po: { productOrderId: 'T1', productOrderStatus: 'DELIVERING', placeOrderStatus: 'OK' }, delivery: { deliveryCompany: 'CJGLS', trackingNumber: '999988887777', sendDate: '2026-11-23T15:00:00.000+09:00' } })])
    expect(s.autoFixedTracking).toBe(1)
    const q = getDb().prepare(`SELECT done_at, done_by FROM tracking_fix_queue WHERE product_order_id='T1'`).get() as { done_at: string; done_by: string }
    expect(q.done_by).toBe('auto')
    expect(q.done_at).toBeTruthy()
  })

  it('enqueues wrong tracking once', () => {
    const wrong = () =>
      detail({
        po: { productOrderId: 'W1', productOrderStatus: 'DELIVERING', placeOrderStatus: 'OK' },
        delivery: { deliveryCompany: 'KGB', trackingNumber: '123412341234', sendDate: '2026-11-23T15:00:00.000+09:00', isWrongTrackingNumber: true }
      })
    upsertDetails([wrong()])
    upsertDetails([wrong()])
    const rows = getDb().prepare(`SELECT reason, old_tracking, new_tracking, done_at FROM tracking_fix_queue WHERE product_order_id='W1'`).all()
    expect(rows).toEqual([{ reason: '오류 송장', old_tracking: '123412341234', new_tracking: '', done_at: null }])
    expect(po('W1').is_wrong_tracking).toBe(1)
  })

  it('skips PII when already purged, and sets naver_address_changed flag', () => {
    upsertDetails([detail({ po: { productOrderId: 'P1' } })])
    getDb().prepare(`DELETE FROM order_pii WHERE product_order_id='P1'`).run()
    getDb().prepare(`UPDATE product_orders SET pii_deleted_at='2026-11-24T00:00:00.000Z' WHERE product_order_id='P1'`).run()
    upsertDetails([detail({ po: { productOrderId: 'P1' } })], { addressChanged: new Set(['P1']) })
    expect(pii('P1')).toBeUndefined()
    expect(po('P1').naver_address_changed).toBe(1)
    expect(po('P1').pii_deleted_at).toBe('2026-11-24T00:00:00.000Z')
  })

  it('stripPii removes nested claim addresses', () => {
    const out = stripPii({ a: 1, currentClaim: { return: { collectAddress: { name: 'x' }, returnReason: 'BROKEN' } }, list: [{ shippingAddress: {}, k: 2 }] })
    expect(out).toEqual({ a: 1, currentClaim: { return: { returnReason: 'BROKEN' } }, list: [{ k: 2 }] })
  })
})
