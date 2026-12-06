// 상세 응답 → product_orders / order_pii / items upsert
// - 개인정보는 order_pii에만, raw_json에서는 제거
// - 앱에서 바꾼 배송지(override_*)는 덮어쓰지 않음, 4-1 동기화 충돌 판정
// - 6-1 송장 수정 대기 목록 자동 완료·오류 송장 자동 추가
import { getDb, nowIso } from '../db'
import { addOrderHistory } from '../services/jobs'
import { CLAIM_REASON, CLAIM_STATUS, PRODUCT_ORDER_STATUS } from '@shared/constants'
import { addressFieldsHash, bundleAddressHash } from '../services/addressHash'
import type { AddressFields } from '@shared/ipc/orders'
import { actualFee, estimateFee } from './fees'
import { getSettings } from '../services/config'
import { assertNaverReadAllowed } from '../services/testMode'
import type { ChangeInfo, NaverClaimContent, NaverDetail, NaverProductOrder } from './types'

// ── 공용 도우미 ────────────────────────────────────────────

export function toIso(v: string | null | undefined): string | null {
  if (!v) return null
  const t = new Date(v).getTime()
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : null)

/** 'yyyymmdd' → 'yyyy-mm-dd', 'HHmm' → 'HH:mm' (자리수가 맞지 않으면 null) */
function splitDigits(v: unknown, sizes: number[], sep: string): string | null {
  const s = str(v)
  const total = sizes.reduce((a, b) => a + b, 0)
  if (!s || !new RegExp(`^\\d{${total}}$`).test(s)) return null
  let i = 0
  return sizes.map((n) => s.slice(i, (i += n))).join(sep)
}

/** raw_json에서 지울 개인정보 키 (어느 깊이에 있든 제거) */
const PII_KEYS = new Set([
  'shippingAddress',
  'takingAddress',
  'collectAddress',
  'returnReceiveAddress',
  'reDeliveryAddress',
  'shippingMemo',
  'ordererName',
  'ordererTel',
  'ordererId',
  'ordererNo',
  'individualCustomUniqueCode',
  'oneTimeIndividualCustomsCode',
  'oneTimeCertificationNo',
  'pickupLocationContent',
  'entryMethodContent',
  'latitude',
  'longitude',
  'buildingManagementNo'
])

export function stripPii<T>(v: T): T {
  if (Array.isArray(v)) return v.map((x) => stripPii(x)) as unknown as T
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (PII_KEYS.has(k)) continue
      out[k] = stripPii(val)
    }
    return out as T
  }
  return v
}

export type ItemLevel = 'single' | 'option' | 'addon'

/** 8장 품목 키: 상품 P:{productId}, 옵션 O:{productId}:{itemNo|옵션명}, 추가상품 A:{productId}:{itemNo|이름} */
export function itemKeyOf(po: Pick<NaverProductOrder, 'productId' | 'itemNo' | 'productClass' | 'productOption' | 'productName'>): {
  itemKey: string
  level: ItemLevel
  productKey: string
} {
  const productId = str(po.productId) ?? 'UNKNOWN'
  const productKey = `P:${productId}`
  const itemNo = str(po.itemNo)
  const option = (po.productOption ?? '').trim()
  if ((po.productClass ?? '').includes('추가')) {
    return { itemKey: `A:${productId}:${itemNo ?? (option || (po.productName ?? '').trim())}`, level: 'addon', productKey }
  }
  if (option) return { itemKey: `O:${productId}:${itemNo ?? option}`, level: 'option', productKey }
  return { itemKey: productKey, level: 'single', productKey }
}

