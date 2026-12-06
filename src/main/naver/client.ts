// 커머스API HTTP 클라이언트 — 인증 재시도(401), 호출 한도(429) 재시도, 응답 헤더 기반 속도 조절, 시간 제한
import { naverErrorText } from '@shared/constants'
import { log } from '../logger'
import { getAccessToken, getApiBase, invalidateToken } from './auth'
import { NaverApiError } from './errors'
import { isNaverLocked, TEST_MODE_LABEL } from '../services/testMode'
import { UserError } from '../ipc'

export interface RequestOptions {
  query?: Record<string, string | number | boolean | string[] | null | undefined>
  body?: unknown
  timeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 30_000
const RATE_RETRY_DELAYS_MS = [1000, 2000, 4000]

let delayScale = 1
/** 단위 테스트용 — 재시도·속도 조절 대기 시간 배율 (0이면 대기 없음) */
export function setClientDelayScaleForTests(scale: number): void {
  delayScale = scale
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms * delayScale)))

// ── 속도 조절 ──────────────────────────────────────────────
// 네이버는 API별·애플리케이션별 Token bucket으로 제한한다(초당 보충 수 = Replenish-Rate).
// 같은 API는 '1초 / 보충 수' 간격으로 차례로 보내 몰아 보내지 않는다. 동시에 부르면 예약 순서대로 밀린다.
// 헤더가 없거나 그래도 429가 나면 그 API의 간격을 넓혀(최대 MAX_LEARNED_GAP_MS) 앱이 켜져 있는 동안 유지한다.
interface PaceState {
  /** 초당 보충 수 (헤더) */
  rate: number | null
  /** 남은 요청 수와 받은 시각 (헤더) */
  remaining: number | null
  at: number
  /** 429를 겪고 넓힌 최소 간격(ms) */
  learnedGap: number
  /** 다음 요청을 보낼 수 있는 가장 이른 시각 */
  next: number
}
const MIN_LEARNED_GAP_MS = 500
const MAX_LEARNED_GAP_MS = 2000
const pace = new Map<string, PaceState>()

/** 경로의 숫자 세그먼트를 묶어 API 단위 키로 (예: /product-orders/123/delay → /product-orders/:id/delay) */
function paceKey(method: string, path: string): string {
  return `${method} ${path.split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id')}`
}

function paceOf(key: string): PaceState {
  let st = pace.get(key)
  if (!st) pace.set(key, (st = { rate: null, remaining: null, at: 0, learnedGap: 0, next: 0 }))
  return st
}

const gapOf = (st: PaceState): number => Math.max(st.rate && st.rate > 0 ? Math.ceil(1000 / st.rate) : 0, st.learnedGap)

/** 요청 자리 예약 후 그 시각까지 대기 */
async function waitForSlot(key: string): Promise<void> {
  const st = paceOf(key)
  const now = Date.now()
  let at = Math.max(now, st.next)
  // 남은 요청 수가 없으면 다음 보충 시점 이후로
  if (st.remaining !== null && st.remaining <= 0) at = Math.max(at, st.at + (gapOf(st) || 1000))
  st.next = at + gapOf(st)
  if (at > now) await sleep(at - now)
}

function headerNum(headers: Headers, name: string): number | null {
  const v = headers.get(name)
  return v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null
}

function recordPace(key: string, headers: Headers): void {
  const remaining = headerNum(headers, 'GNCP-GW-RateLimit-Remaining')
  const rate = headerNum(headers, 'GNCP-GW-RateLimit-Replenish-Rate')
  if (remaining === null && rate === null) return
  const st = paceOf(key)
  if (rate !== null && rate !== st.rate) {
    log.info(`커머스API 요청량 기준 ${key}: 초당 ${rate}건 (버스트 ${headerNum(headers, 'GNCP-GW-RateLimit-Burst-Capacity') ?? '-'}건)`)
  }
  st.remaining = remaining
  if (rate !== null) st.rate = rate
  st.at = Date.now()
}

/** 429 — 이 API 간격을 넓히고, 재시도 대기만큼 다음 자리를 미룬다. 넓힌 간격(ms)을 돌려준다 */
function backOff(key: string, delayMs: number): number {
  const st = paceOf(key)
  st.learnedGap = Math.min(MAX_LEARNED_GAP_MS, Math.max(MIN_LEARNED_GAP_MS, gapOf(st) * 2))
  st.next = Math.max(st.next, Date.now() + delayMs)
  return st.learnedGap
}

/** 단위 테스트용 — API별 속도 조절 상태 */
export function paceStateForTests(method: string, path: string): Readonly<PaceState> | undefined {
  return pace.get(paceKey(method, path))
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = new URL(getApiBase() + path)
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue
      if (Array.isArray(v)) {
        if (v.length) url.searchParams.set(k, v.join(','))
      } else url.searchParams.set(k, String(v))
    }
  }
  return url.toString()
}

