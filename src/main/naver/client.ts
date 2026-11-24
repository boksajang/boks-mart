// 커머스API HTTP 클라이언트 — 인증 재시도(401), 호출 한도(429) 재시도, 응답 헤더 기반 속도 조절, 시간 제한
import { naverErrorText } from '@shared/constants'
import { log } from '../logger'
import { getAccessToken, getApiBase, invalidateToken } from './auth'
import { NaverApiError } from './errors'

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

// ── 속도 조절 (Token bucket 헤더 기준, 수치 고정 없음) ─────────────
interface PaceState {
  remaining: number | null
  rate: number | null
  at: number
}
const pace = new Map<string, PaceState>()

/** 경로의 숫자 세그먼트를 묶어 API 단위 키로 (예: /product-orders/123/delay → /product-orders/:id/delay) */
function paceKey(method: string, path: string): string {
  return `${method} ${path.split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id')}`
}

async function waitForSlot(key: string): Promise<void> {
  const st = pace.get(key)
  if (!st || st.remaining === null) return
  if (st.remaining > 0) return
  // 남은 요청 수가 없으면 다음 보충 시점까지 대기 (초당 보충 기준)
  const interval = st.rate && st.rate > 0 ? Math.ceil(1000 / st.rate) : 1000
  const wait = st.at + interval - Date.now()
  if (wait > 0) await sleep(wait)
}

function recordPace(key: string, headers: Headers): void {
  const rem = headers.get('GNCP-GW-RateLimit-Remaining')
  const rate = headers.get('GNCP-GW-RateLimit-Replenish-Rate')
  if (rem === null && rate === null) return
  const remaining = rem !== null && rem !== '' && Number.isFinite(Number(rem)) ? Number(rem) : null
  const r = rate !== null && rate !== '' && Number.isFinite(Number(rate)) ? Number(rate) : null
  pace.set(key, { remaining, rate: r, at: Date.now() })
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

/** JSON 요청. 성공 시 응답 본문(JSON)을 그대로 돌려준다 */
export async function naverRequest<T>(method: 'GET' | 'POST', path: string, opts: RequestOptions = {}): Promise<T> {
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
      log.warn(`커머스API 호출 한도 초과(${body.code ?? 429}) — ${delay / 1000}초 후 재시도 ${rateRetries}/${RATE_RETRY_DELAYS_MS.length}`, path)
      await sleep(delay)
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
