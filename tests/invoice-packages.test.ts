// 송장 만들기 — 포장 생성·번호, 합포장, 물품명 규칙, 택배 엑셀(xlsx/xls/csv) 생성, 주문 내역서 묶음 단위
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { getDb, nowIso, openDb } from '../src/main/db'
import { getSettings, updateSettings } from '../src/main/services/config'
import { stampTokens } from '../src/shared/format'
import { bundleAllCandidates, bundlePackages, getPackageRows, listPackages, loadReadyOrders, nextPackageNo, sheetPackageRows, unbundlePackages, updatePackages } from '../src/main/invoice/packages'
import { contentsSummary, packageLabelName, remoteArea, type LineSource } from '../src/main/invoice/rules'
import type { LabelMulti, LabelQty, LabelRule } from '../src/shared/settings'
import { getTemplate, listTemplates, saveTemplate, deleteTemplate, duplicateTemplate } from '../src/main/invoice/templates'
import { buildExportTable, writeExportBuffer } from '../src/main/invoice/exportExcel'
import { makeExportFileName } from '../src/shared/format'
import { parseResultBuffer } from '../src/main/invoice/resultFile'

const OUT = path.resolve(__dirname, '..', '.dev', 'test-output')

interface PoSeed {
  po: string
  order: string
  name?: string
  tel?: string
  addr1?: string
  addr2?: string
  zip?: string
  memo?: string | null
  product?: string
  productId?: string
  option?: string | null
  level?: 'single' | 'option' | 'addon'
  qty?: number
  status?: string
  placeOrder?: string
  claim?: string | null
}

