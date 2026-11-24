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
  stats: { requests: number; byPath: Record<string, number> }
  close(): Promise<void>
}

export declare function createMockState(opts?: { seed?: number; now?: number }): MockState
export declare function startMockServer(options?: MockServerOptions): Promise<MockServer>
