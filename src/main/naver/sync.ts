// 주문 수집 엔진 — 변경 목록 → 상세 → DB upsert (13장 수집 흐름)
import { getDb, nowIso } from '../db'
import { emit, notifyChanged, toast } from '../ipc'
import { log } from '../logger'
import { getSettings } from '../services/config'
import { recordJob } from '../services/jobs'
import { refreshBadges } from '../services/status'
import { isNaverLocked, TEST_MODE_LABEL } from '../services/testMode'
import { readCredentials, MSG_NOT_CONFIGURED, MSG_UNREADABLE } from './auth'
import { DAY_MS, dayWindows, fetchConditional, fetchLastChanged, queryDetailsAll, type RangeType } from './api'
import { NaverApiError } from './errors'
import { upsertDetails, type UpsertSummary } from './mapper'
import { showOsNotification } from './notify'
import { broadcastStatus, noteApiOutcome, setLastError, setSyncPhase, setSyncRunning } from './state'
import type { ChangeInfo, NaverDetail } from './types'

export interface SyncSummary {
  changed: number
  newOrders: number
  newCancelRequests: number
  error?: string
}

type SyncReason = 'startup' | 'timer' | 'manual' | 'restore'

export const MSG_TEST_MODE = `${TEST_MODE_LABEL} 중이라 주문을 가져오지 않습니다. 앱에서 시험한 내용이 네이버 값으로 되돌아가지 않게 막았습니다.`

/** 직전 수집과 겹치게 시작하는 시간 (누락 방지) */
const OVERLAP_MS = 5 * 60 * 1000
const RESYNC_EVERY_MS = DAY_MS
const RESYNC_RANGE_TYPES: RangeType[] = ['CLAIM_COMPLETED_DATETIME', 'PURCHASE_DECIDED_DATETIME', 'DISPATCHED_DATETIME']

interface SyncStateRow {
  last_changed_from: string | null
  last_sync_at: string | null
  last_full_resync_at: string | null
  initial_done: number
}

let current: Promise<SyncSummary> | null = null
let timer: ReturnType<typeof setInterval> | null = null

export function isSyncRunning(): boolean {
  return current !== null
}

/** 변경 목록 → 상세 → DB upsert. 동시에 두 번 돌지 않게 내부에서 잠금(진행 중이면 그 결과를 함께 기다림) */
export async function runSync(reason: SyncReason = 'manual'): Promise<SyncSummary> {
  if (current) return current
  // 테스트 모드: 다시 가져오면 앱에서 시험 처리한 상태·테스트용으로 바꾼 정보가 네이버 값으로 덮어써진다
  if (isNaverLocked()) {
    log.info(`주문 수집 건너뜀 (${reason}) — ${TEST_MODE_LABEL}`)
    return { changed: 0, newOrders: 0, newCancelRequests: 0, error: MSG_TEST_MODE }
  }
  current = doSync(reason).finally(() => {
    current = null
  })
  return current
}

/** 자동 새로고침 타이머 시작/재설정 (설정 변경 시 다시 호출) */
export function scheduleAutoSync(): void {
  stopAutoSync()
  let minutes = 0
  try {
    minutes = getSettings().collect.refreshMinutes
  } catch {
    minutes = 0
  }
  if (!minutes || minutes <= 0 || isNaverLocked()) return
  timer = setInterval(() => {
    const cred = readCredentials()
    if (!cred || cred === 'unreadable') return
    void runSync('timer').catch((e) => log.error('자동 수집 실패', e))
  }, minutes * 60 * 1000)
  timer.unref?.()
}

export function stopAutoSync(): void {
  if (timer) clearInterval(timer)
  timer = null
}

function readState(): SyncStateRow {
  return getDb().prepare(`SELECT last_changed_from, last_sync_at, last_full_resync_at, initial_done FROM sync_state WHERE id = 1`).get() as SyncStateRow
}

function writeState(patch: Partial<SyncStateRow>): void {
  const keys = Object.keys(patch) as (keyof SyncStateRow)[]
  if (!keys.length) return
  getDb()
    .prepare(`UPDATE sync_state SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = 1`)
    .run(patch)
}

class Acc {
  changed = 0
  inserted = 0
  newOrderIds = new Set<string>()
  newCancelIds = new Set<string>()
  conflicts = new Set<string>()
  autoFixed = 0
  add(s: UpsertSummary): void {
    this.changed += s.changed
    this.inserted += s.inserted
    s.newOrderIds.forEach((x) => this.newOrderIds.add(x))
    s.newCancelRequestIds.forEach((x) => this.newCancelIds.add(x))
    s.addressConflictIds.forEach((x) => this.conflicts.add(x))
    this.autoFixed += s.autoFixedTracking
  }
}

function progress(label: string, done: number, total: number, finished = false): void {
  emit('progress', { key: 'sync', label, done, total, finished })
}

