// 네이버 상태 변경 호출 — 다른 화면(주문·송장정보 등록)이 이 함수들만 호출한다.
// ⚠️ 시그니처(이름·인자·반환형)는 다른 모듈과의 계약이므로 바꾸지 않는다.
import { CARRIERS, DELAY_REASONS, DISPATCH_BLOCK_CLAIM_STATUS, carrierLabel, type CarrierKey } from '@shared/constants'
import { josa, toNaverIso } from '@shared/format'
import { getDb, nowIso } from '../db'
import { emit, notifyChanged, toast, UserError } from '../ipc'
import { log } from '../logger'
import { createBackup } from '../services/backup'
import { assertNaverReadAllowed, isNaverLocked } from '../services/testMode'
import { addJobItems, addOrderHistory, finishJob, recordJob, startJob, type JobItemInput } from '../services/jobs'
import { refreshBadges } from '../services/status'
import { requireCredentials } from './auth'
import { chunk, MAX_CONFIRM, MAX_DISPATCH, postApproveCancel, postConfirm, postDelay, postDispatch, queryDetailsAll, type DispatchEntry } from './api'
import { describeNaverFailure, isUnknownOutcome, MSG_UNKNOWN_RESULT, NaverApiError } from './errors'
import { upsertDetails } from './mapper'
import { noteApiOutcome } from './state'
import type { ChangeResponse, NaverDetail } from './types'

export interface ActionItemResult {
  productOrderId: string
  result: 'success' | 'fail' | 'excluded'
  code?: string
  /** 네이버 메시지 원문 또는 앱 사유 */
  message?: string
}

export interface ActionOutcome {
  jobId: number
  results: ActionItemResult[]
}

const MSG_NO_RESULT = '네이버 응답에 이 건의 결과가 없습니다 — 재조회 필요'
const MSG_STOPPED = '앞선 호출이 실패해 보내지 않았습니다'
const MSG_RECONCILED = '재조회로 처리 완료를 확인했습니다'

function uniq(ids: string[]): string[] {
  return [...new Set((ids ?? []).map((x) => String(x).trim()).filter(Boolean))]
}

function progress(key: string, label: string, done: number, total: number, finished = false): void {
  emit('progress', { key, label, done, total, finished })
}

function afterChange(...scopes: Parameters<typeof notifyChanged>): void {
  notifyChanged(...scopes)
  try {
    refreshBadges()
  } catch (e) {
    log.warn('배지 갱신 실패', (e as Error).message)
  }
}

/** 실패 응답 → 결과 행. job_items용 메시지는 코드 + 한글 설명 + 원문 */
function failItem(productOrderId: string, code: string | null | undefined, raw: string | null | undefined): { result: ActionItemResult; job: JobItemInput } {
  return {
    result: { productOrderId, result: 'fail', code: code ?? undefined, message: raw ?? undefined },
    job: { productOrderId, result: 'fail', errorCode: code ?? null, message: describeNaverFailure(code, raw) }
  }
}

/** 호출 전체가 실패한 경우 (요청 단위 오류) */
function failFromError(productOrderId: string, e: unknown): { result: ActionItemResult; job: JobItemInput } {
  if (isUnknownOutcome(e)) {
    return {
      result: { productOrderId, result: 'fail', code: 'NETWORK', message: MSG_UNKNOWN_RESULT },
      job: { productOrderId, result: 'fail', errorCode: 'NETWORK', message: MSG_UNKNOWN_RESULT }
    }
  }
  const err = e as NaverApiError
  const code = err.code ?? (e instanceof NaverApiError ? err.kind.toUpperCase() : 'ERROR')
  return {
    result: { productOrderId, result: 'fail', code, message: err.naverMessage ?? err.message },
    job: { productOrderId, result: 'fail', errorCode: code, message: err.naverMessage ? describeNaverFailure(code, err.naverMessage) : err.message }
  }
}

/** 이후 호출을 멈춰야 하는 오류 (결과 미확인·인증·키 문제) */
function isFatal(e: unknown): boolean {
  return e instanceof NaverApiError && (e.unknownOutcome || e.kind === 'auth' || e.kind === 'credentials' || e.kind === 'rate')
}

function stoppedItem(productOrderId: string, cause: unknown): { result: ActionItemResult; job: JobItemInput } {
  if (isUnknownOutcome(cause)) return failFromError(productOrderId, cause)
  const msg = `${MSG_STOPPED} (${(cause as Error).message})`
  return { result: { productOrderId, result: 'fail', code: 'STOPPED', message: msg }, job: { productOrderId, result: 'fail', errorCode: 'STOPPED', message: msg } }
}

