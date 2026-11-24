// 연결 테스트·수집 상태 — 시그니처는 계약
import type { SyncStatus } from '@shared/ipc'
import { toNaverIso } from '@shared/format'
import { readConfig, setStoreName } from '../services/config'
import { notifyChanged } from '../ipc'
import { log } from '../logger'
import { getAccessToken, readCredentials, MSG_NOT_CONFIGURED, MSG_UNREADABLE } from './auth'
import { naverRequest } from './client'
import { NaverApiError } from './errors'
import { broadcastStatus, buildSyncStatus, noteApiOutcome } from './state'

/** 토큰 발급으로 연결 확인 + 스토어명(가능하면) 저장 */
export async function testConnection(): Promise<{ ok: boolean; message: string; storeName?: string }> {
  const cred = readCredentials()
  if (cred === null) return { ok: false, message: MSG_NOT_CONFIGURED }
  if (cred === 'unreadable') return { ok: false, message: MSG_UNREADABLE }
  try {
    await getAccessToken({ force: true })
    // 주문 조회 권한(API 그룹 '주문 판매자')까지 확인 — 최근 1분 변경 목록
    const now = Date.now()
    await naverRequest('GET', '/v1/pay-order/seller/product-orders/last-changed-statuses', {
      query: { lastChangedFrom: toNaverIso(new Date(now - 60_000)), lastChangedTo: toNaverIso(new Date(now)) }
    })
    noteApiOutcome(null)
    // 커머스API(주문 판매자 그룹)에는 스토어명 조회가 없어 기존 값을 유지하고 연결 시각만 갱신
    let storeName: string | null = null
    try {
      storeName = readConfig().storeName ?? null
      setStoreName(storeName)
      notifyChanged('store')
    } catch (e) {
      log.warn('연결 정보 저장 실패', (e as Error).message)
    }
    broadcastStatus()
    log.info('스토어 연결 테스트 성공')
    return storeName ? { ok: true, message: `연결 성공 (${storeName})`, storeName } : { ok: true, message: '연결 성공' }
  } catch (e) {
    const err = e instanceof NaverApiError ? e : null
    if (err) noteApiOutcome(err)
    broadcastStatus()
    const message = (e as Error).message || '연결 확인 중 오류가 발생했습니다.'
    log.warn('스토어 연결 테스트 실패', message)
    if (err?.kind === 'api' && (err.status === 403 || err.code === 'GW.AUTHZ')) {
      return { ok: false, message: `${message} 애플리케이션의 API 그룹에 '주문 판매자'가 선택되어 있는지 확인해 주세요.` }
    }
    return { ok: false, message }
  }
}

export function getSyncStatus(): SyncStatus {
  return buildSyncStatus()
}