async function doSync(reason: SyncReason): Promise<SyncSummary> {
  const cred = readCredentials()
  if (cred === null || cred === 'unreadable') {
    const msg = cred === null ? MSG_NOT_CONFIGURED : MSG_UNREADABLE
    broadcastStatus()
    return { changed: 0, newOrders: 0, newCancelRequests: 0, error: msg }
  }
  const startedMs = Date.now()
  const startedIso = new Date(startedMs).toISOString()
  const settings = getSettings()
  const acc = new Acc()
  const state = readState()
  const initial = state.initial_done !== 1
  let didResync = false
  setSyncRunning(true, initial ? '최초 수집' : '변경 확인')
  log.info(`주문 수집 시작 (${reason}${initial ? ', 최초 수집' : ''})`)
  try {
    if (initial) {
      await initialCollect(startedMs, settings.collect.initialDays, acc)
      writeState({ initial_done: 1, last_changed_from: startedIso, last_full_resync_at: startedIso })
    } else {
      await incrementalCollect(state, startedMs, Math.max(settings.collect.initialDays, settings.collect.resyncDays), acc)
      writeState({ last_changed_from: startedIso })
      const lastFull = state.last_full_resync_at ? new Date(state.last_full_resync_at).getTime() : 0
      if (startedMs - lastFull >= RESYNC_EVERY_MS) {
        await dailyResync(startedMs, settings.collect.resyncDays, acc)
        writeState({ last_full_resync_at: new Date().toISOString() })
        didResync = true
      }
    }
    writeState({ last_sync_at: nowIso() })
    noteApiOutcome(null)
    setLastError(null)

    const summary: SyncSummary = { changed: acc.changed, newOrders: acc.newOrderIds.size, newCancelRequests: acc.newCancelIds.size }
    const memo = [
      initial ? `최초 수집 ${settings.collect.initialDays}일` : didResync ? '변경 확인 + 하루 1회 재동기화' : '',
      `변경 ${acc.changed}건, 신규 ${summary.newOrders}건, 취소요청 ${summary.newCancelRequests}건`,
      acc.conflicts.size ? `주소 확인 필요 ${acc.conflicts.size}건` : '',
      acc.autoFixed ? `송장 수정 자동 완료 ${acc.autoFixed}건` : ''
    ]
      .filter(Boolean)
      .join(' · ')
    if (reason !== 'timer' || acc.changed > 0) {
      recordJob('SYNC', memo, { total: acc.changed, success: acc.changed, meta: { reason, initial, resync: didResync, ms: Date.now() - startedMs } })
    }
    log.info(`주문 수집 완료: ${memo}`)

    if (!initial && settings.collect.notify) notifyOs(summary)
    if (initial && acc.inserted > 0) toast('success', `최근 ${settings.collect.initialDays}일 주문 ${acc.inserted}건을 가져왔습니다.`)
    if (acc.conflicts.size) {
      toast('warn', `네이버 배송지가 앱에서 바꾼 주소와 다르게 바뀐 주문이 ${acc.conflicts.size}건 있습니다. 주소를 확인해 주세요.`, {
        action: { label: '주문 보기', navigate: { page: 'orders', tab: 'ready' } }
      })
    }
    return summary
  } catch (e) {
    const err = e instanceof NaverApiError ? e : null
    const msg = (e as Error).message || '주문 수집 중 오류가 발생했습니다.'
    if (err) noteApiOutcome(err)
    else log.error('주문 수집 오류', e)
    const isNewError = setLastError(msg)
    if (isNewError) {
      toast('error', `주문 수집에 실패했습니다. ${msg}`, { action: { label: '처리 내역', navigate: { page: 'jobs' } } })
      try {
        recordJob('ERROR', `주문 수집 실패: ${msg}`, { meta: { reason, code: err?.code ?? null, kind: err?.kind ?? 'internal' } })
      } catch (re) {
        log.error('오류 기록 실패', re)
      }
    }
    log.warn(`주문 수집 실패 (${reason})`, msg)
    // 일부 반영된 결과도 화면에 보이게
    return { changed: acc.changed, newOrders: acc.newOrderIds.size, newCancelRequests: acc.newCancelIds.size, error: msg }
  } finally {
    if (acc.changed > 0 || acc.autoFixed > 0) notifyChanged('orders', 'items', 'packages', 'trackingFix')
    try {
      refreshBadges()
    } catch (e) {
      log.warn('배지 갱신 실패', (e as Error).message)
    }
    progress(initial ? '최초 수집' : '주문 수집', 1, 1, true)
    setSyncRunning(false)
  }
}

/** 최초 수집: 결제일 기준 initialDays를 24시간 구간으로 조건형 조회 */
async function initialCollect(nowMs: number, days: number, acc: Acc): Promise<void> {
  const windows = dayWindows(nowMs - days * DAY_MS, nowMs)
  let done = 0
  for (const w of windows) {
    setSyncPhase(`최초 수집 ${done + 1}/${windows.length}일`)
    progress('최초 수집', done, windows.length)
    await fetchConditional('PAYED_DATETIME', w.from, w.to, (details) => acc.add(upsertDetails(details)))
    done++
  }
}

