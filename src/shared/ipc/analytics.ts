// IPC 계약 — 대시보드·현황·상품·처리 내역
// 채널 이름은 'analytics:동작' 형식. 요청은 인자 1개(객체), 응답은 직렬화 가능한 값.
import type { SalesBasis } from '../settings'
import type { JobType } from '../constants'
import type { BadgeCounts } from './core'

/** 매출 집계 한 묶음 (취소완료·반품완료 제외, 부분 취소는 잔여 금액) */
export interface SalesTotals {
  /** 주문번호 기준 건수 */
  orders: number
  /** 상품주문 건수 */
  productOrders: number
  /** 판매수량 */
  quantity: number
  /** 상품금액(할인 전, 잔여) */
  productAmount: number
  /** 셀러 부담 할인 */
  discount: number
  /** 결제금액(할인 후, remainPaymentAmount) = 주문금액 */
  payment: number
  /** 구매자 결제 배송비 (묶음배송 그룹당 1회) */
  shipping: number
  /** 수수료 합계 = 확정 + 추정 */
  fee: number
  feeConfirmed: number
  feeEstimated: number
  /** 추정 수수료가 하나라도 포함됨 */
  estimated: boolean
  /** 매출액 = 결제금액 (+ 배송비, 설정) − 수수료 */
  revenue: number
}

/** 현황 일자별·월별 행 */
export interface SalesRow extends SalesTotals {
  /** YYYY-MM-DD 또는 YYYY-MM */
  key: string
  /** 매출에서 빠진 취소·반품 (상품주문 건수 / 금액) */
  canceledCount: number
  canceledAmount: number
  /** 취소·반품·교환 요청 진행 중 건수 (매출에는 포함) */
  claimInProgress: number
}

export interface MonthlyRow extends SalesRow {
  /** 주문이 1건 이상 있던 날 수 */
  businessDays: number
  /** 해당 월 경과 일수 (현재 월은 오늘까지, 기간이 잘린 달은 기간 안 일수) */
  elapsedDays: number
  /** 일평균 매출액 = 매출액 ÷ 경과 일수 */
  dailyAvgRevenue: number
  /** 전월 같은 기간 매출액 */
  prevRevenue: number
  /** 전월 대비 증감률(%) — 전월이 0이면 null */
  changePct: number | null
  /** 진행 중인 달 */
  partial: boolean
}

export interface ChartPoint {
  /** YYYY-MM-DD 또는 YYYY-MM */
  key: string
  payment: number
  fee: number
  revenue: number
  orders: number
  productOrders: number
  estimated: boolean
  /** 진행 중(오늘·이번 달) — 연한 색 막대 */
  partial: boolean
}

export interface PeriodCompare {
  from: string
  to: string
  prevFrom: string
  prevTo: string
  current: SalesTotals
  prev: SalesTotals
  /** 매출액 증감률(%) — 전기 매출이 0이면 null */
  changePct: number | null
}

export interface TopProduct {
  key: string
  name: string
  /** 추가상품이면 true */
  addon: boolean
  quantity: number
  payment: number
}

export type TopPeriod = 'today' | 'week' | 'month'

export interface DashboardRequest {
  /** 기준일 YYYY-MM-DD (기본 오늘) */
  date?: string
  dailyDays: 14 | 30 | 90
  months: 12 | 24
}

export interface DashboardData {
  date: string
  today: string
  basis: SalesBasis
  includeShipping: boolean
  weekStart: 'mon' | 'sun'
  tasks: BadgeCounts
  periods: Record<TopPeriod, PeriodCompare>
  daily: ChartPoint[]
  monthly: ChartPoint[]
  top: Record<TopPeriod, TopProduct[]>
}

export interface StatsRequest {
  from: string
  to: string
  /** 생략하면 환경설정의 매출 기준일 */
  basis?: SalesBasis
  /** 상품 필터 — 상품 키(P:상품번호) 목록, 비우면 전체 */
  productKeys?: string[]
}

export interface StatsResult<R> {
  basis: SalesBasis
  includeShipping: boolean
  rows: R[]
  total: SalesRow
}

/** 품목별 트리 행 */
export interface ItemStatsRow {
  /** 트리 내 고유 id */
  id: string
  itemKey: string
  level: 'product' | 'option' | 'addon' | 'base'
  name: string
  orders: number
  quantity: number
  payment: number
  fee: number
  feeConfirmed: number
  feeEstimated: number
  estimated: boolean
  /** 결제금액 − 수수료 (배송비는 품목에 배분하지 않음) */
  revenue: number
  /** 기간 전체 매출액 대비 비중(0~100) */
  share: number
  /** 평균 판매가 = 결제금액 ÷ 판매수량 */
  avgPrice: number
  canceledQty: number
  children?: ItemStatsRow[]
}

