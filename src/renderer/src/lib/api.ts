// renderer → main 호출 (타입 안전)
import type { AppEventName, AppEvents, IpcChannel, IpcReq, IpcRes } from '@shared/ipc'

export function api<C extends IpcChannel>(channel: C, ...args: undefined extends IpcReq<C> ? [IpcReq<C>?] : [IpcReq<C>]): Promise<IpcRes<C>> {
  return window.boks.invoke(channel, args[0]) as Promise<IpcRes<C>>
}

export function onEvent<E extends AppEventName>(name: E, cb: (payload: AppEvents[E]) => void): () => void {
  return window.boks.on(name, cb as (p: unknown) => void)
}

export const isMac = window.boks?.platform === 'darwin'
export const modKey = isMac ? '⌘' : 'Ctrl'

/** 클립보드 복사 */
export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text)
}