interface ErrorBody {
  code?: string
  message?: string
  traceId?: string
  invalidInputs?: { name?: string; message?: string }[]
}

function apiErrorMessage(status: number, body: ErrorBody): string {
  const code = body.code ?? String(status)
  const raw = body.message ?? ''
  const inputs = (body.invalidInputs ?? [])
    .map((i) => [i.name, i.message].filter(Boolean).join(': '))
    .filter(Boolean)
    .join(', ')
  const ko = body.code ? naverErrorText(body.code) : ''
  const detail = [raw, inputs].filter(Boolean).join(' / ')
  if (status >= 500) return `네이버 서버 오류가 발생했습니다(${code}). 잠시 후 다시 시도해 주세요.${detail ? ` (${detail})` : ''}`
  return `네이버 오류(${code}${ko && ko !== '알 수 없는 오류' ? ` ${ko}` : ''})${detail ? `: ${detail}` : ''}`
}

/** 조회 전용 POST (상태를 바꾸지 않음) */
const READ_ONLY_POST = /\/product-orders\/query$/

/** 테스트 모드에서 네이버 상태를 바꾸는 요청인지 — 조회(GET, 상세 조회 POST)만 통과 */
export function isBlockedByTestMode(method: 'GET' | 'POST', path: string, locked = isNaverLocked()): boolean {
  if (!locked || method === 'GET') return false
  return !READ_ONLY_POST.test(path.split('?')[0])
}

/** JSON 요청. 성공 시 응답 본문(JSON)을 그대로 돌려준다 */
export async function naverRequest<T>(method: 'GET' | 'POST', path: string, opts: RequestOptions = {}): Promise<T> {
  // 마지막 안전장치: 테스트 모드에서는 네이버 상태를 바꾸는 요청을 절대 보내지 않는다
  if (isBlockedByTestMode(method, path)) {
    log.error(`[테스트 모드] 네이버 변경 요청 차단: ${method} ${path}`)
    throw new UserError(`${TEST_MODE_LABEL} 중이라 네이버에 반영하지 않습니다.`)
  }
  const key = paceKey(method, path)
  const url = buildUrl(path, opts.query)
  let authRetried = false
  let rateRetries = 0
  for (;;) {
    const token = await getAccessToken()
    await waitForSlot(key)
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    let res: Response
    let text: string
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: ctrl.signal
      })
      text = await res.text()
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError'
      log.warn(`커머스API 통신 실패 ${method} ${path}`, (e as Error).message)
      throw new NaverApiError(
        aborted
          ? '네이버 서버 응답이 없습니다(30초 초과). 잠시 후 다시 시도해 주세요.'
          : '네이버 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.',
        aborted ? 'timeout' : 'network'
      )
    } finally {
      clearTimeout(timer)
    }
    recordPace(key, res.headers)

    let json: unknown = null
    if (text) {
      try {
        json = JSON.parse(text)
      } catch {
        json = null
      }
    }
    if (res.ok) {
      if (json === null && text) {
        throw new NaverApiError('네이버 응답을 해석하지 못했습니다. 잠시 후 다시 시도해 주세요.', 'api', 'BAD_RESPONSE', res.status)
      }
      return (json ?? {}) as T
    }

    const body = (json && typeof json === 'object' ? json : {}) as ErrorBody
    if (res.status === 401 && !authRetried) {
      // 토큰 만료 가능성 — 재발급 후 1회 재시도
      authRetried = true
      invalidateToken()
      continue
    }
    if (res.status === 429 && rateRetries < RATE_RETRY_DELAYS_MS.length) {
      const delay = RATE_RETRY_DELAYS_MS[rateRetries++]
      const gap = backOff(key, delay)
      log.warn(`커머스API 호출 한도 초과(${body.code ?? 429}) — ${delay / 1000}초 후 재시도 ${rateRetries}/${RATE_RETRY_DELAYS_MS.length}, 이후 ${gap / 1000}초 간격`, path)
      continue
    }
    if (res.status === 401) {
      invalidateToken()
      throw new NaverApiError(
        '네이버 인증에 실패했습니다. 스토어 연결(API 키)을 확인해 주세요. PC 시간이 정확한지도 확인해 주세요(PC 시간 확인).',
        'auth',
        body.code ?? 'GW.AUTHN',
        401,
        body.message,
        body.traceId
      )
    }
    if (res.status === 429) {
      throw new NaverApiError('네이버 호출 한도를 초과했습니다. 잠시 후 다시 시도해 주세요.', 'rate', body.code ?? 'GW.RATE_LIMIT', 429, body.message, body.traceId)
    }
    log.warn(`커머스API 오류 HTTP ${res.status} ${method} ${path}`, { code: body.code, message: body.message, traceId: body.traceId })
    throw new NaverApiError(apiErrorMessage(res.status, body), 'api', body.code ?? String(res.status), res.status, body.message, body.traceId)
  }
}
