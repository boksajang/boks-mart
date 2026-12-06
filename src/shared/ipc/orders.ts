// IPC 계약 — 주문 화면·주문 상세·배송지 변경·피킹 리스트
// 채널 이름은 'orders:동작' 형식. 요청은 인자 1개(객체), 응답은 직렬화 가능한 값.
import type { OrderUiStatus } from '../constants'

export type OrdersTab = 'new' | 'ready' | 'cancel' | 'shipped' | 'all'

export const ORDERS_TABS: OrdersTab[] = ['new', 'ready', 'cancel', 'shipped', 'all']

/** 상태로 골라 볼 수 있는 탭과 그 탭의 상태 (표시 순서) */
export const TAB_STATUSES: Partial<Record<OrdersTab, OrderUiStatus[]>> = {
  shipped: ['DELIVERING', 'DELIVERED', 'DECIDED', 'CLAIM'],
  all: ['NEW', 'READY', 'CANCEL_REQ', 'DELIVERING', 'DELIVERED', 'DECIDED', 'CLAIM', 'CANCELED', 'RETURNED', 'EXCHANGED', 'WAITING']
}

export interface OrdersListReq {
  tab: OrdersTab
  /** 기간 시작·끝 (YYYY-MM-DD, KST). 발송완료 탭은 발송일 기준, 나머지는 결제일 기준.
   *  null = 전체 기간. 발송완료 탭에서 둘 다 생략(undefined)하면 최근 30일 */
  from?: string | null
  to?: string | null
  /** 주문자·수취인·연락처(끝 4자리)·상품명·주문번호·상품주문번호. 공백으로 나누면 모두 포함하는 행만 */
  search?: string
  /** 상품 필터 — 품목 키('P:상품번호' = 그 상품 전체, 'O:…'·'A:…' = 해당 옵션·추가상품) */
  products?: string[]
  /** 상태 필터 (발송완료·전체 탭만, TAB_STATUSES 안의 값). 비우면 탭 전체 */
  statuses?: OrderUiStatus[]
  /** 발송완료 탭만: 마지막 발송처리(그 재시도 포함)에서 성공한 상품주문만. 켜면 기간 조건은 쓰지 않음 */
  lastDispatch?: boolean
}

/** 마지막 발송처리 묶음 — 처리 내역의 발송처리 작업(재시도 포함) 기준 */
export interface LastDispatchInfo {
  /** 처음 발송처리 작업 번호 (처리 내역 #) */
  jobId: number
  /** 처음 발송처리 시각 (ISO) */
  at: string
  /** 성공한 상품주문 수 */
  count: number
}

/** 배송지 배지: 앱에서 변경 / 변경 후 네이버에도 반영 / 네이버와 충돌(주소 확인 필요) */
export type AddressBadge = 'changed' | 'synced' | 'conflict' | null

export interface OrderRow {
  productOrderId: string
  orderId: string
  uiStatus: OrderUiStatus
  status: string
  placeOrderStatus: string | null
  claimType: string | null
  claimStatus: string | null
  claimRequestedAt: string | null
  claimReason: string | null
  claimDetail: string | null
  paymentAt: string | null
  orderAt: string | null
  dispatchDueAt: string | null
  delayReason: string | null
  delayDetail: string | null
  delayDueAt: string | null
  /** 발송기한(지연 예정일 우선)이 지났고 아직 발송 전 */
  overdue: boolean

  ordererName: string | null
  ordererTel: string | null
  receiverName: string | null
  receiverTel1: string | null
  receiverTel2: string | null
  zip: string | null
  addr1: string | null
  addr2: string | null
  deliveryMemo: string | null
  /** 수취인 ≠ 주문자 */
  receiverDiffers: boolean
  addressBadge: AddressBadge
  /** 개인정보 보관 기간이 지나 삭제됨 */
  piiDeleted: boolean

  productId: string | null
  itemKey: string | null
  itemLevel: 'single' | 'option' | 'addon' | null
  /** 표시명 (없으면 상품명) — 추가상품은 추가상품 이름 */
  productName: string
  /** 상품 표시명 (추가상품의 부모 상품명) */
  parentProductName: string
  optionName: string | null
  quantity: number
  productAmount: number
  discountAmount: number
  paymentAmount: number
  /** 이 주문번호(묶음배송 단위 합계)의 배송비 — 표시는 isOrderFirst 행에만 */
  orderDeliveryFee: number
  /** 결과 목록 안에서 이 주문번호의 첫 행 */
  isOrderFirst: boolean
  fee: number
  feeEstimated: boolean
  settle: number

