// 운영체제 알림 (Electron Notification) — 순수 Node(단위 테스트)에서는 건너뛴다
import { Notification } from 'electron'
import { log } from '../logger'
import { focusMain } from '../windows'
import { emit } from '../ipc'
import type { NavigateTarget } from '@shared/ipc'

export function showOsNotification(title: string, body: string, navigate?: NavigateTarget): void {
  try {
    const N = Notification as typeof Notification | undefined
    if (!N?.isSupported?.()) return
    const n = new N({ title, body, silent: false })
    n.on('click', () => {
      try {
        focusMain()
        if (navigate) emit('navigate', navigate)
      } catch {
        /* 창이 없을 수 있음 */
      }
    })
    n.show()
  } catch (e) {
    log.warn('운영체제 알림 표시 실패', (e as Error).message)
  }
}
