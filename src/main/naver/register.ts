// 이 도메인의 IPC 핸들러 등록 진입점 (main/index.ts에서 호출)
import { getDb } from '../db'
import { handle, notifyChanged, UserError } from '../ipc'
import { log } from '../logger'
import { getSettings } from '../services/config'
import { refreshBadges } from '../services/status'
import { readCredentials } from './auth'
import { approveCancel, confirmOrders, delayDispatch, refreshProductOrders } from './actions'
import { isNaverLocked, setTestMode, TEST_MODE_LABEL } from '../services/testMode'
import { recordJob } from '../services/jobs'
import { runSync, scheduleAutoSync, stopAutoSync } from './sync'
import { broadcastStatus } from './state'

export function register(): void {
  handle('sync:run', async (req) => {
    const reason = req?.reason ?? 'manual'
    return runSync(reason)
  })
  handle('naver:confirm', (req) => confirmOrders(req?.productOrderIds ?? [], { retryOf: req?.retryOf ?? null }))
  handle('naver:delay', (req) => {
    if (!req) throw new UserError('발송지연 정보가 없습니다.')
    return delayDispatch(req.productOrderIds ?? [], req.reason, req.detail, req.dueDate, { retryOf: req.retryOf ?? null })
  })
  handle('naver:approveCancel', (req) => approveCancel(req?.productOrderIds ?? [], { retryOf: req?.retryOf ?? null }))
  handle('naver:refresh', async (req) => {
    const ids = req?.productOrderIds ?? []
    if (!ids.length) throw new UserError('다시 조회할 주문을 선택해 주세요.')
    await refreshProductOrders(ids)
    refreshBadges()
  })
  handle('naver:setTestMode', async (req) => {
    const r = await setTestMode(!!req?.on)
    if (r.on) stopAutoSync()
    else scheduleAutoSync()
    recordJob('SETTINGS', `${TEST_MODE_LABEL} ${r.on ? '켬' : '끔'}${r.on && r.backup ? ' · 시작 전 백업 생성' : ''}`)
    broadcastStatus()
    return r
  })
}

/** 앱 준비 후 백그라운드 시작 작업 */
export async function onAppReady(): Promise<void> {
  broadcastStatus()
  const cred = readCredentials()
  const ready = cred !== null && cred !== 'unreadable'
  if (isNaverLocked()) {
    // 테스트 모드: 시작 수집·중단 작업 재조회·자동 새로고침 모두 하지 않는다
    log.warn(`${TEST_MODE_LABEL} — 시작 수집·자동 새로고침을 하지 않습니다`)
    return
  }
  if (ready) {
    await reconcileInterruptedJobs()
    if (getSettings().collect.autoOnStart) {
      const r = await runSync('startup')
      if (r.error) log.warn('시작 수집 실패', r.error)
    }
  }
  scheduleAutoSync()
}

interface InterruptedJob {
  job_id: number
  type: string
  memo: string | null
  meta: string | null
}

const RECONCILE_NOTE = '다음 실행 때 네이버 재조회로 상태를 정리했습니다'

/** 앱이 변경 호출 도중 종료되어 '중단됨'으로 남은 작업 → 대상 상품주문을 한 번 재조회해 실제 상태로 맞춘다 */
async function reconcileInterruptedJobs(): Promise<void> {
  const db = getDb()
  const jobs = db
    .prepare(`SELECT job_id, type, memo, meta FROM jobs WHERE status = 'interrupted' AND type IN ('CONFIRM','DISPATCH','DELAY','CANCEL_APPROVE') ORDER BY job_id`)
    .all() as InterruptedJob[]
  for (const j of jobs) {
    let meta: Record<string, unknown> = {}
    try {
      meta = j.meta ? (JSON.parse(j.meta) as Record<string, unknown>) : {}
    } catch {
      meta = {}
    }
    if (meta.reconciledAt) continue
    const fromItems = (db.prepare(`SELECT DISTINCT product_order_id FROM job_items WHERE job_id = ? AND product_order_id IS NOT NULL`).all(j.job_id) as {
      product_order_id: string
    }[]).map((r) => r.product_order_id)
    const fromMeta = Array.isArray(meta.productOrderIds) ? (meta.productOrderIds as unknown[]).map(String) : []
    const ids = [...new Set([...fromMeta, ...fromItems])]
    try {
      if (ids.length) await refreshProductOrders(ids)
      const nextMeta = { ...meta, reconciledAt: new Date().toISOString() }
      const memo = [j.memo, `${RECONCILE_NOTE}(${ids.length}건)`].filter(Boolean).join(' · ')
      db.prepare(`UPDATE jobs SET memo = ?, meta = ? WHERE job_id = ?`).run(memo, JSON.stringify(nextMeta), j.job_id)
      log.info(`중단된 작업 #${j.job_id}(${j.type}) 재조회 정리 ${ids.length}건`)
    } catch (e) {
      // 네트워크 등으로 실패하면 다음 실행 때 다시 시도
      log.warn(`중단된 작업 #${j.job_id} 재조회 실패 — 다음 실행 때 다시 시도합니다`, (e as Error).message)
      break
    }
  }
  if (jobs.length) {
    notifyChanged('jobs', 'orders')
    refreshBadges()
  }
}
