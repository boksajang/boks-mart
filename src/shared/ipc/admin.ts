// IPC 계약 — 백업·복원·개인정보 정리·초기 설정
// 채널 이름은 'backup:동작' / 'privacy:동작' 형식. 요청은 인자 1개(객체), 응답은 직렬화 가능한 값.

/** 앱 안 백업 종류 (파일명 끝에 붙는다) */
export type BackupKindId = 'daily' | 'preop' | 'manual' | 'restore-before'

/** 백업 zip 안의 backup-info.json 요약 */
export interface BackupInfoView {
  createdAt: string | null
  appVersion: string | null
  schemaVersion: number | null
  orderCount: number | null
  lastOrderAt: string | null
  reason?: string | null
  kind?: string | null
}

export interface BackupEntry {
  /** 파일명 (data/backup 안) */
  name: string
  /** 앱폴더 기준 상대경로 */
  relPath: string
  kind: BackupKindId
  createdAt: string
  reason: string
  appVersion: string | null
  schemaVersion: number | null
  orderCount: number | null
  lastOrderAt: string | null
  /** 바이트 */
  size: number
  /** 백업 정보 파일을 읽을 수 있음 (false면 손상 의심) */
  readable: boolean
}

/** 복원할 백업 — 목록의 파일명 또는 다른 위치의 zip 절대경로 */
export type BackupSourceReq = { name: string } | { path: string }

export interface RestorePreview {
  fileName: string
  size: number
  backup: BackupInfoView
  current: BackupInfoView
  /** 백업 DB 구조 버전 비교: same 같음 / older 예전 버전(복원 후 자동 변환) / newer 앱보다 새 버전(복원 불가) */
  compat: 'same' | 'older' | 'newer' | 'unknown'
  hasConfig: boolean
}

export interface PurgePreview {
  retentionDays: number
  /** 이 시각보다 오래된 주문의 개인정보가 삭제 대상 (UTC ISO) */
  cutoff: string
  /** 개인정보를 지울 상품주문 수 */
  orders: number
  /** 함께 지울 배송지 변경 기록 수 */
  addressChanges: number
  /** 보관 기간보다 오래된 앱 안 백업 수 */
  backups: number
  jobRetentionDays: number
  /** 보관 기간이 지난 처리 내역 수 */
  jobs: number
}

export interface PurgeResult {
  orders: number
  addressChanges: number
  backups: number
  jobs: number
  jobId: number | null
}

export interface AdminApi {
  /** 대시보드 하단 '마지막 백업' 표시용. stale = 3일 넘음(주황) */
  'backup:lastInfo': () => { lastAt: string | null; stale: boolean }
  /** 앱 안 백업 목록 (최신순) */
  'backup:list': () => { dirRel: string; items: BackupEntry[]; totalSize: number }
  /** 지금 백업 (수동) */
  'backup:create': () => { file: string }
  /** 다른 위치에 백업 — dir은 절대경로 (dialog:pickFolder 결과) */
  'backup:export': (req: { dir: string }) => { file: string }
  'backup:delete': (req: { name: string }) => void
  /** 복원 미리보기 — 백업 정보와 현재 DB 비교 */
  'backup:preview': (req: BackupSourceReq) => RestorePreview
  /** 복원 실행 — 복원 전 백업 → 무결성·버전 확인 → 예약 후 앱 다시 시작 */
  'backup:restore': (req: BackupSourceReq & { restoreConfig: boolean }) => { restarting: true; restoreBeforeFile: string }

  /** 개인정보 정리 대상 건수 (days를 주면 그 기간으로 계산) */
  'privacy:preview': (req?: { days?: number }) => PurgePreview
  /** 지금 정리하기 — 작업 전 백업 후 실행 */
  'privacy:purge': () => PurgeResult
}