function claimOf(d: NaverDetail): { requestedAt: string | null; reason: string | null; detail: string | null; completedAt: string | null } {
  const po = d.productOrder
  const type = po.claimType ?? ''
  const cur = d.currentClaim ?? {}
  let c: NaverClaimContent | null | undefined = null
  if (type === 'CANCEL' || type === 'ADMIN_CANCEL') c = cur.cancel ?? d.cancel
  else if (type === 'RETURN') c = cur.return ?? d.return
  else if (type === 'EXCHANGE') c = cur.exchange ?? d.exchange
  if (!c && type) {
    // currentClaim에 없으면(완료된 클레임) 완료 목록에서 같은 클레임 번호 또는 같은 종류의 마지막 항목
    const done = d.completedClaims ?? []
    const hit = done.find((x) => po.claimId && x.claimId === po.claimId) ?? [...done].reverse().find((x) => x.claimType === type)
    if (hit) {
      return {
        requestedAt: toIso(hit.claimRequestDate),
        reason: str(hit.claimRequestReason),
        detail: str(hit.claimRequestDetailContent),
        completedAt: toIso(hit.claimCompleteOperationDate)
      }
    }
  }
  if (!c) return { requestedAt: null, reason: null, detail: null, completedAt: null }
  return {
    requestedAt: toIso(c.claimRequestDate),
    reason: str(c.cancelReason) ?? str(c.returnReason) ?? str(c.exchangeReason) ?? str(c.claimRequestReason),
    detail: str(c.cancelDetailedReason) ?? str(c.returnDetailedReason) ?? str(c.exchangeDetailedReason) ?? str(c.claimRequestDetailContent),
    completedAt: toIso(c.cancelCompletedDate) ?? toIso(c.returnCompletedDate) ?? toIso(c.claimCompleteOperationDate as string | null | undefined)
  }
}

const statusLabel = (s: string | null | undefined) => (s ? (PRODUCT_ORDER_STATUS[s] ?? s) : '없음')
const claimLabel = (s: string | null | undefined) => (s ? (CLAIM_STATUS[s] ?? s) : '')

// ── upsert ───────────────────────────────────────────────

export interface UpsertOptions {
  /** 변경 목록에서 얻은 건별 정보 (lastChangedType 등) */
  changeInfo?: Map<string, ChangeInfo>
  /** 발주확인 응답 등에서 배송지 변경이 확인된 건 */
  addressChanged?: Set<string>
}

export interface UpsertSummary {
  processed: number
  inserted: number
  /** 신규 + 의미 있는 변경(상태·클레임·송장·금액·주소 등)이 있었던 건 */
  changed: number
  newOrderIds: string[]
  newCancelRequestIds: string[]
  addressConflictIds: string[]
  autoFixedTracking: number
}

interface ExistingPo {
  status: string
  place_order_status: string | null
  claim_type: string | null
  claim_status: string | null
  claim_requested_at: string | null
  claim_reason: string | null
  claim_detail: string | null
  claim_completed_at: string | null
  tracking_no: string | null
  delivery_status: string | null
  payment_amount: number
  fee_actual: number | null
  quantity: number
  dispatch_due_at: string | null
  delay_reason: string | null
  delay_detail: string | null
  delay_due_at: string | null
  last_changed_at: string | null
  last_changed_type: string | null
  address_conflict: number
  naver_address_changed: number
  pii_deleted_at: string | null
}

interface ExistingPii {
  receiver_name: string | null
  receiver_tel1: string | null
  receiver_tel2: string | null
  zip: string | null
  addr1: string | null
  addr2: string | null
  delivery_memo: string | null
  override_receiver_name: string | null
  override_tel1: string | null
  override_tel2: string | null
  override_zip: string | null
  override_addr1: string | null
  override_addr2: string | null
  override_delivery_memo: string | null
  override_active: number
  override_synced: number
  override_base_hash: string | null
  address_hash: string | null
}

