// 주문 내역서 — 신규 필드 저장(수집·DB 변환 백필), 포장별 내역서 데이터·HTML
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { closeDb, getDb, openDb } from '../src/main/db'
import { MIGRATIONS } from '../src/main/db/schema'
import { upsertDetails } from '../src/main/naver/mapper'
import { bundlePackages, getPackageRows, listPackages, loadReadyOrders } from '../src/main/invoice/packages'
import { buildOrderSheetHtml, loadOrderSheets } from '../src/main/invoice/orderSheet'
import type { NaverDetail } from '../src/main/naver/types'

const OUT = path.resolve(__dirname, '..', '.dev', 'test-output')

function detail(orderId: string, po: Record<string, unknown>, order: Record<string, unknown> = {}): NaverDetail {
  return {
    order: { orderId, orderDate: '2026-12-02T08:56:21.000+09:00', paymentDate: '2026-12-02T08:57:00.000+09:00', ordererName: '김주문', ordererTel: '010-4800-1910', ...order },
    productOrder: {
      productOrderStatus: 'PAYED',
      placeOrderStatus: 'OK',
      productId: '7001',
      productName: '우드 필름지 10cmX5M',
      productOption: '사이즈: 고정폭 10cm X 5M',
      productClass: '조합형옵션상품',
      itemNo: '1',
      quantity: 6,
      remainQuantity: 6,
      remainProductAmount: 31200,
      remainPaymentAmount: 31200,
      deliveryFeeAmount: 0,
      shippingFeeType: '무료',
      packageNumber: `PK${orderId}`,
      shippingMemo: '빠른배송 부탁드리며, 파손 주의해 주세요~',
      shippingAddress: { name: '이수취', tel1: '010-4800-1910', tel2: '010-4381-1910', zipCode: '42063', baseAddress: '대구광역시 수성구 만촌동 190-7', detailedAddress: '302호' },
      ...po
    } as NaverDetail['productOrder']
  }
}