function lookupResult(r: ChangeResponse, id: string): { ok: true } | { ok: false; code?: string | null; message?: string | null } | null {
  if ((r.data?.successProductOrderIds ?? []).includes(id)) return { ok: true }
  const f = (r.data?.failProductOrderInfos ?? []).find((x) => x.productOrderId === id)
  if (f) return { ok: false, code: f.code, message: f.message }
  return null
}

/** 재조회해서 DB 반영 — 실패해도 throw하지 않고 false */
async function tryRefresh(ids: string[]): Promise<boolean> {
  if (!ids.length) return true
  try {
    await refreshProductOrders(ids)
    return true
  } catch (e) {
    log.warn('결과 확인용 재조회 실패', (e as Error).message)
    return false
  }
}

/** 테스트 모드(네이버 반영 잠금) 중 처리한 작업은 처리 내역 메모 앞에 [테스트]를 붙인다 */
const jobMemo = (memo: string): string => (isNaverLocked() ? `[테스트] ${memo}` : memo)

// ── 발주확인 ─────────────────────────────────────────────

/** 발주확인 — 30건씩 나눠 호출, 처리 내역(CONFIRM) 기록, 성공 건 DB 갱신(place_order_status=OK) */
export async function confirmOrders(productOrderIds: string[], opts: { retryOf?: number | null } = {}): Promise<ActionOutcome> {
  const ids = uniq(productOrderIds)
  if (!ids.length) throw new UserError('발주확인할 주문을 선택해 주세요.')
  requireCredentials()
  const db = getDb()
  const jobId = startJob('CONFIRM', { total: ids.length, retryOf: opts.retryOf ?? null, meta: { productOrderIds: ids } })
  const results = new Map<string, ActionItemResult>()
  const jobItems: JobItemInput[] = []
  const addressChanged = new Set<string>()
  const unknown: string[] = []
  const markOk = db.prepare(
    `UPDATE product_orders SET place_order_status = 'OK', place_order_at = COALESCE(place_order_at, ?) WHERE product_order_id = ?`
  )
  let done = 0
  let stopCause: unknown = null
  try {
    for (const part of chunk(ids, MAX_CONFIRM)) {
      if (stopCause) {
        for (const id of part) {
          const f = stoppedItem(id, stopCause)
          results.set(id, f.result)
          jobItems.push(f.job)
          if (isUnknownOutcome(stopCause)) unknown.push(id)
        }
        continue
      }
      try {
        const r = await postConfirm(part)
        const now = nowIso()
        const okInfos = r.data?.successProductOrderInfos ?? []
        const okSet = new Set(okInfos.map((x) => x.productOrderId))
        db.transaction(() => {
          for (const info of okInfos) {
            markOk.run(now, info.productOrderId)
            if (info.isReceiverAddressChanged) addressChanged.add(info.productOrderId)
          }
        })()
        for (const id of part) {
          if (okSet.has(id)) {
            results.set(id, { productOrderId: id, result: 'success' })
            jobItems.push({ productOrderId: id, result: 'success', message: addressChanged.has(id) ? '발주확인 완료 · 배송지 변경됨' : null })
            continue
          }
          const f = (r.data?.failProductOrderInfos ?? []).find((x) => x.productOrderId === id)
          const item = f ? failItem(id, f.code, f.message) : failItem(id, 'NO_RESULT', MSG_NO_RESULT)
          if (!f) unknown.push(id)
          results.set(id, item.result)
          jobItems.push(item.job)
        }
        noteApiOutcome(null)
      } catch (e) {
        if (e instanceof NaverApiError) noteApiOutcome(e)
        for (const id of part) {
          const f = failFromError(id, e)
          results.set(id, f.result)
          jobItems.push(f.job)
          if (isUnknownOutcome(e)) unknown.push(id)
        }
        if (isFatal(e)) stopCause = e
      }
      done += part.length
      progress('confirm', '발주확인', done, ids.length)
    }

    // 결과 미확인 건 재조회로 확인
    if (unknown.length && (await tryRefresh(unknown))) {
      const st = db.prepare(`SELECT place_order_status FROM product_orders WHERE product_order_id = ?`)
      for (const id of unknown) {
        const row = st.get(id) as { place_order_status: string | null } | undefined
        if (row?.place_order_status === 'OK') {
          results.set(id, { productOrderId: id, result: 'success', message: MSG_RECONCILED })
          const ji = jobItems.find((j) => j.productOrderId === id)
          if (ji) Object.assign(ji, { result: 'success', errorCode: null, message: MSG_RECONCILED })
        }
      }
    }
    // 배송지가 바뀐 건은 상세 재조회 후 주황 표시
    if (addressChanged.size) {
      const list = [...addressChanged]
      await tryRefresh(list)
      const flag = db.prepare(`UPDATE product_orders SET naver_address_changed = 1 WHERE product_order_id = ?`)
      db.transaction(() => list.forEach((id) => flag.run(id)))()
      list.forEach((id) => addOrderHistory(id, 'address', '발주확인 응답에서 배송지 변경이 확인되었습니다.'))
      toast('warn', `발주확인한 주문 중 배송지가 바뀐 주문이 ${list.length}건 있습니다. 주소를 확인해 주세요.`)
    }
    for (const [id, r] of results) if (r.result === 'success' && r.message !== MSG_RECONCILED) addOrderHistory(id, 'app', '발주확인 처리')
  } finally {
    addJobItems(jobId, jobItems)
    const s = [...results.values()]
    const ok = s.filter((x) => x.result === 'success').length
    finishJob(jobId, { total: ids.length, memo: jobMemo(`발주확인 ${ok}건 성공${s.length - ok ? `, ${s.length - ok}건 실패` : ''}`) })
    progress('confirm', '발주확인', ids.length, ids.length, true)
    afterChange('orders', 'jobs')
  }
  return { jobId, results: ids.map((id) => results.get(id) ?? { productOrderId: id, result: 'fail', message: MSG_NO_RESULT }) }
}

