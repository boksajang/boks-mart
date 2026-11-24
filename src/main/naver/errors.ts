// 커머스API 호출 오류 — 화면에 그대로 보여줄 수 있는 한국어 메시지를 가진다 (UserError 계열)
import { UserError } from '../ipc'
import { naverErrorText } from '@shared/constants'

/**
 * kind
 * - network: 연결 실패(요청이 서버에 닿았는지 알 수 없음)
 * - timeout: 응답 없음(요청이 처리됐는지 알 수 없음)
 * - auth: 인증 실패(토큰 재발급 후에도 실패, 또는 토큰 발급 실패)
 * - rate: 호출 한도 초과(재시도 후에도 실패)
 * - credentials: API 키 미설정·복호화 불가·형식 오류
 * - api: 그 밖의 네이버 오류 응답
 */
export type NaverErrorKind = 'network' | 'timeout' | 'auth' | 'rate' | 'credentials' | 'api'

export class NaverApiError extends UserError {
  constructor(
    message: string,
    public kind: NaverErrorKind,
    code?: string,
    public status?: number,
    public naverMessage?: string,
    public traceId?: string
  ) {
    super(message, code)
  }

  /** 요청 결과를 알 수 없는 오류 (변경 호출이면 재조회로 확인해야 함) */
  get unknownOutcome(): boolean {
    return this.kind === 'network' || this.kind === 'timeout'
  }
}

export function isNaverError(e: unknown): e is NaverApiError {
  return e instanceof NaverApiError
}

export function isUnknownOutcome(e: unknown): boolean {
  return e instanceof NaverApiError && e.unknownOutcome
}

/** 네이버 코드 + 한글 설명 + 원문을 한 줄로 */
export function describeNaverFailure(code: string | null | undefined, raw: string | null | undefined): string {
  const ko = code ? naverErrorText(code) : ''
  const parts = [code ? `[${code}] ${ko}` : '', raw ?? ''].filter(Boolean)
  return parts.join(' — ') || '알 수 없는 오류'
}

export const MSG_UNKNOWN_RESULT = '네트워크 오류로 결과 미확인 — 재조회 필요'
