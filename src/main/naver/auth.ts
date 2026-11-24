// 커머스API 인증 — 전자서명(bcrypt) 생성, 토큰 발급·캐시
import bcrypt from 'bcryptjs'
import { app } from 'electron'
import { NAVER_API_BASE } from '@shared/constants'
import { getCredentials } from '../services/config'
import { log } from '../logger'
import { NaverApiError } from './errors'

export interface Credentials {
  clientId: string
  clientSecret: string
}
export type CredentialResult = Credentials | null | 'unreadable'

type CredentialProvider = () => CredentialResult

let credentialProvider: CredentialProvider = getCredentials

/** 단위 테스트용 — API 키 공급자 교체 (null이면 기본값 복원) */
export function setCredentialProviderForTests(fn: CredentialProvider | null): void {
  credentialProvider = fn ?? getCredentials
  invalidateToken()
}

export function readCredentials(): CredentialResult {
  try {
    return credentialProvider()
  } catch (e) {
    log.warn('API 키 읽기 실패', (e as Error).message)
    return 'unreadable'
  }
}

export const MSG_NOT_CONFIGURED = '스토어 연결 정보가 없습니다. 환경설정 > 스토어 연결에서 API 키를 입력해 주세요.'
export const MSG_UNREADABLE = '이 PC에서 API 키를 다시 입력하세요. (다른 PC나 계정에서 저장된 키는 이 PC에서 풀 수 없습니다.)'

/** 사용 가능한 자격 증명 — 없거나 풀 수 없으면 사용자에게 보일 오류 */
export function requireCredentials(): Credentials {
  const c = readCredentials()
  if (c === null) throw new NaverApiError(MSG_NOT_CONFIGURED, 'credentials', 'NOT_CONFIGURED')
  if (c === 'unreadable') throw new NaverApiError(MSG_UNREADABLE, 'credentials', 'SECRET_UNREADABLE')
  return c
}

/** API 기본 주소 — 개발 모드(패키징 전)에서만 BOKS_NAVER_BASE(모의 서버) 허용 */
export function getApiBase(): string {
  const env = process.env.BOKS_NAVER_BASE?.trim()
  const packaged = !!(app as { isPackaged?: boolean } | undefined)?.isPackaged
  if (env && !packaged) return env.replace(/\/+$/, '')
  return NAVER_API_BASE
}

/** 전자서명 = Base64(bcrypt(`${clientId}_${timestamp}`, salt = clientSecret)) */
export function makeSignature(clientId: string, clientSecret: string, timestamp: number): string {
  let hashed: string
  try {
    hashed = bcrypt.hashSync(`${clientId}_${timestamp}`, clientSecret)
  } catch {
    throw new NaverApiError(
      '애플리케이션 시크릿 형식이 올바르지 않습니다. 커머스API센터에서 복사한 시크릿을 다시 입력해 주세요.',
      'credentials',
      'INVALID_SECRET'
    )
  }
  return Buffer.from(hashed, 'utf8').toString('base64')
}

// ── 토큰 캐시 ──────────────────────────────────────────────

interface CachedToken {
  key: string
  token: string
  expiresAt: number
}

/** 남은 유효 시간이 이보다 짧으면 새로 발급 (문서: 30분 미만이면 새 토큰) */
const RENEW_BEFORE_MS = 30 * 60 * 1000
const TOKEN_TIMEOUT_MS = 30_000

let cached: CachedToken | null = null
let inflight: { key: string; promise: Promise<string> } | null = null

export function invalidateToken(): void {
  cached = null
  inflight = null
}

function credKey(c: Credentials): string {
  return `${c.clientId}\u0000${c.clientSecret}`
}

/** 유효한 토큰 (캐시 우선). force면 새로 발급 */
export async function getAccessToken(opts: { force?: boolean } = {}): Promise<string> {
  const cred = requireCredentials()
  const key = credKey(cred)
  if (!opts.force && cached && cached.key === key && cached.expiresAt - Date.now() > RENEW_BEFORE_MS) return cached.token
  if (inflight && inflight.key === key) return inflight.promise
  const promise = issueToken(cred).then(
    (t) => {
      cached = { key, token: t.token, expiresAt: t.expiresAt }
      if (inflight?.promise === promise) inflight = null
      return t.token
    },
    (e) => {
      if (inflight?.promise === promise) inflight = null
      throw e
    }
  )
  inflight = { key, promise }
  return promise
}

async function issueToken(cred: Credentials): Promise<{ token: string; expiresAt: number }> {
  const timestamp = Date.now()
  const body = new URLSearchParams({
    client_id: cred.clientId,
    timestamp: String(timestamp),
    grant_type: 'client_credentials',
    client_secret_sign: makeSignature(cred.clientId, cred.clientSecret, timestamp),
    type: 'SELF'
  })
  const url = `${getApiBase()}/v1/oauth2/token`
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TOKEN_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
      signal: ctrl.signal
    })
  } catch (e) {
    const aborted = (e as Error).name === 'AbortError'
    log.warn('토큰 발급 통신 실패', (e as Error).message)
    throw new NaverApiError(
      aborted ? '네이버 인증 서버 응답이 없습니다(30초 초과). 잠시 후 다시 시도해 주세요.' : '네이버 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.',
      aborted ? 'timeout' : 'network'
    )
  } finally {
    clearTimeout(timer)
  }
  const text = await res.text().catch(() => '')
  let json: Record<string, unknown> = {}
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    json = {}
  }
  if (!res.ok || typeof json.access_token !== 'string') {
    const code = typeof json.code === 'string' ? json.code : String(res.status)
    const raw = typeof json.message === 'string' ? json.message : text.slice(0, 200)
    log.warn(`토큰 발급 실패 HTTP ${res.status}`, { code, message: raw })
    const hint =
      res.status === 403
        ? '애플리케이션 ID·시크릿, 이 PC의 공인 IP가 애플리케이션에 등록되어 있는지 확인해 주세요.'
        : '애플리케이션 ID·시크릿이 맞는지, PC 시간이 정확한지 확인해 주세요(PC 시간 확인).'
    throw new NaverApiError(`네이버 인증 토큰 발급에 실패했습니다. ${hint}${raw ? ` (${raw})` : ''}`, 'auth', code, res.status, raw)
  }
  const expiresIn = Number(json.expires_in) > 0 ? Number(json.expires_in) : 10800
  return { token: json.access_token, expiresAt: Date.now() + expiresIn * 1000 }
}