const PO_COLUMNS = [
  'product_order_id',
  'order_id',
  'status',
  'place_order_status',
  'claim_type',
  'claim_status',
  'claim_id',
  'claim_requested_at',
  'claim_reason',
  'claim_detail',
  'claim_completed_at',
  'order_at',
  'payment_at',
  'place_order_at',
  'dispatch_due_at',
  'delay_reason',
  'delay_detail',
  'delay_due_at',
  'item_key',
  'product_id',
  'original_product_id',
  'item_no',
  'option_code',
  'product_class',
  'item_level',
  'product_name',
  'option_name',
  'quantity',
  'initial_quantity',
  'unit_price',
  'product_amount',
  'discount_amount',
  'seller_discount_amount',
  'payment_amount',
  'initial_payment_amount',
  'delivery_fee',
  'section_delivery_fee',
  'delivery_discount',
  'shipping_fee_type',
  'seller_product_code',
  'hope_delivery_ymd',
  'hope_delivery_hm',
  'delivery_attribute_type',
  'naver_package_number',
  'inflow_path',
  'commission_rating_type',
  'fee_payment',
  'fee_sale',
  'fee_channel',
  'fee_interlock',
  'fee_actual',
  'fee_estimated',
  'fee_is_estimated',
  'settlement_amount',
  'expected_settlement_amount',
  'delivery_method',
  'delivery_company',
  'tracking_no',
  'delivery_status',
  'is_wrong_tracking',
  'dispatched_at',
  'delivered_at',
  'decided_at',
  'last_changed_at',
  'last_changed_type',
  'address_conflict',
  'naver_address_changed',
  'first_seen_at',
  'synced_at',
  'raw_json'
] as const
type PoRow = Record<(typeof PO_COLUMNS)[number], string | number | null>

const UPSERT_PO_SQL = `INSERT INTO product_orders (${PO_COLUMNS.join(', ')})
VALUES (${PO_COLUMNS.map((c) => '@' + c).join(', ')})
ON CONFLICT(product_order_id) DO UPDATE SET
${PO_COLUMNS.filter((c) => c !== 'product_order_id' && c !== 'first_seen_at')
  .map((c) => `${c} = excluded.${c}`)
  .join(',\n')}`

/** 상세 목록을 DB에 반영 (한 트랜잭션) */
export function upsertDetails(details: NaverDetail[], opts: UpsertOptions = {}): UpsertSummary {
  // 테스트 모드 최종 안전장치: 네이버 값으로 앱 DB를 덮어쓰지 않는다 (시험한 상태·테스트용 정보 보호)
  assertNaverReadAllowed('네이버 주문 정보 반영')
  const summary: UpsertSummary = {
    processed: 0,
    inserted: 0,
    changed: 0,
    newOrderIds: [],
    newCancelRequestIds: [],
    addressConflictIds: [],
    autoFixedTracking: 0
  }
  if (!details.length) return summary
  const db = getDb()
  const sales = getSettings().sales
  // 추가상품의 부모 상품 이름이 본상품 주문에서 먼저 정해지도록 본상품을 먼저 처리
  const ordered = [...details].sort((a, b) => Number(isAddon(a)) - Number(isAddon(b)))
  db.transaction(() => {
    for (const d of ordered) upsertOne(d, opts, summary, sales)
  })()
  return summary
}

function isAddon(d: NaverDetail): boolean {
  return (d.productOrder.productClass ?? '').includes('추가')
}

