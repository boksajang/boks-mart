// 커머스API 모의 서버 (개발·테스트 전용) — Node 내장 모듈 + bcryptjs만 사용
// 실행: node dev/mock-naver/server.mjs  (포트: MOCK_PORT, 기본 18080)
// 앱 연결: BOKS_NAVER_BASE=http://127.0.0.1:18080/external
import http from 'node:http'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import bcrypt from 'bcryptjs'

export const MOCK_CLIENT_ID = 'mock-client-id'
export const MOCK_CLIENT_SECRET = '$2a$04$abcdefghijklmnopqrstuu'

const DAY = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000
const KNOWN_CARRIERS = ['KGB', 'CJGLS', 'HYUNDAI', 'HANJIN', 'EPOST', 'KDEXP', 'LOGEN', 'CHUNIL', 'DAESIN', 'ILYANG', 'HDEXP', 'KUNYOUNG', 'CVSNET', 'CUPARCEL', 'REGISTPOST', 'EMS', 'CH1']
const DELAY_REASONS = ['PRODUCT_PREPARE', 'CUSTOMER_REQUEST', 'CUSTOM_BUILD', 'RESERVED_DISPATCH', 'OVERSEA_DELIVERY', 'ETC']
const CANCEL_CLAIMS = ['CANCEL_REQUEST', 'CANCELING', 'ADMIN_CANCELING']

// ── 시간 ──────────────────────────────────────────────────
const p2 = (n) => String(n).padStart(2, '0')
/** ms → 'YYYY-MM-DDTHH:mm:ss.SSS+09:00' */
export function kstIso(ms) {
  const k = new Date(ms + 9 * HOUR)
  return `${k.getUTCFullYear()}-${p2(k.getUTCMonth() + 1)}-${p2(k.getUTCDate())}T${p2(k.getUTCHours())}:${p2(k.getUTCMinutes())}:${p2(
    k.getUTCSeconds()
  )}.${String(k.getUTCMilliseconds()).padStart(3, '0')}+09:00`
}
function ymd(ms) {
  const k = new Date(ms + 9 * HOUR)
  return `${k.getUTCFullYear()}${p2(k.getUTCMonth() + 1)}${p2(k.getUTCDate())}`
}
const ms = (s) => (s ? Date.parse(s) : NaN)

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ── 기본 데이터 ───────────────────────────────────────────
const PRODUCTS = [
  { productId: '8810001001', name: '국산 순면 호텔수건 40수 5장 세트', price: 15900 },
  {
    productId: '8810001002',
    name: '스테인리스 진공 텀블러 500ml',
    price: 12900,
    options: [
      { itemNo: '91001', option: '색상: 블랙', add: 0, code: 'TB-BK' },
      { itemNo: '91002', option: '색상: 화이트', add: 0, code: 'TB-WH' },
      { itemNo: '91003', option: '색상: 민트', add: 1000, code: 'TB-MT' }
    ]
  },
  { productId: '8810001003', name: '천연 대나무 칫솔 10개입', price: 6900 },
  {
    productId: '8810001004',
    name: '무선 미니 가습기 USB 충전식',
    price: 24900,
    options: [
      { itemNo: '92001', option: '색상: 화이트 / 구성: 기본', add: 0 },
      { itemNo: '92002', option: '색상: 화이트 / 구성: 필터 2개 포함', add: 3000 },
      { itemNo: '92003', option: '색상: 그레이 / 구성: 기본', add: 0 }
    ],
    addons: [
      { itemNo: '93001', name: '교체용 필터 2개입', price: 4000 },
      { itemNo: '93002', name: '선물 포장', price: 2000 }
    ]
  },
  { productId: '8810001005', name: '실리콘 주방 집게 3종 세트', price: 9800 },
  {
    productId: '8810001006',
    name: '규조토 발매트 대형',
    price: 18900,
    options: [
      { itemNo: '94001', option: '사이즈: 60x40 / 색상: 그레이', add: 0 },
      { itemNo: '94002', option: '사이즈: 80x50 / 색상: 그레이', add: 5000 },
      { itemNo: '94003', option: '사이즈: 60x40 / 색상: 베이지', add: 0 }
    ]
  }
]

const CUSTOMERS = [
  { name: '김민지', tel: '010-2345-6789', zip: '06236', addr1: '서울특별시 강남구 테헤란로 152', addr2: '강남파이낸스센터 12층' },
  { name: '이서준', tel: '010-3456-7890', zip: '04524', addr1: '서울특별시 중구 세종대로 110', addr2: '3층 301호' },
  { name: '박지우', tel: '010-4567-8901', zip: '48058', addr1: '부산광역시 해운대구 센텀중앙로 79', addr2: '센텀사이언스파크 1203호' },
  { name: '최하윤', tel: '010-5678-9012', zip: '35204', addr1: '대전광역시 서구 둔산로 100', addr2: '101동 1502호' },
  { name: '정도윤', tel: '010-6789-0123', zip: '61945', addr1: '광주광역시 서구 내방로 111', addr2: '2층' },
  { name: '강서연', tel: '010-7890-1234', zip: '41911', addr1: '대구광역시 중구 공평로 88', addr2: '대구빌딩 504호' },
  { name: '조은우', tel: '010-8901-2345', zip: '21554', addr1: '인천광역시 남동구 정각로 29', addr2: '현대아파트 203동 701호' },
  { name: '윤지아', tel: '010-9012-3456', zip: '16490', addr1: '경기도 수원시 팔달구 효원로 241', addr2: '한빛빌라 B동 202호' },
  { name: '장현우', tel: '010-1234-5670', zip: '13494', addr1: '경기도 성남시 분당구 판교역로 166', addr2: '카카오판교아지트 8층' },
  { name: '임수아', tel: '010-2468-1357', zip: '63309', addr1: '제주특별자치도 제주시 문연로 6', addr2: '제주타워 1101호' },
  { name: '한예준', tel: '010-1357-2468', zip: '26464', addr1: '강원특별자치도 원주시 시청로 1', addr2: '중앙아파트 102동 1004호' },
  { name: '오채원', tel: '010-9876-5432', zip: '44675', addr1: '울산광역시 남구 중앙로 201', addr2: '남구빌딩 3층' },
  { name: '서지호', tel: '010-8765-4321', zip: '54968', addr1: '전북특별자치도 전주시 완산구 노송광장로 10', addr2: '한옥마을 하우스 2호' },
  { name: '신유나', tel: '010-7654-3210', zip: '28688', addr1: '충청북도 청주시 상당구 상당로 155', addr2: '상당타워 707호' }
]
const MEMOS = ['문 앞에 놓아주세요', '부재 시 경비실에 맡겨주세요', '배송 전 연락 바랍니다', '', '', '파손 주의 부탁드립니다']
const INFLOWS = ['네이버 쇼핑', '네이버 쇼핑', '검색광고(SA)', '네이버 쇼핑 외', '마케팅 링크']

