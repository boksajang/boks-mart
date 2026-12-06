# 커머스API 모의 서버 (개발·테스트 전용)

실제 네이버 커머스API 대신 앱의 주문 수집·발주확인·발송처리·발송지연·취소승인을 확인하기 위한 서버입니다.
Node 내장 모듈과 `bcryptjs`만 사용합니다. 데이터는 메모리에만 있고 재시작하면 초기화됩니다.

## 실행

```bash
npm run mock:naver            # = node dev/mock-naver/server.mjs
```

앱(개발 모드)을 모의 서버에 연결하려면 환경변수를 지정해 실행합니다. 패키징된 앱에서는 이 값이 무시됩니다.

```bash
BOKS_NAVER_BASE=http://127.0.0.1:18080/external npm run dev
```

## 모의 API 키

| 항목 | 값 |
| --- | --- |
| 애플리케이션 ID | `mock-client-id` |
| 애플리케이션 시크릿 | `$2a$04$abcdefghijklmnopqrstuu` |

토큰 발급은 실제 규격과 같이 `client_secret_sign = Base64(bcrypt("${client_id}_${timestamp}", client_secret))`를 검증합니다(timestamp 5분 유효, form-urlencoded 필수).

## 환경변수

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `MOCK_PORT` | `18080` | 포트 |
| `MOCK_HOST` | `127.0.0.1` | 바인드 주소 |
| `MOCK_RATE_LIMIT` | – | `1`이면 4번째 호출마다 429 `GW.RATE_LIMIT` |
| `MOCK_RATE_BUCKET` | – | `초당,버스트` (예: `2,4`) — 실제처럼 API별 Token bucket 한도, 넘으면 429 |
| `MOCK_ALLOW_TRACKING_REUSE` | – | `1`이면 다른 주문번호에 같은 송장번호 허용(기본은 104121 오류) |
| `MOCK_PAGE_LIMIT` | `300` | 변경 목록·조건형 조회 한 페이지 건수(페이지 넘김 확인용으로 작게) |
| `MOCK_QUIET` | – | `1`이면 요청 로그 숨김 |

## 지원 API (`/external` 접두사 있어도 없어도 됨)

| 메서드 | 경로 |
| --- | --- |
| POST | `/v1/oauth2/token` |
| GET | `/v1/pay-order/seller/product-orders/last-changed-statuses` (more.moreFrom/moreSequence) |
| GET | `/v1/pay-order/seller/product-orders` (조건형, rangeType·page·pageSize, pagination.hasNext) |
| POST | `/v1/pay-order/seller/product-orders/query` (최대 300건) |
| POST | `/v1/pay-order/seller/product-orders/confirm` (최대 30건, isReceiverAddressChanged) |
| POST | `/v1/pay-order/seller/product-orders/dispatch` (최대 30건, 104118~104122·104131·104442) |
| POST | `/v1/pay-order/seller/product-orders/{id}/delay` |
| POST | `/v1/pay-order/seller/product-orders/{id}/claim/cancel/approve` |

응답 헤더에 `GNCP-GW-RateLimit-Replenish-Rate`·`-Burst-Capacity`·`-Remaining`을 넣습니다.
토큰 발급 실패 코드(`INVALID_SIGNATURE` 등)는 모의 서버 전용 값입니다.

## 기본 데이터

최근 30일 약 40건의 상품주문(주문 29건): 단일상품·옵션상품·추가상품, 구매확정·배송완료·배송중·결제완료(발주 전/후),
취소요청 2건, 취소완료 1건, 반품완료 1건, 같은 수취인·주소의 별도 주문(합포장 후보). 배송완료 이후 주문 대부분과
배송중 일부에만 수수료 값이 있고, 결제완료 주문에는 수수료가 없습니다(추정 수수료 확인용).

## 관리용 경로 (이벤트 흉내)

| 메서드 | 경로 | 내용 |
| --- | --- | --- |
| POST | `/__mock/new-order` | 새 결제완료 주문. 본문 `{count?, productIndex?, customerIndex?, withAddon?}` |
| POST | `/__mock/cancel-request/{productOrderId}` | 취소요청 발생 (`{reason?, detail?}`) |
| POST | `/__mock/address-change/{productOrderId}` | 구매자 배송지 변경 (`{name?, tel1?, zipCode?, baseAddress?, detailedAddress?}`) |
| POST | `/__mock/wrong-tracking/{productOrderId}` | 오류 송장 표시 (`{value?: false}`로 해제) |
| POST | `/__mock/set-tracking/{productOrderId}` | 네이버 쪽 송장번호 변경 (`{trackingNumber}`) — 송장 수정 대기 자동 완료 확인용 |
| POST | `/__mock/deliver/{productOrderId}` | 배송완료 처리 |
| POST | `/__mock/expire-tokens` | 발급된 토큰 모두 만료(401 → 재발급 확인용) |
| POST | `/__mock/fail-next` | 다음 호출 실패 `{match: 'dispatch', mode: 'drop' \| 'error500', count?}` (drop = 연결 끊기) |
| POST | `/__mock/reset` | 초기 데이터로 되돌리기 |
| GET | `/__mock/state` | 상태별 건수·호출 통계 |
| GET | `/__mock/product-orders/{productOrderId}` | 한 건의 현재 데이터 |

```bash
curl -X POST http://127.0.0.1:18080/__mock/new-order -H "Content-Type: application/json" -d "{\"count\":2}"
```

## 테스트에서 사용

```ts
import { startMockServer, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } from '../dev/mock-naver/server.mjs'
const mock = await startMockServer({ port: 0, quiet: true })
process.env.BOKS_NAVER_BASE = mock.baseUrl
// ...
await mock.close()
```