function upsertOne(d: NaverDetail, opts: UpsertOptions, s: UpsertSummary, sales: ReturnType<typeof getSettings>['sales']): void {
  const db = getDb()
  const now = nowIso()
  const po = d.productOrder
  const id = po.productOrderId
  const delivery = d.delivery ?? null
  const info = opts.changeInfo?.get(id)
  const prev = db.prepare(`SELECT * FROM product_orders WHERE product_order_id = ?`).get(id) as ExistingPo | undefined
  const histAt = toIso(info?.lastChangedDate) ?? now

  // 품목
  const paymentAt = toIso(d.order.paymentDate)
  const orderedAt = paymentAt ?? toIso(d.order.orderDate) ?? now
  const key = itemKeyOf(po)
  registerItems(po, key, orderedAt)

  // 금액·수수료
  const payment = int(po.remainPaymentAmount) ?? int(po.totalPaymentAmount) ?? 0
  const feeActual = actualFee(po, payment)
  const feeEstimated = estimateFee(payment, po.inflowPath, sales)
  const claim = claimOf(d)

  // 발송지연: 네이버에 사유가 있으면 발송기한이 곧 지연 후 예정일. 없으면 앱 기록 유지
  const delayReason = str(po.delayedDispatchReason) ?? prev?.delay_reason ?? null
  const delayDetail = str(po.delayedDispatchDetailedReason) ?? prev?.delay_detail ?? null
  const delayDue = po.delayedDispatchReason ? (toIso(po.shippingDueDate) ?? prev?.delay_due_at ?? null) : (prev?.delay_due_at ?? null)

  const addressFlag =
    (prev?.naver_address_changed ?? 0) === 1 ||
    info?.receiverAddressChanged === true ||
    info?.lastChangedType === 'DELIVERY_ADDRESS_CHANGED' ||
    !!opts.addressChanged?.has(id)

  // 개인정보·주소 충돌
  const pii = prev?.pii_deleted_at ? null : planPii(d, id)
  let addressConflict = prev?.address_conflict ?? 0
  if (pii) addressConflict = pii.conflict ?? addressConflict

  const row: PoRow = {
    product_order_id: id,
    order_id: d.order.orderId,
    status: po.productOrderStatus,
    place_order_status: str(po.placeOrderStatus),
    claim_type: str(po.claimType),
    claim_status: str(po.claimStatus),
    claim_id: str(po.claimId),
    claim_requested_at: claim.requestedAt ?? (po.claimType ? (prev?.claim_requested_at ?? null) : null),
    claim_reason: claim.reason ?? (po.claimType ? (prev?.claim_reason ?? null) : null),
    claim_detail: claim.detail ?? (po.claimType ? (prev?.claim_detail ?? null) : null),
    claim_completed_at: claim.completedAt ?? (po.claimType ? (prev?.claim_completed_at ?? null) : null),
    order_at: toIso(d.order.orderDate),
    payment_at: paymentAt,
    place_order_at: toIso(po.placeOrderDate),
    dispatch_due_at: toIso(po.shippingDueDate),
    delay_reason: delayReason,
    delay_detail: delayDetail,
    delay_due_at: delayDue,
    item_key: key.itemKey,
    product_id: str(po.productId),
    original_product_id: str(po.originalProductId),
    item_no: str(po.itemNo),
    option_code: str(po.optionManageCode),
    product_class: str(po.productClass),
    item_level: key.level,
    product_name: str(po.productName),
    option_name: str(po.productOption),
    quantity: int(po.remainQuantity) ?? int(po.quantity) ?? 0,
    initial_quantity: int(po.initialQuantity) ?? int(po.quantity),
    unit_price: int(po.unitPrice),
    product_amount: int(po.remainProductAmount) ?? int(po.totalProductAmount) ?? 0,
    discount_amount: int(po.remainProductDiscountAmount) ?? int(po.productDiscountAmount) ?? 0,
    seller_discount_amount: int(po.sellerBurdenDiscountAmount) ?? 0,
    payment_amount: payment,
    initial_payment_amount: int(po.initialPaymentAmount) ?? int(po.totalPaymentAmount),
    delivery_fee: int(po.deliveryFeeAmount) ?? 0,
    section_delivery_fee: int(po.sectionDeliveryFee) ?? 0,
    delivery_discount: int(po.deliveryDiscountAmount) ?? 0,
    shipping_fee_type: str(po.shippingFeeType),
    seller_product_code: str(po.sellerProductCode),
    hope_delivery_ymd: splitDigits(po.hopeDelivery?.hopeDeliveryYmd, [4, 2, 2], '-'),
    hope_delivery_hm: splitDigits(po.hopeDelivery?.hopeDeliveryHm, [2, 2], ':'),
    delivery_attribute_type: str(po.deliveryAttributeType),
    naver_package_number: str(po.packageNumber),
    inflow_path: str(po.inflowPath),
    commission_rating_type: str(po.commissionRatingType),
    fee_payment: int(po.paymentCommission),
    fee_sale: int(po.saleCommission),
    fee_channel: int(po.channelCommission),
    fee_interlock: int(po.knowledgeShoppingSellingInterlockCommission),
    fee_actual: feeActual,
    fee_estimated: feeEstimated,
    fee_is_estimated: feeActual === null ? 1 : 0,
    settlement_amount: payment - (feeActual ?? feeEstimated),
    expected_settlement_amount: int(po.expectedSettlementAmount),
    delivery_method: str(delivery?.deliveryMethod) ?? str(po.expectedDeliveryMethod),
    delivery_company: str(delivery?.deliveryCompany),
    tracking_no: str(delivery?.trackingNumber),
    delivery_status: str(delivery?.deliveryStatus),
    is_wrong_tracking: delivery?.isWrongTrackingNumber ? 1 : 0,
    dispatched_at: toIso(delivery?.sendDate),
    delivered_at: toIso(delivery?.deliveredDate),
    decided_at: toIso(po.decisionDate),
    last_changed_at: toIso(info?.lastChangedDate) ?? prev?.last_changed_at ?? null,
    last_changed_type: str(info?.lastChangedType) ?? prev?.last_changed_type ?? null,
    address_conflict: addressConflict,
    naver_address_changed: addressFlag ? 1 : 0,
    first_seen_at: now,
    synced_at: now,
    raw_json: JSON.stringify(stripPii(d))
  }
  db.prepare(UPSERT_PO_SQL).run(row)
  if (pii) writePii(id, pii)

  // ── 이력·요약 ──
  s.processed++
  const wasCancelReq = prev?.claim_status === 'CANCEL_REQUEST'
  if (!prev) {
    s.inserted++
    s.changed++
    if (row.status === 'PAYED') s.newOrderIds.push(id)
    addOrderHistory(id, 'status', `주문을 가져왔습니다 (${statusLabel(String(row.status))})`, toIso(d.order.paymentDate) ?? histAt)
    if (row.claim_status) addOrderHistory(id, 'claim', claimHistoryText(row), histAt)
  } else {
    const diff =
      prev.status !== row.status ||
      prev.place_order_status !== row.place_order_status ||
      prev.claim_status !== row.claim_status ||
      prev.tracking_no !== row.tracking_no ||
      prev.delivery_status !== row.delivery_status ||
      prev.payment_amount !== row.payment_amount ||
      prev.fee_actual !== row.fee_actual ||
      prev.quantity !== row.quantity ||
      prev.dispatch_due_at !== row.dispatch_due_at ||
      prev.delay_reason !== row.delay_reason ||
      prev.address_conflict !== row.address_conflict ||
      !!pii?.naverChanged
    if (diff) s.changed++
    if (prev.status !== row.status) {
      addOrderHistory(id, 'status', `상태 변경: ${statusLabel(prev.status)} → ${statusLabel(String(row.status))}`, histAt)
    }
    if (prev.place_order_status !== 'OK' && row.place_order_status === 'OK' && row.status === 'PAYED') {
      addOrderHistory(id, 'status', '발주확인 완료', toIso(po.placeOrderDate) ?? histAt)
    }
    if (prev.claim_status !== row.claim_status && row.claim_status) {
      addOrderHistory(id, 'claim', claimHistoryText(row), histAt)
    }
    if (prev.tracking_no && row.tracking_no && prev.tracking_no !== row.tracking_no) {
      addOrderHistory(id, 'status', `네이버 송장번호 변경: ${prev.tracking_no} → ${row.tracking_no}`, histAt)
    }
  }
  if (row.claim_status === 'CANCEL_REQUEST' && !wasCancelReq) s.newCancelRequestIds.push(id)
  if (pii?.naverChanged) {
    addOrderHistory(id, 'address', pii.historyText, histAt)
    if (pii.conflict === 1 && prev?.address_conflict !== 1) s.addressConflictIds.push(id)
  }
  if (pii?.effectiveHashChanged) markPackagesForReexport(id)

  s.autoFixedTracking += reconcileTrackingFix(id, row, now)
}