// ── 1건씩 호출하는 변경 (발송지연·취소승인) ──────────────────

async function runSingleCalls(
  ids: string[],
  key: string,
  label: string,
  call: (id: string) => Promise<ChangeResponse>,
  onSuccess: (id: string) => void
): Promise<{ results: Map<string, ActionItemResult>; jobItems: JobItemInput[]; unknown: string[] }> {
  const results = new Map<string, ActionItemResult>()
  const jobItems: JobItemInput[] = []
  const unknown: string[] = []
  let stopCause: unknown = null
  let done = 0
  for (const id of ids) {
    if (stopCause) {
      const f = stoppedItem(id, stopCause)
      results.set(id, f.result)
      jobItems.push(f.job)
      if (isUnknownOutcome(stopCause)) unknown.push(id)
      continue
    }
    try {
      const r = await call(id)
      const hit = lookupResult(r, id)
      if (hit?.ok) {
        onSuccess(id)
        results.set(id, { productOrderId: id, result: 'success' })
        jobItems.push({ productOrderId: id, result: 'success' })
      } else {
        const f = hit ? failItem(id, hit.code, hit.message) : failItem(id, 'NO_RESULT', MSG_NO_RESULT)
        if (!hit) unknown.push(id)
        results.set(id, f.result)
        jobItems.push(f.job)
      }
      noteApiOutcome(null)
    } catch (e) {
      if (e instanceof NaverApiError) noteApiOutcome(e)
      const f = failFromError(id, e)
      results.set(id, f.result)
      jobItems.push(f.job)
      if (isUnknownOutcome(e)) unknown.push(id)
      if (isFatal(e)) stopCause = e
    }
    done++
    progress(key, label, done, ids.length)
  }
  return { results, jobItems, unknown }
}