// ── 상태 ──────────────────────────────────────────────────
export function createMockState(opts = {}) {
  const now = opts.now ?? Date.now()
  const rand = mulberry32(opts.seed ?? 20261124)
  const pick = (arr) => arr[Math.floor(rand() * arr.length)]
  /** productOrderId → { detail, lastChangedDate(ms), lastChangedType, receiverAddressChanged, addressChangedForConfirm } */
  const records = new Map()
  const trackingOwners = new Map() // trackingNumber → orderId
  let orderSeq = 1
  let poSeq = 1
  let trackingSeq = 1

  function newTracking() {
    return `5${String(31000000000 + trackingSeq++ * 7919).slice(-11)}`
  }

  /** 주문 1건(상품주문 여러 건) 생성 */
  function createOrder({ paidAt, customer, lines, inflowPath, state = 'PAYED', placeOk = false, claim = null, withFees = false, carrier = 'CJGLS' }) {
    const orderId = `${ymd(paidAt)}${String(10000000 + orderSeq++).slice(-8)}`
    const memo = pick(MEMOS)
    const ordererSame = rand() < 0.75
    const orderer = ordererSame ? customer : pick(CUSTOMERS)
    const order = {
      orderId,
      orderDate: kstIso(paidAt - 3 * 60 * 1000),
      paymentDate: kstIso(paidAt),
      ordererId: `buyer${String(orderId).slice(-5)}`,
      ordererName: orderer.name,
      ordererTel: orderer.tel.replace(/-/g, ''),
      ordererNo: String(100000 + orderSeq),
      paymentMeans: pick(['신용카드', '네이버페이 포인트', '계좌이체']),
      payLocationType: pick(['MOBILE', 'PC']),
      orderDiscountAmount: 0,
      isDeliveryMemoParticularInput: 'false',
      isMembershipSubscribed: rand() < 0.3
    }
    const total = lines.reduce((n, l) => n + l.unit * l.qty, 0)
    const deliveryFee = total >= 30000 ? 0 : 3000
    const packageNumber = `${String(orderId).slice(0, 8)}${String(70000000 + orderSeq).slice(-8)}`
    const tracking = state === 'PAYED' ? null : newTracking()
    if (tracking) trackingOwners.set(tracking, orderId)
    const ids = []
    lines.forEach((l, i) => {
      const productOrderId = `${ymd(paidAt)}${String(50000000 + poSeq++).slice(-8)}`
      ids.push(productOrderId)
      const amount = l.unit * l.qty
      const discount = l.discount ?? 0
      const pay = amount - discount
      const productOrder = {
        productOrderId,
        productOrderStatus: state,
        placeOrderStatus: state === 'PAYED' ? (placeOk ? 'OK' : 'NOT_YET') : 'OK',
        placeOrderDate: state !== 'PAYED' || placeOk ? kstIso(paidAt + 2 * HOUR) : undefined,
        productId: l.product.productId,
        originalProductId: String(Number(l.product.productId) + 1000000),
        merchantChannelId: '500012345',
        productName: l.addon ? l.addon.name : l.product.name,
        productOption: l.option ? l.option.option : '',
        productClass: l.addon ? '추가구성상품' : l.option ? '조합형옵션상품' : '단일상품',
        itemNo: l.addon ? l.addon.itemNo : l.option ? l.option.itemNo : undefined,
        optionManageCode: l.option?.code,
        optionPrice: l.option ? l.option.add : 0,
        unitPrice: l.addon ? l.addon.price : l.product.price,
        quantity: l.qty,
        initialQuantity: l.qty,
        remainQuantity: l.qty,
        totalProductAmount: amount,
        initialProductAmount: amount,
        remainProductAmount: amount,
        productDiscountAmount: discount,
        initialProductDiscountAmount: discount,
        remainProductDiscountAmount: discount,
        sellerBurdenDiscountAmount: discount,
        totalPaymentAmount: pay,
        initialPaymentAmount: pay,
        remainPaymentAmount: pay,
        deliveryFeeAmount: i === 0 ? deliveryFee : 0,
        deliveryDiscountAmount: 0,
        sectionDeliveryFee: 0,
        deliveryPolicyType: '조건부 무료',
        shippingFeeType: deliveryFee ? '선결제' : '무료',
        // 주문 내역서용 — 난수 순서를 바꾸지 않도록 주문 번호로 정한다
        sellerProductCode: `SP-${l.product.productId.slice(-4)}`,
        deliveryAttributeType: orderSeq % 5 === 0 ? 'TODAY' : orderSeq % 7 === 0 ? 'HOPE' : 'NORMAL',
        hopeDelivery: orderSeq % 7 === 0 ? { hopeDeliveryYmd: ymd(paidAt + 3 * DAY), hopeDeliveryHm: '1400' } : undefined,
        packageNumber,
        expectedDeliveryMethod: 'DELIVERY',
        shippingStartDate: kstIso(paidAt),
        shippingDueDate: kstIso(paidAt + 3 * DAY),
        inflowPath,
        commissionRatingType: '결제수수료',
        commissionPrePayStatus: 'GENERAL_PRD',
        decisionDate: undefined,
        shippingMemo: memo,
        shippingAddress: {
          addressType: 'DOMESTIC',
          name: customer.name,
          tel1: customer.tel,
          tel2: '',
          zipCode: customer.zip,
          baseAddress: customer.addr1,
          detailedAddress: customer.addr2,
          isRoadNameAddress: true,
          city: '',
          state: '',
          country: '한국'
        },
        takingAddress: {
          addressType: 'DOMESTIC',
          name: '복스마트 물류',
          tel1: '031-000-0000',
          zipCode: '10881',
          baseAddress: '경기도 파주시 회동길 1',
          detailedAddress: '물류동 1층'
        },
        claimType: undefined,
        claimStatus: undefined,
        claimId: undefined,
        expectedSettlementAmount: pay
      }
      if (withFees) {
        productOrder.paymentCommission = Math.round(pay * 0.0198)
        productOrder.saleCommission = 0
        productOrder.channelCommission = Math.round(pay * 0.0273 * 1.1)
        productOrder.knowledgeShoppingSellingInterlockCommission = 0
        productOrder.expectedSettlementAmount = pay - productOrder.paymentCommission - productOrder.channelCommission
      }
      const detail = { order, productOrder, delivery: null, currentClaim: null, completedClaims: [] }
      let changedAt = paidAt
      let changedType = 'PAYED'
      if (state !== 'PAYED') {
        const sendAt = paidAt + (18 + Math.floor(rand() * 20)) * HOUR
        detail.delivery = {
          deliveryMethod: 'DELIVERY',
          deliveryCompany: carrier,
          trackingNumber: tracking,
          sendDate: kstIso(sendAt),
          pickupDate: kstIso(sendAt + 4 * HOUR),
          deliveryStatus: 'DELIVERING',
          isWrongTrackingNumber: false
        }
        changedAt = sendAt
        changedType = 'DISPATCHED'
        if (state === 'DELIVERED' || state === 'PURCHASE_DECIDED' || state === 'RETURNED') {
          const deliveredAt = sendAt + 2 * DAY
          detail.delivery.deliveredDate = kstIso(deliveredAt)
          detail.delivery.deliveryStatus = 'DELIVERY_COMPLETION'
          changedAt = deliveredAt
          changedType = 'DISPATCHED'
          if (state === 'PURCHASE_DECIDED') {
            const decidedAt = deliveredAt + 6 * DAY
            productOrder.decisionDate = kstIso(decidedAt)
            changedAt = decidedAt
            changedType = 'PURCHASE_DECIDED'
          }
        }
      }
      if (claim === 'CANCEL_REQUEST') {
        const reqAt = paidAt + 3 * HOUR
        productOrder.claimType = 'CANCEL'
        productOrder.claimStatus = 'CANCEL_REQUEST'
        productOrder.claimId = `C${productOrderId}`
        detail.currentClaim = {
          cancel: {
            claimId: productOrder.claimId,
            claimStatus: 'CANCEL_REQUEST',
            claimRequestDate: kstIso(reqAt),
            cancelReason: 'INTENT_CHANGED',
            cancelDetailedReason: '단순 변심으로 주문을 취소합니다.',
            requestChannel: '구매자',
            requestQuantity: l.qty
          }
        }
        changedAt = reqAt
        changedType = 'CLAIM_REQUESTED'
      } else if (claim === 'CANCEL_DONE') {
        const reqAt = paidAt + 2 * HOUR
        productOrder.productOrderStatus = 'CANCELED'
        productOrder.placeOrderStatus = 'NOT_YET'
        productOrder.claimType = 'CANCEL'
        productOrder.claimStatus = 'CANCEL_DONE'
        productOrder.claimId = `C${productOrderId}`
        productOrder.remainQuantity = 0
        productOrder.remainPaymentAmount = 0
        productOrder.remainProductAmount = 0
        detail.currentClaim = {
          cancel: {
            claimId: productOrder.claimId,
            claimStatus: 'CANCEL_DONE',
            claimRequestDate: kstIso(reqAt),
            cancelReason: 'WRONG_ORDER',
            cancelDetailedReason: '다른 상품으로 다시 주문하겠습니다.',
            cancelApprovalDate: kstIso(reqAt + HOUR),
            cancelCompletedDate: kstIso(reqAt + HOUR),
            requestChannel: '구매자'
          }
        }
        changedAt = reqAt + HOUR
        changedType = 'CLAIM_COMPLETED'
      } else if (claim === 'RETURN_DONE') {
        const reqAt = changedAt + DAY
        productOrder.productOrderStatus = 'RETURNED'
        productOrder.claimType = 'RETURN'
        productOrder.claimStatus = 'RETURN_DONE'
        productOrder.claimId = `R${productOrderId}`
        productOrder.remainQuantity = 0
        productOrder.remainPaymentAmount = 0
        productOrder.remainProductAmount = 0
        detail.currentClaim = {
          return: {
            claimId: productOrder.claimId,
            claimStatus: 'RETURN_DONE',
            claimRequestDate: kstIso(reqAt),
            returnReason: 'COLOR_AND_SIZE',
            returnDetailedReason: '사이즈가 맞지 않아 반품합니다.',
            returnCompletedDate: kstIso(reqAt + 3 * DAY),
            collectAddress: { ...productOrder.shippingAddress },
            returnReceiveAddress: { ...productOrder.takingAddress }
          }
        }
        changedAt = reqAt + 3 * DAY
        changedType = 'CLAIM_COMPLETED'
      }
      records.set(productOrderId, {
        detail,
        lastChangedDate: Math.min(changedAt, now),
        lastChangedType: changedType,
        receiverAddressChanged: false,
        addressChangedForConfirm: false
      })
    })
    return { orderId, productOrderIds: ids }
  }

  function line(product, opt = {}) {
    const option = product.options ? (opt.option ?? pick(product.options)) : undefined
    const unit = product.price + (option?.add ?? 0)
    return { product, option, qty: opt.qty ?? (rand() < 0.8 ? 1 : 2), unit, discount: opt.discount ?? (rand() < 0.25 ? 1000 : 0) }
  }
  function addonLine(product, addon) {
    return { product, addon, qty: 1, unit: addon.price, discount: 0 }
  }

  // 시나리오: 오래된 주문부터 최근까지 (총 상품주문 약 40건)
  const plan = [
    // [나이(일), 고객 index, 상태, 클레임, 라인 구성]
    [29, 0, 'PURCHASE_DECIDED', null, ['p0']],
    [27, 1, 'PURCHASE_DECIDED', null, ['p1', 'p2']],
    [25, 2, 'PURCHASE_DECIDED', null, ['p3', 'a3:0']],
    [23, 3, 'RETURNED', 'RETURN_DONE', ['p5']],
    [21, 4, 'PURCHASE_DECIDED', null, ['p4']],
    [19, 5, 'CANCELED', 'CANCEL_DONE', ['p1']],
    [17, 6, 'PURCHASE_DECIDED', null, ['p0', 'p4']],
    [15, 7, 'PURCHASE_DECIDED', null, ['p5']],
    [13, 8, 'PURCHASE_DECIDED', null, ['p2']],
    [11, 9, 'DELIVERED', null, ['p3', 'a3:1']],
    [10, 10, 'DELIVERED', null, ['p1']],
    [9, 11, 'DELIVERED', null, ['p0', 'p2']],
    [8, 12, 'DELIVERED', null, ['p5']],
    [7, 13, 'DELIVERED', null, ['p4']],
    [6, 0, 'DELIVERED', null, ['p3']],
    [5, 1, 'DELIVERING', null, ['p1', 'p1']],
    [4, 2, 'DELIVERING', null, ['p2']],
    [3, 3, 'DELIVERING', null, ['p0']],
    [2.5, 4, 'DELIVERING', null, ['p5']],
    // 최근 결제완료 (신규·배송준비)
    [1.6, 5, 'PAYED', null, ['p3', 'a3:0', 'a3:1'], true],
    [1.2, 6, 'PAYED', null, ['p0'], true],
    [1.0, 7, 'PAYED', 'CANCEL_REQUEST', ['p4']],
    [0.8, 8, 'PAYED', null, ['p1', 'p5']],
    // 합포장 후보: 같은 수취인·주소로 따로 주문
    [0.6, 9, 'PAYED', null, ['p2']],
    [0.4, 9, 'PAYED', null, ['p4']],
    [0.3, 10, 'PAYED', null, ['p0', 'p3']],
    [0.2, 11, 'PAYED', 'CANCEL_REQUEST', ['p5']],
    [0.1, 12, 'PAYED', null, ['p1']],
    [0.05, 13, 'PAYED', null, ['p2', 'p4']]
  ]
  for (const [age, ci, st, claim, spec, placeOk] of plan) {
    const paidAt = now - age * DAY - Math.floor(rand() * 3 * HOUR)
    const lines = spec.map((s) => {
      if (s.startsWith('a')) {
        const [pi, ai] = s.slice(1).split(':').map(Number)
        return addonLine(PRODUCTS[pi], PRODUCTS[pi].addons[ai])
      }
      return line(PRODUCTS[Number(s.slice(1))])
    })
    const delivered = ['DELIVERED', 'PURCHASE_DECIDED', 'RETURNED'].includes(st)
    createOrder({
      paidAt,
      customer: CUSTOMERS[ci],
      lines,
      inflowPath: pick(INFLOWS),
      state: st === 'CANCELED' ? 'PAYED' : st,
      placeOk: !!placeOk,
      claim,
      withFees: delivered ? (st === 'DELIVERED' ? rand() < 0.6 : true) : st === 'DELIVERING' ? rand() < 0.5 : false,
      carrier: rand() < 0.5 ? 'CJGLS' : 'KGB'
    })
  }

  return {
    records,
    trackingOwners,
    createOrder,
    line,
    addonLine,
    products: PRODUCTS,
    customers: CUSTOMERS,
    pick
  }
}