function claimHistoryText(row: PoRow): string {
  const label = claimLabel(row.claim_status as string)
  const reason = row.claim_reason ? (CLAIM_REASON[row.claim_reason as string] ?? String(row.claim_reason)) : ''
  return `클레임: ${label}${reason ? ` (사유: ${reason})` : ''}`
}

// ── 개인정보 ──────────────────────────────────────────────

interface PiiPlan {
  isNew: boolean
  values: {
    orderer_name: string | null
    orderer_tel: string | null
    receiver_name: string | null
    receiver_tel1: string | null
    receiver_tel2: string | null
    zip: string | null
    addr1: string | null
    addr2: string | null
    delivery_memo: string | null
  }
  addressHash: string | null
  naverChanged: boolean
  effectiveHashChanged: boolean
  /** 변경할 때만 값 (undefined = 유지) */
  conflict?: number
  overrideSynced?: number
  conflictJson?: string | null
  historyText: string
}

type NaverPiiValues = PiiPlan['values']

/** order_pii 컬럼 값 → 앱 공용 주소 형식(AddressFields) */
function toAddressFields(v: {
  receiver_name: string | null
  receiver_tel1: string | null
  receiver_tel2: string | null
  zip: string | null
  addr1: string | null
  addr2: string | null
  delivery_memo: string | null
}): AddressFields {
  return {
    receiverName: v.receiver_name ?? '',
    tel1: v.receiver_tel1 ?? '',
    tel2: v.receiver_tel2 ?? '',
    zip: v.zip ?? '',
    addr1: v.addr1 ?? '',
    addr2: v.addr2 ?? '',
    deliveryMemo: v.delivery_memo ?? ''
  }
}

