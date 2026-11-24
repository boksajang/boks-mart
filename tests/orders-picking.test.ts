import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb, openDb } from '../src/main/db'
import { buildPickingData, loadPickingSources, renderPickingHtml } from '../src/main/orders/picking'
import { insertPackage, insertPo, resetOrders } from './orders-fixtures'

describe('피킹 리스트 (11-2)', () => {
  beforeAll(() => {
    openDb(':memory:')
  })
  beforeEach(() => {
    resetOrders()
    const db = getDb()
    const ins = db.prepare(`INSERT INTO items(item_key, level, parent_key, naver_name, display_name, pick_order, created_at) VALUES(?,?,?,?,?,?, '2026-01-01')`)
    ins.run('P:1', 'product', null, '네이버 컵', '머그컵', 2)
    ins.run('O:1:a', 'option', 'P:1', '블랙', null, 2)
    ins.run('O:1:b', 'option', 'P:1', '화이트', null, 1)
    ins.run('P:2', 'product', null, '네이버 수건', '수건', 1)
    ins.run('A:1:x', 'addon', 'P:1', '선물 포장', null, null)
  })

  function fixture(): string[] {
    insertPo({ id: 'a', order: 'O1', place: 'OK', productId: '1', itemKey: 'O:1:a', level: 'option', option: '블랙', name: '네이버 컵', qty: 2 })
    insertPo({ id: 'b', order: 'O1', place: 'OK', productId: '1', itemKey: 'O:1:b', level: 'option', option: '화이트', name: '네이버 컵', qty: 1 })
    insertPo({ id: 'c', order: 'O2', place: 'OK', productId: '1', itemKey: 'O:1:a', level: 'option', option: '블랙', name: '네이버 컵', qty: 3 })
    insertPo({ id: 'd', order: 'O2', place: 'OK', productId: '2', itemKey: 'P:2', level: 'single', name: '네이버 수건', qty: 4 })
    insertPo({ id: 'e', order: 'O3', place: 'OK', productId: '1', itemKey: 'A:1:x', level: 'addon', name: '선물 포장', qty: 1 })
    insertPo({ id: 'f', order: 'O4', productId: '2', itemKey: 'P:2', name: '네이버 수건', qty: 9, claimType: 'CANCEL', claimStatus: 'CANCEL_REQUEST' })
    insertPackage('261124-001', ['a', 'b'], { boxQty: 2 })
    return ['a', 'b', 'c', 'd', 'e', 'f']
  }

  it('groups by product with option rows, subtotals, addons and excludes cancel requests', () => {
    const data = buildPickingData(loadPickingSources(fixture()), 'pickOrder')
    expect(data.excludedCancel).toBe(1)
    expect(data.totalQty).toBe(11)
    expect(data.orderCount).toBe(3)
    // 포장 1개(박스 2) + 포장 안 된 주문 O2, O3
    expect(data.packageCount).toBe(3)
    expect(data.boxCount).toBe(4)
    // 피킹 순서: 수건(1) → 머그컵(2)
    expect(data.groups.map((g) => g.name)).toEqual(['수건', '머그컵'])
    const cup = data.groups[1]
    expect(cup.single).toBe(false)
    expect(cup.total).toBe(6)
    expect(cup.lines.map((l) => [l.option, l.quantity])).toEqual([
      ['화이트', 1],
      ['블랙', 5]
    ])
    expect(data.groups[0].single).toBe(true)
    expect(data.addons).toEqual([expect.objectContaining({ name: '선물 포장', quantity: 1, remark: '머그컵' })])
  })

  it('sorts by quantity and by name', () => {
    const src = loadPickingSources(fixture())
    expect(buildPickingData(src, 'quantity').groups.map((g) => g.name)).toEqual(['머그컵', '수건'])
    expect(buildPickingData(src, 'quantity').groups[0].lines.map((l) => l.option)).toEqual(['블랙', '화이트'])
    expect(buildPickingData(src, 'displayName').groups.map((g) => g.name)).toEqual(['머그컵', '수건'])
  })

  it('renders escaped HTML with header, checkbox column and signature box', () => {
    insertPo({ id: 'z', order: 'O9', place: 'OK', productId: '9', name: '<script>컵</script>', qty: 1 })
    const html = renderPickingHtml(buildPickingData(loadPickingSources(['z']), 'pickOrder'), new Date('2026-11-24T01:00:00.000Z'))
    expect(html).toContain('피킹 리스트')
    expect(html).toContain('2026-11-24 10:00')
    expect(html).toContain('확인자 서명')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>')
  })
})