// ── 서버 ──────────────────────────────────────────────────
export async function startMockServer(options = {}) {
  const opts = {
    port: options.port ?? 0,
    host: options.host ?? '127.0.0.1',
    clientId: options.clientId ?? MOCK_CLIENT_ID,
    clientSecret: options.clientSecret ?? MOCK_CLIENT_SECRET,
    rateLimit: options.rateLimit ?? false,
    rateBucket: options.rateBucket,
    rateHeaders: options.rateHeaders ?? true,
    allowTrackingReuse: options.allowTrackingReuse ?? false,
    changeListLimit: options.changeListLimit ?? 300,
    pageLimit: options.pageLimit ?? 300,
    quiet: options.quiet ?? false,
    seed: options.seed,
    now: options.now
  }
  let state = createMockState({ seed: opts.seed, now: opts.now })
  const tokens = new Map() // token → expiresAt
  const failNext = [] // { match, mode, count }
  let reqCount = 0
  const stats = { requests: 0, byPath: {}, rateLimited: 0 }
  // rateBucket: { rate, burst } — 실제 네이버처럼 API(메서드+경로)별 Token bucket 한도
  const buckets = new Map()
  function takeToken(key) {
    const { rate, burst } = opts.rateBucket
    const now = Date.now()
    const b = buckets.get(key) ?? { tokens: burst, at: now }
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) * rate) / 1000)
    b.at = now
    const ok = b.tokens >= 1
    if (ok) b.tokens -= 1
    buckets.set(key, b)
    return { ok, remaining: Math.floor(b.tokens) }
  }

  const log = (...a) => {
    if (!opts.quiet) console.log('[mock-naver]', ...a)
  }

  function send(res, status, body, extraHeaders = {}) {
    const json = JSON.stringify(body)
    // rateHeaders: false → 요청량 헤더 없이 응답 (헤더를 안 주는 경우 대비 검증용)
    const rateHeaders =
      opts.rateHeaders === false
        ? {}
        : {
            'GNCP-GW-RateLimit-Replenish-Rate': String(opts.rateBucket?.rate ?? 10),
            'GNCP-GW-RateLimit-Burst-Capacity': String(opts.rateBucket?.burst ?? 20),
            'GNCP-GW-RateLimit-Remaining': String(res.boksRemaining ?? Math.max(0, 19 - (reqCount % 20)))
          }
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      ...rateHeaders,
      'gncp-gw-trace-id': crypto.randomBytes(8).toString('hex'),
      ...extraHeaders
    })
    res.end(json)
  }
  const ok = (res, data) => send(res, 200, { timestamp: kstIso(Date.now()), traceId: crypto.randomBytes(8).toString('hex'), data })
  const err = (res, status, code, message, extra = {}) =>
    send(res, status, { code, message, timestamp: kstIso(Date.now()), traceId: crypto.randomBytes(8).toString('hex'), ...extra })

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }
  async function readJson(req) {
    const t = await readBody(req)
    if (!t) return {}
    try {
      return JSON.parse(t)
    } catch {
      return null
    }
  }

  const copy = (d) => JSON.parse(JSON.stringify(d))
  const rec = (id) => state.records.get(id)
  function touch(r, type, at = Date.now()) {
    r.lastChangedDate = at
    r.lastChangedType = type
  }
  function changeItem(id, r) {
    const po = r.detail.productOrder
    const item = {
      orderId: r.detail.order.orderId,
      productOrderId: id,
      lastChangedType: r.lastChangedType,
      lastChangedDate: kstIso(r.lastChangedDate),
      paymentDate: r.detail.order.paymentDate,
      productOrderStatus: po.productOrderStatus,
      receiverAddressChanged: r.receiverAddressChanged
    }
    if (po.claimType) item.claimType = po.claimType
    if (po.claimStatus) item.claimStatus = po.claimStatus
    return item
  }

  function rangeTime(r, rangeType) {
    const d = r.detail
    switch (rangeType) {
      case 'ORDERED_DATETIME':
        return ms(d.order.orderDate)
      case 'DISPATCHED_DATETIME':
        return ms(d.delivery?.sendDate)
      case 'PURCHASE_DECIDED_DATETIME':
        return ms(d.productOrder.decisionDate)
      case 'CLAIM_REQUESTED_DATETIME': {
        const c = d.currentClaim?.cancel ?? d.currentClaim?.return ?? d.currentClaim?.exchange
        return ms(c?.claimRequestDate)
      }
      case 'CLAIM_COMPLETED_DATETIME': {
        const c = d.currentClaim?.cancel ?? d.currentClaim?.return ?? d.currentClaim?.exchange
        return ms(c?.cancelCompletedDate ?? c?.returnCompletedDate)
      }
      case 'PAYED_DATETIME':
      default:
        return ms(d.order.paymentDate)
    }
  }

  function checkAuth(req, res) {
    const h = req.headers.authorization ?? ''
    const token = h.startsWith('Bearer ') ? h.slice(7) : ''
    const exp = tokens.get(token)
    if (!exp || exp < Date.now()) {
      err(res, 401, 'GW.AUTHN', '요청을 보낼 권한이 없습니다.')
      return false
    }
    return true
  }

  function validateWindow(res, fromS, toS, required = true) {
    const from = ms(fromS)
    if (required && Number.isNaN(from)) {
      err(res, 400, '4000', '잘못된 요청 파라미터', { invalidInputs: [{ name: 'from', type: 'NotNull', message: '조회 시작 일시는 필수입니다.' }] })
      return null
    }
    const to = toS ? ms(toS) : from + DAY
    if (Number.isNaN(to) || to < from || to - from > DAY + 1000) {
      err(res, 400, '4000', '잘못된 요청 파라미터', { invalidInputs: [{ name: 'to', type: 'Range', message: '조회 기간은 최대 24시간입니다.' }] })
      return null
    }
    return { from, to }
  }

  // ── 엔드포인트 ──
  async function handleToken(req, res) {
    const form = new URLSearchParams(await readBody(req))
    const clientId = form.get('client_id')
    const timestamp = Number(form.get('timestamp'))
    const sign = form.get('client_secret_sign') ?? ''
    if ((req.headers['content-type'] ?? '').split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
      return err(res, 400, 'INVALID_CONTENT_TYPE', 'Content-Type은 application/x-www-form-urlencoded 이어야 합니다.')
    }
    if (form.get('grant_type') !== 'client_credentials') return err(res, 400, 'INVALID_GRANT_TYPE', 'grant_type은 client_credentials 이어야 합니다.')
    if (form.get('type') !== 'SELF') return err(res, 400, 'INVALID_TYPE', 'type은 SELF 이어야 합니다(모의 서버).')
    if (clientId !== opts.clientId) return err(res, 400, 'INVALID_CLIENT_ID', '애플리케이션 ID가 올바르지 않습니다.')
    if (!Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > 5 * 60 * 1000) {
      return err(res, 400, 'INVALID_TIMESTAMP', 'timestamp가 유효하지 않습니다(5분 초과).')
    }
    let expected = ''
    try {
      expected = bcrypt.hashSync(`${clientId}_${timestamp}`, opts.clientSecret)
    } catch {
      return err(res, 500, 'MOCK_SECRET', '모의 서버 시크릿 설정 오류')
    }
    const got = Buffer.from(sign, 'base64').toString('utf8')
    if (got !== expected) return err(res, 400, 'INVALID_SIGNATURE', '전자서명(client_secret_sign) 검증에 실패했습니다.')
    const token = `mock_${crypto.randomBytes(16).toString('hex')}`
    tokens.set(token, Date.now() + 10800 * 1000)
    send(res, 200, { access_token: token, expires_in: 10800, token_type: 'Bearer' })
  }

  function handleLastChanged(url, res) {
    const q = url.searchParams
    const w = validateWindow(res, q.get('lastChangedFrom'), q.get('lastChangedTo'))
    if (!w) return
    const moreSeq = q.get('moreSequence')
    const limit = Math.min(Number(q.get('limitCount')) || 300, 300, opts.changeListLimit)
    const typeFilter = q.get('lastChangedType')
    const all = [...state.records.entries()]
      .filter(([id, r]) => {
        const t = r.lastChangedDate
        if (t > w.to) return false
        if (typeFilter && r.lastChangedType !== typeFilter) return false
        if (moreSeq) return t > w.from || (t === w.from && id >= moreSeq)
        return t >= w.from
      })
      .sort((a, b) => a[1].lastChangedDate - b[1].lastChangedDate || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    const page = all.slice(0, limit)
    const data = { lastChangeStatuses: page.map(([id, r]) => changeItem(id, r)), count: page.length }
    if (all.length > limit) {
      const [nid, nr] = all[limit]
      data.more = { moreFrom: kstIso(nr.lastChangedDate), moreSequence: nid }
    }
    ok(res, data)
  }

  function handleConditional(url, res) {
    const q = url.searchParams
    const w = validateWindow(res, q.get('from'), q.get('to'))
    if (!w) return
    const rangeType = q.get('rangeType') ?? 'PAYED_DATETIME'
    const pageSize = Math.min(Math.max(Number(q.get('pageSize')) || 300, 1), 300, opts.pageLimit)
    const page = Math.max(Number(q.get('page')) || 1, 1)
    const statuses = (q.get('productOrderStatuses') ?? '').split(',').filter(Boolean)
    const claims = (q.get('claimStatuses') ?? '').split(',').filter(Boolean)
    const place = q.get('placeOrderStatusType')
    const all = [...state.records.entries()]
      .filter(([, r]) => {
        const t = rangeTime(r, rangeType)
        if (Number.isNaN(t) || t < w.from || t > w.to) return false
        const po = r.detail.productOrder
        if (statuses.length && !statuses.includes(po.productOrderStatus)) return false
        if (claims.length && !claims.includes(po.claimStatus)) return false
        if (place && po.placeOrderStatus !== place) return false
        return true
      })
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    const slice = all.slice((page - 1) * pageSize, page * pageSize)
    ok(res, {
      contents: slice.map(([id, r]) => ({ productOrderId: id, content: copy(r.detail) })),
      pagination: { page, size: slice.length, hasNext: page * pageSize < all.length }
    })
  }

  async function handleQuery(req, res) {
    const body = await readJson(req)
    const ids = body?.productOrderIds
    if (!Array.isArray(ids) || !ids.length) return err(res, 400, '4000', '잘못된 요청 파라미터', { invalidInputs: [{ name: 'productOrderIds', message: '필수 값입니다.' }] })
    if (ids.length > 300) return err(res, 400, '4000', '상품 주문 번호는 최대 300개까지 요청할 수 있습니다.')
    ok(res, ids.map((id) => rec(String(id))).filter(Boolean).map((r) => copy(r.detail)))
  }

  async function handleConfirm(req, res) {
    const body = await readJson(req)
    const ids = body?.productOrderIds
    if (!Array.isArray(ids) || !ids.length) return err(res, 400, '4000', '잘못된 요청 파라미터')
    if (ids.length > 30) return err(res, 400, '4000', '상품 주문 번호는 최대 30개까지 요청할 수 있습니다.')
    const success = []
    const fail = []
    for (const raw of ids) {
      const id = String(raw)
      const r = rec(id)
      if (!r) {
        fail.push({ productOrderId: id, code: '100001', message: '상품 주문을 찾을 수 없습니다.' })
        continue
      }
      const po = r.detail.productOrder
      if (po.productOrderStatus !== 'PAYED') {
        fail.push({ productOrderId: id, code: '104442', message: `발주확인할 수 없는 상태입니다(${po.productOrderStatus}).` })
        continue
      }
      if (CANCEL_CLAIMS.includes(po.claimStatus)) {
        fail.push({ productOrderId: id, code: '104442', message: '취소 요청된 상품 주문은 발주확인할 수 없습니다.' })
        continue
      }
      if (po.placeOrderStatus !== 'OK') {
        po.placeOrderStatus = 'OK'
        po.placeOrderDate = kstIso(Date.now())
      }
      success.push({ productOrderId: id, isReceiverAddressChanged: !!r.addressChangedForConfirm })
      r.addressChangedForConfirm = false
    }
    ok(res, { successProductOrderInfos: success, failProductOrderInfos: fail })
  }

  async function handleDispatch(req, res) {
    const body = await readJson(req)
    const list = body?.dispatchProductOrders
    if (!Array.isArray(list) || !list.length) return err(res, 400, '4000', '잘못된 요청 파라미터')
    if (list.length > 30) return err(res, 400, '4000', '상품 주문 번호는 최대 30개까지 요청할 수 있습니다.')
    const seen = new Set()
    const success = []
    const fail = []
    for (const e of list) {
      const id = String(e?.productOrderId ?? '')
      const f = (code, message) => fail.push({ productOrderId: id, code, message })
      if (seen.has(id)) {
        f('104131', '상품 주문 번호가 중복되었습니다.')
        continue
      }
      seen.add(id)
      const r = rec(id)
      if (!r) {
        f('100001', '상품 주문을 찾을 수 없습니다.')
        continue
      }
      if (e.deliveryMethod !== 'DELIVERY') {
        f('104117', '배송 방법을 확인해 주세요.')
        continue
      }
      if (!e.deliveryCompanyCode) {
        f('104118', '택배사를 입력해 주세요.')
        continue
      }
      if (!KNOWN_CARRIERS.includes(e.deliveryCompanyCode)) {
        f('104119', '택배사 코드를 확인해 주세요.')
        continue
      }
      const tn = String(e.trackingNumber ?? '')
      if (!tn) {
        f('104120', '송장 번호를 입력해 주세요.')
        continue
      }
      if (!/^\d{8,20}$/.test(tn)) {
        f('104122', '유효하지 않은 송장 번호입니다.')
        continue
      }
      const po = r.detail.productOrder
      if (CANCEL_CLAIMS.includes(po.claimStatus)) {
        f('104442', '취소 요청된 상품 주문은 발송 처리할 수 없습니다.')
        continue
      }
      if (po.productOrderStatus !== 'PAYED') {
        f('104442', `발송 처리할 수 없는 상태입니다(${po.productOrderStatus}).`)
        continue
      }
      const owner = state.trackingOwners.get(tn)
      if (owner && owner !== r.detail.order.orderId && !opts.allowTrackingReuse) {
        f('104121', '이미 사용된 송장 번호입니다.')
        continue
      }
      state.trackingOwners.set(tn, owner ?? r.detail.order.orderId)
      const sendAt = ms(e.dispatchDate)
      po.productOrderStatus = 'DELIVERING'
      po.placeOrderStatus = 'OK'
      po.placeOrderDate = po.placeOrderDate ?? kstIso(Date.now())
      r.detail.delivery = {
        deliveryMethod: 'DELIVERY',
        deliveryCompany: e.deliveryCompanyCode,
        trackingNumber: tn,
        sendDate: kstIso(Number.isNaN(sendAt) ? Date.now() : sendAt),
        deliveryStatus: 'DELIVERING',
        isWrongTrackingNumber: false
      }
      touch(r, 'DISPATCHED')
      success.push(id)
    }
    ok(res, { successProductOrderIds: success, failProductOrderInfos: fail })
  }

  async function handleDelay(req, res, id) {
    const body = await readJson(req)
    if (!body) return err(res, 400, '4000', '잘못된 요청 파라미터')
    const r = rec(id)
    const fail = (code, message) => ok(res, { successProductOrderIds: [], failProductOrderInfos: [{ productOrderId: id, code, message }] })
    if (!r) return fail('100001', '상품 주문을 찾을 수 없습니다.')
    if (!DELAY_REASONS.includes(body.delayedDispatchReason)) return fail('4000', '발송 지연 사유 코드를 확인해 주세요.')
    if (!body.dispatchDelayedDetailedReason) return fail('4000', '발송 지연 상세 사유를 입력해 주세요.')
    const due = ms(body.dispatchDueDate)
    if (Number.isNaN(due) || due < Date.now()) return fail('104105', '발송 기한을 확인해 주세요.')
    if (due > Date.now() + 90 * DAY) return fail('104105', '발송 기한은 90일 이내로 입력해 주세요.')
    const po = r.detail.productOrder
    if (po.productOrderStatus !== 'PAYED' || CANCEL_CLAIMS.includes(po.claimStatus)) return fail('104442', '발송 지연 처리할 수 없는 상태입니다.')
    po.shippingDueDate = kstIso(due)
    po.delayedDispatchReason = body.delayedDispatchReason
    po.delayedDispatchDetailedReason = body.dispatchDelayedDetailedReason
    ok(res, { successProductOrderIds: [id], failProductOrderInfos: [] })
  }

  function handleApprove(res, id) {
    const r = rec(id)
    const fail = (code, message) => ok(res, { successProductOrderIds: [], failProductOrderInfos: [{ productOrderId: id, code, message }] })
    if (!r) return fail('100001', '상품 주문을 찾을 수 없습니다.')
    const po = r.detail.productOrder
    if (po.claimStatus !== 'CANCEL_REQUEST') return fail('104442', '취소 요청 상태가 아닙니다.')
    const now = Date.now()
    po.productOrderStatus = 'CANCELED'
    po.claimStatus = 'CANCEL_DONE'
    po.remainQuantity = 0
    po.remainPaymentAmount = 0
    po.remainProductAmount = 0
    const c = r.detail.currentClaim?.cancel ?? {}
    r.detail.currentClaim = { cancel: { ...c, claimStatus: 'CANCEL_DONE', cancelApprovalDate: kstIso(now), cancelCompletedDate: kstIso(now) } }
    touch(r, 'CLAIM_COMPLETED', now)
    ok(res, { successProductOrderIds: [id], failProductOrderInfos: [] })
  }

  // ── 관리용 (시뮬레이션) ──
  async function handleAdmin(req, res, path) {
    const body = req.method === 'POST' ? ((await readJson(req)) ?? {}) : {}
    let m
    if (req.method === 'GET' && path === '/__mock/state') {
      const byStatus = {}
      for (const r of state.records.values()) {
        const k = r.detail.productOrder.claimStatus ? `${r.detail.productOrder.productOrderStatus}/${r.detail.productOrder.claimStatus}` : r.detail.productOrder.productOrderStatus
        byStatus[k] = (byStatus[k] ?? 0) + 1
      }
      return send(res, 200, { productOrders: state.records.size, byStatus, tokens: tokens.size, stats })
    }
    if (req.method === 'GET' && (m = path.match(/^\/__mock\/product-orders\/([^/]+)$/))) {
      const r = rec(m[1])
      return r ? send(res, 200, { ...copy(r.detail), lastChangedType: r.lastChangedType, lastChangedDate: kstIso(r.lastChangedDate) }) : err(res, 404, '100001', '없음')
    }
    if (req.method !== 'POST') return err(res, 405, 'METHOD', '허용되지 않는 메서드')
    if (path === '/__mock/reset') {
      state = createMockState({ seed: body.seed ?? opts.seed, now: opts.now })
      tokens.clear()
      return send(res, 200, { ok: true, productOrders: state.records.size })
    }
    if (path === '/__mock/expire-tokens') {
      tokens.clear()
      return send(res, 200, { ok: true })
    }
    if (path === '/__mock/fail-next') {
      failNext.push({ match: String(body.match ?? ''), mode: body.mode === 'error500' ? 'error500' : 'drop', count: Number(body.count) || 1 })
      return send(res, 200, { ok: true })
    }
    if (path === '/__mock/new-order') {
      const count = Math.min(Math.max(Number(body.count) || 1, 1), 20)
      const created = []
      for (let i = 0; i < count; i++) {
        const customer = body.customerIndex !== undefined ? state.customers[Number(body.customerIndex) % state.customers.length] : state.pick(state.customers)
        const p = state.products[body.productIndex !== undefined ? Number(body.productIndex) % state.products.length : Math.floor(Math.random() * state.products.length)]
        const lines = [state.line(p)]
        if (body.withAddon && p.addons) lines.push(state.addonLine(p, p.addons[0]))
        created.push(state.createOrder({ paidAt: Date.now(), customer, lines, inflowPath: state.pick(INFLOWS) }))
      }
      log(`새 주문 ${created.length}건 생성`)
      return send(res, 200, { ok: true, orders: created })
    }
    if ((m = path.match(/^\/__mock\/cancel-request\/([^/]+)$/))) {
      const r = rec(m[1])
      if (!r) return err(res, 404, '100001', '상품 주문을 찾을 수 없습니다.')
      const po = r.detail.productOrder
      if (!['PAYED', 'PAYMENT_WAITING'].includes(po.productOrderStatus)) return err(res, 400, '104442', '발송 전 주문만 취소 요청할 수 있습니다.')
      const now = Date.now()
      po.claimType = 'CANCEL'
      po.claimStatus = 'CANCEL_REQUEST'
      po.claimId = `C${m[1]}`
      r.detail.currentClaim = {
        cancel: {
          claimId: po.claimId,
          claimStatus: 'CANCEL_REQUEST',
          claimRequestDate: kstIso(now),
          cancelReason: body.reason ?? 'INTENT_CHANGED',
          cancelDetailedReason: body.detail ?? '단순 변심으로 주문을 취소합니다.',
          requestChannel: '구매자',
          requestQuantity: po.quantity
        }
      }
      touch(r, 'CLAIM_REQUESTED', now)
      log(`취소요청 생성 ${m[1]}`)
      return send(res, 200, { ok: true })
    }
    if ((m = path.match(/^\/__mock\/address-change\/([^/]+)$/))) {
      const r = rec(m[1])
      if (!r) return err(res, 404, '100001', '상품 주문을 찾을 수 없습니다.')
      const a = r.detail.productOrder.shippingAddress
      for (const k of ['name', 'tel1', 'tel2', 'zipCode', 'baseAddress', 'detailedAddress']) if (body[k] !== undefined) a[k] = body[k]
      if (body.shippingMemo !== undefined) r.detail.productOrder.shippingMemo = body.shippingMemo
      r.receiverAddressChanged = true
      r.addressChangedForConfirm = true
      touch(r, 'DELIVERY_ADDRESS_CHANGED')
      return send(res, 200, { ok: true })
    }
    if ((m = path.match(/^\/__mock\/wrong-tracking\/([^/]+)$/))) {
      const r = rec(m[1])
      if (!r?.detail.delivery) return err(res, 404, '100001', '발송된 상품 주문이 아닙니다.')
      r.detail.delivery.isWrongTrackingNumber = body.value !== false
      r.detail.delivery.wrongTrackingNumberRegisteredDate = kstIso(Date.now())
      r.detail.delivery.wrongTrackingNumberType = '송장 번호 오류'
      touch(r, 'DISPATCHED')
      return send(res, 200, { ok: true })
    }
    if ((m = path.match(/^\/__mock\/set-tracking\/([^/]+)$/))) {
      const r = rec(m[1])
      if (!r?.detail.delivery) return err(res, 404, '100001', '발송된 상품 주문이 아닙니다.')
      r.detail.delivery.trackingNumber = String(body.trackingNumber ?? '')
      r.detail.delivery.isWrongTrackingNumber = false
      touch(r, 'DISPATCHED')
      return send(res, 200, { ok: true })
    }
    if ((m = path.match(/^\/__mock\/deliver\/([^/]+)$/))) {
      const r = rec(m[1])
      if (!r?.detail.delivery) return err(res, 404, '100001', '발송된 상품 주문이 아닙니다.')
      r.detail.productOrder.productOrderStatus = 'DELIVERED'
      r.detail.delivery.deliveredDate = kstIso(Date.now())
      r.detail.delivery.deliveryStatus = 'DELIVERY_COMPLETION'
      touch(r, 'DISPATCHED')
      return send(res, 200, { ok: true })
    }
    return err(res, 404, 'NOT_FOUND', `알 수 없는 관리 경로: ${path}`)
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://mock')
      let path = url.pathname.replace(/\/+$/, '')
      if (path.startsWith('/external/')) path = path.slice('/external'.length)
      if (path.startsWith('/__mock/')) return await handleAdmin(req, res, path)

      reqCount++
      stats.requests++
      const statKey = `${req.method} ${path.replace(/\/\d{6,}(?=\/|$)/g, '/:id')}`
      stats.byPath[statKey] = (stats.byPath[statKey] ?? 0) + 1
      log(req.method, path)

      const fi = failNext.findIndex((f) => !f.match || path.includes(f.match))
      if (fi >= 0) {
        const f = failNext[fi]
        if (--f.count <= 0) failNext.splice(fi, 1)
        if (f.mode === 'drop') {
          req.socket.destroy()
          return
        }
        return err(res, 500, '9999', '모의 서버 내부 오류')
      }

      if (req.method === 'POST' && path === '/v1/oauth2/token') return await handleToken(req, res)
      if (!path.startsWith('/v1/pay-order/seller/')) return err(res, 404, 'NOT_FOUND', `지원하지 않는 경로: ${path}`)
      if (opts.rateBucket) {
        const t = takeToken(`${req.method} ${path}`)
        res.boksRemaining = t.remaining
        if (!t.ok) {
          stats.rateLimited++
          return send(res, 429, { code: 'GW.RATE_LIMIT', message: '요청량이 많아 처리할 수 없습니다.', timestamp: kstIso(Date.now()) })
        }
      }
      if (opts.rateLimit && reqCount % 4 === 0) {
        return send(res, 429, { code: 'GW.RATE_LIMIT', message: '요청량이 많아 처리할 수 없습니다.', timestamp: kstIso(Date.now()) }, { 'GNCP-GW-RateLimit-Remaining': '0' })
      }
      if (!checkAuth(req, res)) return

      const base = '/v1/pay-order/seller/product-orders'
      let m
      if (req.method === 'GET' && path === `${base}/last-changed-statuses`) return handleLastChanged(url, res)
      if (req.method === 'GET' && path === base) return handleConditional(url, res)
      if (req.method === 'POST' && path === `${base}/query`) return await handleQuery(req, res)
      if (req.method === 'POST' && path === `${base}/confirm`) return await handleConfirm(req, res)
      if (req.method === 'POST' && path === `${base}/dispatch`) return await handleDispatch(req, res)
      if (req.method === 'POST' && (m = path.match(/^\/v1\/pay-order\/seller\/product-orders\/([^/]+)\/delay$/))) return await handleDelay(req, res, decodeURIComponent(m[1]))
      if (req.method === 'POST' && (m = path.match(/^\/v1\/pay-order\/seller\/product-orders\/([^/]+)\/claim\/cancel\/approve$/))) {
        return handleApprove(res, decodeURIComponent(m[1]))
      }
      return err(res, 404, 'NOT_FOUND', `지원하지 않는 경로: ${req.method} ${path}`)
    } catch (e) {
      console.error('[mock-naver] 처리 오류', e)
      if (!res.headersSent) err(res, 500, '9999', '모의 서버 내부 오류')
    }
  })

  await new Promise((resolve) => server.listen(opts.port, opts.host, resolve))
  const port = server.address().port
  const baseUrl = `http://${opts.host}:${port}/external`
  log(`모의 커머스API 서버 시작: ${baseUrl} (상품주문 ${state.records.size}건)`)
  return {
    port,
    baseUrl,
    get state() {
      return state
    },
    stats,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}