function planPii(d: NaverDetail, id: string): PiiPlan {
  const db = getDb()
  const a = d.productOrder.shippingAddress ?? {}
  const values: NaverPiiValues = {
    orderer_name: str(d.order.ordererName),
    orderer_tel: str(d.order.ordererTel),
    receiver_name: str(a.name),
    receiver_tel1: str(a.tel1),
    receiver_tel2: str(a.tel2),
    zip: str(a.zipCode),
    addr1: str(a.baseAddress),
    addr2: str(a.detailedAddress),
    delivery_memo: str(d.productOrder.shippingMemo)
  }
  const naverFields = toAddressFields(values)
  const naverFull = addressFieldsHash(naverFields)
  const naverBundle = bundleAddressHash(naverFields)
  const prev = db.prepare(`SELECT * FROM order_pii WHERE product_order_id = ?`).get(id) as ExistingPii | undefined
  if (!prev) {
    return { isNew: true, values, addressHash: naverBundle, naverChanged: false, effectiveHashChanged: false, historyText: '' }
  }
  const prevNaverFull = addressFieldsHash(toAddressFields(prev))
  const naverChanged = prevNaverFull !== naverFull
  const plan: PiiPlan = { isNew: false, values, addressHash: naverBundle, naverChanged, effectiveHashChanged: false, historyText: '네이버 배송지가 변경되었습니다.' }
  if (prev.override_active === 1) {
    const overrideFields = toAddressFields({
      receiver_name: prev.override_receiver_name,
      receiver_tel1: prev.override_tel1,
      receiver_tel2: prev.override_tel2,
      zip: prev.override_zip,
      addr1: prev.override_addr1,
      addr2: prev.override_addr2,
      delivery_memo: prev.override_delivery_memo
    })
    const overrideFull = addressFieldsHash(overrideFields)
    plan.addressHash = bundleAddressHash(overrideFields)
    if (naverChanged) {
      if (naverFull === overrideFull) {
        // 셀러가 스마트스토어센터에도 같은 주소로 고친 경우
        plan.overrideSynced = 1
        plan.conflict = 0
        plan.conflictJson = null
        plan.historyText = '네이버 배송지가 앱에서 바꾼 주소와 같아져 네이버 반영 완료로 표시했습니다.'
      } else if (naverFull !== (prev.override_base_hash ?? '')) {
        // 구매자가 직접 바꾸는 등 앱 값·원래 값과 모두 다름 → 주소 확인 필요
        plan.conflict = 1
        plan.overrideSynced = 0
        plan.conflictJson = JSON.stringify(naverFields)
        plan.historyText = '네이버 배송지가 앱에서 바꾼 주소·원래 주소와 모두 다르게 변경되어 주소 확인이 필요합니다.'
      } else {
        plan.historyText = '네이버 배송지가 원래 주소로 돌아갔습니다. 앱에서 바꾼 주소를 계속 사용합니다.'
      }
    }
  } else {
    plan.conflict = 0
    plan.conflictJson = null
  }
  plan.effectiveHashChanged = !!prev.address_hash && prev.address_hash !== plan.addressHash
  return plan
}

