// 커머스API 응답 구조체 (앱에서 쓰는 필드만, 나머지는 raw_json으로 보존)
// 문서: .dev/api-text/상품 주문 상세 내역 조회 · 조건형 상품 주문 상세 내역 조회 · 변경 상품 주문 내역 조회

export interface NaverAddress {
  name?: string | null
  tel1?: string | null
  tel2?: string | null
  zipCode?: string | null
  baseAddress?: string | null
  detailedAddress?: string | null
  isRoadNameAddress?: boolean | null
  [k: string]: unknown
}

export interface NaverOrder {
  orderId: string
  orderDate?: string | null
  paymentDate?: string | null
  ordererName?: string | null
  ordererTel?: string | null
  ordererId?: string | null
  [k: string]: unknown
}

export interface NaverProductOrder {
  productOrderId: string
  productOrderStatus: string
  placeOrderStatus?: string | null
  placeOrderDate?: string | null
  claimType?: string | null
  claimStatus?: string | null
  claimId?: string | null
  decisionDate?: string | null
  delayedDispatchReason?: string | null
  delayedDispatchDetailedReason?: string | null
  shippingDueDate?: string | null
  productId?: string | null
  originalProductId?: string | null
  itemNo?: string | null
  optionManageCode?: string | null
  productClass?: string | null
  productName?: string | null
  productOption?: string | null
  quantity?: number | null
  initialQuantity?: number | null
  remainQuantity?: number | null
  unitPrice?: number | null
  optionPrice?: number | null
  totalProductAmount?: number | null
  remainProductAmount?: number | null
  productDiscountAmount?: number | null
  remainProductDiscountAmount?: number | null
  sellerBurdenDiscountAmount?: number | null
  totalPaymentAmount?: number | null
  initialPaymentAmount?: number | null
  remainPaymentAmount?: number | null
  deliveryFeeAmount?: number | null
  sectionDeliveryFee?: number | null
  deliveryDiscountAmount?: number | null
  shippingFeeType?: string | null
  packageNumber?: string | null
  inflowPath?: string | null
  commissionRatingType?: string | null
  paymentCommission?: number | null
  saleCommission?: number | null
  channelCommission?: number | null
  knowledgeShoppingSellingInterlockCommission?: number | null
  expectedSettlementAmount?: number | null
  expectedDeliveryMethod?: string | null
  sellerProductCode?: string | null
  hopeDelivery?: { hopeDeliveryYmd?: string | null; hopeDeliveryHm?: string | null; [k: string]: unknown } | null
  deliveryAttributeType?: string | null
  shippingAddress?: NaverAddress | null
  shippingMemo?: string | null
  [k: string]: unknown
}

export interface NaverDelivery {
  deliveredDate?: string | null
  deliveryCompany?: string | null
  deliveryMethod?: string | null
  deliveryStatus?: string | null
  isWrongTrackingNumber?: boolean | null
  pickupDate?: string | null
  sendDate?: string | null
  trackingNumber?: string | null
  [k: string]: unknown
}

export interface NaverClaimContent {
  claimId?: string | null
  claimStatus?: string | null
  claimRequestDate?: string | null
  cancelReason?: string | null
  cancelDetailedReason?: string | null
  cancelCompletedDate?: string | null
  returnReason?: string | null
  returnDetailedReason?: string | null
  returnCompletedDate?: string | null
  exchangeReason?: string | null
  exchangeDetailedReason?: string | null
  [k: string]: unknown
}

export interface NaverCompletedClaim {
  claimType?: string | null
  claimId?: string | null
  claimStatus?: string | null
  claimRequestDate?: string | null
  claimRequestReason?: string | null
  claimRequestDetailContent?: string | null
  claimCompleteOperationDate?: string | null
  [k: string]: unknown
}

export interface NaverDetail {
  order: NaverOrder
  productOrder: NaverProductOrder
  delivery?: NaverDelivery | null
  currentClaim?: { cancel?: NaverClaimContent | null; return?: NaverClaimContent | null; exchange?: NaverClaimContent | null; [k: string]: unknown } | null
  completedClaims?: NaverCompletedClaim[] | null
  /** (구) 클레임 객체 — currentClaim이 없을 때만 참고 */
  cancel?: NaverClaimContent | null
  return?: NaverClaimContent | null
  exchange?: NaverClaimContent | null
  [k: string]: unknown
}

export interface NaverChangeStatus {
  orderId: string
  productOrderId: string
  lastChangedType?: string | null
  lastChangedDate?: string | null
  paymentDate?: string | null
  productOrderStatus?: string | null
  claimType?: string | null
  claimStatus?: string | null
  receiverAddressChanged?: boolean | null
}

export interface LastChangedResponse {
  data?: {
    count?: number
    lastChangeStatuses?: NaverChangeStatus[]
    more?: { moreFrom?: string; moreSequence?: string } | null
  } | null
}

export interface QueryResponse {
  data?: NaverDetail[] | null
}

export interface ConditionalResponse {
  data?: {
    contents?: { productOrderId?: string; content?: NaverDetail | null }[] | null
    pagination?: { page?: number; size?: number; hasNext?: boolean } | null
  } | null
}

export interface FailInfo {
  productOrderId: string
  code?: string | null
  message?: string | null
}

/** 발주확인 응답 */
export interface ConfirmResponse {
  data?: {
    successProductOrderInfos?: { productOrderId: string; isReceiverAddressChanged?: boolean | null }[] | null
    failProductOrderInfos?: FailInfo[] | null
  } | null
}

/** 발송처리·발송지연·취소승인 응답 */
export interface ChangeResponse {
  data?: {
    successProductOrderIds?: string[] | null
    failProductOrderInfos?: FailInfo[] | null
  } | null
}

/** 변경 목록에서 얻은 건별 부가 정보 (상세 upsert에 함께 반영) */
export interface ChangeInfo {
  lastChangedType?: string | null
  lastChangedDate?: string | null
  receiverAddressChanged?: boolean | null
}
