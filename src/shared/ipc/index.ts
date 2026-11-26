// IPC 전체 계약 — 도메인별 인터페이스를 합친다.
import type { CoreApi, BadgeCounts, SyncStatus } from './core'
import type { NaverApi } from './naver'
import type { OrdersApi } from './orders'
import type { InvoiceApi } from './invoice'
import type { AnalyticsApi } from './analytics'
import type { AdminApi } from './admin'

export * from './core'

export interface IpcApi extends CoreApi, NaverApi, OrdersApi, InvoiceApi, AnalyticsApi, AdminApi {}

export type IpcChannel = keyof IpcApi
export type IpcReq<C extends IpcChannel> = Parameters<IpcApi[C]> extends [] ? void : Parameters<IpcApi[C]>[0]
export type IpcRes<C extends IpcChannel> = Awaited<ReturnType<IpcApi[C]>>

/** main → renderer 이벤트 */
export type DataScope = 'orders' | 'packages' | 'items' | 'jobs' | 'settings' | 'store' | 'backup' | 'trackingFix'

export interface ToastMessage {
  level: 'info' | 'success' | 'warn' | 'error'
  title?: string
  message: string
  /** 처리 내역으로 이동 버튼 등 */
  action?: { label: string; navigate?: NavigateTarget; openSettings?: string }
}

export interface NavigateTarget {
  page: PageId
  tab?: string
  /** 페이지별 추가 파라미터 (날짜·월 등) */
  params?: Record<string, string>
}

export type PageId = 'dashboard' | 'orders' | 'invoiceCreate' | 'invoiceUpload' | 'stats' | 'items' | 'jobs'

export interface ProgressInfo {
  /** 진행 중 작업 식별 (예: 'dispatch', 'sync', 'confirm') */
  key: string
  label: string
  done: number
  total: number
  finished?: boolean
}

export interface AppEvents {
  'data:changed': { scopes: DataScope[] }
  toast: ToastMessage
  badges: BadgeCounts
  'sync:status': SyncStatus
  progress: ProgressInfo
  'win:maximized': boolean
  'win:fullscreen': boolean
  navigate: NavigateTarget
}
export type AppEventName = keyof AppEvents

/** IPC 오류 응답 형식 (preload에서 Error로 변환) */
export interface IpcErrorPayload {
  __ipcError: true
  message: string
  code?: string
}
