// 모의 서버 타입 선언 (테스트에서 import용)
export declare const MOCK_CLIENT_ID: string
export declare const MOCK_CLIENT_SECRET: string
export declare function kstIso(ms: number): string

export interface MockRecord {
  detail: {
    order: Record<string, unknown> & { orderId: string }
    productOrder: Record<string, unknown> & { productOrderId: string; productOrderStatus: string; claimStatus?: string; placeOrderStatus?: string }
    delivery: (Record<string, unknown> & { trackingNumber?: string }) | null
    currentClaim: Record<string, unknown> | null
    completedClaims: unknown[]
  }
  lastChangedDate: number
  lastChangedType: string
  receiverAddressChanged: boolean
  addressChangedForConfirm: boolean
}

export interface MockState {
  records: Map<string, MockRecord>
  trackingOwners: Map<string, string>
}

export interface MockServerOptions {
  port?: number
  host?: string
  clientId?: string
  clientSecret?: string
  rateLimit?: boolean
  /** API(메서드+경로)별 Token bucket 한도 — 초당 보충 수, 버스트 */
  rateBucket?: { rate: number; burst: number }
  /** false면 요청량 헤더(GNCP-GW-RateLimit-*)를 보내지 않음 */
  rateHeaders?: boolean
  allowTrackingReuse?: boolean
  changeListLimit?: number
  pageLimit?: number
  quiet?: boolean
  seed?: number
  now?: number
}

export interface MockServer {
  port: number
  baseUrl: string
  readonly state: MockState
  stats: { requests: number; byPath: Record<string, number>; rateLimited: number }
  close(): Promise<void>
}

export declare function createMockState(opts?: { seed?: number; now?: number }): MockState
export declare function startMockServer(options?: MockServerOptions): Promise<MockServer>
