// IPC 계약 — 송장 만들기·송장 올리기·택배 엑셀 양식·포장 확인표·송장 수정 대기
// 채널 이름은 'invoice:동작' 형식. 요청은 인자 1개(객체), 응답은 직렬화 가능한 값.
import type { CarrierKey } from '../constants'
import type { FareType, MultiBoxRule } from '../settings'

// ── 포장 그룹 (5장) ───────────────────────────────────────

export type PackageStatus = 'draft' | 'exported' | 'dispatched' | 'partial'

export const PACKAGE_STATUS_LABEL: Record<PackageStatus, string> = {
  draft: '작성 전',
  exported: '엑셀 생성됨',
  dispatched: '발송완료',
  partial: '일부 발송'
}

/** 포장 경고 아이콘 종류 */
export type PackageWarning =
  | 'noAddress' // 주소 누락
  | 'noPhone' // 연락처 누락
  | 'remote' // 도서산간
  | 'cancelReq' // 취소요청 발생
  | 'reexport' // 택배 엑셀 재작성 필요
  | 'addressConflict' // 주소 확인 필요(4-1)
  | 'bundleMismatch' // 합포장 내 주소 불일치

export const PACKAGE_WARNING_LABEL: Record<PackageWarning, string> = {
  noAddress: '주소 누락',
  noPhone: '연락처 누락',
  remote: '도서산간',
  cancelReq: '취소요청 발생',
  reexport: '엑셀 재작성 필요',
  addressConflict: '주소 확인 필요',
  bundleMismatch: '묶음 내 주소 다름'
}

export interface PackageLine {
  productOrderId: string
  orderId: string
  level: 'single' | 'option' | 'addon'
  display: string
  option: string | null
  quantity: number
  uiStatus: string
  /** '표시명 옵션 ×수량' (추가상품은 '↳ ' 접두) */
  text: string
}

export interface PackageRow {
  packageNo: string
  status: PackageStatus
  /** 표시용 상태 (외부에서 발송된 경우 dispatched) */
  displayStatus: PackageStatus
  createdAt: string
  carrier: CarrierKey | null
  bundled: boolean
  orderIds: string[]
  productOrderIds: string[]
  receiverName: string
  tel1: string
  tel2: string
  zip: string
  addr1: string
  addr2: string
  lines: PackageLine[]
  /** 표 표시용 (3줄 초과 시 '외 n건') */
  contentsText: string
  /** 전체 내용물 (엑셀 내용물 상세·포장 확인표) */
  contentsFull: string[]
  totalQty: number
  labelName: string
  labelAuto: string
  labelOverridden: boolean
  boxQty: number
  fareType: FareType
  fare: number | null
  deliveryMemo: string
  memoAuto: string
  memoOverridden: boolean
  exportedFile: string | null
  exportedAt: string | null
  exportCount: number
  exportBoxQty: number | null
  needsReexport: boolean
  trackingNo: string | null
  dispatchedAt: string | null
  cancelRequested: boolean
  /** 같은 수취인·연락처·주소를 가진 다른 포장 수 (합포장 후보) */
  candidateCount: number
  /** 합포장 후보 묶음 키 (같은 키끼리 후보) */
  bundleKey: string | null
  warnings: PackageWarning[]
}

export interface PackageListResult {
  rows: PackageRow[]
  /** 불러오지 않은 취소요청 상품주문 수 */
  excludedCancel: number
  /** 재작성 필요 포장 수 */
  reexportCount: number
  /** 합포장 후보 묶음 수 (묶을 수 있는 작성 전 포장 기준) */
  candidateGroups: number
}

export interface LoadResult {
  created: number
  added: number
  removedCanceled: number
  dissolved: number
}

export interface PackagePatch {
  boxQty?: number
  fareType?: FareType
  fare?: number | null
  /** null 또는 '' = 자동 규칙으로 되돌리기 */
  labelName?: string | null
  /** null 또는 '' = 주문 배송메시지로 되돌리기 */
  deliveryMemo?: string | null
}

// ── 택배 엑셀 양식 (11-1) ──────────────────────────────────