describe('order sheet', () => {
  beforeAll(() => {
    openDb(':memory:')
    upsertDetails([
      detail('O1', {
        productOrderId: 'P1',
        sellerProductCode: 'WD168',
        optionManageCode: 'WD168-10',
        deliveryAttributeType: 'TODAY',
        hopeDelivery: { hopeDeliveryYmd: '20261205', hopeDeliveryHm: '1400' }
      }),
      detail('O1', {
        productOrderId: 'P2',
        productName: '실리콘 헤라',
        productOption: '',
        productClass: '추가구성상품',
        itemNo: '9',
        quantity: 1,
        remainQuantity: 1,
        remainProductAmount: 4000,
        remainPaymentAmount: 4000,
        sellerProductCode: 'WD168',
        deliveryAttributeType: 'TODAY'
      }),
      // 같은 받는 분의 다른 주문 (합포장) — 선결제 배송비
      detail('O2', { productOrderId: 'P3', productId: '7002', productName: 'LX 수성 프라이머 1kg', productOption: '', productClass: '단일상품', quantity: 1, remainQuantity: 1, remainProductAmount: 17000, remainPaymentAmount: 17000, deliveryFeeAmount: 3000, shippingFeeType: '선결제', deliveryAttributeType: 'NORMAL' })
    ])
  })

  it('stores seller code, hope delivery, delivery attribute from the API response', () => {
    const r = getDb().prepare(`SELECT seller_product_code, hope_delivery_ymd, hope_delivery_hm, delivery_attribute_type FROM product_orders WHERE product_order_id = 'P1'`).get()
    expect(r).toEqual({ seller_product_code: 'WD168', hope_delivery_ymd: '2026-12-05', hope_delivery_hm: '14:00', delivery_attribute_type: 'TODAY' })
    const r3 = getDb().prepare(`SELECT hope_delivery_ymd, hope_delivery_hm FROM product_orders WHERE product_order_id = 'P3'`).get()
    expect(r3).toEqual({ hope_delivery_ymd: null, hope_delivery_hm: null })
  })

  it('builds one sheet per package with fee on top, addon mark and totals', () => {
    loadReadyOrders()
    const nos = listPackages(false).rows.map((r) => r.packageNo)
    expect(nos).toHaveLength(2)
    const { packageNo } = bundlePackages(nos)
    const [s] = loadOrderSheets(getPackageRows([packageNo]))
    expect(s.orderIds).toEqual(['O1', 'O2'])
    expect(s.ordererName).toBe('김주문')
    expect(s.fee).toBe('선결제 3,000원')
    expect(s.hopeDelivery).toBe('2026-12-05 14:00')
    expect(s.attributes).toEqual(['오늘출발'])
    expect(s.address).toBe('대구광역시 수성구 만촌동 190-7 302호')
    expect(s.lines.map((l) => [l.level, l.code, l.quantity, l.amount])).toEqual([
      ['option', 'WD168-10', 6, 31200],
      ['addon', 'WD168', 1, 4000],
      ['single', null, 1, 17000]
    ])
    expect(s.totalQty).toBe(8)
    expect(s.totalAmount).toBe(52200)

    const html = buildOrderSheetHtml([s, { ...s, packageNo: 'X', orderIds: ['O9'], fee: '무료배송', attributes: [], hopeDelivery: null, memo: '' }], {
      storeName: 'ecofilm92',
      thanksMessage: '고객님, 대단히 감사합니다.',
      now: new Date('2026-12-02T00:20:23.000Z')
    })
    fs.mkdirSync(OUT, { recursive: true })
    fs.writeFileSync(path.join(OUT, 'order-sheet.html'), html)
    expect((html.match(/class="page osheet"/g) ?? []).length).toBe(2)
    expect(html).toContain('주문 내역서')
    expect(html).toContain('스마트스토어(ecofilm92)')
    expect(html).toContain('(1 / 2) 이수취님')
    expect(html).toContain('출력 2026-12-02 09:20')
    expect(html).toContain('<span class="bundle">합 2</span>')
    expect(html).toContain('ㄴ(추가상품) 실리콘 헤라')
    expect(html).toContain('<span class="q multi">6</span>')
    expect(html).toContain('<span class="q">1</span>')
    expect(html).toContain('오늘출발 · 희망일 2026-12-05 14:00')
    expect(html).toContain('총 3종류 / 8개')
    expect(html).toContain('합계 52,200원')
    expect(html).toContain('배송메시지 없음')
    expect(html).toContain('<td class="fee" colspan="5">무료배송</td>')
    // 품목 줄에는 배송비 칸이 없다
    expect(html).not.toContain('배송부담')
  })

  it('migration v4 backfills new columns from stored raw_json', () => {
    closeDb()
    fs.mkdirSync(OUT, { recursive: true })
    const file = path.join(OUT, 'migrate-v4.db')
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true })
    const d = new Database(file)
    for (const m of MIGRATIONS.filter((x) => x.version <= 3)) d.exec(m.sql)
    d.pragma('user_version = 3')
    const raw = (po: Record<string, unknown>) => JSON.stringify({ order: { orderId: 'O' }, productOrder: po })
    const ins = d.prepare(`INSERT INTO product_orders(product_order_id, order_id, status, first_seen_at, synced_at, raw_json) VALUES(?, 'O', 'PAYED', 'x', 'x', ?)`)
    ins.run('A', raw({ sellerProductCode: 'SP1', hopeDelivery: { hopeDeliveryYmd: '20261224', hopeDeliveryHm: '0930' }, deliveryAttributeType: 'HOPE' }))
    ins.run('B', raw({ sellerProductCode: '', deliveryAttributeType: 'NORMAL' }))
    ins.run('C', 'not json')
    d.close()
    openDb(file)
    const rows = getDb().prepare(`SELECT product_order_id id, seller_product_code c, hope_delivery_ymd y, hope_delivery_hm h, delivery_attribute_type t FROM v_orders ORDER BY id`).all()
    expect(rows).toEqual([
      { id: 'A', c: 'SP1', y: '2026-12-24', h: '09:30', t: 'HOPE' },
      { id: 'B', c: null, y: null, h: null, t: 'NORMAL' },
      { id: 'C', c: null, y: null, h: null, t: null }
    ])
    closeDb()
  })
})
