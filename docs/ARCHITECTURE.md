# boks-mart 아키텍처 · 개발 규약

명세: `스마트스토어 주문처리 앱 개발 명세서.md` (프로젝트 루트). API 문서 텍스트: `.dev/api-text/*.txt`.

## 기술 구성
- Electron 45 + electron-vite 6 (Vite 8) + React 19 + TypeScript 7(tsc)
- SQLite: better-sqlite3 13 (N-API 사전 빌드, Windows x64 · macOS arm64/x64 포함)
- 표: `@tanstack/react-table@8` + `@tanstack/react-virtual` → 공통 `DataTable` 컴포넌트
- 차트: chart.js 4 / 엑셀: SheetJS `xlsx`(읽기, xls 쓰기), ExcelJS(xlsx 쓰기) / zip: fflate / 서명: bcryptjs
- 아이콘: lucide-react / 글꼴: Pretendard(번들 포함)

## 폴더
```
src/shared/            main·renderer 공용 (constants, settings, format, ipc/*)
src/shared/ipc/        IPC 계약 — 도메인별 파일 (core, naver, orders, invoice, analytics, admin)
src/main/              Electron main
  index.ts             진입점 (경로 원칙 → DB → IPC → 창 → onAppReady)
  appPaths.ts          앱폴더/데이터 경로 (전역 폴더 사용 금지)
  db/                  schema.ts(마이그레이션·뷰), index.ts(openDb/getDb/tx/nowIso)
  ipc.ts               handle(), emit(), notifyChanged(), toast(), UserError
  services/            config(설정·API키), jobs(처리 내역), status(배지), backup(계약), update
  excel/tableExport.ts 공통 표 엑셀 저장
  print/printer.ts     openPrintPreview({title, bodyHtml, css, defaultFileName}), esc(), PRINT_BASE_CSS
  naver/               [A] API 클라이언트·수집·변경 호출·수수료
  orders/              [B] 주문 화면 서비스
  invoice/             [C] 송장 만들기·송장정보 등록·택배 엑셀 양식(templates, 엑셀로 등록 sampleColumns)·결과 파일 양식(resultTemplates)·주문 내역서
  analytics/           [D] 대시보드·현황·상품·처리 내역
  admin/               [E] 백업·복원·개인정보·초기 설정
src/preload/           window.boks { invoke, on, pathForFile }
src/renderer/src/
  components/          공통 UI (DataTable, Modal/useDialog/CountTable, Toast/useToast, ContextMenu/Popover, Inputs, Layout, TitleBar)
  lib/                 api(), onEvent(), app-context(useApp), theme
  hooks/useIpc.ts      useIpc(channel, req, {scopes}) — data:changed 이벤트로 자동 재조회
  pages/               화면 (Dashboard, Orders, InvoiceCreate, InvoiceUpload, Stats, Items, Jobs) + 하위 폴더
  windows/             SettingsWindow, SetupWizard, PrintPreview
dev/mock-naver/        [A] 개발용 커머스API 모의 서버
tests/                 vitest 단위 테스트 (*.test.ts)
```

## IPC 규약
- 계약: `src/shared/ipc/<도메인>.ts`의 `interface XxxApi { '채널': (req: 요청) => 응답 }`. 요청은 객체 1개(또는 없음).
- main 등록: 도메인의 `register()` 안에서 `handle('채널', (req, ctx) => …)`. 사용자에게 보일 오류는 `throw new UserError('한국어 메시지')`.
- renderer 호출: `api('채널', req)` (Promise, 실패 시 Error throw). 조회 화면은 `useIpc('채널', req, { scopes: ['orders'] })`.
- 데이터 변경 후: `notifyChanged('orders' | 'packages' | 'items' | 'jobs' | 'settings' | 'store' | 'backup' | 'trackingFix')`, 배지 영향 시 `refreshBadges()`.
- 진행률: `emit('progress', { key, label, done, total, finished? })` → 요약 줄 오른쪽에 자동 표시.
- 알림(오른쪽 아래): `toast('error'|'warn'|'info'|'success', 메시지, { action: { label, navigate: { page:'jobs' } } })`.
- 화면 이동: renderer `useApp().navigate({ page, tab, params })`, 페이지는 `useApp().nav`를 보고 탭·파라미터 반영.