export interface ItemStatsResult {
  basis: SalesBasis
  rows: ItemStatsRow[]
  total: { orders: number; quantity: number; payment: number; fee: number; feeConfirmed: number; feeEstimated: number; estimated: boolean; revenue: number; canceledQty: number }
}

export interface ProductOption {
  key: string
  name: string
}

// ── 상품 (8장) ──────────────────────────────────────────

export interface ItemRow {
  itemKey: string
  level: 'product' | 'option' | 'addon'
  parentKey: string | null
  naverProductId: string | null
  naverName: string
  displayName: string | null
  labelName: string | null
  pickOrder: number | null
  active: boolean
  lastPrice: number | null
  lastOrderedAt: string | null
  /** 최근 30일 판매수량 (취소·반품 제외) */
  qty30: number
  /** 최근 90일 안에 판매 있음 */
  sold90: boolean
  /** 네이버 이름 변경 이력 (최근 순) */
  history: { oldName: string; changedAt: string }[]
}

export interface ItemPatch {
  displayName?: string | null
  labelName?: string | null
  pickOrder?: number | null
  active?: boolean
}

export interface ItemsImportResult {
  /** 값이 바뀐 품목 수 */
  updated: number
  /** 키는 맞지만 바뀐 값이 없음 */
  unchanged: number
  /** 키 없음·알 수 없는 키 */
  skipped: number
  /** 피킹 순서가 숫자가 아님 등 */
  invalid: number
  messages: string[]
}

// ── 처리 내역 (9장) ─────────────────────────────────────

export interface JobsListRequest {
  from: string
  to: string
  types?: JobType[]
  failedOnly?: boolean
  /** 주문번호·상품주문번호·송장번호·포장번호 */
  search?: string
}

export interface JobRow {
  jobId: number
  type: JobType
  label: string
  status: 'running' | 'done' | 'interrupted'
  startedAt: string
  finishedAt: string | null
  total: number
  totalPackages: number | null
  success: number
  failed: number
  excluded: number
  file: string | null
  memo: string | null
  retryOf: number | null
  itemCount: number
}

export interface JobItemRow {
  id: number
  productOrderId: string | null
  orderId: string | null
  packageNo: string | null
  receiverName: string | null
  /** 개인정보 삭제됨 */
  piiDeleted: boolean
  trackingNo: string | null
  result: 'success' | 'fail' | 'excluded'
  errorCode: string | null
  message: string | null
  /** 앱이 붙인 한글 설명 */
  errorText: string
  /** 현재 화면 상태 (재시도 가능 여부 판단) */
  uiStatus: string | null
  product: string | null
}

export interface JobDetail {
  job: JobRow
  meta: Record<string, unknown> | null
  items: JobItemRow[]
}

// ── 출력 ────────────────────────────────────────────────

export interface PrintTableRequest {
  title: string
  /** 머리글 아래 정보 (예: 기간, 기준일) */
  meta?: { label: string; value: string }[]
  columns: { title: string; align?: 'left' | 'right' | 'center' }[]
  rows: string[][]
  /** 표 맨 위 합계 행 */
  summary?: string[]
  defaultFileName: string
  landscape?: boolean
}

export interface AnalyticsApi {
  'analytics:dashboard': (req: DashboardRequest) => DashboardData
  'analytics:stats:daily': (req: StatsRequest) => StatsResult<SalesRow>
  'analytics:stats:monthly': (req: StatsRequest) => StatsResult<MonthlyRow>
  'analytics:stats:items': (req: StatsRequest) => ItemStatsResult
  /** 현황 상품 필터 목록 */
  'analytics:products': () => ProductOption[]

  'analytics:items:list': () => ItemRow[]
  'analytics:items:update': (req: { itemKey: string; patch: ItemPatch }) => ItemRow | null
  /** 표시명 일괄 수정용 엑셀 내보내기 (숨은 키 열 포함) */
  'analytics:items:export': () => { saved: boolean; filePath?: string; count?: number }
  /** 내보낸 파일 가져오기 — 키 열로 매칭해 표시명·송장 물품명·피킹 순서만 갱신 */
  'analytics:items:import': (req: { filePath: string }) => ItemsImportResult

  'analytics:jobs:list': (req: JobsListRequest) => { rows: JobRow[]; truncated: boolean }
  'analytics:jobs:detail': (req: { jobId: number }) => JobDetail

  /** 현황 표 A4 출력 미리보기 */
  'analytics:printTable': (req: PrintTableRequest) => void
}