function seed(o: PoSeed): void {
  const db = getDb()
  const now = nowIso()
  const pid = o.productId ?? '100'
  const level = o.level ?? (o.option ? 'option' : 'single')
  const itemKey = level === 'option' ? `O:${pid}:${o.option}` : level === 'addon' ? `A:${pid}:${o.product}` : `P:${pid}`
  db.prepare(
    `INSERT INTO product_orders(product_order_id, order_id, status, place_order_status, claim_status, quantity, payment_amount, first_seen_at, synced_at, payment_at,
       product_id, item_key, item_level, product_name, option_name)
     VALUES(?, ?, ?, ?, ?, ?, 10000, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(o.po, o.order, o.status ?? 'PAYED', o.placeOrder ?? 'OK', o.claim ?? null, o.qty ?? 1, now, now, now, pid, itemKey, level, o.product ?? '기본상품', o.option ?? null)
  db.prepare(`INSERT INTO order_pii(product_order_id, receiver_name, receiver_tel1, zip, addr1, addr2, delivery_memo) VALUES(?, ?, ?, ?, ?, ?, ?)`).run(
    o.po,
    o.name ?? '홍길동',
    o.tel ?? '010-1111-2222',
    o.zip ?? '06236',
    o.addr1 ?? '서울특별시 강남구 테헤란로 1',
    o.addr2 ?? '101호',
    o.memo === undefined ? '문 앞에 놓아 주세요' : o.memo
  )
}

function item(key: string, level: string, name: string, opts: { display?: string; label?: string; parent?: string } = {}): void {
  getDb()
    .prepare(`INSERT OR REPLACE INTO items(item_key, level, parent_key, naver_name, display_name, label_name, created_at) VALUES(?, ?, ?, ?, ?, ?, ?)`)
    .run(key, level, opts.parent ?? null, name, opts.display ?? null, opts.label ?? null, nowIso())
}

describe('invoice packages', () => {
  beforeAll(() => {
    openDb(':memory:')
    fs.mkdirSync(OUT, { recursive: true })
    updateSettings({ shipping: { fare: 3500, fareType: '신용', boxQty: 1 } })
    item('P:100', 'product', '네이버 긴 상품명 수건 세트', { display: '수건' })
    item('O:100:블루', 'option', '블루', { parent: 'P:100' })
    item('P:200', 'product', '머그컵 대용량', { display: '머그컵', label: '주방용품' })
    // 주문 A (2건: 옵션 + 추가상품), 주문 B (같은 주소 → 합포장 후보), 주문 C (다른 주소), 주문 D (취소요청)
    seed({ po: 'A1', order: 'OA', product: '네이버 긴 상품명 수건 세트', productId: '100', option: '블루', qty: 2 })
    seed({ po: 'A2', order: 'OA', product: '포장 리본', productId: '100', level: 'addon', qty: 1 })
    seed({ po: 'B1', order: 'OB', product: '머그컵 대용량', productId: '200', addr1: '서울특별시 강남구 테헤란로 1 ', addr2: '101 호', memo: '경비실에 맡겨 주세요' })
    seed({ po: 'C1', order: 'OC', name: '김철수', tel: '010-3333-4444', zip: '63100', addr1: '제주특별자치도 제주시 첨단로 1', addr2: '', product: '머그컵 대용량', productId: '200' })
    seed({ po: 'D1', order: 'OD', claim: 'CANCEL_REQUEST' })
    seed({ po: 'N1', order: 'ON', placeOrder: 'NOT_YET' })
  })

  it('numbers packages YYMMDD-NNN sequentially (KST date)', () => {
    const ymd = stampTokens().YYMMDD
    const a = getDb().transaction(() => nextPackageNo())()
    const b = getDb().transaction(() => nextPackageNo())()
    expect(a).toMatch(new RegExp(`^${ymd}-\\d{3}$`))
    expect(Number(b.slice(7))).toBe(Number(a.slice(7)) + 1)
  })

  it('loads READY orders one package per order, excludes cancel requests', () => {
    const r = loadReadyOrders()
    expect(r.created).toBe(3)
    const list = listPackages(false)
    expect(list.rows).toHaveLength(3)
    expect(list.excludedCancel).toBe(1)
    const a = list.rows.find((x) => x.orderIds[0] === 'OA')!
    expect(a.productOrderIds).toEqual(['A1', 'A2'])
    expect(a.lines.map((l) => l.text)).toEqual(['수건 블루 ×2', '↳ 포장 리본 ×1'])
    expect(a.totalQty).toBe(3)
    expect(a.boxQty).toBe(1)
    expect(a.fare).toBe(3500)
    expect(a.fareType).toBe('신용')
    expect(a.deliveryMemo).toBe('문 앞에 놓아 주세요')
    // 같은 수취인·연락처·주소(공백 차이 무시) → 후보
    const b = list.rows.find((x) => x.orderIds[0] === 'OB')!
    expect(a.candidateCount).toBe(1)
    expect(b.candidateCount).toBe(1)
    expect(a.bundleKey).toBe(b.bundleKey)
    const c = list.rows.find((x) => x.orderIds[0] === 'OC')!
    expect(c.warnings).toContain('remote')
    expect(c.labelName).toBe('주방용품')
    expect(list.candidateGroups).toBe(1)
    // 다시 불러와도 중복 생성 안 함
    expect(loadReadyOrders().created).toBe(0)
  })

  it('label name rule: item label → product label → settings rule, 외 n건, length cut', () => {
    const L = (ls: LineSource[], labelRule: LabelRule, labelFixedText: string, labelMaxLength: number, labelMulti: LabelMulti = 'suffix', labelQty: LabelQty = 'none', labelSeparator = ' / ') =>
      packageLabelName(ls, { labelRule, labelFixedText, labelMaxLength, labelMulti, labelQty, labelSeparator })
    const base: LineSource = { productOrderId: '1', orderId: 'o', level: 'option', productName: '네이버 상품명', display: '수건', option: '블루', quantity: 1, itemLabel: null }
    expect(L([base], 'displayName', '생활용품', 30)).toBe('수건')
    expect(L([base], 'productName', '생활용품', 30)).toBe('네이버 상품명')
    expect(L([base], 'displayNameOption', '생활용품', 30)).toBe('수건 블루')
    expect(L([base], 'fixed', '생활용품', 30)).toBe('생활용품')
    expect(L([{ ...base, itemLabel: '타월' }], 'fixed', '생활용품', 30)).toBe('타월')
    const two = [base, { ...base, productOrderId: '2', display: '머그컵', option: null }]
    expect(L(two, 'displayName', '', 30)).toBe('수건 외 1건')
    expect(L(two, 'displayName', '', 6)).toBe('수 외 1건'.slice(0, 6))
    expect(Array.from(L([{ ...base, display: '아주아주아주긴상품이름입니다' }], 'displayName', '', 8)).length).toBe(8)
    // 여러 품목 방식
    const three = [...two, { ...base, productOrderId: '3', display: '칫솔 세트상품', option: null }]
    expect(L(three, 'displayName', '', 30, 'suffix')).toBe('수건 외 2건')
    expect(L(three, 'displayName', '', 30, 'join')).toBe('수건 / 머그컵 / 칫솔 세트상품')
    expect(L(three, 'displayName', '', 13, 'join')).toBe('수건 / 머그컵 외 1건')
    expect(L(three, 'displayName', '', 12, 'join')).toBe('수건 외 2건')
    expect(L(three, 'displayName', '', 30, 'newline')).toBe('수건\n머그컵\n칫솔 세트상품')
    expect(L(three, 'displayName', '', 2, 'newline')).toBe('수건\n머그\n칫솔')
    // 한 품목·고정 문구는 방식과 상관없이 그대로
    expect(L([base], 'displayName', '', 30, 'newline')).toBe('수건')
    expect(L(three, 'fixed', '생활용품', 30, 'join')).toBe('생활용품')
    // 품명에 수량 표기 — 이름이 같은 품목은 수량 합산
    const opts = [
      { ...base, quantity: 2 },
      { ...base, productOrderId: '2', option: '레드', quantity: 1 },
      { ...base, productOrderId: '3', display: '텀블러', option: null, quantity: 3 }
    ]
    expect(L(opts, 'displayNameOption', '', 40, 'join', 'bracket')).toBe('수건 블루 [2] / 수건 레드 [1] / 텀블러 [3]')
    expect(L(opts, 'displayNameOption', '', 30, 'join', 'bracket')).toBe('수건 블루 [2] / 수건 레드 [1] 외 1건')
    expect(L(opts, 'displayName', '', 30, 'join', 'times')).toBe('수건 x 3 / 텀블러 x 3')
    expect(L(opts, 'displayNameOption', '', 30, 'newline', 'dash')).toBe('수건 블루 - 2\n수건 레드 - 1\n텀블러 - 3')
    expect(L(opts, 'displayNameOption', '', 30, 'suffix', 'bracket')).toBe('수건 블루 [2] 외 2건')
    expect(L(opts, 'displayNameOption', '', 30, 'suffix', 'none')).toBe('수건 블루 외 2건')
    expect(L([{ ...base, quantity: 4 }], 'displayName', '', 30, 'suffix', 'times')).toBe('수건 x 4')
    // 글자수가 모자라면 품명을 줄이고 수량 표기는 남김
    expect(L([{ ...base, display: '아주아주긴상품이름', quantity: 12 }], 'displayName', '', 8, 'suffix', 'bracket')).toBe('아주아 [12]')
    expect(L(opts, 'displayNameOption', '', 6, 'newline', 'times')).toBe('수건 x 2\n수건 x 1\n텀블 x 3')
    // 사용자 구분자 — 앞뒤 공백 그대로, 비우면 ' / ', 줄바꿈 문자는 공백으로
    expect(L(opts, 'displayNameOption', '', 40, 'join', 'none', ' | ')).toBe('수건 블루 | 수건 레드 | 텀블러')
    expect(L(opts, 'displayNameOption', '', 40, 'join', 'times', ' ')).toBe('수건 블루 x 2 수건 레드 x 1 텀블러 x 3')
    expect(L(opts, 'displayNameOption', '', 40, 'join', 'none', ',')).toBe('수건 블루,수건 레드,텀블러')
    expect(L(opts, 'displayNameOption', '', 40, 'join', 'none', '')).toBe('수건 블루 / 수건 레드 / 텀블러')
    expect(L(opts, 'displayNameOption', '', 40, 'join', 'none', '\n')).toBe('수건 블루 수건 레드 텀블러')
    expect(L(opts, 'displayNameOption', '', 18, 'join', 'none', ' | ')).toBe('수건 블루 | 수건 레드 외 1건')
    // 고정 문구에는 수량 표기 없음
    expect(L(opts, 'fixed', '생활용품', 30, 'join', 'bracket')).toBe('생활용품')
    expect(contentsSummary(['a', 'b', 'c', 'd', 'e'])).toBe('a\nb\n외 3건')
    expect(remoteArea('63100')).toBe('제주')
    expect(remoteArea('40240')).toBe('경북 울릉군')
    expect(remoteArea('06236')).toBeNull()
  })

  it('bundles candidates (keeps first number, box 1, default fare) and unbundles', () => {
    const before = listPackages(false).rows
    const a = before.find((x) => x.orderIds[0] === 'OA')!
    const b = before.find((x) => x.orderIds[0] === 'OB')!
    updatePackages([a.packageNo], { boxQty: 3, fare: 9000 })
    const r = bundleAllCandidates()
    expect(r).toEqual({ groups: 1, merged: 1 })
    const after = listPackages(false).rows
    expect(after).toHaveLength(2)
    const m = after.find((x) => x.packageNo === a.packageNo)!
    expect(m.bundled).toBe(true)
    expect(m.orderIds).toEqual(['OA', 'OB'])
    expect(m.boxQty).toBe(1)
    expect(m.fare).toBe(3500)
    expect(m.deliveryMemo).toBe('문 앞에 놓아 주세요 / 경비실에 맡겨 주세요')
    expect(m.labelName).toBe('수건 외 2건')
    // 폐기된 포장은 목록에 없음
    expect(after.find((x) => x.packageNo === b.packageNo)).toBeUndefined()

    const u = unbundlePackages([m.packageNo])
    expect(u.created).toBe(1)
    const rows = listPackages(false).rows
    expect(rows).toHaveLength(3)
    const first = rows.find((x) => x.packageNo === a.packageNo)!
    expect(first.orderIds).toEqual(['OA'])
    expect(first.bundled).toBe(false)
    const newB = rows.find((x) => x.orderIds[0] === 'OB')!
    expect(newB.packageNo).not.toBe(b.packageNo)

    // 선택 묶기
    const sel = bundlePackages([newB.packageNo, first.packageNo])
    expect(sel.packageNo).toBe(first.packageNo)
    expect(() => bundlePackages([first.packageNo])).toThrow()
  })

  it('validates inline edits and overrides', () => {
    const row = listPackages(false).rows[0]
    expect(() => updatePackages([row.packageNo], { boxQty: 0 })).toThrow()
    expect(() => updatePackages([row.packageNo], { boxQty: 100 })).toThrow()
    updatePackages([row.packageNo], { labelName: '직접 입력 물품', deliveryMemo: '송장용 메모' })
    const r2 = getPackageRows([row.packageNo])[0]
    expect(r2.labelName).toBe('직접 입력 물품')
    expect(r2.labelOverridden).toBe(true)
    expect(r2.deliveryMemo).toBe('송장용 메모')
    updatePackages([row.packageNo], { labelName: '', deliveryMemo: null })
    const r3 = getPackageRows([row.packageNo])[0]
    expect(r3.labelOverridden).toBe(false)
    expect(r3.memoOverridden).toBe(false)
  })

  it('seeds presets (로젠 default) and manages templates', () => {
    const list = listTemplates()
    expect(list.filter((t) => t.isPreset).map((t) => t.carrier)).toEqual(['LOGEN', 'CJ', 'LOTTE', 'HANJIN', 'EPOST'])
    const logen = list.find((t) => t.carrier === 'LOGEN')!
    expect(getSettings().export.defaultTemplateId).toBe(logen.id)
    expect(logen.needsSampleCheck).toBe(false)
    expect(list.find((t) => t.carrier === 'CJ')!.needsSampleCheck).toBe(true)
    // 로젠 프로그램 '주문등록' 항목 순서 — 고유번호는 '주문번호' 열
    expect(logen.columns.map((c) => c.title)).toEqual([
      '내품수량', '수하인이름', '수하인주소', '수하인상세주소', '수하인전화', '수하인휴대폰', '박스수량', '택배운임', '운임구분', '물품명',
      '물품옵션', '추가옵션', '배송메시지', '주문번호', '송하인이름', '송하인주소', '송하인상세주소', '송하인전화', '송하인휴대폰'
    ])
    expect(() => deleteTemplate(logen.id)).toThrow()
    const dup = duplicateTemplate(logen.id)
    expect(dup.isPreset).toBe(false)
    expect(dup.name).toBe('로젠 복사본')
    deleteTemplate(dup.id)
    expect(listTemplates().find((t) => t.id === dup.id)).toBeUndefined()
  })

  it('writes xlsx / xls / csv with Korean intact (round-trip via SheetJS)', async () => {
    const rows = listPackages(false).rows
    const s = getSettings()
    const logen = getTemplate(null)
    const table = buildExportTable(logen, rows, s)
    expect(table.header?.[13]).toBe('주문번호')
    expect(table.rows[0][13]).toMatch(/^\d{6}-\d{3}$/)

    for (const fileType of ['xlsx', 'xls', 'csv'] as const) {
      const buf = await writeExportBuffer(table, fileType)
      const file = path.join(OUT, `${makeExportFileName('{택배사}_테스트', logen)}.${fileType}`)
      fs.writeFileSync(file, buf)
      if (fileType === 'csv') expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
      const grid = parseResultBuffer(fs.readFileSync(file), fileType)
      expect(grid.rows[0]).toEqual(table.header)
      expect(grid.rows[1][1]).toBe(rows[0].receiverName)
      expect(grid.rows[1][2]).toContain('서울특별시')
      expect(grid.rows[1][4]).toBe('010-1111-2222')
      expect(grid.rows[1][8]).toBe('신용')
    }

    // 상품주문번호 직접 기입 + 운임구분 변환 + 고정값 + 제목 없음
    const custom = saveTemplate({
      name: '테스트 양식',
      carrier: 'CJ',
      fileType: 'csv',
      headerRow: false,
      keyMode: 'productOrders',
      keySeparator: ';',
      columns: [
        { title: '키', field: 'key' },
        { title: '운임', field: 'fareType' },
        { title: '예약', field: 'fixed', fixed: '0' },
        { title: '보내는 분', field: 'senderName' }
      ],
      fareTypeMap: { 신용: '03', 선불: '01', 착불: '02' }
    })
    const bundled = rows.find((r) => r.productOrderIds.length > 2)!
    const t2 = buildExportTable(custom, [bundled], s)
    expect(t2.header).toBeNull()
    // 여러 상품주문이 묶여도 맨 위 상품주문번호 1개만 (택배사 칸 길이 제한)
    expect(t2.rows[0]).toEqual([bundled.productOrderIds[0], '03', '0', ''])
    // 주문번호 항목도 맨 위 1개만
    const multiOrder = rows.find((r) => r.orderIds.length > 1)!
    const t3 = buildExportTable({ ...custom, columns: [{ title: '주문번호', field: 'orderIds' }] }, [multiOrder], s)
    expect(t3.rows[0]).toEqual([multiOrder.orderIds[0]])
    updateSettings({ shipping: { sender: { include: true, name: '복스마트', tel: '02-000-0000', address: '서울' } } })
    expect(buildExportTable(custom, [bundled], getSettings()).rows[0][3]).toBe('복스마트')
  })

  it('builds file names from pattern tokens (NFC)', () => {
    const t = getTemplate(null)
    const d = new Date('2026-11-24T01:05:00.000Z')
    expect(makeExportFileName('{택배사}_{YYMMDD}_{HHmm}', t, d)).toBe('로젠_261124_1005')
    expect(makeExportFileName('{양식}-{YYYY}{MM}{DD}', t, d)).toBe('로젠-20261124')
    expect(makeExportFileName('a/b:{택배사}', t, d)).toBe('a_b_로젠')
    const nfd = '택배'.normalize('NFD')
    expect(makeExportFileName(nfd, t, d)).toBe('택배'.normalize('NFC'))
  })

  it('order sheet units: existing package as is, otherwise one per order (whole order, no canceled items)', () => {
    const rows = listPackages(false).rows
    const bundled = rows.find((r) => r.orderIds.length > 1)!
    // 합포장된 포장의 상품주문 하나만 골라도 포장 전체
    const one = sheetPackageRows([bundled.productOrderIds[bundled.productOrderIds.length - 1]])
    expect(one.rows).toHaveLength(1)
    expect(one.rows[0].packageNo).toBe(bundled.packageNo)
    expect(one.rows[0].productOrderIds).toEqual(bundled.productOrderIds)

    // 포장 전 주문 — 주문번호 단위, 같은 주문의 다른 상품주문도 함께, 취소완료 상품주문은 뺌
    seed({ po: 'SH-1', order: 'SH-ORD', product: '수건', name: '김시트' })
    seed({ po: 'SH-2', order: 'SH-ORD', product: '컵', name: '김시트' })
    seed({ po: 'SH-3', order: 'SH-ORD', product: '취소된 상품', name: '김시트', status: 'CANCELED' })
    seed({ po: 'SH-C', order: 'SH-CANCEL', name: '이취소', claim: 'CANCEL_REQUEST' })
    const r = sheetPackageRows(['SH-2', bundled.productOrderIds[0], 'SH-C'])
    expect(r.excludedCancel).toBe(1)
    expect(r.rows.map((x) => x.packageNo)).toEqual(['', bundled.packageNo]) // 요청 순서
    expect(r.rows[0].orderIds).toEqual(['SH-ORD'])
    expect(r.rows[0].productOrderIds).toEqual(['SH-1', 'SH-2'])
    expect(r.rows[0].receiverName).toBe('김시트')
    expect(sheetPackageRows([])).toEqual({ rows: [], excludedCancel: 0 })
    expect(sheetPackageRows(['없는번호']).rows).toEqual([])
  })
})