/** 발송지연 — 1건씩 호출. dueDate는 'YYYY-MM-DD'(KST). 처리 내역(DELAY) 기록, 성공 건 delay_* 갱신 */
export async function delayDispatch(
  productOrderIds: string[],
  reason: string,
  detail: string,
  dueDate: string,
  opts: { retryOf?: number | null } = {}
): Promise<ActionOutcome> {
  const ids = uniq(productOrderIds)
  if (!ids.length) throw new UserError('발송지연 처리할 주문을 선택해 주세요.')
  const reasonDef = DELAY_REASONS.find((r) => r.code === reason)
  if (!reasonDef) throw new UserError('발송지연 사유를 선택해 주세요.')
  const detailText = (detail ?? '').trim()
  if (!detailText) throw new UserError('발송지연 상세 사유를 입력해 주세요.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate ?? '') || Number.isNaN(new Date(`${dueDate}T00:00:00+09:00`).getTime())) {
    throw new UserError('발송예정일을 YYYY-MM-DD 형식으로 입력해 주세요.')
  }
  const dueNaver = `${dueDate}T23:59:59.000+09:00`
  const dueIso = new Date(dueNaver).toISOString()
  if (new Date(dueNaver).getTime() < Date.now()) throw new UserError('발송예정일은 오늘 이후 날짜로 입력해 주세요.')
  requireCredentials()
  const db = getDb()
  const jobId = startJob('DELAY', {
    total: ids.length,
    retryOf: opts.retryOf ?? null,
    memo: jobMemo(`${reasonDef.label} · 예정일 ${dueDate}`),
    meta: { reason, detail: detailText, dueDate, productOrderIds: ids }
  })
  const up = db.prepare(
    `UPDATE product_orders SET delay_reason = ?, delay_detail = ?, delay_due_at = ?, dispatch_due_at = ? WHERE product_order_id = ?`
  )
  let out: Awaited<ReturnType<typeof runSingleCalls>> = { results: new Map(), jobItems: [], unknown: [] }
  try {
    out = await runSingleCalls(
      ids,
      'delay',
      '발송지연',
      (id) => postDelay(id, { dispatchDueDate: dueNaver, delayedDispatchReason: reason, dispatchDelayedDetailedReason: detailText }),
      (id) => {
        up.run(reason, detailText, dueIso, dueIso, id)
        addOrderHistory(id, 'app', `발송지연 처리 (${reasonDef.label}, 발송예정일 ${dueDate})`)
      }
    )
    if (out.unknown.length && (await tryRefresh(out.unknown))) {
      const st = db.prepare(`SELECT delay_reason, dispatch_due_at FROM product_orders WHERE product_order_id = ?`)
      for (const id of out.unknown) {
        const row = st.get(id) as { delay_reason: string | null; dispatch_due_at: string | null } | undefined
        if (row?.delay_reason === reason && row.dispatch_due_at === dueIso) {
          out.results.set(id, { productOrderId: id, result: 'success', message: MSG_RECONCILED })
          const ji = out.jobItems.find((j) => j.productOrderId === id)
          if (ji) Object.assign(ji, { result: 'success', errorCode: null, message: MSG_RECONCILED })
        }
      }
    }
  } finally {
    addJobItems(jobId, out.jobItems)
    const ok = [...out.results.values()].filter((x) => x.result === 'success').length
    finishJob(jobId, { total: ids.length, memo: jobMemo(`${reasonDef.label} · 예정일 ${dueDate} · ${ok}건 성공${ids.length - ok ? `, ${ids.length - ok}건 실패` : ''}`) })
    progress('delay', '발송지연', ids.length, ids.length, true)
    afterChange('orders', 'jobs')
  }
  return { jobId, results: ids.map((id) => out.results.get(id) ?? { productOrderId: id, result: 'fail', message: MSG_NO_RESULT }) }
}

/** 취소 승인 — 1건씩 호출. 처리 내역(CANCEL_APPROVE) 기록 후 해당 건 상세 재조회 */
export async function approveCancel(productOrderIds: string[], opts: { retryOf?: number | null } = {}): Promise<ActionOutcome> {
  const ids = uniq(productOrderIds)
  if (!ids.length) throw new UserError('취소 승인할 주문을 선택해 주세요.')
  requireCredentials()
  const jobId = startJob('CANCEL_APPROVE', { total: ids.length, retryOf: opts.retryOf ?? null, meta: { productOrderIds: ids } })
  const cancelDone = getDb().prepare(
    `UPDATE product_orders SET status = 'CANCELED', claim_status = 'CANCEL_DONE', last_changed_at = ? WHERE product_order_id = ?`
  )
  let out: Awaited<ReturnType<typeof runSingleCalls>> = { results: new Map(), jobItems: [], unknown: [] }
  try {
    out = await runSingleCalls(
      ids,
      'cancelApprove',
      '취소 승인',
      (id) => postApproveCancel(id),
      (id) => {
        // 테스트 모드에서는 네이버 재조회를 하지 않으므로 앱 안의 상태만 '취소 완료'로 바꾼다
        if (isNaverLocked()) cancelDone.run(nowIso(), id)
        addOrderHistory(id, 'app', isNaverLocked() ? '취소 승인 처리 (테스트 모드 · 네이버 미반영)' : '취소 승인 처리')
      }
    )
    // 처리한 건 전부(성공·결과 미확인) 재조회해 상태 반영
    const toRefresh = ids.filter((id) => out.results.get(id)?.result === 'success' || out.unknown.includes(id))
    if (toRefresh.length && (await tryRefresh(toRefresh))) {
      const st = getDb().prepare(`SELECT status, claim_status FROM product_orders WHERE product_order_id = ?`)
      for (const id of out.unknown) {
        const row = st.get(id) as { status: string; claim_status: string | null } | undefined
        if (row && (row.status === 'CANCELED' || row.claim_status === 'CANCEL_DONE' || row.claim_status === 'CANCELING')) {
          out.results.set(id, { productOrderId: id, result: 'success', message: MSG_RECONCILED })
          const ji = out.jobItems.find((j) => j.productOrderId === id)
          if (ji) Object.assign(ji, { result: 'success', errorCode: null, message: MSG_RECONCILED })
        }
      }
    }
  } finally {
    addJobItems(jobId, out.jobItems)
    const ok = [...out.results.values()].filter((x) => x.result === 'success').length
    finishJob(jobId, { total: ids.length, memo: jobMemo(`취소 승인 ${ok}건 성공${ids.length - ok ? `, ${ids.length - ok}건 실패` : ''}`) })
    progress('cancelApprove', '취소 승인', ids.length, ids.length, true)
    afterChange('orders', 'packages', 'jobs')
  }
  return { jobId, results: ids.map((id) => out.results.get(id) ?? { productOrderId: id, result: 'fail', message: MSG_NO_RESULT }) }
}

