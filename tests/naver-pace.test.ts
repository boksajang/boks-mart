// 커머스API 속도 조절 — 실제 네이버처럼 API별 Token bucket 한도가 있는 모의 서버로 검증
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { setCredentialProviderForTests } from '../src/main/naver/auth'
import { naverRequest, paceStateForTests, setClientDelayScaleForTests } from '../src/main/naver/client'
import { startMockServer, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET, type MockServer } from '../dev/mock-naver/server.mjs'

const LAST_CHANGED = '/v1/pay-order/seller/product-orders/last-changed-statuses'
const QUERY = '/v1/pay-order/seller/product-orders/query'
const prevBase = process.env.BOKS_NAVER_BASE
let mock: MockServer | null = null

async function useMock(opts: Parameters<typeof startMockServer>[0]): Promise<MockServer> {
  mock = await startMockServer({ port: 0, quiet: true, ...opts })
  process.env.BOKS_NAVER_BASE = mock.baseUrl
  setCredentialProviderForTests(() => ({ clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET }))
  return mock
}

describe('naver client pacing', () => {
  afterEach(async () => {
    await mock?.close()
    mock = null
    setClientDelayScaleForTests(1)
  })
  afterAll(() => {
    setCredentialProviderForTests(null)
    if (prevBase === undefined) delete process.env.BOKS_NAVER_BASE
    else process.env.BOKS_NAVER_BASE = prevBase
  })

  it('spaces calls by the Replenish-Rate header — no 429 even past the burst', async () => {
    const m = await useMock({ rateBucket: { rate: 25, burst: 3 } })
    const now = Date.now()
    const q = { lastChangedFrom: new Date(now - 60_000).toISOString(), lastChangedTo: new Date(now).toISOString() }
    const started = Date.now()
    for (let i = 0; i < 15; i++) await naverRequest('GET', LAST_CHANGED, { query: q })
    expect(m.stats.rateLimited).toBe(0)
    expect(paceStateForTests('GET', LAST_CHANGED)?.rate).toBe(25)
    // 15건 / 초당 25건 → 0.5초 이상 걸려야 한다(몰아 보내지 않음)
    expect(Date.now() - started).toBeGreaterThanOrEqual(480)
  })

  it('concurrent calls to the same API are queued, not burst', async () => {
    const m = await useMock({ rateBucket: { rate: 25, burst: 2 } })
    const now = Date.now()
    const q = { lastChangedFrom: new Date(now - 60_000).toISOString(), lastChangedTo: new Date(now).toISOString() }
    await naverRequest('GET', LAST_CHANGED, { query: q }) // 요청량 기준 학습
    await Promise.all(Array.from({ length: 8 }, () => naverRequest('GET', LAST_CHANGED, { query: q })))
    expect(m.stats.rateLimited).toBe(0)
  })

  it('without rate headers, widens the gap after one 429 and stops hitting the limit', async () => {
    setClientDelayScaleForTests(0.2) // 재시도 1초 → 0.2초, 넓힌 간격 0.5초 → 0.1초
    const m = await useMock({ rateBucket: { rate: 25, burst: 4 }, rateHeaders: false })
    const ids = [...m.state.records.keys()].slice(0, 2)
    for (let i = 0; i < 14; i++) {
      const r = await naverRequest<{ data: unknown[] }>('POST', QUERY, { body: { productOrderIds: ids } })
      expect(r.data).toHaveLength(2)
    }
    expect(m.stats.rateLimited).toBe(1)
    expect(paceStateForTests('POST', QUERY)?.learnedGap).toBe(500)
  })
})
