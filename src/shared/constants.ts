// 앱 전역 상수 — main·renderer 공용

export const APP_NAME = 'boks-mart'

/** 포장번호 형식 YYMMDD-NNN */
export const PACKAGE_NO_RE = /^\d{6}-\d{3,4}$/
export const APP_TITLE = '복스마트'

/** 앱 내부 택배사 키 → 표시명·네이버 코드·송장 자리수 기본값 */
export const CARRIERS = {
  LOGEN: { label: '로젠택배', naverCode: 'KGB', digitsMin: 10, digitsMax: 14 },
  CJ: { label: 'CJ대한통운', naverCode: 'CJGLS', digitsMin: 10, digitsMax: 14 },
  LOTTE: { label: '롯데택배', naverCode: 'HYUNDAI', digitsMin: 10, digitsMax: 14 },
  HANJIN: { label: '한진택배', naverCode: 'HANJIN', digitsMin: 10, digitsMax: 14 },
  EPOST: { label: '우체국택배', naverCode: 'EPOST', digitsMin: 10, digitsMax: 14 },
  KDEXP: { label: '경동택배', naverCode: 'KDEXP', digitsMin: 10, digitsMax: 14 },
  ETC: { label: '기타', naverCode: '', digitsMin: 8, digitsMax: 20 }
} as const
export type CarrierKey = keyof typeof CARRIERS
export const CARRIER_KEYS = Object.keys(CARRIERS) as CarrierKey[]

export function carrierLabel(key: string | null | undefined): string {
  if (!key) return ''
  return (CARRIERS as Record<string, { label: string }>)[key]?.label ?? key
}
/** 파일 이름 → 택배사 추정 (예: '로젠_결과.xlsx' → LOGEN). 모르면 null */
const CARRIER_NAME_HINTS: [CarrierKey, RegExp][] = [
  ['LOGEN', /로젠|logen|kgb/i],
  ['CJ', /cj|대한통운/i],
  ['LOTTE', /롯데|lotte/i],
  ['HANJIN', /한진|hanjin/i],
  ['EPOST', /우체국|epost|우편/i],
  ['KDEXP', /경동|kdexp/i]
]
export function carrierFromFileName(name: string | null | undefined): CarrierKey | null {
  const s = (name ?? '').normalize('NFC')
  return CARRIER_NAME_HINTS.find(([, re]) => re.test(s))?.[0] ?? null
}

export function carrierFromNaverCode(code: string | null | undefined): CarrierKey | null {
  if (!code) return null
  const hit = CARRIER_KEYS.find((k) => CARRIERS[k].naverCode === code)
  return hit ?? null
}

/** 네이버 상품주문 상태 */
export const PRODUCT_ORDER_STATUS: Record<string, string> = {
  PAYMENT_WAITING: '결제대기',
  PAYED: '결제완료',
  DELIVERING: '배송중',
  DELIVERED: '배송완료',
  PURCHASE_DECIDED: '구매확정',
  EXCHANGED: '교환',
  CANCELED: '취소완료',
  RETURNED: '반품완료',
  CANCELED_BY_NOPAYMENT: '미결제취소'
}

export const CLAIM_STATUS: Record<string, string> = {
  CANCEL_REQUEST: '취소요청',
  CANCELING: '취소처리중',
  CANCEL_DONE: '취소완료',
  CANCEL_REJECT: '취소철회',
  RETURN_REQUEST: '반품요청',
  EXCHANGE_REQUEST: '교환요청',
  COLLECTING: '수거중',
  COLLECT_DONE: '수거완료',
  EXCHANGE_REDELIVERING: '교환재배송중',
  RETURN_DONE: '반품완료',
  EXCHANGE_DONE: '교환완료',
  RETURN_REJECT: '반품철회',
  EXCHANGE_REJECT: '교환철회',
  PURCHASE_DECISION_HOLDBACK: '구매확정보류',
  PURCHASE_DECISION_REQUEST: '구매확정요청',
  PURCHASE_DECISION_HOLDBACK_RELEASE: '구매확정보류해제',
  ADMIN_CANCELING: '직권취소중',
  ADMIN_CANCEL_DONE: '직권취소완료',
  ADMIN_CANCEL_REJECT: '직권취소철회'
}

export const CLAIM_TYPE: Record<string, string> = {
  CANCEL: '취소',
  RETURN: '반품',
  EXCHANGE: '교환',
  PURCHASE_DECISION_HOLDBACK: '구매확정보류',
  ADMIN_CANCEL: '직권취소'
}

export const CLAIM_REASON: Record<string, string> = {
  INTENT_CHANGED: '구매 의사 취소',
  COLOR_AND_SIZE: '색상 및 사이즈 변경',
  WRONG_ORDER: '다른 상품 잘못 주문',
  PRODUCT_UNSATISFIED: '서비스 불만족',
  DELAYED_DELIVERY: '배송 지연',
  SOLD_OUT: '상품 품절',
  DROPPED_DELIVERY: '배송 누락',
  NOT_YET_DELIVERY: '미배송',
  BROKEN: '상품 파손',
  INCORRECT_INFO: '상품 정보 상이',
  WRONG_DELIVERY: '오배송',
  WRONG_OPTION: '다른 옵션 잘못 배송',
  SIMPLE_INTENT_CHANGED: '단순 변심',
  MISTAKE_ORDER: '주문 실수',
  ETC: '기타'
}