// ── 일괄 발송처리 ─────────────────────────────────────────

export interface DispatchGroupInput {
  packageNo: string
  productOrderIds: string[]
  carrier: CarrierKey
  trackingNo: string
}

export interface DispatchGroupOutcome {
  packageNo: string
  trackingNo: string
  /** success: 전부 성공 / partial: 일부 성공 / fail: 전부 실패 / excluded: 재확인 중 제외 */
  result: 'success' | 'partial' | 'fail' | 'excluded'
  reason?: string
  items: ActionItemResult[]
}

export interface DispatchOutcome {
  jobId: number
  groups: DispatchGroupOutcome[]
  /** 재조회 단계에서 제외된 그룹 수 */
  excludedOnRecheck: number
}

const CANCELED_STATUSES = new Set(['CANCELED', 'CANCELED_BY_NOPAYMENT'])
const CANCEL_REQ_CLAIMS = new Set(['CANCEL_REQUEST', 'CANCELING', 'ADMIN_CANCELING'])

/** 테스트 모드용 — 재조회 대신 앱 DB의 상태로 판정에 필요한 값만 채운다 */
function localDetails(ids: string[]): NaverDetail[] {
  const st = getDb().prepare(`SELECT product_order_id, status, claim_status, tracking_no FROM product_orders WHERE product_order_id = ?`)
  const out: NaverDetail[] = []
  for (const id of uniq(ids)) {
    const r = st.get(id) as { product_order_id: string; status: string; claim_status: string | null; tracking_no: string | null } | undefined
    if (!r) continue
    out.push({
      productOrder: { productOrderId: r.product_order_id, productOrderStatus: r.status, claimStatus: r.claim_status },
      delivery: r.tracking_no ? { trackingNumber: r.tracking_no } : null
    } as unknown as NaverDetail)
  }
  return out
}

/** 재조회 결과로 그룹 제외 사유 판정 (없으면 null) */
function recheckReason(members: NaverDetail[]): string | null {
  for (const d of members) {
    const cs = d.productOrder.claimStatus ?? ''
    if (CANCEL_REQ_CLAIMS.has(cs)) return '재확인 중 취소요청 발생'
  }
  for (const d of members) {
    const cs = d.productOrder.claimStatus ?? ''
    if (CANCELED_STATUSES.has(d.productOrder.productOrderStatus) || (cs && DISPATCH_BLOCK_CLAIM_STATUS.includes(cs))) return '취소완료된 상품주문 포함'
  }
  for (const d of members) {
    if (d.productOrder.productOrderStatus !== 'PAYED' || d.delivery?.trackingNumber) return '이미 발송된 상품주문 포함'
  }
  return null
}

/**
 * 일괄 발송처리 (6장·13장 안전장치)
 * 1) 작업 전 자동 백업 2) 대상 전부 상세 재조회 (실패 시 시작하지 않고 throw)
 * 3) 취소요청·취소완료·이미 발송 포함 그룹은 통째로 제외 4) 30건씩 dispatch 호출, 진행률 emit('progress')
 * 5) 성공/실패 건별 job_items 기록, 성공 건만 DB 발송완료(product_orders + packages + tracking_numbers.role) 반영
 */