export type TemplateField =
  | 'key'
  | 'orderIds'
  | 'receiverName'
  | 'receiverTel'
  | 'receiverMobile'
  | 'zip'
  | 'address'
  | 'addr1'
  | 'addr2'
  | 'labelName'
  | 'contents'
  | 'totalQty'
  | 'boxQty'
  | 'fareType'
  | 'fare'
  | 'deliveryMemo'
  | 'senderName'
  | 'senderTel'
  | 'senderAddress'
  | 'fixed'

export const TEMPLATE_FIELDS: { field: TemplateField; label: string; hint?: string }[] = [
  { field: 'key', label: '고유번호', hint: '포장번호 또는 상품주문번호 목록(고유번호 방식)' },
  { field: 'orderIds', label: '주문번호', hint: '묶인 주문번호, 쉼표 구분' },
  { field: 'receiverName', label: '수하인명' },
  { field: 'receiverTel', label: '수하인전화', hint: '연락처2, 없으면 휴대폰' },
  { field: 'receiverMobile', label: '수하인휴대폰', hint: '연락처1' },
  { field: 'zip', label: '우편번호' },
  { field: 'address', label: '주소(전체)' },
  { field: 'addr1', label: '기본주소' },
  { field: 'addr2', label: '상세주소' },
  { field: 'labelName', label: '물품명', hint: '송장 물품명 규칙' },
  { field: 'contents', label: '내용물 상세', hint: "'표시명 옵션 ×수량' 나열" },
  { field: 'totalQty', label: '총 수량' },
  { field: 'boxQty', label: '박스수량' },
  { field: 'fareType', label: '운임구분', hint: '양식의 운임구분 표기로 변환' },
  { field: 'fare', label: '운임' },
  { field: 'deliveryMemo', label: '배송메시지', hint: '송장용 배송메시지' },
  { field: 'senderName', label: '보내는 사람 이름', hint: "발송 기본값의 '택배 엑셀에 포함'을 켠 경우만" },
  { field: 'senderTel', label: '보내는 사람 전화', hint: "발송 기본값의 '택배 엑셀에 포함'을 켠 경우만" },
  { field: 'senderAddress', label: '보내는 사람 주소', hint: "발송 기본값의 '택배 엑셀에 포함'을 켠 경우만" },
  { field: 'fixed', label: '고정값', hint: '입력한 문자를 그대로' }
]

export type ExportFileType = 'xlsx' | 'xls' | 'csv'
export type KeyMode = 'package' | 'productOrders'

export interface ExportTemplateColumn {
  title: string
  field: TemplateField
  /** field='fixed'일 때 넣을 값 */
  fixed?: string
}

export interface ExportTemplate {
  id: number
  name: string
  carrier: CarrierKey
  isPreset: boolean
  /** 실제 택배사 샘플로 확인이 필요한 프리셋 */
  needsSampleCheck: boolean
  fileType: ExportFileType
  headerRow: boolean
  keyMode: KeyMode
  keySeparator: string
  columns: ExportTemplateColumn[]
  fareTypeMap: Record<FareType, string>
  sortOrder: number
}

export type ExportTemplateInput = Omit<ExportTemplate, 'id' | 'isPreset' | 'needsSampleCheck' | 'sortOrder'> & { id?: number }

export interface ExportResult {
  /** 앱폴더 기준 상대경로(밖이면 절대경로) */
  file: string
  fileName: string
  count: number
  bundledCount: number
  excludedCancel: number
  excludedDispatched: number
  fellBack: boolean
  jobId: number
}

// ── 양식 파일 내보내기·가져오기 ────────────────────────────

/** 양식 파일(.json) 형식 표시 */
export const EXPORT_TEMPLATE_FILE_FORMAT = 'boks-mart/export-templates'
export const RESULT_TEMPLATE_FILE_FORMAT = 'boks-mart/result-templates'

export interface TemplateImportSkip {
  /** 파일 안 순서 (1부터) */
  index: number
  name: string
  reason: string
}

export interface TemplateFileExportResult {
  saved: boolean
  file?: string
  count: number
}

export interface TemplateFileImportResult<T> {
  canceled: boolean
  imported: T[]
  skipped: TemplateImportSkip[]
}

