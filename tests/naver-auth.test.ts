import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getAccessToken, getApiBase, makeSignature, requireCredentials, setCredentialProviderForTests, invalidateToken } from '../src/main/naver/auth'
import { naverRequest, setClientDelayScaleForTests } from '../src/main/naver/client'
import { NaverApiError } from '../src/main/naver/errors'
import { NAVER_API_BASE } from '../src/shared/constants'
import { startMockServer, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET, type MockServer } from '../dev/mock-naver/server.mjs'

describe('naver auth · signature', () => {
  it('matches the documented signature example', () => {
    // 문서(인증 _ 커머스API) 예시 값
    expect(makeSignature('aaaabbbbcccc', '$2a$10$abcdefghijklmnopqrstuv', 1643961623299)).toBe(
      'JDJhJDEwJGFiY2RlZmdoaWprbG1ub3BxcnN0dXVCVldZSk42T0VPdEx1OFY0cDQxa2IuTnpVaUEzbmsy'
    )
  })

  it('rejects malformed secret with a Korean credentials error', () => {
    expect(() => makeSignature('id', 'not-a-salt', 1)).toThrow(NaverApiError)
    try {
      makeSignature('id', 'not-a-salt', 1)
    } catch (e) {
      expect((e as NaverApiError).kind).toBe('credentials')
    }
  })

  it('reports missing / unreadable credentials', () => {
    setCredentialProviderForTests(() => null)
    expect(() => requireCredentials()).toThrow(/API 키를 입력/)
    setCredentialProviderForTests(() => 'unreadable')
    expect(() => requireCredentials()).toThrow('이 PC에서 API 키를 다시 입력하세요')
  })
})

describe('naver auth · token & client against mock', () => {
  let mock: MockServer
  const prevBase = process.env.BOKS_NAVER_BASE
  beforeAll(async () => {
    mock = await startMockServer({ port: 0, quiet: true })
    process.env.BOKS_NAVER_BASE = mock.baseUrl
    setCredentialProviderForTests(() => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }))
    setClientDelayScaleForTests(0)
  })
  afterAll(async () => {
    setCredentialProviderForTests(null)
    setClientDelayScaleForTests(1)
    if (prevBase === undefined) delete process.env.BOKS_NAVER_BASE
    else process.env.BOKS_NAVER_BASE = prevBase
    await mock.close()
  })

  it('uses env base URL in dev, default otherwise', () => {
    expect(getApiBase()).toBe(mock.baseUrl)
    const saved = process.env.BOKS_NAVER_BASE
    delete process.env.BOKS_NAVER_BASE
    expect(getApiBase()).toBe(NAVER_API_BASE)
    process.env.BOKS_NAVER_BASE = saved
  })

  it('issues and caches a token', async () => {
    invalidateToken()
    const before = mock.stats.byPath['POST /v1/oauth2/token'] ?? 0
    const t1 = await getAccessToken()
    const t2 = await getAccessToken()
    expect(t1).toMatch(/^mock_/)
    expect(t2).toBe(t1)
    expect(mock.stats.byPath['POST /v1/oauth2/token']).toBe(before + 1)
  })

  it('re-issues token once on 401 and retries', async () => {
    await getAccessToken()
    await fetch(`http://127.0.0.1:${mock.port}/__mock/expire-tokens`, { method: 'POST' })
    const before = mock.stats.byPath['POST /v1/oauth2/token'] ?? 0
    const now = Date.now()
    const r = await naverRequest<{ data: { count: number } }>('GET', '/v1/pay-order/seller/product-orders/last-changed-statuses', {
      query: { lastChangedFrom: new Date(now - 60_000).toISOString(), lastChangedTo: new Date(now).toISOString() }
    })
    expect(r.data).toBeTruthy()
    expect(mock.stats.byPath['POST /v1/oauth2/token']).toBe(before + 1)
  })

  it('wrong secret → auth error with PC 시간 확인 hint', async () => {
    setCredentialProviderForTests(() => ({ clientId: MOCK_CLIENT_ID, clientSecret: '$2a$04$zzzzzzzzzzzzzzzzzzzzzu' }))
    await expect(getAccessToken()).rejects.toThrow(/PC 시간 확인/)
    setCredentialProviderForTests(() => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }))
  })

  it('network failure is distinguishable', async () => {
    const saved = process.env.BOKS_NAVER_BASE
    process.env.BOKS_NAVER_BASE = 'http://127.0.0.1:1/external'
    invalidateToken()
    try {
      await getAccessToken()
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(NaverApiError)
      expect((e as NaverApiError).kind).toBe('network')
      expect((e as NaverApiError).unknownOutcome).toBe(true)
    } finally {
      process.env.BOKS_NAVER_BASE = saved
    }
  })

  it('API error carries naver code + message', async () => {
    try {
      await naverRequest('POST', '/v1/pay-order/seller/product-orders/query', { body: { productOrderIds: [] } })
      expect.unreachable()
    } catch (e) {
      const err = e as NaverApiError
      expect(err.kind).toBe('api')
      expect(err.code).toBe('4000')
      expect(err.status).toBe(400)
      expect(err.message).toContain('4000')
    }
  })
})

describe('naver client · rate limit retry', () => {
  let mock: MockServer
  const prevBase = process.env.BOKS_NAVER_BASE
  beforeAll(async () => {
    mock = await startMockServer({ port: 0, quiet: true, rateLimit: true })
    process.env.BOKS_NAVER_BASE = mock.baseUrl
    setCredentialProviderForTests(() => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }))
    setClientDelayScaleForTests(0)
  })
  afterAll(async () => {
    setCredentialProviderForTests(null)
    setClientDelayScaleForTests(1)
    if (prevBase === undefined) delete process.env.BOKS_NAVER_BASE
    else process.env.BOKS_NAVER_BASE = prevBase
    await mock.close()
  })

  it('retries 429 and eventually succeeds', async () => {
    const ids = [...mock.state.records.keys()].slice(0, 3)
    for (let i = 0; i < 6; i++) {
      const r = await naverRequest<{ data: unknown[] }>('POST', '/v1/pay-order/seller/product-orders/query', { body: { productOrderIds: ids } })
      expect(r.data).toHaveLength(3)
    }
  })
})
