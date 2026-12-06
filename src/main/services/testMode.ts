// 테스트 모드 (네이버 반영 잠금) — 실데이터로 앱을 끝까지 시험할 때 네이버 상태를 절대 바꾸지 않는다.
// - 발주확인·발송처리·발송지연·취소승인: 네이버로 보내지 않고 앱 안에서만 성공 처리 (naver/api.ts)
// - 네이버 쓰기 경로는 통신 계층에서도 한 번 더 막는다 (naver/client.ts)
// - 주문 수집·재조회도 멈춘다: 다시 가져오면 앱에서 시험한 상태·테스트용으로 바꾼 정보가 네이버 값으로 되돌아가기 때문
import { getSettings, updateSettings } from './config'
import { createBackup } from './backup'
import { log } from '../logger'
import { notifyChanged, UserError } from '../ipc'
import { nowIso } from '../db'

export const TEST_MODE_LABEL = '테스트 모드(네이버 반영 잠금)'

/** 잠금 상태 — 설정을 못 읽으면(초기화 전) 잠그지 않은 것으로 본다 */
export function isNaverLocked(): boolean {
  try {
    return getSettings().testMode.naverLock === true
  } catch {
    return false
  }
}

/** 네이버를 다시 읽는 작업(수집·재조회) 전에 호출 */
export function assertNaverReadAllowed(what: string): void {
  if (isNaverLocked()) throw new UserError(`${TEST_MODE_LABEL} 중에는 ${what}을(를) 하지 않습니다. 앱에서 시험한 상태가 네이버 값으로 되돌아가지 않게 막았습니다.`)
}

/** 테스트 모드 켜기/끄기 — 켤 때 지금 데이터를 먼저 백업한다 (끝난 뒤 이 백업으로 복원하면 실제 상태로 돌아감) */
export async function setTestMode(on: boolean): Promise<{ on: boolean; backup: string | null }> {
  const cur = getSettings().testMode
  if (on === cur.naverLock) return { on, backup: cur.backupFile }
  if (on) {
    const b = await createBackup('manual', '테스트 모드 시작 전')
    if (!b.ok) throw new UserError(`테스트 모드를 켜기 전 백업에 실패했습니다: ${b.error}`)
    updateSettings({ testMode: { naverLock: true, since: nowIso(), backupFile: b.file ?? null } })
    log.warn(`${TEST_MODE_LABEL} 켬 — 네이버 쓰기·수집 중지, 시작 전 백업 ${b.file}`)
    notifyChanged('settings', 'store')
    return { on: true, backup: b.file ?? null }
  }
  updateSettings({ testMode: { naverLock: false, since: null, backupFile: cur.backupFile } })
  log.warn(`${TEST_MODE_LABEL} 끔 — 네이버 반영·수집 다시 사용`)
  notifyChanged('settings', 'store')
  return { on: false, backup: cur.backupFile }
}