/** 평상시: 직전 수집 5분 전부터 지금까지 변경 목록 → 상세 300건씩 */
async function incrementalCollect(state: SyncStateRow, nowMs: number, maxBackDays: number, acc: Acc): Promise<void> {
  const last = state.last_changed_from ? new Date(state.last_changed_from).getTime() : nowMs - DAY_MS
  const floor = nowMs - maxBackDays * DAY_MS
  const fromMs = Math.max(floor, (Number.isNaN(last) ? nowMs - DAY_MS : last) - OVERLAP_MS)
  const windows = dayWindows(fromMs, nowMs)
  const info = new Map<string, ChangeInfo>()
  let i = 0
  for (const w of windows) {
    setSyncPhase(windows.length > 1 ? `변경 확인 ${i + 1}/${windows.length}` : '변경 확인')
    const list = await fetchLastChanged(w.from, w.to)
    for (const c of list) {
      const prev = info.get(c.productOrderId)
      info.set(c.productOrderId, {
        lastChangedType: c.lastChangedType,
        lastChangedDate: c.lastChangedDate,
        // 같은 구간에 여러 번 바뀌었으면 배송지 변경 여부는 누적
        receiverAddressChanged: !!(c.receiverAddressChanged || prev?.receiverAddressChanged || c.lastChangedType === 'DELIVERY_ADDRESS_CHANGED')
      })
    }
    i++
  }
  const ids = [...info.keys()]
  if (!ids.length) return
  setSyncPhase(`상세 조회 ${ids.length}건`)
  let done = 0
  await queryDetailsAll(ids, (details) => {
    acc.add(upsertDetails(details, { changeInfo: info }))
    done += details.length
    progress('주문 상세 조회', done, ids.length)
  })
}

/** 하루 1회: 클레임 완료·구매확정·발송 일시 기준 조건형 조회 + 로컬 미완료 주문 재조회 (반품·구매확정·확정 수수료 반영) */
async function dailyResync(nowMs: number, days: number, acc: Acc): Promise<void> {
  const windows = dayWindows(nowMs - days * DAY_MS, nowMs)
  const total = windows.length * RESYNC_RANGE_TYPES.length + 1
  let step = 0
  const seen = new Set<string>()
  const onPage = (details: NaverDetail[]) => {
    details.forEach((d) => seen.add(d.productOrder.productOrderId))
    acc.add(upsertDetails(details))
  }
  for (const rt of RESYNC_RANGE_TYPES) {
    for (const w of windows) {
      setSyncPhase(`재동기화 ${step + 1}/${total}`)
      progress('상태 재동기화', step, total)
      await fetchConditional(rt, w.from, w.to, onPage)
      step++
    }
  }
  // 조건형 조회에 안 잡힌 미완료 주문(배송중·결제완료·진행 중 클레임 등) 재조회
  const sinceIso = new Date(nowMs - days * DAY_MS).toISOString()
  const pending = (
    getDb()
      .prepare(
        `SELECT product_order_id FROM product_orders
         WHERE payment_at >= ? AND (status IN ('PAYMENT_WAITING','PAYED','DELIVERING','DELIVERED')
           OR (claim_status IS NOT NULL AND claim_status NOT IN ('CANCEL_DONE','RETURN_DONE','EXCHANGE_DONE','CANCEL_REJECT','RETURN_REJECT','EXCHANGE_REJECT','ADMIN_CANCEL_DONE','ADMIN_CANCEL_REJECT'))
           OR (fee_actual IS NULL AND status NOT IN ('CANCELED','CANCELED_BY_NOPAYMENT','RETURNED')))`
      )
      .all(sinceIso) as { product_order_id: string }[]
  )
    .map((r) => r.product_order_id)
    .filter((id) => !seen.has(id))
  if (pending.length) {
    setSyncPhase(`미완료 주문 재조회 ${pending.length}건`)
    await queryDetailsAll(pending, (details) => acc.add(upsertDetails(details)))
  }
  progress('상태 재동기화', total, total)
}

function notifyOs(s: SyncSummary): void {
  if (s.newOrders > 0 && s.newCancelRequests > 0) {
    showOsNotification('복스마트', `새 주문 ${s.newOrders}건, 취소요청 ${s.newCancelRequests}건이 들어왔습니다.`, { page: 'orders', tab: 'cancel' })
  } else if (s.newOrders > 0) {
    showOsNotification('복스마트 · 새 주문', `새 주문 ${s.newOrders}건이 들어왔습니다.`, { page: 'orders', tab: 'new' })
  } else if (s.newCancelRequests > 0) {
    showOsNotification('복스마트 · 취소요청', `취소요청 ${s.newCancelRequests}건이 들어왔습니다. 발송 전에 확인해 주세요.`, { page: 'orders', tab: 'cancel' })
  }
}
