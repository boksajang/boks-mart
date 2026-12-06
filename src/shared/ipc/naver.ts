// IPC 계약 — 수집·네이버 변경 호출(발주확인·발송지연·취소승인)
// 채널 이름은 'sync:동작' / 'naver:동작' 형식. 요청은 인자 1개(객체), 응답은 직렬화 가능한 값.

export interface SyncRunResult {
  changed: number
  newOrders: number
  newCancelRequests: number
  error?: string
}

export interface ActionItemResultDto {
  productOrderId: string
  result: 'success' | 'fail' | 'excluded'
  code?: string
  message?: string
}

export interface ActionOutcomeDto {
  jobId: number
  results: ActionItemResultDto[]
}

export interface NaverApi {
  /** 지금 수집 (타이틀바 새로고침·주문 가져오기 버튼) */
  'sync:run': (req: { reason: 'manual' | 'startup' | 'timer' | 'restore' }) => SyncRunResult
  /** 발주확인 (체크된 건만). retryOf: 처리 내역의 '실패 건 다시 시도' 원본 작업 번호 */
  'naver:confirm': (req: { productOrderIds: string[]; retryOf?: number }) => ActionOutcomeDto
  /** 발송지연 처리 — dueDate: YYYY-MM-DD */
  'naver:delay': (req: { productOrderIds: string[]; reason: string; detail: string; dueDate: string; retryOf?: number }) => ActionOutcomeDto
  /** 취소 승인 */
  'naver:approveCancel': (req: { productOrderIds: string[]; retryOf?: number }) => ActionOutcomeDto
  /** 상세 재조회 */
  'naver:refresh': (req: { productOrderIds: string[] }) => void
  /** 테스트 모드(네이버 반영 잠금) 켜기/끄기 — 켤 때 시작 전 백업을 만든다. backup: 그 백업 파일 경로 */
  'naver:setTestMode': (req: { on: boolean }) => { on: boolean; backup: string | null }
}
