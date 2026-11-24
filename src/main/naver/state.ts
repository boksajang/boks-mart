// 수집·연결 상태 (메모리) — sync·actions·connection이 함께 쓴다
import { getDb } from '../db'
import { emit } from '../ipc'
import { log } from '../logger'
import type { SyncStatus } from '@shared/ipc'
import { readCredentials } from './auth'
import type { NaverApiError } from './errors'

const mem: { running: boolean; phase?: string; lastError: string | null; authFailed: boolean } = {
  running: false,
  phase: undefined,
  lastError: null,
  authFailed: false
}

export function setSyncRunning(running: boolean, phase?: string): void {
  mem.running = running
  mem.phase = running ? phase : undefined
  broadcastStatus()
}

export function setSyncPhase(phase: string): void {
  mem.phase = phase
  broadcastStatus()
}

/** 오류 기록. 직전과 다른 오류면 true (알림을 한 번만 띄우기 위해) */
export function setLastError(message: string | null): boolean {
  const isNew = message !== null && message !== mem.lastError
  mem.lastError = message
  return isNew
}

export function getLastError(): string | null {
  return mem.lastError
}

/** 인증 실패 여부 — 연결 상태 'error' 표시용 */
export function noteApiOutcome(err: NaverApiError | null): void {
  if (!err) mem.authFailed = false
  else if (err.kind === 'auth') mem.authFailed = true
}

export function readLastSyncAt(): string | null {
  try {
    const r = getDb().prepare(`SELECT last_sync_at FROM sync_state WHERE id = 1`).get() as { last_sync_at: string | null } | undefined
    return r?.last_sync_at ?? null
  } catch {
    return null
  }
}

export function buildSyncStatus(): SyncStatus {
  const cred = readCredentials()
  const connection: SyncStatus['connection'] =
    cred === null ? 'not-configured' : cred === 'unreadable' ? 'secret-unreadable' : mem.authFailed ? 'error' : 'ok'
  return {
    running: mem.running,
    phase: mem.phase,
    lastSyncAt: readLastSyncAt(),
    lastError: mem.lastError,
    connection
  }
}

export function broadcastStatus(): void {
  try {
    emit('sync:status', buildSyncStatus())
  } catch (e) {
    log.warn('수집 상태 방송 실패', (e as Error).message)
  }
}