## DB 규약
- 시각 컬럼은 UTC ISO 문자열(`nowIso()`, `new Date(x).toISOString()`). KST 날짜: `date(col,'+9 hours')`, 생성 컬럼 `pay_ymd`, `dispatch_ymd`.
- 주문 조회는 뷰 `v_orders`(유효 배송지=앱 변경 우선, 표시명, ui_status, fee/settle) 사용.
  ui_status: NEW / READY / CANCEL_REQ / CLAIM / DELIVERING / DELIVERED / DECIDED / CANCELED / RETURNED / EXCHANGED / WAITING
- 활성 포장 소속은 `v_active_package_items` (packages.dissolved_at IS NULL).
- 품목 키: 상품 `P:{productId}`, 옵션 `O:{productId}:{itemNo|옵션명}`, 추가상품 `A:{productId}:{itemNo|이름}`. 단일상품은 상품 키 그대로.
- 개인정보는 `order_pii`에만. raw_json 저장 전 개인정보 필드 제거.
- 구조 변경은 `db/schema.ts`의 MIGRATIONS에 **새 버전 추가**로만 (기존 v1 수정 금지 — 필요하면 리드에게 보고).
- 처리 내역: `startJob/addJobItems/finishJob/recordJob` (services/jobs.ts), 주문 이력: `addOrderHistory`.

## 화면 규약
- 세로 배치: 타이틀바 56 / (탭 줄 40, 선택) / 도구 줄 48 `<Toolbar>` / 본문 / 요약 줄 32 `<StatusBar>`.
- 최소 창 1280×720에서 겹침·잘림 금지. 도구 줄은 넘치면 가로 스크롤(자동). 본문 표는 `<DataTable>`(가상 스크롤).
- 색은 CSS 변수만 (`styles/tokens.css`). 녹색은 강조에만. 상태는 색+글자 배지 함께 (`.badge red` + '취소요청').
- 취소요청 행: `rowClassName → 'row-danger'`. 주의(주황): `'row-warn'`. 추정 수수료: `<MoneyCell estimated />` 또는 `<span className="est">추정</span>`.
- 금액 `won()`, 날짜 `fmtDateTime()` (YYYY-MM-DD HH:mm), `fmtDate()` — `@shared/format`.
- 일괄 처리 전 확인창: `useDialog().confirm({ title, details: <CountTable rows=[…]/> })` 로 대상·제외 건수 표시.
- 화면별 CSS는 그 화면 폴더 안 별도 파일로. 공통 CSS(base.css, tokens.css, components/*)는 리드만 수정.
- UI 문구·로그는 자연스러운 한국어 존댓말.

## 데이터 폴더 원칙 (필수)
- 모든 파일 경로는 `appPaths.ts`의 함수로만 구한다 (`getPaths()`, `fromAppRelative`, `toAppRelative`, `resolveOutputDir`, `tempFile`, `safeFileName`).
- `os.tmpdir()`, `app.getPath('documents'|'temp'…)` 직접 사용 금지. 설정·DB에 앱폴더 안 경로는 상대경로로 저장.
- 개발 중 생성하는 스크립트·로그·테스트 산출물은 모두 `<프로젝트>/.dev/` 아래.

## 개발 모드
- `npm run dev` — 앱폴더 = `<프로젝트>/.dev/appdir` (환경변수 `BOKS_APP_DIR`로 변경).
- 커머스API 주소: 개발 모드에서 `BOKS_NAVER_BASE`가 있으면 그 주소(모의 서버) 사용.
- 화면 점검: `npx electron-vite build && node .dev/scripts/shot.mjs --sizes 1280x720,1920x1080 --pages 주문,현황`.
- **배포용 빌드(electron-builder 패키징)는 복사장님 지시 전까지 금지.**