  /** 같은 수취인·연락처·주소의 다른 미발송 주문 (주문번호 목록) */
  bundleWith: string[]

  packageNo: string | null
  packageStatus: string | null
  packageBundled: boolean
  packageExportedAt: string | null
  needsReexport: boolean

  /** 택배사 표시명 (네이버 코드 → 앱 택배사, 없으면 포장 택배사) */
  carrierLabel: string | null
  trackingNo: string | null
  dispatchedAt: string | null
  deliveredAt: string | null
}

export interface OrdersListRes {
  /** 요청한 탭 (탭 전환 중 이전 응답 구분용) */
  tab: OrdersTab
  rows: OrderRow[]
  /** 탭별 건수 — 신규·배송준비·취소요청은 필터와 관계없는 전체, 발송완료·전체는 그 탭을 조회했을 때의 결과 건수(아니면 0) */
  counts: Record<OrdersTab, number>
  /** 상태별 건수 — 기간·검색·상품 조건은 반영, 상태 필터는 반영하지 않음 (발송완료·전체 탭만) */
  statusCounts: Partial<Record<OrderUiStatus, number>>
  /** 발송완료 탭만: 마지막 발송처리 묶음 정보 (없으면 null) */
  lastDispatch?: LastDispatchInfo | null
}

export interface ProductFilterOption {
  key: string
  name: string
  level: 'product' | 'option' | 'addon'
  parentKey: string | null
  /** 처리 대기(신규·배송준비) 수량 */
  pendingQty: number
}

export interface AddressFields {
  receiverName: string
  tel1: string
  tel2: string
  zip: string
  addr1: string
  addr2: string
  deliveryMemo: string
}

const MAX_LEN: Partial<Record<keyof AddressFields, number>> = { receiverName: 50, addr1: 200, addr2: 200, deliveryMemo: 300 }

/** 배송지 입력 검사 — 칸별 오류 문구 (화면 표시와 main 저장 검사가 같은 규칙) */
export function addressErrors(a: AddressFields): Partial<Record<keyof AddressFields, string>> {
  const e: Partial<Record<keyof AddressFields, string>> = {}
  const telLen = (s: string) => s.replace(/[^0-9]/g, '').length
  if (!a.receiverName.trim()) e.receiverName = '수취인 이름을 입력해 주세요.'
  if (telLen(a.tel1) < 8 || telLen(a.tel1) > 12) e.tel1 = '연락처1을 정확히 입력해 주세요. (숫자 8~12자리)'
  if (a.tel2.trim() && (telLen(a.tel2) < 8 || telLen(a.tel2) > 12)) e.tel2 = '연락처2를 정확히 입력하거나 비워 주세요.'
  if (!/^\d{5}$/.test(a.zip.trim())) e.zip = '우편번호는 숫자 5자리로 입력해 주세요.'
  if (!a.addr1.trim()) e.addr1 = '기본주소를 입력해 주세요.'
  for (const [k, max] of Object.entries(MAX_LEN) as [keyof AddressFields, number][]) {
    if (!e[k] && a[k].trim().length > max) e[k] = `${max}자까지 입력할 수 있습니다.`
  }
  return e
}

export interface PackageBrief {
  packageNo: string
  status: string
  carrier: string | null
  boxQty: number
  bundled: boolean
  exportedAt: string | null
  exportCount: number
  needsReexport: boolean
  dispatchedAt: string | null
  dissolvedAt: string | null
  productOrderIds: string[]
  trackings: { carrier: string | null; trackingNo: string; role: string; source: string; receivedAt: string }[]
}

export interface OrderHistoryEntry {
  productOrderId: string
  at: string
  kind: 'status' | 'claim' | 'address' | 'app'
  text: string
}

export interface AddressChangeEntry {
  id: number
  productOrderId: string
  before: Partial<AddressFields>
  after: Partial<AddressFields>
  reason: string | null
  changedAt: string
}

export interface AddressState {
  /** 현재 쓰는 주소 (앱 변경 우선) */
  current: AddressFields
  /** 네이버에 저장된 주소 */
  naver: AddressFields
  /** 충돌 때 네이버에서 새로 받은 주소 (없으면 naver와 같음) */
  conflictNaver: AddressFields | null
  overridden: boolean
  synced: boolean
  conflict: boolean
  overrideAt: string | null
}