// 직접 실행 시
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env
  startMockServer({
    port: Number(env.MOCK_PORT) || 18080,
    host: env.MOCK_HOST || '127.0.0.1',
    rateLimit: env.MOCK_RATE_LIMIT === '1',
    // 예) MOCK_RATE_BUCKET=2,4 → API별 초당 2건, 버스트 4건
    rateBucket: env.MOCK_RATE_BUCKET ? { rate: Number(env.MOCK_RATE_BUCKET.split(',')[0]), burst: Number(env.MOCK_RATE_BUCKET.split(',')[1] ?? 0) || Number(env.MOCK_RATE_BUCKET.split(',')[0]) * 2 } : undefined,
    allowTrackingReuse: env.MOCK_ALLOW_TRACKING_REUSE === '1',
    changeListLimit: Number(env.MOCK_PAGE_LIMIT) || 300,
    pageLimit: Number(env.MOCK_PAGE_LIMIT) || 300,
    quiet: env.MOCK_QUIET === '1'
  }).then((s) => {
    console.log(`[mock-naver] 앱 연결: BOKS_NAVER_BASE=${s.baseUrl}`)
    console.log(`[mock-naver] API 키: 애플리케이션 ID=${MOCK_CLIENT_ID} / 시크릿=${MOCK_CLIENT_SECRET}`)
  })
}