/** 발송에서 반드시 제외하는 클레임 상태 (13-1장) */
export const DISPATCH_BLOCK_CLAIM_STATUS = ['CANCEL_REQUEST', 'CANCELING', 'CANCEL_DONE', 'ADMIN_CANCELING', 'ADMIN_CANCEL_DONE']

/** 배송 속성 (deliveryAttributeType) — 일반배송(NORMAL)은 표시하지 않는다 */
export const DELIVERY_ATTRIBUTE: Record<string, string> = {
  TODAY: '오늘출발',
  OPTION_TODAY: '옵션별 오늘출발',
  HOPE: '희망일배송',
  TODAY_ARRIVAL: '당일배송',
  DAWN_ARRIVAL: '새벽배송',
  PRE_ORDER: '예약구매',
  ARRIVAL_GUARANTEE: 'N배송',
  SELLER_GUARANTEE: 'N판매자배송',
  HOPE_SELLER_GUARANTEE: 'N희망일배송',
  PICKUP: '픽업',
  QUICK: '즉시배달'
}

/** 발송지연 사유 */
export const DELAY_REASONS = [
  { code: 'PRODUCT_PREPARE', label: '상품 준비 중' },
  { code: 'CUSTOMER_REQUEST', label: '고객 요청' },
  { code: 'CUSTOM_BUILD', label: '주문 제작' },
  { code: 'RESERVED_DISPATCH', label: '예약 발송' },
  { code: 'OVERSEA_DELIVERY', label: '해외 배송' },
  { code: 'ETC', label: '기타' }
] as const

/** 네이버 오류 코드 → 한글 설명 */
export const NAVER_ERROR_CODES: Record<string, string> = {
  '4000': '잘못된 요청 파라미터',
  '9999': '기타 오류',
  '100001': '상품 주문을 찾을 수 없음',
  '100003': '주문을 찾을 수 없음',
  '101009': '처리 권한이 없는 상품 주문',
  '101011': '직계약 상품은 물류사만 발주확인 가능',
  '104105': '발송 기한 입력 범위 초과',
  '104116': '배송 방법 변경 필요(배송 없음 주문)',
  '104117': '배송 방법 변경 필요',
  '104118': '택배사 미입력',
  '104119': '택배사 코드 확인 필요',
  '104120': '송장번호 미입력',
  '104121': '이미 사용된 송장번호(기사용 송장)',
  '104122': '유효하지 않은 송장번호',
  '104131': '상품주문번호 중복',
  '104133': '잘못된 요청',
  '104442': '상품주문 상태 확인 필요',
  '104443': '발주 상태 확인 필요',
  '105306': '이미 같은 상태로 처리됨',
  '105308': '직계약 상품은 물류사만 발송처리 가능',
  'GW.AUTHN': '인증 실패(토큰 만료 또는 키 오류)',
  'GW.RATE_LIMIT': '호출 한도 초과',
  'GW.QUOTA_LIMIT': '호출 할당량 초과'
}
export function naverErrorText(code: string | null | undefined): string {
  if (!code) return ''
  return NAVER_ERROR_CODES[code] ?? '알 수 없는 오류'
}

/** 앱 화면용 주문 상태 (배지) */
export type OrderUiStatus =
  | 'NEW' // 신규: 결제완료 + 발주 미확인
  | 'READY' // 배송준비: 결제완료 + 발주확인
  | 'CANCEL_REQ' // 취소요청
  | 'DELIVERING'
  | 'DELIVERED'
  | 'DECIDED'
  | 'CANCELED'
  | 'RETURNED'
  | 'EXCHANGED'
  | 'CLAIM' // 반품·교환 요청 등 진행 중 클레임
  | 'WAITING' // 결제대기 등 기타

export const ORDER_UI_STATUS_LABEL: Record<OrderUiStatus, string> = {
  NEW: '신규',
  READY: '배송준비',
  CANCEL_REQ: '취소요청',
  DELIVERING: '배송중',
  DELIVERED: '배송완료',
  DECIDED: '구매확정',
  CANCELED: '취소완료',
  RETURNED: '반품',
  EXCHANGED: '교환',
  CLAIM: '클레임',
  WAITING: '결제대기'
}

/** 처리 내역 작업 종류 */
export const JOB_TYPES = {
  SYNC: '주문 수집',
  CONFIRM: '발주확인',
  DELAY: '발송지연',
  CANCEL_APPROVE: '취소 승인',
  EXPORT: '택배 엑셀 생성',
  UPLOAD: '송장 파일 업로드',
  DISPATCH: '발송처리',
  PII_PURGE: '개인정보 자동 삭제',
  SETTINGS: '설정 변경',
  ADDRESS: '배송지 변경',
  TRACKING_CHANGE: '송장번호 변경',
  BACKUP: '백업',
  RESTORE: '복원',
  ERROR: '오류'
} as const
export type JobType = keyof typeof JOB_TYPES

/** 스마트스토어센터 바로가기 */
export const SELLER_CENTER_URLS = {
  home: 'https://sell.smartstore.naver.com/',
  delivery: 'https://sell.smartstore.naver.com/#/naverpay/sale/delivery',
  cancel: 'https://sell.smartstore.naver.com/#/naverpay/claim/cancel',
  apiCenter: 'https://apicenter.commerce.naver.com/'
} as const

export const NAVER_API_BASE = 'https://api.commerce.naver.com/external'