export interface OrderDetailRes {
  orderId: string
  focusProductOrderId: string
  rows: OrderRow[]
  amounts: {
    productAmount: number
    discountAmount: number
    sellerDiscountAmount: number
    paymentAmount: number
    deliveryFee: number
    sectionDeliveryFee: number
    deliveryDiscount: number
    feePayment: number
    feeSale: number
    feeChannel: number
    feeInterlock: number
    feeTotal: number
    /** 한 건이라도 추정값이면 true */
    feeEstimated: boolean
    settle: number
    expectedSettlement: number | null
  }
  history: OrderHistoryEntry[]
  addressChanges: AddressChangeEntry[]
  packages: PackageBrief[]
  address: AddressState | null
  /** 배송지 변경 가능 (신규·배송준비 + 개인정보 있음) */
  addressEditable: boolean
}

export interface AddressInfoRes {
  targets: { productOrderId: string; orderId: string; uiStatus: OrderUiStatus; line: string }[]
  /** 같은 주문의 다른 발송 전 상품주문 (함께 바꿀지 선택) */
  siblings: { productOrderId: string; line: string }[]
  address: AddressState
  editable: boolean
  /** 변경할 수 없는 이유 */
  blockedReason: string | null
  packages: { packageNo: string; exported: boolean; bundled: boolean; memberCount: number; affectedCount: number }[]
}

export interface ChangeAddressRes {
  changed: number
  jobId: number
  /** 이미 택배 엑셀을 만든 포장 — 다시 만들어야 함 */
  reexportPackages: string[]
  /** 합포장 중 일부 주문만 주소가 바뀐 포장 (묶음은 풀지 않음) */
  partialBundlePackages: string[]
}

export type OrderActionKind = 'confirm' | 'delay' | 'cancelApprove'

export interface PrepareActionRes {
  /** 실행 대상 */
  eligible: string[]
  /** 제외 대상과 사유 */
  excluded: { productOrderId: string; reason: string }[]
  /** 대상 주문 수(주문번호 기준) */
  orderCount: number
  /** 결제금액 합계 (취소 승인 = 환불 대상 금액) */
  amount: number
  /** 발주확인: 선택되지 않아 신규 탭에 남는 주문 건수 */
  remainingNew: number
  /** 발송지연 기본 예정일 (YYYY-MM-DD) · 최소 선택일 */
  delayDefaultDate: string
  delayMinDate: string
}

export interface OrdersApi {
  /** 주문 목록 (탭·기간·검색·상품 필터) + 탭 건수 */
  'orders:list': (req: OrdersListReq) => OrdersListRes
  /** 상품 선택 필터 목록 */
  'orders:productOptions': () => ProductFilterOption[]
  /** 주문 상세 (같은 주문번호 전체) */
  'orders:detail': (req: { productOrderId: string }) => OrderDetailRes
  /** 일괄 처리 확인창용 대상·제외 집계 */
  'orders:prepareAction': (req: { action: OrderActionKind; productOrderIds: string[] }) => PrepareActionRes
  /** 배송지 변경 대화상자 초기값 */
  'orders:addressInfo': (req: { productOrderIds: string[] }) => AddressInfoRes
  /** 배송지 변경 (4-1장) — 신규·배송준비만 */
  'orders:changeAddress': (req: { productOrderIds: string[]; address: AddressFields; reason: string }) => ChangeAddressRes
  /** '네이버에도 수정함' 체크 */
  'orders:markAddressSynced': (req: { productOrderIds: string[]; synced: boolean }) => { updated: number }
  /** '주소 확인 필요' 해결 — app: 앱 주소 유지, naver: 네이버 주소 사용 */
  'orders:resolveAddressConflict': (req: { productOrderIds: string[]; use: 'app' | 'naver' }) => { resolved: number }
  /** 피킹 리스트 출력 미리보기 창 열기 (주문 화면 배송준비 탭). 취소요청 건은 자동 제외 */
  'orders:printPicking': (req: { productOrderIds: string[] }) => { opened: boolean; excludedCancel: number }
  /** 주문 내역서 — 포장에 들어 있으면 그 포장, 아니면 주문번호 단위로 1장씩 */
  'orders:printOrderSheet': (req: { productOrderIds: string[] }) => { opened: boolean; count: number; excludedCancel: number }
}