export async function dispatchGroups(
  groups: DispatchGroupInput[],
  opts: { retryOf?: number | null; fileName?: string | null } = {}
): Promise<DispatchOutcome> {
  if (!groups?.length) throw new UserError('발송처리할 포장을 선택해 주세요.')
  requireCredentials()
  const db = getDb()

  // 0) 입력 검증 — 그룹 단위로 미리 거를 것 (재조회 전). 결과는 입력 순서(인덱스)로 보관
  const outcomes: (DispatchGroupOutcome | undefined)[] = new Array(groups.length).fill(undefined)
  const seenPo = new Map<string, string>()
  const seenPkg = new Set<string>()
  const valid: (DispatchGroupInput & { naverCode: string; idx: number })[] = []
  groups.forEach((g, idx) => {
    const ids = uniq(g.productOrderIds)
    const tracking = String(g.trackingNo ?? '').replace(/[\s-]/g, '')
    const naverCode = (CARRIERS as Record<string, { naverCode: string }>)[g.carrier]?.naverCode ?? ''
    let reason: string | null = null
    if (!ids.length) reason = '포장에 상품주문이 없습니다'
    else if (!tracking) reason = '송장번호가 없습니다'
    else if (!naverCode) reason = `${carrierLabel(g.carrier) || '택배사'}는 네이버 택배사 코드가 없어 발송처리할 수 없습니다`
    else if (seenPkg.has(g.packageNo)) reason = '같은 포장번호가 중복되었습니다'
    else {
      const dup = ids.find((id) => seenPo.has(id))
      if (dup) reason = `상품주문 ${josa(dup, '이/가')} 다른 포장(${seenPo.get(dup)})과 중복되었습니다`
    }
    if (reason) {
      outcomes[idx] = {
        packageNo: g.packageNo,
        trackingNo: tracking,
        result: 'excluded',
        reason,
        items: ids.map((id) => ({ productOrderId: id, result: 'excluded', message: reason }))
      }
      return
    }
    seenPkg.add(g.packageNo)
    ids.forEach((id) => seenPo.set(id, g.packageNo))
    valid.push({ ...g, productOrderIds: ids, trackingNo: tracking, naverCode, idx })
  })

  // 1) 작업 전 자동 백업
  let backupNote = ''
  try {
    const b = await createBackup('preop', '일괄 발송처리 전 자동 백업')
    if (!b.ok) {
      backupNote = `작업 전 백업 실패(${b.error ?? '원인 미상'})`
      log.warn('발송처리 전 백업 실패', b.error)
    }
  } catch (e) {
    backupNote = `작업 전 백업 실패(${(e as Error).message})`
    log.warn('발송처리 전 백업 실패', e)
  }
  if (backupNote) toast('warn', `${backupNote} — 발송처리는 계속 진행합니다.`)

  // 2) 대상 전부 상세 재조회 — 실패하면 시작하지 않음
  const allIds = valid.flatMap((g) => g.productOrderIds)
  const fresh = new Map<string, NaverDetail>()
  if (allIds.length) {
    progress('dispatch', '발송 전 최신 상태 확인', 0, allIds.length)
    if (isNaverLocked()) {
      // 테스트 모드: 네이버를 다시 읽으면 앱에서 시험한 상태·테스트용 정보가 덮어써지므로 앱 DB 값으로 판정한다
      for (const d of localDetails(allIds)) fresh.set(d.productOrder.productOrderId, d)
    } else try {
      await queryDetailsAll(allIds, (details) => {
        upsertDetails(details)
        details.forEach((d) => fresh.set(d.productOrder.productOrderId, d))
      })
      noteApiOutcome(null)
    } catch (e) {
      if (e instanceof NaverApiError) noteApiOutcome(e)
      progress('dispatch', '발송처리', 0, allIds.length, true)
      const msg = `네이버에서 최신 주문 상태를 다시 조회하지 못해 발송처리를 시작하지 않았습니다. ${(e as Error).message}`
      recordJob('ERROR', msg, { total: allIds.length, meta: { stage: 'dispatch-recheck', fileName: opts.fileName ?? null } })
      afterChange('orders')
      throw new UserError(msg)
    }
  }

  const totalPo = groups.reduce((n, g) => n + uniq(g.productOrderIds).length, 0)
  const jobId = startJob('DISPATCH', {
    total: totalPo,
    totalPackages: groups.length,
    file: opts.fileName ?? null,
    retryOf: opts.retryOf ?? null,
    meta: {
      productOrderIds: groups.flatMap((g) => uniq(g.productOrderIds)),
      groups: groups.map((g) => ({ packageNo: g.packageNo, carrier: g.carrier, trackingNo: g.trackingNo, productOrderIds: uniq(g.productOrderIds) }))
    }
  })

  // 3) 그룹 제외 판정
  let excludedOnRecheck = 0
  const sendGroups: typeof valid = []
  for (const g of valid) {
    const members = g.productOrderIds.map((id) => fresh.get(id))
    let reason: string | null = null
    if (members.some((m) => !m)) reason = '재확인 중 주문 정보를 찾지 못했습니다'
    else reason = recheckReason(members as NaverDetail[])
    if (reason) {
      excludedOnRecheck++
      outcomes[g.idx] = {
        packageNo: g.packageNo,
        trackingNo: g.trackingNo,
        result: 'excluded',
        reason,
        items: g.productOrderIds.map((id) => ({ productOrderId: id, result: 'excluded', message: reason }))
      }
    } else sendGroups.push(g)
  }

  // 4) 30건씩 발송처리
  const entries: (DispatchEntry & { packageNo: string })[] = sendGroups.flatMap((g) =>
    g.productOrderIds.map((id) => ({
      packageNo: g.packageNo,
      productOrderId: id,
      deliveryMethod: 'DELIVERY' as const,
      deliveryCompanyCode: g.naverCode,
      trackingNumber: g.trackingNo,
      dispatchDate: ''
    }))
  )
  const itemResults = new Map<string, ActionItemResult>()
  const unknown: string[] = []
  const markDispatched = db.prepare(
    `UPDATE product_orders SET status = 'DELIVERING', place_order_status = 'OK', tracking_no = ?, delivery_company = ?, delivery_method = 'DELIVERY',
       dispatched_at = ?, delivery_status = COALESCE(delivery_status, 'DELIVERING') WHERE product_order_id = ?`
  )
  const entryOf = new Map(entries.map((e) => [e.productOrderId, e]))
  let stopCause: unknown = null
  let done = 0
  const sendTotal = entries.length
  try {
    progress('dispatch', '발송처리', 0, sendTotal)
    for (const part of chunk(entries, MAX_DISPATCH)) {
      if (stopCause) {
        for (const e of part) {
          itemResults.set(e.productOrderId, stoppedItem(e.productOrderId, stopCause).result)
          if (isUnknownOutcome(stopCause)) unknown.push(e.productOrderId)
        }
        continue
      }
      const sentAt = new Date()
      const dispatchDate = toNaverIso(sentAt)
      try {
        const r = await postDispatch(
          part.map((e) => ({
            productOrderId: e.productOrderId,
            deliveryMethod: e.deliveryMethod,
            deliveryCompanyCode: e.deliveryCompanyCode,
            trackingNumber: e.trackingNumber,
            dispatchDate
          }))
        )
        const okIds = new Set(r.data?.successProductOrderIds ?? [])
        db.transaction(() => {
          for (const e of part) {
            if (okIds.has(e.productOrderId)) {
              markDispatched.run(e.trackingNumber, e.deliveryCompanyCode, sentAt.toISOString(), e.productOrderId)
              itemResults.set(e.productOrderId, { productOrderId: e.productOrderId, result: 'success' })
            } else {
              const f = (r.data?.failProductOrderInfos ?? []).find((x) => x.productOrderId === e.productOrderId)
              if (!f) unknown.push(e.productOrderId)
              itemResults.set(e.productOrderId, f ? failItem(e.productOrderId, f.code, f.message).result : failItem(e.productOrderId, 'NO_RESULT', MSG_NO_RESULT).result)
            }
          }
        })()
        noteApiOutcome(null)
      } catch (err) {
        if (err instanceof NaverApiError) noteApiOutcome(err)
        for (const e of part) {
          itemResults.set(e.productOrderId, failFromError(e.productOrderId, err).result)
          if (isUnknownOutcome(err)) unknown.push(e.productOrderId)
        }
        if (isFatal(err)) stopCause = err
      }
      done += part.length
      progress('dispatch', '발송처리', done, sendTotal)
    }

    // 결과 미확인 건 재조회로 확인 (같은 송장으로 발송된 것이 확인되면 성공으로)
    if (unknown.length && (await tryRefresh(unknown))) {
      const st = db.prepare(`SELECT status, tracking_no FROM product_orders WHERE product_order_id = ?`)
      for (const id of unknown) {
        const row = st.get(id) as { status: string; tracking_no: string | null } | undefined
        const e = entryOf.get(id)
        if (row && e && row.status !== 'PAYED' && row.tracking_no === e.trackingNumber) {
          itemResults.set(id, { productOrderId: id, result: 'success', message: MSG_RECONCILED })
        }
      }
    }
  } finally {
    // 5) 그룹 결과·DB 반영·처리 내역
    const now = nowIso()
    const jobItems: JobItemInput[] = []
    const updPkg = db.prepare(`UPDATE packages SET status = ?, tracking_applied = ?, dispatched_at = COALESCE(dispatched_at, ?), carrier = COALESCE(carrier, ?) WHERE package_no = ?`)
    const useTracking = db.prepare(`UPDATE tracking_numbers SET role = 'use', job_id = COALESCE(job_id, ?) WHERE package_no = ? AND tracking_no = ?`)
    const insTracking = db.prepare(
      `INSERT INTO tracking_numbers(package_no, carrier, tracking_no, source, role, received_at, job_id) VALUES (?, ?, ?, ?, 'use', ?, ?)`
    )
    db.transaction(() => {
      for (const g of sendGroups) {
        const items = g.productOrderIds.map(
          (id) => itemResults.get(id) ?? (stopCause ? stoppedItem(id, stopCause).result : { productOrderId: id, result: 'fail' as const, message: MSG_NO_RESULT })
        )
        const ok = items.filter((i) => i.result === 'success').length
        const result: DispatchGroupOutcome['result'] = ok === items.length ? 'success' : ok > 0 ? 'partial' : 'fail'
        const failReasons = [...new Set(items.filter((i) => i.result === 'fail').map((i) => (i.code ? describeNaverFailure(i.code, i.message) : (i.message ?? ''))))]
        outcomes[g.idx] = {
          packageNo: g.packageNo,
          trackingNo: g.trackingNo,
          result,
          reason: result === 'success' ? undefined : failReasons.join(' / ') || undefined,
          items
        }
        if (ok > 0) {
          updPkg.run(result === 'success' ? 'dispatched' : 'partial', g.trackingNo, now, g.carrier, g.packageNo)
          if (useTracking.run(jobId, g.packageNo, g.trackingNo).changes === 0) {
            insTracking.run(g.packageNo, g.carrier, g.trackingNo, opts.fileName ? 'file' : 'manual', now, jobId)
          }
        }
        for (const it of items) {
          if (it.result === 'success') {
            addOrderHistory(it.productOrderId, 'app', `발송처리 (${carrierLabel(g.carrier)} ${g.trackingNo}, 포장 ${g.packageNo})`, now)
          }
          jobItems.push({
            productOrderId: it.productOrderId,
            packageNo: g.packageNo,
            trackingNo: g.trackingNo,
            result: it.result,
            errorCode: it.code ?? null,
            message: it.result === 'fail' ? (it.code && it.code !== 'NETWORK' && it.code !== 'STOPPED' ? describeNaverFailure(it.code, it.message) : (it.message ?? null)) : (it.message ?? null)
          })
        }
      }
      for (const o of outcomes) {
        if (!o || o.result !== 'excluded') continue
        for (const it of o.items) {
          jobItems.push({ productOrderId: it.productOrderId, packageNo: o.packageNo, trackingNo: o.trackingNo || null, result: 'excluded', message: o.reason ?? null })
        }
      }
    })()
    addJobItems(jobId, jobItems)
    const okN = jobItems.filter((j) => j.result === 'success').length
    const failN = jobItems.filter((j) => j.result === 'fail').length
    const exN = jobItems.filter((j) => j.result === 'excluded').length
    const memo = [
      `발송 성공 ${okN}건`,
      failN ? `실패 ${failN}건` : '',
      exN ? `제외 ${exN}건` : '',
      excludedOnRecheck ? `재확인 중 제외 ${excludedOnRecheck}개 포장` : '',
      backupNote
    ]
      .filter(Boolean)
      .join(', ')
    finishJob(jobId, { total: totalPo, memo: jobMemo(memo) })
    progress('dispatch', '발송처리', sendTotal, sendTotal, true)
    afterChange('orders', 'packages', 'trackingFix', 'jobs')
    if (excludedOnRecheck) {
      toast('warn', `재확인 중 제외 ${excludedOnRecheck}개 포장 — 그 사이 취소요청 등이 생겨 발송하지 않았습니다.`, {
        action: { label: '처리 내역', navigate: { page: 'jobs' } }
      })
    }
  }

  const ordered = outcomes.map(
    (o, i): DispatchGroupOutcome =>
      o ?? { packageNo: groups[i].packageNo, trackingNo: groups[i].trackingNo, result: 'fail', reason: MSG_NO_RESULT, items: [] }
  )
  return { jobId, groups: ordered, excludedOnRecheck }
}

// ── 재조회 ───────────────────────────────────────────────

/** 상품주문 상세 재조회 후 DB 반영 (300건씩) */
export async function refreshProductOrders(productOrderIds: string[]): Promise<void> {
  const ids = uniq(productOrderIds)
  if (!ids.length) return
  // 테스트 모드: 다시 받아오면 앱에서 시험 처리한 상태가 네이버 실제 상태로 덮어써진다
  assertNaverReadAllowed('네이버 재조회')
  try {
    await queryDetailsAll(ids, (details) => upsertDetails(details))
    noteApiOutcome(null)
  } catch (e) {
    if (e instanceof NaverApiError) noteApiOutcome(e)
    throw e
  } finally {
    notifyChanged('orders', 'items', 'packages', 'trackingFix')
  }
}