function writePii(id: string, p: PiiPlan): void {
  const db = getDb()
  const v = p.values
  if (p.isNew) {
    db.prepare(
      `INSERT INTO order_pii(product_order_id, orderer_name, orderer_tel, receiver_name, receiver_tel1, receiver_tel2, zip, addr1, addr2, delivery_memo, address_hash)
       VALUES (@id, @orderer_name, @orderer_tel, @receiver_name, @receiver_tel1, @receiver_tel2, @zip, @addr1, @addr2, @delivery_memo, @hash)`
    ).run({ id, ...v, hash: p.addressHash })
    return
  }
  // override_* 는 절대 건드리지 않는다
  db.prepare(
    `UPDATE order_pii SET orderer_name = @orderer_name, orderer_tel = @orderer_tel, receiver_name = @receiver_name,
       receiver_tel1 = @receiver_tel1, receiver_tel2 = @receiver_tel2, zip = @zip, addr1 = @addr1, addr2 = @addr2,
       delivery_memo = @delivery_memo, address_hash = @hash,
       override_synced = COALESCE(@synced, override_synced),
       conflict_naver_json = CASE WHEN @setJson = 1 THEN @json ELSE conflict_naver_json END
     WHERE product_order_id = @id`
  ).run({
    id,
    ...v,
    hash: p.addressHash,
    synced: p.overrideSynced ?? null,
    setJson: p.conflictJson !== undefined ? 1 : 0,
    json: p.conflictJson ?? null
  })
}

/** 유효 주소가 바뀐 상품주문이 속한, 엑셀을 이미 만든 미발송 포장은 재작성 필요로 표시 */
function markPackagesForReexport(id: string): void {
  getDb()
    .prepare(
      `UPDATE packages SET needs_reexport = 1
       WHERE dissolved_at IS NULL AND exported_at IS NOT NULL AND status = 'exported'
         AND package_no IN (SELECT package_no FROM package_items WHERE product_order_id = ?)`
    )
    .run(id)
}

// ── 품목 자동 등록 ────────────────────────────────────────

function registerItems(po: NaverProductOrder, key: ReturnType<typeof itemKeyOf>, orderedAt: string): void {
  const productId = str(po.productId)
  const productName = (po.productName ?? '').trim() || productId || key.productKey
  const unit = int(po.unitPrice)
  if (key.level === 'single') {
    upsertItem({ key: key.productKey, level: 'product', parent: null, productId, itemNo: null, optionCode: null, name: productName, price: unit, orderedAt })
    return
  }
  if (key.level === 'option') {
    upsertItem({ key: key.productKey, level: 'product', parent: null, productId, itemNo: null, optionCode: null, name: productName, price: unit, orderedAt })
    const price = unit !== null ? unit + (int(po.optionPrice) ?? 0) : null
    upsertItem({
      key: key.itemKey,
      level: 'option',
      parent: key.productKey,
      productId,
      itemNo: str(po.itemNo),
      optionCode: str(po.optionManageCode),
      name: (po.productOption ?? '').trim() || productName,
      price,
      orderedAt
    })
    return
  }
  // 추가상품: 부모 상품 행이 없으면 자리만 만든다(이름은 본상품 주문이 오면 갱신, 이력은 남기지 않음)
  ensurePlaceholderProduct(key.productKey, productId, productName)
  upsertItem({
    key: key.itemKey,
    level: 'addon',
    parent: key.productKey,
    productId,
    itemNo: str(po.itemNo),
    optionCode: str(po.optionManageCode),
    name: productName,
    price: unit,
    orderedAt
  })
}

function ensurePlaceholderProduct(key: string, productId: string | null, name: string): void {
  getDb()
    .prepare(`INSERT OR IGNORE INTO items(item_key, level, parent_key, naver_product_id, naver_name, created_at) VALUES (?, 'product', NULL, ?, ?, ?)`)
    .run(key, productId, name, nowIso())
}

