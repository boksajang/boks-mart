// IPC 등록·방송 헬퍼 — 모든 도메인 모듈은 이 파일의 handle()/emit()만 사용한다.
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { AppEvents, AppEventName, IpcChannel, IpcErrorPayload, IpcReq, IpcRes, DataScope, ToastMessage } from '@shared/ipc'
import { log } from './logger'

/** 사용자에게 보여줄 메시지를 가진 오류 */
export class UserError extends Error {
  constructor(
    message: string,
    public code?: string
  ) {
    super(message)
    this.name = 'UserError'
  }
}

export interface HandlerContext {
  event: IpcMainInvokeEvent
  win: BrowserWindow | null
}

const registered = new Set<string>()

export function handle<C extends IpcChannel>(
  channel: C,
  fn: (req: IpcReq<C>, ctx: HandlerContext) => IpcRes<C> | Promise<IpcRes<C>>
): void {
  if (registered.has(channel)) throw new Error(`IPC 채널 중복 등록: ${channel}`)
  registered.add(channel)
  ipcMain.handle(channel, async (event, req) => {
    try {
      return await fn(req as IpcReq<C>, { event, win: BrowserWindow.fromWebContents(event.sender) })
    } catch (e) {
      const err = e as Error & { code?: string }
      if (err.name !== 'UserError') log.error(`IPC ${channel} 실패`, err)
      const payload: IpcErrorPayload = { __ipcError: true, message: err.message || String(e), code: err.code }
      return payload
    }
  })
}

export function emit<E extends AppEventName>(name: E, payload: AppEvents[E]): void {
  // 단위 테스트(순수 Node)에서는 electron 객체가 없으므로 건너뛴다
  if (!BrowserWindow?.getAllWindows) return
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(`evt:${name}`, payload)
  }
}

/** 데이터 변경 알림 — 화면이 다시 조회한다 */
export function notifyChanged(...scopes: DataScope[]): void {
  emit('data:changed', { scopes })
}

export function toast(level: ToastMessage['level'], message: string, extra: Partial<ToastMessage> = {}): void {
  emit('toast', { level, message, ...extra })
}