// ── 샘플 파일에서 열 가져오기 (택배 엑셀 양식) ──────────────

export interface SampleColumn extends ExportTemplateColumn {
  /** 열 제목·값으로 항목을 추정했는지 (false = 모르는 열 → 고정값 '') */
  guessed: boolean
  /** 샘플 첫 데이터 값 */
  sample: string
}

export interface SampleTemplateResult {
  fileName: string
  sheetName: string
  fileType: ExportFileType
  /** 첫 행이 열 제목인지 */
  headerRow: boolean
  /** 제목 행 위에 건너뛴 행 수 */
  skippedTopRows: number
  columns: SampleColumn[]
  guessedCount: number
  /** 샘플 데이터 행 수 (제목 제외) */
  dataRowCount: number
}

// ── 결과 파일 양식 (송장 올리기) ───────────────────────────

/** 결과 파일 양식 — 1:1 매칭에 필요한 열만. 열 지정은 열 제목 또는 '#열번호'(1부터) */
export interface ResultTemplate {
  id: number
  name: string
  carrier: CarrierKey
  keyCol: string
  trackingCol: string
  /** 수취인 이름 열 (선택, 대조용) */
  nameCol: string | null
  /** 택배사 기본 양식 (택배사마다 1개) */
  isDefault: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface ResultTemplateInput {
  id?: number
  name: string
  carrier: CarrierKey
  keyCol: string
  trackingCol: string
  nameCol?: string | null
  /** true면 이 택배사 기본 양식으로 지정 */
  isDefault?: boolean
}

// ── 송장 올리기 (6장, 6-1) ────────────────────────────────

export interface ResultFileColumn {
  index: number
  /** 엑셀 열 문자 (A, B, …) */
  letter: string
  title: string
}

export type DetectSource = 'template' | 'title' | 'pattern'

/** 결과 양식이 적용된 방법 — selected: 직접 고름 / default: 택배사 기본 / auto: 열 제목이 모두 맞아 자동 선택 */
export type TemplatePickHow = 'selected' | 'default' | 'auto'

export interface ResultFileInfo {
  path: string
  fileName: string
  sheetName: string
  /** 제목 행 위치 (0부터), 없으면 -1 */
  headerRow: number
  columns: ResultFileColumn[]
  /** 제목 행 + 위 5행 */
  preview: string[][]
  dataRowCount: number
  detected: { trackingCol: number | null; keyCol: number | null; printedAtCol: number | null; nameCol: number | null }
  /** 감지 근거 (양식 / 열 제목 / 값 패턴) */
  detectedBy: { tracking: DetectSource | null; key: DetectSource | null; name: DetectSource | null }
  /** 적용한 결과 양식 (자동 감지면 null) */
  template: { id: number; name: string; isDefault: boolean; how: TemplatePickHow } | null
  /** 양식을 적용하지 못했거나 일부 열을 못 찾은 경우 안내 */
  templateNote: string | null
  /** 송장번호 자리수 (택배사 기본값) */
  digitsMin: number
  digitsMax: number
}

export interface ReadResultRequest {
  path: string
  carrier: CarrierKey
  /** 생략 = 택배사 기본 양식 → 열 제목이 맞는 양식 자동 선택 → 자동 감지 / null = 자동 감지만 / 번호 = 그 양식 */
  templateId?: number | null
}

export type MatchVerdict = 'ok' | 'multi' | 'reprint' | 'unmatched' | 'cancel' | 'dispatched' | 'change' | 'invalid' | 'notOrder'

export const MATCH_VERDICT_LABEL: Record<MatchVerdict, string> = {
  ok: '정상',
  multi: '여러 박스',
  reprint: '재출력 의심',
  unmatched: '매칭 실패',
  cancel: '취소요청 제외',
  dispatched: '이미 발송',
  change: '송장 변경',
  invalid: '송장번호 오류',
  notOrder: '주문 아님'
}

export type TrackingRole = 'use' | 'extra' | 'discard'

export const TRACKING_ROLE_LABEL: Record<TrackingRole, string> = { use: '사용', extra: '추가 박스', discard: '폐기' }

export interface MatchTracking {
  no: string
  /** 파일 안 순서 (1부터, 원본 행 번호) */
  seq: number
  printedAt: string | null
  valid: boolean
  role: TrackingRole
}

export interface MatchRow {
  /** 행 식별자 (포장번호 또는 원본 고유번호 값) */
  id: string
  verdict: MatchVerdict
  rawKey: string
  packageNo: string | null
  receiverName: string
  contentsText: string
  trackings: MatchTracking[]
  /** 적용 송장번호 (기본 선택) */
  applied: string | null
  boxFile: number
  boxExport: number | null
  carrier: CarrierKey
  productOrderIds: string[]
  orderIds: string[]
  reason: string
  selectable: boolean
  defaultChecked: boolean
  /** 앱에 기록된 현재 송장번호(발송완료 포장) */
  currentTracking: string | null
  /** 결과 파일의 이름 열 값 (이름 열이 없으면 null) */
  fileReceiverName: string | null
  /** 파일 이름과 주문 수취인 이름이 다름 (체크 해제) */
  nameMismatch: boolean
}

export interface MatchRequest {
  path: string
  carrier: CarrierKey
  headerRow: number
  trackingCol: number
  keyCol: number
  printedAtCol?: number | null
  /** 수취인 이름 열 (대조용) — 생략하면 열 제목으로 찾고, null이면 대조하지 않음 */
  nameCol?: number | null
  /** 매칭 실패 행 직접 연결: 원본 고유번호 → 포장번호 */
  manualLinks?: Record<string, string>
  /** 송장번호 직접 입력: 행 id → 송장번호 */
  manualTracking?: Record<string, string>
  multiBoxRule?: MultiBoxRule
}

export interface MatchResult {
  rows: MatchRow[]
  counts: Record<MatchVerdict, number>
  digitsMin: number
  digitsMax: number
  multiBoxRule: MultiBoxRule
}

export interface UploadSaveRow {
  packageNo: string
  verdict: MatchVerdict
  trackings: { no: string; seq: number; printedAt: string | null; role: TrackingRole }[]
  /** 송장 변경 행 반영 여부 */
  applyChange?: boolean
}

export interface UploadSaveResult {
  jobId: number
  packages: number
  trackings: number
  changes: number
  fixQueued: number
}

export interface DispatchRequest {
  carrier: CarrierKey
  fileName?: string | null
  retryOf?: number | null
  groups: { packageNo: string; trackingNo: string; productOrderIds?: string[] }[]
}

export interface DispatchItemView {
  productOrderId: string
  orderId: string
  display: string
  result: 'success' | 'fail' | 'excluded'
  code?: string
  message?: string
}

export interface DispatchGroupView {
  packageNo: string
  trackingNo: string
  extraTrackings: string[]
  result: 'success' | 'partial' | 'fail' | 'excluded'
  reason: string
  receiverName: string
  orderIds: string[]
  items: DispatchItemView[]
}

export interface DispatchView {
  jobId: number
  processedAt: string
  carrier: CarrierKey
  excludedOnRecheck: number
  groups: DispatchGroupView[]
}

/** 처리 내역의 발송처리 작업에서 실패한 포장 (다시 시도용) */
export interface RetryJobInfo {
  jobId: number
  carrier: CarrierKey
  fileName: string | null
  startedAt: string
  groups: { packageNo: string; trackingNo: string; productOrderIds: string[]; receiverName: string; contentsText: string; reason: string }[]
}

export interface ReportExcludedRow {
  packageNo: string | null
  rawKey: string
  verdict: MatchVerdict
  reason: string
  trackings: string[]
}

export interface DispatchReportRequest {
  view: DispatchView
  excluded: ReportExcludedRow[]
}

// ── 송장 변경·수정 대기 (6-1) ──────────────────────────────

export interface TrackingInfo {
  packageNo: string | null
  status: PackageStatus | null
  dispatched: boolean
  carrier: CarrierKey | null
  currentTracking: string | null
  receiverName: string
  contentsText: string
  productOrderIds: string[]
  trackings: { no: string; role: TrackingRole; source: string; receivedAt: string }[]
  digitsMin: number
  digitsMax: number
}

export interface TrackingChangeRequest {
  packageNo?: string | null
  productOrderIds?: string[]
  trackingNo: string
  carrier?: CarrierKey | null
  reason?: string
}

export interface FixRow {
  id: number
  productOrderId: string
  orderId: string
  packageNo: string | null
  carrier: string | null
  carrierLabel: string
  receiverName: string
  oldTracking: string | null
  newTracking: string
  uiStatus: string
  statusLabel: string
  reason: string | null
  createdAt: string
  doneAt: string | null
  doneBy: string | null
}

export interface InvoiceApi {
  // 송장 만들기
  'invoice:load': () => LoadResult
  'invoice:list': (req: { showAll: boolean }) => PackageListResult
  'invoice:bundle': (req: { packageNos: string[] }) => { packageNo: string; merged: number }
  'invoice:bundleAll': () => { groups: number; merged: number }
  'invoice:unbundle': (req: { packageNos: string[] }) => { created: number }
  'invoice:update': (req: { packageNos: string[]; patch: PackagePatch }) => { updated: number; reexportMarked: number }
  /** saveAs: 이번만 저장 위치 묻기 (설정의 '매번 묻기'와 같은 동작). 취소하면 canceled */
  'invoice:export': (req: { packageNos: string[]; templateId?: number | null; saveAs?: boolean }) => ExportResult | { canceled: true }
  'invoice:printPacking': (req: { packageNos: string[] }) => { opened: boolean; count: number; excludedCancel: number }

