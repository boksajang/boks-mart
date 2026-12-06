// DB 구조 — PRAGMA user_version 기반 순차 변환(migration)
// 시각 컬럼은 모두 UTC ISO 문자열(…Z). KST 날짜는 date(col, '+9 hours')로 구한다.

export interface Migration {
  version: number
  sql: string
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: /* sql */ `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE product_orders (
  product_order_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  status TEXT NOT NULL,                 -- productOrderStatus
  place_order_status TEXT,              -- NOT_YET / OK / CANCEL
  claim_type TEXT,
  claim_status TEXT,
  claim_id TEXT,
  claim_requested_at TEXT,
  claim_reason TEXT,                    -- 코드
  claim_detail TEXT,                    -- 상세 사유
  claim_completed_at TEXT,
  order_at TEXT,
  payment_at TEXT,
  place_order_at TEXT,
  dispatch_due_at TEXT,
  delay_reason TEXT,
  delay_detail TEXT,
  delay_due_at TEXT,
  item_key TEXT,
  product_id TEXT,
  original_product_id TEXT,
  item_no TEXT,
  option_code TEXT,
  product_class TEXT,
  item_level TEXT,                      -- single / option / addon
  product_name TEXT,
  option_name TEXT,
  quantity INTEGER NOT NULL DEFAULT 0,  -- 잔여 수량
  initial_quantity INTEGER,
  unit_price INTEGER,
  product_amount INTEGER NOT NULL DEFAULT 0,   -- 할인 전 (잔여)
  discount_amount INTEGER NOT NULL DEFAULT 0,  -- 상품별 할인 (잔여)
  seller_discount_amount INTEGER NOT NULL DEFAULT 0,
  payment_amount INTEGER NOT NULL DEFAULT 0,   -- remainPaymentAmount
  initial_payment_amount INTEGER,
  delivery_fee INTEGER NOT NULL DEFAULT 0,     -- 묶음배송 단위 배송비(deliveryFeeAmount)
  section_delivery_fee INTEGER NOT NULL DEFAULT 0,
  delivery_discount INTEGER NOT NULL DEFAULT 0,
  shipping_fee_type TEXT,
  naver_package_number TEXT,
  inflow_path TEXT,
  commission_rating_type TEXT,
  fee_payment INTEGER,
  fee_sale INTEGER,
  fee_channel INTEGER,
  fee_interlock INTEGER,
  fee_actual INTEGER,
  fee_estimated INTEGER,
  fee_is_estimated INTEGER NOT NULL DEFAULT 1,
  settlement_amount INTEGER,
  expected_settlement_amount INTEGER,
  delivery_method TEXT,
  delivery_company TEXT,                -- 네이버 택배사 코드
  tracking_no TEXT,
  delivery_status TEXT,
  is_wrong_tracking INTEGER NOT NULL DEFAULT 0,
  dispatched_at TEXT,
  delivered_at TEXT,
  decided_at TEXT,
  last_changed_at TEXT,
  last_changed_type TEXT,
  address_conflict INTEGER NOT NULL DEFAULT 0,  -- 4-1 주소 확인 필요
  naver_address_changed INTEGER NOT NULL DEFAULT 0, -- 발주확인 응답/변경목록의 배송지 변경 플래그
  first_seen_at TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  raw_json TEXT,
  pii_deleted_at TEXT,
  pay_ymd TEXT GENERATED ALWAYS AS (date(payment_at, '+9 hours')) VIRTUAL,
  dispatch_ymd TEXT GENERATED ALWAYS AS (date(dispatched_at, '+9 hours')) VIRTUAL
);
CREATE INDEX ix_po_status ON product_orders(status);
CREATE INDEX ix_po_payment ON product_orders(payment_at);
CREATE INDEX ix_po_dispatched ON product_orders(dispatched_at);
CREATE INDEX ix_po_order ON product_orders(order_id);
CREATE INDEX ix_po_item ON product_orders(item_key);
CREATE INDEX ix_po_pay_ymd ON product_orders(pay_ymd);
CREATE INDEX ix_po_dispatch_ymd ON product_orders(dispatch_ymd);

CREATE TABLE order_pii (
  product_order_id TEXT PRIMARY KEY REFERENCES product_orders(product_order_id) ON DELETE CASCADE,
  orderer_name TEXT,
  orderer_tel TEXT,
  receiver_name TEXT,
  receiver_tel1 TEXT,
  receiver_tel2 TEXT,
  zip TEXT,
  addr1 TEXT,
  addr2 TEXT,
  delivery_memo TEXT,
  -- 앱에서 바꾼 값 (비어 있으면 네이버 값 사용, 재수집이 덮어쓰지 않음)
  override_receiver_name TEXT,
  override_tel1 TEXT,
  override_tel2 TEXT,
  override_zip TEXT,
  override_addr1 TEXT,
  override_addr2 TEXT,
  override_delivery_memo TEXT,
  override_active INTEGER NOT NULL DEFAULT 0,
  override_synced INTEGER NOT NULL DEFAULT 0,
  override_at TEXT,
  override_base_hash TEXT,              -- 변경 당시 네이버 주소 해시
  conflict_naver_json TEXT,             -- 충돌 시 네이버 쪽 새 값
  address_hash TEXT                     -- 유효 주소 기준 합포장 비교 키
);
CREATE INDEX ix_pii_hash ON order_pii(address_hash);

CREATE TABLE items (
  item_key TEXT PRIMARY KEY,
  level TEXT NOT NULL,                  -- product / option / addon
  parent_key TEXT,
  naver_product_id TEXT,
  item_no TEXT,
  option_code TEXT,
  naver_name TEXT NOT NULL,
  display_name TEXT,
  label_name TEXT,
  pick_order INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  last_price INTEGER,
  last_ordered_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_items_parent ON items(parent_key);

CREATE TABLE item_name_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_key TEXT NOT NULL,
  old_name TEXT NOT NULL,
  changed_at TEXT NOT NULL
);

CREATE TABLE packages (
  package_no TEXT PRIMARY KEY,          -- YYMMDD-NNN
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', -- draft / exported / dispatched / partial
  carrier TEXT,
  box_qty INTEGER NOT NULL DEFAULT 1,
  fare_type TEXT,
  fare INTEGER,
  label_name TEXT,                      -- 사용자가 직접 고친 물품명 (NULL이면 자동)
  delivery_memo TEXT,                   -- 송장용 배송메시지 (NULL이면 주문 메시지)
  bundled INTEGER NOT NULL DEFAULT 0,   -- 합포장으로 묶인 그룹
  exported_file TEXT,
  exported_at TEXT,
  export_count INTEGER NOT NULL DEFAULT 0,
  export_template_id INTEGER,
  export_box_qty INTEGER,               -- 엑셀 만들 때 넣은 박스수량
  needs_reexport INTEGER NOT NULL DEFAULT 0, -- 주소 변경 후 재작성 필요
  tracking_applied TEXT,
  dispatched_at TEXT,
  dissolved_at TEXT                     -- 묶음 풀기 등으로 폐기된 그룹
);
CREATE INDEX ix_pkg_status ON packages(status);

CREATE TABLE package_items (
  package_no TEXT NOT NULL REFERENCES packages(package_no) ON DELETE CASCADE,
  product_order_id TEXT NOT NULL,
  PRIMARY KEY (package_no, product_order_id)
);
CREATE INDEX ix_pkgi_po ON package_items(product_order_id);

CREATE TABLE tracking_numbers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_no TEXT NOT NULL,
  carrier TEXT,
  tracking_no TEXT NOT NULL,
  source TEXT NOT NULL,                 -- file / manual
  role TEXT NOT NULL,                   -- use / extra / discard
  file_seq INTEGER,                     -- 파일 안 순서
  printed_at TEXT,                      -- 결과 파일의 출력 시각(있으면)
  received_at TEXT NOT NULL,
  job_id INTEGER
);
CREATE INDEX ix_trk_pkg ON tracking_numbers(package_no);
CREATE INDEX ix_trk_no ON tracking_numbers(tracking_no);

CREATE TABLE tracking_fix_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_order_id TEXT NOT NULL,
  package_no TEXT,
  carrier TEXT,
  old_tracking TEXT,
  new_tracking TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL,
  done_at TEXT,
  done_by TEXT                          -- manual / auto
);
CREATE INDEX ix_fix_po ON tracking_fix_queue(product_order_id);

CREATE TABLE export_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  carrier TEXT NOT NULL,
  is_preset INTEGER NOT NULL DEFAULT 0,
  file_type TEXT NOT NULL DEFAULT 'xlsx',
  header_row INTEGER NOT NULL DEFAULT 1,
  key_mode TEXT NOT NULL DEFAULT 'package', -- package / productOrders
  key_separator TEXT NOT NULL DEFAULT ',',
  columns TEXT NOT NULL,                -- JSON: [{title, field, fixed}]
  fare_type_map TEXT,                   -- JSON: {'신용':'신용', ...}
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE result_rules (
  carrier TEXT PRIMARY KEY,
  tracking_col TEXT,
  key_col TEXT,
  digits_min INTEGER NOT NULL DEFAULT 10,
  digits_max INTEGER NOT NULL DEFAULT 14
);

CREATE TABLE jobs (
  job_id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running', -- running / done / interrupted
  started_at TEXT NOT NULL,
  finished_at TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  total_packages INTEGER,
  success INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  excluded INTEGER NOT NULL DEFAULT 0,
  file TEXT,
  memo TEXT,
  meta TEXT,                            -- JSON
  retry_of INTEGER
);
CREATE INDEX ix_jobs_started ON jobs(started_at);

CREATE TABLE job_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
  product_order_id TEXT,
  package_no TEXT,
  tracking_no TEXT,
  result TEXT NOT NULL,                 -- success / fail / excluded
  error_code TEXT,
  message TEXT
);
CREATE INDEX ix_jobi_job ON job_items(job_id);
CREATE INDEX ix_jobi_po ON job_items(product_order_id);

CREATE TABLE order_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_order_id TEXT NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,                   -- status / claim / address / app
  text TEXT NOT NULL
);
CREATE INDEX ix_hist_po ON order_history(product_order_id);

CREATE TABLE address_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_order_id TEXT NOT NULL,
  before TEXT NOT NULL,                 -- JSON
  after TEXT NOT NULL,                  -- JSON
  reason TEXT,
  changed_at TEXT NOT NULL
);
CREATE INDEX ix_addr_po ON address_changes(product_order_id);

CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_changed_from TEXT,
  last_sync_at TEXT,
  last_full_resync_at TEXT,
  initial_done INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sync_state (id) VALUES (1);

CREATE TABLE package_seq (
  ymd TEXT PRIMARY KEY,                 -- YYMMDD
  last INTEGER NOT NULL
);

-- 주문 화면 공통 뷰: 유효 배송지(앱 변경 우선), 표시명, 화면 상태, 수수료·정산
CREATE VIEW v_orders AS
SELECT
  po.*,
  CASE
    WHEN po.status IN ('CANCELED','CANCELED_BY_NOPAYMENT') THEN 'CANCELED'
    WHEN po.status = 'RETURNED' THEN 'RETURNED'
    WHEN po.status = 'EXCHANGED' THEN 'EXCHANGED'
    WHEN po.claim_status IN ('CANCEL_REQUEST','CANCELING','ADMIN_CANCELING') THEN 'CANCEL_REQ'
    WHEN po.claim_status IN ('RETURN_REQUEST','EXCHANGE_REQUEST','COLLECTING','COLLECT_DONE','EXCHANGE_REDELIVERING') THEN 'CLAIM'
    WHEN po.status = 'PAYED' AND po.place_order_status = 'OK' THEN 'READY'
    WHEN po.status = 'PAYED' THEN 'NEW'
    WHEN po.status = 'DELIVERING' THEN 'DELIVERING'
    WHEN po.status = 'DELIVERED' THEN 'DELIVERED'
    WHEN po.status = 'PURCHASE_DECIDED' THEN 'DECIDED'
    ELSE 'WAITING'
  END AS ui_status,
  COALESCE(po.fee_actual, po.fee_estimated, 0) AS fee,
  CASE WHEN po.fee_actual IS NULL THEN 1 ELSE 0 END AS fee_estimated_flag,
  po.payment_amount - COALESCE(po.fee_actual, po.fee_estimated, 0) AS settle,
  pii.orderer_name,
  pii.orderer_tel,
  CASE WHEN pii.override_active = 1 THEN pii.override_receiver_name ELSE pii.receiver_name END AS receiver_name,
  CASE WHEN pii.override_active = 1 THEN pii.override_tel1 ELSE pii.receiver_tel1 END AS receiver_tel1,
  CASE WHEN pii.override_active = 1 THEN pii.override_tel2 ELSE pii.receiver_tel2 END AS receiver_tel2,
  CASE WHEN pii.override_active = 1 THEN pii.override_zip ELSE pii.zip END AS zip,
  CASE WHEN pii.override_active = 1 THEN pii.override_addr1 ELSE pii.addr1 END AS addr1,
  CASE WHEN pii.override_active = 1 THEN pii.override_addr2 ELSE pii.addr2 END AS addr2,
  CASE WHEN pii.override_active = 1 THEN pii.override_delivery_memo ELSE pii.delivery_memo END AS delivery_memo,
  COALESCE(pii.override_active, 0) AS address_overridden,
  COALESCE(pii.override_synced, 0) AS address_override_synced,
  pii.address_hash,
  COALESCE(prod.display_name, prod.naver_name, po.product_name) AS product_display,
  CASE
    WHEN po.item_level = 'addon' THEN COALESCE(it.display_name, po.product_name)
    ELSE COALESCE(prod.display_name, prod.naver_name, po.product_name)
  END AS line_display,
  CASE
    WHEN po.item_level = 'option' THEN COALESCE(it.display_name, po.option_name)
    ELSE po.option_name
  END AS option_display,
  COALESCE(it.label_name, prod.label_name) AS item_label_name,
  COALESCE(it.pick_order, prod.pick_order) AS pick_order
FROM product_orders po
LEFT JOIN order_pii pii ON pii.product_order_id = po.product_order_id
LEFT JOIN items it ON it.item_key = po.item_key
LEFT JOIN items prod ON prod.item_key = 'P:' || po.product_id;

-- 활성 포장 그룹 소속 (폐기된 그룹 제외)
CREATE VIEW v_active_package_items AS
SELECT pi.package_no, pi.product_order_id
FROM package_items pi
JOIN packages p ON p.package_no = pi.package_no
WHERE p.dissolved_at IS NULL;
`
  },
  {
    // 결과 파일 양식 — 택배사별 규칙 1개(result_rules)를 이름 붙인 양식 여러 개로 바꾼다.
    // 양식은 1:1 매칭에 필요한 열만 가진다: 고유번호 열·송장번호 열(필수), 이름 열(선택, 대조용).
    // 열 지정은 열 제목 또는 '#열번호'(1부터). 송장번호 자리수는 택배사 기본값을 쓴다.
    // 기존 규칙 중 두 열이 모두 지정된 것만 '<택배사> 결과 양식'(기본)으로 옮긴다.
    version: 2,
    sql: /* sql */ `
CREATE TABLE result_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  carrier TEXT NOT NULL,
  key_col TEXT NOT NULL,
  tracking_col TEXT NOT NULL,
  name_col TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_result_templates_carrier ON result_templates(carrier, sort_order);
CREATE UNIQUE INDEX ux_result_templates_default ON result_templates(carrier) WHERE is_default = 1;

INSERT INTO result_templates(name, carrier, key_col, tracking_col, name_col, is_default, sort_order, created_at, updated_at)
SELECT
  CASE carrier
    WHEN 'LOGEN' THEN '로젠'
    WHEN 'CJ' THEN 'CJ대한통운'
    WHEN 'LOTTE' THEN '롯데'
    WHEN 'HANJIN' THEN '한진'
    WHEN 'EPOST' THEN '우체국'
    WHEN 'KDEXP' THEN '경동'
    WHEN 'ETC' THEN '기타'
    ELSE carrier
  END || ' 결과 양식',
  carrier,
  trim(key_col),
  trim(tracking_col),
  NULL,
  1,
  rowid,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM result_rules
WHERE trim(COALESCE(key_col, '')) <> '' AND trim(COALESCE(tracking_col, '')) <> '';

DROP TABLE result_rules;
`
  },
  {
    // 로젠 기본 결과 양식 — 로젠 프로그램의 '주문등록 출력완료' 엑셀(제목 줄 + 두 줄 제목 + 합계 줄) 기준.
    // 송장 엑셀의 고유번호(포장번호)는 로젠 '주문번호' 항목으로 들어가 결과 파일 '주문번호' 열로 돌아온다.
    // 로젠 기본 양식이 이미 있으면 기본 지정 없이 추가만 한다.
    version: 3,
    sql: /* sql */ `
INSERT INTO result_templates(name, carrier, key_col, tracking_col, name_col, is_default, sort_order, created_at, updated_at)
SELECT '로젠 주문등록 출력완료', 'LOGEN', '주문번호', '운송장번호', '수하인 이름',
  CASE WHEN EXISTS (SELECT 1 FROM result_templates WHERE carrier = 'LOGEN' AND is_default = 1) THEN 0 ELSE 1 END,
  -1,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM result_templates WHERE carrier = 'LOGEN' AND name = '로젠 주문등록 출력완료');
`
  },
  {
    // 주문 내역서용 — 판매자 상품코드·배송 희망일·배송 속성(오늘출발 등).
    // 이미 받은 주문은 저장된 원본 응답(raw_json)에서 채운다 (네이버 재조회 없음).
    version: 4,
    sql: /* sql */ `
ALTER TABLE product_orders ADD COLUMN seller_product_code TEXT;
ALTER TABLE product_orders ADD COLUMN hope_delivery_ymd TEXT;   -- YYYY-MM-DD
ALTER TABLE product_orders ADD COLUMN hope_delivery_hm TEXT;    -- HH:mm
ALTER TABLE product_orders ADD COLUMN delivery_attribute_type TEXT;

UPDATE product_orders SET
  seller_product_code = NULLIF(json_extract(raw_json, '$.productOrder.sellerProductCode'), ''),
  hope_delivery_ymd = (SELECT CASE WHEN length(v) = 8 THEN substr(v, 1, 4) || '-' || substr(v, 5, 2) || '-' || substr(v, 7, 2) END
                         FROM (SELECT json_extract(raw_json, '$.productOrder.hopeDelivery.hopeDeliveryYmd') AS v)),
  hope_delivery_hm = (SELECT CASE WHEN length(v) = 4 THEN substr(v, 1, 2) || ':' || substr(v, 3, 2) END
                        FROM (SELECT json_extract(raw_json, '$.productOrder.hopeDelivery.hopeDeliveryHm') AS v)),
  delivery_attribute_type = NULLIF(json_extract(raw_json, '$.productOrder.deliveryAttributeType'), '')
WHERE raw_json IS NOT NULL AND json_valid(raw_json);
`
  },
  {
    // 결과 파일 양식의 열 제목 행 — 엑셀로 등록할 때 고른 행 (0부터, 두 줄 제목은 합친 뒤 기준).
    // NULL = 자동 감지, -1 = 제목 행 없음
    version: 5,
    sql: /* sql */ `
ALTER TABLE result_templates ADD COLUMN header_row INTEGER;
`
  }
]

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version