function upsertItem(i: {
  key: string
  level: 'product' | 'option' | 'addon'
  parent: string | null
  productId: string | null
  itemNo: string | null
  optionCode: string | null
  name: string
  price: number | null
  orderedAt: string
}): void {
  const db = getDb()
  const cur = db.prepare(`SELECT naver_name, last_ordered_at FROM items WHERE item_key = ?`).get(i.key) as
    | { naver_name: string; last_ordered_at: string | null }
    | undefined
  if (!cur) {
    db.prepare(
      `INSERT INTO items(item_key, level, parent_key, naver_product_id, item_no, option_code, naver_name, last_price, last_ordered_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(i.key, i.level, i.parent, i.productId, i.itemNo, i.optionCode, i.name, i.price, i.orderedAt, nowIso())
    return
  }
  const isLatest = !cur.last_ordered_at || i.orderedAt >= cur.last_ordered_at
  if (!isLatest) return
  if (i.name && i.name !== cur.naver_name && cur.last_ordered_at) {
    db.prepare(`INSERT INTO item_name_history(item_key, old_name, changed_at) VALUES (?, ?, ?)`).run(i.key, cur.naver_name, nowIso())
  }
  db.prepare(
    `UPDATE items SET naver_name = ?, last_price = COALESCE(?, last_price), last_ordered_at = ?,
       item_no = COALESCE(?, item_no), option_code = COALESCE(?, option_code), naver_product_id = COALESCE(?, naver_product_id),
       parent_key = COALESCE(?, parent_key)
     WHERE item_key = ?`
  ).run(i.name || cur.naver_name, i.price, i.orderedAt, i.itemNo, i.optionCode, i.productId, i.parent, i.key)
}

// ── 6-1 송장 수정 대기 목록 ───────────────────────────────

export const WRONG_TRACKING_REASON = '오류 송장'

function reconcileTrackingFix(id: string, row: PoRow, now: string): number {
  const db = getDb()
  const tracking = (row.tracking_no as string | null) ?? null
  let fixed = 0
  if (tracking) {
    const r = db
      .prepare(`UPDATE tracking_fix_queue SET done_at = ?, done_by = 'auto' WHERE product_order_id = ? AND done_at IS NULL AND new_tracking = ?`)
      .run(now, id, tracking)
    if (r.changes > 0) {
      fixed += r.changes
      addOrderHistory(id, 'app', `네이버 송장번호가 새 번호(${tracking})로 바뀌어 송장 수정 대기를 자동 완료했습니다.`, now)
    }
    if (!row.is_wrong_tracking) {
      // 오류 송장으로 올라간 건: 오류 표시가 사라지고 번호가 바뀌었으면 완료
      const r2 = db
        .prepare(
          `UPDATE tracking_fix_queue SET done_at = ?, done_by = 'auto'
           WHERE product_order_id = ? AND done_at IS NULL AND reason = ? AND COALESCE(old_tracking, '') <> ?`
        )
        .run(now, id, WRONG_TRACKING_REASON, tracking)
      if (r2.changes > 0) {
        fixed += r2.changes
        addOrderHistory(id, 'app', '네이버 오류 송장 표시가 해제되어 송장 수정 대기를 자동 완료했습니다.', now)
      }
    }
  }
  if (row.is_wrong_tracking) {
    const exists = db
      .prepare(`SELECT 1 FROM tracking_fix_queue WHERE product_order_id = ? AND reason = ? AND COALESCE(old_tracking, '') = ? LIMIT 1`)
      .get(id, WRONG_TRACKING_REASON, tracking ?? '')
    if (!exists) {
      const pkg = db
        .prepare(
          `SELECT p.package_no, p.carrier, p.tracking_applied FROM v_active_package_items a
           JOIN packages p ON p.package_no = a.package_no WHERE a.product_order_id = ? LIMIT 1`
        )
        .get(id) as { package_no: string; carrier: string | null; tracking_applied: string | null } | undefined
      const newTracking = pkg?.tracking_applied && pkg.tracking_applied !== tracking ? pkg.tracking_applied : ''
      db.prepare(
        `INSERT INTO tracking_fix_queue(product_order_id, package_no, carrier, old_tracking, new_tracking, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(id, pkg?.package_no ?? null, pkg?.carrier ?? null, tracking, newTracking, WRONG_TRACKING_REASON, now)
      addOrderHistory(id, 'app', '네이버에서 오류 송장으로 표시되어 송장 수정 대기 목록에 올렸습니다.', now)
    }
  }
  return fixed
}