  // 양식
  'invoice:templates': () => ExportTemplate[]
  'invoice:templateSave': (t: ExportTemplateInput) => ExportTemplate
  'invoice:templateDuplicate': (req: { id: number }) => ExportTemplate
  'invoice:templateDelete': (req: { id: number }) => void
  'invoice:templateReset': (req: { id: number }) => ExportTemplate

  /** 새 양식 만들기·샘플 열 가져오기·양식 파일 */
  'invoice:templateFromSample': (req: { path: string }) => SampleTemplateResult
  /** 양식 파일(.json) 저장 — 저장 위치는 main에서 묻는다 */
  'invoice:templateExportFile': (req: { ids: number[] }) => TemplateFileExportResult
  /** 양식 파일 가져오기 — path가 없으면 파일 선택 창을 연다 */
  'invoice:templateImportFile': (req: { path?: string }) => TemplateFileImportResult<ExportTemplate>

  // 결과 파일 양식
  'invoice:resultTemplates': (req?: { carrier?: CarrierKey | null }) => ResultTemplate[]
  'invoice:resultTemplateSave': (t: ResultTemplateInput) => ResultTemplate
  'invoice:resultTemplateDuplicate': (req: { id: number }) => ResultTemplate
  'invoice:resultTemplateDelete': (req: { id: number }) => void
  /** isDefault 생략 = true (기본 지정), false = 기본 해제 */
  'invoice:resultTemplateSetDefault': (req: { id: number; isDefault?: boolean }) => ResultTemplate
  'invoice:resultTemplateExportFile': (req: { ids: number[] }) => TemplateFileExportResult
  'invoice:resultTemplateImportFile': (req: { path?: string }) => TemplateFileImportResult<ResultTemplate>

  // 송장 올리기
  'invoice:readResult': (req: ReadResultRequest) => ResultFileInfo
  'invoice:match': (req: MatchRequest) => MatchResult
  'invoice:saveUpload': (req: { filePath: string; carrier: CarrierKey; rows: UploadSaveRow[] }) => UploadSaveResult
  'invoice:dispatch': (req: DispatchRequest) => DispatchView
  'invoice:retryJob': (req: { jobId: number }) => RetryJobInfo
  'invoice:saveReport': (req: DispatchReportRequest) => { file: string; fileName: string; fellBack: boolean }

  // 송장 변경·수정 대기
  'invoice:trackingInfo': (req: { packageNo?: string | null; productOrderId?: string | null }) => TrackingInfo | null
  'invoice:changeTracking': (req: TrackingChangeRequest) => { dispatched: boolean; fixQueued: number }
  'invoice:fixList': (req: { includeDone: boolean }) => FixRow[]
  'invoice:fixDone': (req: { ids: number[]; done: boolean }) => { updated: number }
}
