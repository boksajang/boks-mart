// 공통(기반) IPC 계약 — 창 제어, 설정, 표 상태, 파일·폴더, 앱 정보
import type { Settings, StoreConnectionInfo } from '../settings'

export interface AppInfo {
  version: string
  productName: string
  platform: string
  appDir: string
  dataDir: string
  isDev: boolean
  schemaVersion: number
  electron: string
}

export interface TableState {
  /** 열 id → 너비(px) */
  widths?: Record<string, number>
  /** 숨긴 열 id 목록 */
  hidden?: string[]
  /** 열 순서 */
  order?: string[]
  sort?: { id: string; desc: boolean }[]
}

export interface ExportTableColumn {
  id: string
  title: string
  /** 숫자 열이면 천 단위 서식 */
  type?: 'text' | 'number' | 'date'
  width?: number
}

export interface ExportTableRequest {
  /** 기본 파일명 (확장자 제외) */
  fileName: string
  sheetName?: string
  columns: ExportTableColumn[]
  rows: Record<string, unknown>[]
}

export interface BadgeCounts {
  newOrders: number
  cancelRequests: number
  readyToShip: number
  readyBoxes: number
  delayRisk: number
  trackingFixPending: number
  addressConflicts: number
}

export interface SyncStatus {
  running: boolean
  phase?: string
  lastSyncAt: string | null
  lastError: string | null
  /** 연결 상태 */
  connection: 'ok' | 'not-configured' | 'secret-unreadable' | 'error'
}

export interface CoreApi {
  'app:info': () => AppInfo
  'app:openPath': (relOrAbs: string) => void
  /** 택배 엑셀·리포트 저장 폴더 열기 — 설정 폴더가 없으면(USB 뽑힘 등) 실제로 저장되는 output/을 연다 */
  'app:openOutputDir': () => { dir: string; fellBack: boolean }
  'app:openExternal': (url: string) => void
  'app:showItemInFolder': (relOrAbs: string) => void
  'app:checkUpdate': () => { current: string; latest: string | null; url: string | null; hasUpdate: boolean; notes?: string; pageUrl?: string | null; error?: string }

  'win:minimize': () => void
  'win:toggleMaximize': () => void
  'win:close': () => void
  'win:isMaximized': () => boolean
  'win:openSettings': (section?: string) => void

  'settings:get': () => Settings
  'settings:update': (patch: DeepPartial<Settings>) => Settings

  'store:info': () => StoreConnectionInfo
  'store:saveCredentials': (req: { clientId: string; clientSecret: string }) => StoreConnectionInfo
  'store:test': () => { ok: boolean; message: string; storeName?: string }
  'store:clear': () => StoreConnectionInfo

  'table:getState': (tableId: string) => TableState | null
  'table:setState': (req: { tableId: string; state: TableState }) => void
  'table:exportExcel': (req: ExportTableRequest) => { saved: boolean; filePath?: string }

  'dialog:pickFolder': (req: { title?: string; defaultPath?: string }) => { canceled: boolean; path?: string; stored?: string }
  'dialog:pickFile': (req: { title?: string; filters?: { name: string; extensions: string[] }[] }) => {
    canceled: boolean
    path?: string
  }

  'status:badges': () => BadgeCounts
  'status:sync': () => SyncStatus

  'print:getDoc': (docId: string) => { title: string; bodyHtml: string; css?: string; baseCss: string; landscape?: boolean } | null
  'print:print': (docId: string) => { ok: boolean; error?: string }
  'print:pdf': (docId: string) => { saved: boolean; filePath?: string }
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] }
