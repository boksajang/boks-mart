// 매출 집계 (3장 대시보드 · 7장 현황) — 별도 집계 테이블 없이 product_orders를 직접 조회한다.
// 규칙
//  - 취소완료·미결제취소·반품완료(CANCELED / CANCELED_BY_NOPAYMENT / RETURNED)와 결제대기는 매출에서 뺀다.
//  - 부분 취소는 잔여 금액(payment_amount = remainPaymentAmount)만 잡는다.
//  - 기준일: 결제일(pay_ymd) 또는 발송일(dispatch_ymd).
//  - 수수료 = COALESCE(fee_actual, fee_estimated). 추정분이 하나라도 있으면 estimated.
//  - 배송비는 묶음배송 그룹(naver_package_number, 없으면 주문번호)당 1회만 센다(MAX).
//  - 매출액 = 결제금액 (+ 배송비, 설정) − 수수료.
import type { DB } from '../db'
import type { SalesBasis } from '@shared/settings'
import type {
  ChartPoint,
  DashboardData,
  ItemStatsResult,
  ItemStatsRow,
  MonthlyRow,
  PeriodCompare,
  ProductOption,
  SalesRow,
  SalesTotals,
  StatsResult,
  TopPeriod,
  TopProduct
} from '@shared/ipc/analytics'
import type { BadgeCounts } from '@shared/ipc'
import { addDays, addMonths, daysInMonth } from '@shared/format'

export interface SalesConfig {
  basis: SalesBasis
  includeShipping: boolean
  weekStart: 'mon' | 'sun'
  /** 오늘(KST) YYYY-MM-DD */
  today: string
}

/** 매출에서 빼는 상품주문 상태 */
export const EXCLUDED_STATUSES = ['CANCELED', 'CANCELED_BY_NOPAYMENT', 'RETURNED'] as const
const EXCLUDED_SQL = `('CANCELED','CANCELED_BY_NOPAYMENT','RETURNED')`
/** 아직 매출이 아닌 상태 (집계 대상 아님) */
const NOT_SALE_SQL = `('PAYMENT_WAITING')`
/** 매출에는 포함하되 '클레임 진행'으로 따로 세는 클레임 상태 */
const CLAIM_PROGRESS_SQL = `('CANCEL_REQUEST','CANCELING','ADMIN_CANCELING','RETURN_REQUEST','EXCHANGE_REQUEST','COLLECTING','COLLECT_DONE','EXCHANGE_REDELIVERING')`

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/

function basisCol(b: SalesBasis): string {
  return b === 'dispatch' ? 'po.dispatch_ymd' : 'po.pay_ymd'
}

type Bucket = 'day' | 'month' | 'all'

interface Scope {
  from: string
  to: string
  basis: SalesBasis
  productKeys?: string[]
}

function assertRange(from: string, to: string): void {
  if (!YMD_RE.test(from) || !YMD_RE.test(to)) throw new RangeError(`잘못된 날짜 형식: ${from} ~ ${to}`)
}

/** 공통 대상 행 CTE (base) + 바인딩 값 */
function baseCte(scope: Scope, bucket: Bucket): { sql: string; params: unknown[] } {
  assertRange(scope.from, scope.to)
  const col = basisCol(scope.basis)
  const bk = bucket === 'day' ? col : bucket === 'month' ? `substr(${col}, 1, 7)` : `'all'`
  const keys = (scope.productKeys ?? []).filter(Boolean)
  const pf = keys.length ? `AND ('P:' || po.product_id) IN (${keys.map(() => '?').join(',')})` : ''
  const sql = `WITH base AS (
    SELECT
      po.product_order_id, po.order_id, po.product_id, po.item_key, po.item_level,
      po.product_name, po.option_name,
      COALESCE(NULLIF(po.naver_package_number, ''), po.order_id) AS gk,
      ${col} AS ymd,
      ${bk} AS bk,
      po.status, po.claim_status,
      po.quantity,
      COALESCE(po.initial_quantity, po.quantity) AS init_qty,
      po.product_amount, po.seller_discount_amount, po.payment_amount,
      COALESCE(po.initial_payment_amount, po.payment_amount) AS init_pay,
      po.delivery_fee, po.fee_actual, po.fee_estimated,
      CASE WHEN po.status IN ${EXCLUDED_SQL} THEN 1 ELSE 0 END AS ex
    FROM product_orders po
    WHERE ${col} >= ? AND ${col} <= ? AND po.status NOT IN ${NOT_SALE_SQL} ${pf}
  )`
  return { sql, params: [scope.from, scope.to, ...keys] }
}

interface LiveAgg {
  bk: string
  orders: number
  po: number
  qty: number | null
  pa: number | null
  disc: number | null
  pay: number | null
  fc: number | null
  fe: number | null
  est_n: number | null
  claim_n: number | null
  partial_amt: number | null
  partial_n: number | null
}

export function emptyTotals(): SalesTotals {
  return { orders: 0, productOrders: 0, quantity: 0, productAmount: 0, discount: 0, payment: 0, shipping: 0, fee: 0, feeConfirmed: 0, feeEstimated: 0, estimated: false, revenue: 0 }
}

function emptyRow(key: string): SalesRow {
  return { ...emptyTotals(), key, canceledCount: 0, canceledAmount: 0, claimInProgress: 0 }
}

/** 버킷(일·월·전체)별 매출 행 */
export function aggregateSales(db: DB, scope: Scope, bucket: Bucket, includeShipping: boolean): Map<string, SalesRow> {
  const { sql: cte, params } = baseCte(scope, bucket)
  const out = new Map<string, SalesRow>()
  const get = (k: string) => {
    let r = out.get(k)
    if (!r) {
      r = emptyRow(k)
      out.set(k, r)
    }
    return r
  }

  const live = db
    .prepare(
      `${cte}
       SELECT bk,
         COUNT(DISTINCT order_id) AS orders,
         COUNT(*) AS po,
         SUM(quantity) AS qty,
         SUM(product_amount) AS pa,
         SUM(seller_discount_amount) AS disc,
         SUM(payment_amount) AS pay,
         SUM(COALESCE(fee_actual, 0)) AS fc,
         SUM(CASE WHEN fee_actual IS NULL THEN COALESCE(fee_estimated, 0) ELSE 0 END) AS fe,
         SUM(CASE WHEN fee_actual IS NULL AND payment_amount > 0 THEN 1 ELSE 0 END) AS est_n,
         SUM(CASE WHEN claim_status IN ${CLAIM_PROGRESS_SQL} THEN 1 ELSE 0 END) AS claim_n,
         SUM(CASE WHEN init_pay > payment_amount THEN init_pay - payment_amount ELSE 0 END) AS partial_amt,
         SUM(CASE WHEN init_qty > quantity THEN 1 ELSE 0 END) AS partial_n
       FROM base WHERE ex = 0 GROUP BY bk`
    )
    .all(...params) as LiveAgg[]
  for (const a of live) {
    const r = get(a.bk)
    r.orders = a.orders
    r.productOrders = a.po
    r.quantity = a.qty ?? 0
    r.productAmount = a.pa ?? 0
    r.discount = a.disc ?? 0
    r.payment = a.pay ?? 0
    r.feeConfirmed = a.fc ?? 0
    r.feeEstimated = a.fe ?? 0
    r.fee = r.feeConfirmed + r.feeEstimated
    r.estimated = (a.est_n ?? 0) > 0
    r.claimInProgress = a.claim_n ?? 0
    r.canceledAmount += a.partial_amt ?? 0
    r.canceledCount += a.partial_n ?? 0
  }

  const ex = db
    .prepare(`${cte} SELECT bk, COUNT(*) AS n, SUM(init_pay) AS amt FROM base WHERE ex = 1 GROUP BY bk`)
    .all(...params) as { bk: string; n: number; amt: number | null }[]
  for (const a of ex) {
    const r = get(a.bk)
    r.canceledCount += a.n
    r.canceledAmount += a.amt ?? 0
  }

  // 배송비: 묶음배송 그룹당 1회, 그룹의 가장 이른 날짜 버킷에 넣는다
  const ship = db
    .prepare(
      `${cte}
       SELECT bk, SUM(fee) AS ship FROM (
         SELECT MIN(bk) AS bk, MAX(delivery_fee) AS fee FROM base WHERE ex = 0 GROUP BY gk
       ) GROUP BY bk`
    )
    .all(...params) as { bk: string; ship: number | null }[]
  for (const a of ship) get(a.bk).shipping = a.ship ?? 0

  for (const r of out.values()) r.revenue = r.payment + (includeShipping ? r.shipping : 0) - r.fee
  return out
}

export function salesTotals(db: DB, scope: Scope, includeShipping: boolean): SalesRow {
  return aggregateSales(db, scope, 'all', includeShipping).get('all') ?? emptyRow('all')
}

export function changePct(cur: number, prev: number): number | null {
  if (!prev) return null
  return ((cur - prev) / Math.abs(prev)) * 100
}

function stripRow(r: SalesRow): SalesTotals {
  const { key: _k, canceledCount: _c, canceledAmount: _a, claimInProgress: _p, ...t } = r
  return t
}

// ── 기간 계산 ───────────────────────────────────────────

/** 기준일이 속한 주의 시작일 */
export function weekStartOf(ymd: string, weekStart: 'mon' | 'sun'): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  const offset = weekStart === 'mon' ? (dow + 6) % 7 : dow
  return addDays(ymd, -offset)
}

function dayDiff(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`)
  const tb = Date.parse(`${b}T00:00:00Z`)
  return Math.round((tb - ta) / 86400000)
}

function monthLast(ym: string): string {
  return `${ym}-${String(daysInMonth(ym)).padStart(2, '0')}`
}

/** 전월 같은 날짜 범위 — [a, b](같은 달)를 전월로 옮긴다. b가 말일이면 전월 말일까지 */
export function prevMonthSpan(a: string, b: string): [string, string] {
  const ym = a.slice(0, 7)
  const pm = addMonths(ym, -1)
  const pdim = daysInMonth(pm)
  const ad = Math.min(Number(a.slice(8, 10)), pdim)
  const bd = b === monthLast(ym) ? pdim : Math.min(Number(b.slice(8, 10)), pdim)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return [`${pm}-${p2(ad)}`, `${pm}-${p2(bd)}`]
}

/** 금일 / 이번 주 / 이번 달 범위와 전기 같은 기간 */
export function periodRanges(date: string, weekStart: 'mon' | 'sun'): Record<TopPeriod, { from: string; to: string; prevFrom: string; prevTo: string }> {
  const ws = weekStartOf(date, weekStart)
  const ms = `${date.slice(0, 7)}-01`
  const [pmFrom, pmTo] = prevMonthSpan(ms, date)
  return {
    today: { from: date, to: date, prevFrom: addDays(date, -1), prevTo: addDays(date, -1) },
    week: { from: ws, to: date, prevFrom: addDays(ws, -7), prevTo: addDays(date, -7) },
    month: { from: ms, to: date, prevFrom: pmFrom, prevTo: pmTo }
  }
}

export function comparePeriod(db: DB, r: { from: string; to: string; prevFrom: string; prevTo: string }, cfg: SalesConfig): PeriodCompare {
  const cur = salesTotals(db, { from: r.from, to: r.to, basis: cfg.basis }, cfg.includeShipping)
  const prev = salesTotals(db, { from: r.prevFrom, to: r.prevTo, basis: cfg.basis }, cfg.includeShipping)
  return { ...r, current: stripRow(cur), prev: stripRow(prev), changePct: changePct(cur.revenue, prev.revenue) }
}

// ── 대시보드 ────────────────────────────────────────────

export function dailyChart(db: DB, date: string, days: number, cfg: SalesConfig): ChartPoint[] {
  const from = addDays(date, -(days - 1))
  const map = aggregateSales(db, { from, to: date, basis: cfg.basis }, 'day', cfg.includeShipping)
  const out: ChartPoint[] = []
  for (let i = 0; i < days; i++) {
    const k = addDays(from, i)
    const r = map.get(k) ?? emptyRow(k)
    out.push(toPoint(r, k === cfg.today))
  }
  return out
}

export function monthlyChart(db: DB, date: string, months: number, cfg: SalesConfig): ChartPoint[] {
  const ym = date.slice(0, 7)
  const firstYm = addMonths(ym, -(months - 1))
  const map = aggregateSales(db, { from: `${firstYm}-01`, to: date, basis: cfg.basis }, 'month', cfg.includeShipping)
  const out: ChartPoint[] = []
  for (let i = 0; i < months; i++) {
    const k = addMonths(firstYm, i)
    const r = map.get(k) ?? emptyRow(k)
    out.push(toPoint(r, k === ym && date < monthLast(ym)))
  }
  return out
}

function toPoint(r: SalesRow, partial: boolean): ChartPoint {
  return { key: r.key, payment: r.payment, fee: r.fee, revenue: r.revenue, orders: r.orders, productOrders: r.productOrders, estimated: r.estimated, partial }
}

export function topProducts(db: DB, scope: Scope, limit = 5): TopProduct[] {
  assertRange(scope.from, scope.to)
  const col = basisCol(scope.basis).replace('po.', 'v.')
  const rows = db
    .prepare(
      `SELECT
         CASE WHEN v.item_level = 'addon' THEN COALESCE(v.item_key, 'P:' || v.product_id) ELSE 'P:' || v.product_id END AS k,
         MAX(CASE WHEN v.item_level = 'addon' THEN 1 ELSE 0 END) AS addon,
         MAX(v.line_display) AS name,
         SUM(v.quantity) AS qty,
         SUM(v.payment_amount) AS pay
       FROM v_orders v
       WHERE ${col} >= ? AND ${col} <= ? AND v.status NOT IN ${EXCLUDED_SQL} AND v.status NOT IN ${NOT_SALE_SQL}
       GROUP BY k
       ORDER BY qty DESC, pay DESC, name
       LIMIT ?`
    )
    .all(scope.from, scope.to, limit) as { k: string; addon: number; name: string | null; qty: number; pay: number }[]
  return rows.map((r) => ({ key: r.k, name: r.name ?? '(이름 없음)', addon: !!r.addon, quantity: r.qty ?? 0, payment: r.pay ?? 0 }))
}

export function dashboard(db: DB, req: { date: string; dailyDays: number; months: number }, cfg: SalesConfig, tasks: BadgeCounts): DashboardData {
  const date = YMD_RE.test(req.date) ? req.date : cfg.today
  const ranges = periodRanges(date, cfg.weekStart)
  const periods = {
    today: comparePeriod(db, ranges.today, cfg),
    week: comparePeriod(db, ranges.week, cfg),
    month: comparePeriod(db, ranges.month, cfg)
  }
  const top = {
    today: topProducts(db, { from: ranges.today.from, to: ranges.today.to, basis: cfg.basis }),
    week: topProducts(db, { from: ranges.week.from, to: ranges.week.to, basis: cfg.basis }),
    month: topProducts(db, { from: ranges.month.from, to: ranges.month.to, basis: cfg.basis })
  }
  const dailyDays = [14, 30, 90].includes(req.dailyDays) ? req.dailyDays : 14
  const months = [12, 24].includes(req.months) ? req.months : 12
  return {
    date,
    today: cfg.today,
    basis: cfg.basis,
    includeShipping: cfg.includeShipping,
    weekStart: cfg.weekStart,
    tasks,
    periods,
    daily: dailyChart(db, date, dailyDays, cfg),
    monthly: monthlyChart(db, date, months, cfg),
    top
  }
}

// ── 현황: 일자별·월별 ───────────────────────────────────

const MAX_DAILY_SPAN = 1100

export function statsDaily(db: DB, scope: Scope, cfg: Pick<SalesConfig, 'includeShipping'>): StatsResult<SalesRow> {
  assertRange(scope.from, scope.to)
  const span = dayDiff(scope.from, scope.to) + 1
  if (span <= 0) return { basis: scope.basis, includeShipping: cfg.includeShipping, rows: [], total: emptyRow('total') }
  if (span > MAX_DAILY_SPAN) throw new RangeError('일자별 현황은 3년 이내 기간으로 조회하세요.')
  const map = aggregateSales(db, scope, 'day', cfg.includeShipping)
  const rows: SalesRow[] = []
  for (let i = 0; i < span; i++) {
    const k = addDays(scope.from, i)
    rows.push(map.get(k) ?? emptyRow(k))
  }
  const total = { ...salesTotals(db, scope, cfg.includeShipping), key: 'total' }
  return { basis: scope.basis, includeShipping: cfg.includeShipping, rows, total }
}

export function statsMonthly(db: DB, scope: Scope, cfg: Pick<SalesConfig, 'includeShipping' | 'today'>): StatsResult<MonthlyRow> {
  assertRange(scope.from, scope.to)
  if (scope.from > scope.to) return { basis: scope.basis, includeShipping: cfg.includeShipping, rows: [], total: emptyRow('total') }
  const map = aggregateSales(db, scope, 'month', cfg.includeShipping)

  const { sql: cte, params } = baseCte(scope, 'month')
  const bdays = new Map(
    (db.prepare(`${cte} SELECT bk, COUNT(DISTINCT ymd) AS n FROM base WHERE ex = 0 GROUP BY bk`).all(...params) as { bk: string; n: number }[]).map((r) => [r.bk, r.n])
  )

  const rows: MonthlyRow[] = []
  const lastYm = scope.to.slice(0, 7)
  for (let ym = scope.from.slice(0, 7); ym <= lastYm; ym = addMonths(ym, 1)) {
    const base = map.get(ym) ?? emptyRow(ym)
    const a = scope.from > `${ym}-01` ? scope.from : `${ym}-01`
    let b = scope.to < monthLast(ym) ? scope.to : monthLast(ym)
    if (cfg.today < b) b = cfg.today
    const elapsed = b >= a ? dayDiff(a, b) + 1 : 0
    let prevRevenue = 0
    if (elapsed > 0) {
      const [pf, pt] = prevMonthSpan(a, b)
      prevRevenue = salesTotals(db, { ...scope, from: pf, to: pt }, cfg.includeShipping).revenue
    }
    rows.push({
      ...base,
      businessDays: bdays.get(ym) ?? 0,
      elapsedDays: elapsed,
      dailyAvgRevenue: elapsed > 0 ? Math.round(base.revenue / elapsed) : 0,
      prevRevenue,
      changePct: elapsed > 0 ? changePct(base.revenue, prevRevenue) : null,
      partial: elapsed > 0 && b < monthLast(ym)
    })
  }
  const total = { ...salesTotals(db, scope, cfg.includeShipping), key: 'total' }
  return { basis: scope.basis, includeShipping: cfg.includeShipping, rows, total }
}

// ── 현황: 품목별 트리 ───────────────────────────────────

interface ChildAgg {
  product_id: string | null
  item_key: string | null
  item_level: string | null
  orders: number
  qty: number | null
  pay: number | null
  fc: number | null
  fe: number | null
  est_n: number | null
  partial_qty: number | null
  pname: string | null
  oname: string | null
}

export function statsItems(db: DB, scope: Scope): ItemStatsResult {
  const { sql: cte, params } = baseCte(scope, 'all')
  const childLive = db
    .prepare(
      `${cte}
       SELECT product_id, item_key, item_level,
         COUNT(DISTINCT order_id) AS orders,
         SUM(quantity) AS qty, SUM(payment_amount) AS pay,
         SUM(COALESCE(fee_actual, 0)) AS fc,
         SUM(CASE WHEN fee_actual IS NULL THEN COALESCE(fee_estimated, 0) ELSE 0 END) AS fe,
         SUM(CASE WHEN fee_actual IS NULL AND payment_amount > 0 THEN 1 ELSE 0 END) AS est_n,
         SUM(CASE WHEN init_qty > quantity THEN init_qty - quantity ELSE 0 END) AS partial_qty,
         MAX(product_name) AS pname, MAX(option_name) AS oname
       FROM base WHERE ex = 0
       GROUP BY product_id, item_key, item_level`
    )
    .all(...params) as ChildAgg[]
  const childEx = db
    .prepare(
      `${cte}
       SELECT product_id, item_key, item_level, SUM(init_qty) AS cq, MAX(product_name) AS pname, MAX(option_name) AS oname
       FROM base WHERE ex = 1 GROUP BY product_id, item_key, item_level`
    )
    .all(...params) as { product_id: string | null; item_key: string | null; item_level: string | null; cq: number | null; pname: string | null; oname: string | null }[]
  const parentOrders = new Map(
    (db.prepare(`${cte} SELECT product_id, COUNT(DISTINCT order_id) AS n FROM base WHERE ex = 0 GROUP BY product_id`).all(...params) as { product_id: string | null; n: number }[]).map((r) => [
      r.product_id ?? '',
      r.n
    ])
  )
  const totalOrders = (db.prepare(`${cte} SELECT COUNT(DISTINCT order_id) AS n FROM base WHERE ex = 0`).get(...params) as { n: number }).n

  const items = new Map(
    (db.prepare(`SELECT item_key, level, display_name, naver_name FROM items`).all() as { item_key: string; level: string; display_name: string | null; naver_name: string }[]).map((r) => [r.item_key, r])
  )

  // 기간 안에 추가상품만 팔린 상품: 다른 주문의 상품명으로 이름을 채운다
  const nameSt = db.prepare(
    `SELECT product_name FROM product_orders WHERE product_id = ? AND COALESCE(item_level, 'single') <> 'addon' AND product_name IS NOT NULL ORDER BY payment_at DESC LIMIT 1`
  )
  const latestProductName = (pid: string) => (pid ? ((nameSt.get(pid) as { product_name: string } | undefined)?.product_name ?? null) : null)
  const pkeyOf = (pid: string | null, itemKey: string | null) => (pid ? `P:${pid}` : (itemKey ?? 'P:?'))
  const levelOf = (lv: string | null): 'single' | 'option' | 'addon' => (lv === 'option' ? 'option' : lv === 'addon' ? 'addon' : 'single')

  interface Acc {
    row: ItemStatsRow
  }
  const products = new Map<string, Acc & { children: Map<string, ItemStatsRow>; fallbackName: string | null }>()
  const blank = (id: string, itemKey: string, level: ItemStatsRow['level'], name: string): ItemStatsRow => ({
    id,
    itemKey,
    level,
    name,
    orders: 0,
    quantity: 0,
    payment: 0,
    fee: 0,
    feeConfirmed: 0,
    feeEstimated: 0,
    estimated: false,
    revenue: 0,
    share: 0,
    avgPrice: 0,
    canceledQty: 0
  })
  const productOf = (pid: string | null, itemKey: string | null, pname: string | null) => {
    const pk = pkeyOf(pid, itemKey)
    let p = products.get(pk)
    if (!p) {
      p = { row: blank(pk, pk, 'product', ''), children: new Map(), fallbackName: pname }
      products.set(pk, p)
    }
    if (!p.fallbackName && pname) p.fallbackName = pname
    return p
  }
  const childOf = (p: { children: Map<string, ItemStatsRow> }, pk: string, itemKey: string | null, lv: 'single' | 'option' | 'addon', pname: string | null, oname: string | null) => {
    const ck = lv === 'single' ? `${pk}#base` : (itemKey ?? `${pk}#${lv}:${oname ?? pname ?? ''}`)
    let c = p.children.get(ck)
    if (!c) {
      const it = itemKey ? items.get(itemKey) : undefined
      const name =
        lv === 'single'
          ? '기본 상품'
          : lv === 'option'
            ? (it?.display_name ?? it?.naver_name ?? oname ?? '(옵션)')
            : (it?.display_name ?? it?.naver_name ?? pname ?? '(추가상품)')
      c = blank(`${pk}>${ck}`, itemKey ?? ck, lv === 'single' ? 'base' : lv, name)
      p.children.set(ck, c)
    }
    return c
  }

  for (const a of childLive) {
    const lv = levelOf(a.item_level)
    const p = productOf(a.product_id, a.item_key, lv === 'addon' ? null : a.pname)
    const c = childOf(p, p.row.itemKey, a.item_key, lv, a.pname, a.oname)
    c.orders += a.orders
    c.quantity += a.qty ?? 0
    c.payment += a.pay ?? 0
    c.feeConfirmed += a.fc ?? 0
    c.feeEstimated += a.fe ?? 0
    c.estimated = c.estimated || (a.est_n ?? 0) > 0
    c.canceledQty += a.partial_qty ?? 0
  }
  for (const a of childEx) {
    const lv = levelOf(a.item_level)
    const p = productOf(a.product_id, a.item_key, lv === 'addon' ? null : a.pname)
    const c = childOf(p, p.row.itemKey, a.item_key, lv, a.pname, a.oname)
    c.canceledQty += a.cq ?? 0
  }

  const total = { orders: totalOrders, quantity: 0, payment: 0, fee: 0, feeConfirmed: 0, feeEstimated: 0, estimated: false, revenue: 0, canceledQty: 0 }
  const rows: ItemStatsRow[] = []
  for (const [pk, p] of products) {
    const pid = pk.startsWith('P:') ? pk.slice(2) : ''
    const it = items.get(pk)
    p.row.name = it?.display_name ?? it?.naver_name ?? p.fallbackName ?? latestProductName(pid) ?? '(이름 없음)'
    p.row.orders = parentOrders.get(pid) ?? 0
    const kids = [...p.children.values()]
    for (const c of kids) {
      c.fee = c.feeConfirmed + c.feeEstimated
      c.revenue = c.payment - c.fee
      c.avgPrice = c.quantity > 0 ? Math.round(c.payment / c.quantity) : 0
      p.row.quantity += c.quantity
      p.row.payment += c.payment
      p.row.feeConfirmed += c.feeConfirmed
      p.row.feeEstimated += c.feeEstimated
      p.row.estimated = p.row.estimated || c.estimated
      p.row.canceledQty += c.canceledQty
    }
    p.row.fee = p.row.feeConfirmed + p.row.feeEstimated
    p.row.revenue = p.row.payment - p.row.fee
    p.row.avgPrice = p.row.quantity > 0 ? Math.round(p.row.payment / p.row.quantity) : 0
    // 단일상품만 있으면 하위 행 없음. 옵션·추가상품이 있으면 '기본 상품' 행도 함께 보여 합계가 맞게 한다.
    const onlyBase = kids.length === 1 && kids[0].level === 'base'
    if (!onlyBase && kids.length) p.row.children = kids.sort((x, y) => y.revenue - x.revenue || y.quantity - x.quantity)
    total.quantity += p.row.quantity
    total.payment += p.row.payment
    total.feeConfirmed += p.row.feeConfirmed
    total.feeEstimated += p.row.feeEstimated
    total.estimated = total.estimated || p.row.estimated
    total.canceledQty += p.row.canceledQty
    rows.push(p.row)
  }
  total.fee = total.feeConfirmed + total.feeEstimated
  total.revenue = total.payment - total.fee
  const denom = total.revenue
  const setShare = (r: ItemStatsRow) => {
    r.share = denom > 0 ? Math.max(0, (r.revenue / denom) * 100) : 0
    r.children?.forEach(setShare)
  }
  rows.forEach(setShare)
  rows.sort((x, y) => y.revenue - x.revenue || y.quantity - x.quantity)
  return { basis: scope.basis, rows, total }
}

/** 현황 상품 필터 목록 — 품목 테이블의 상품 + 주문에만 있는 상품 */
export function productOptions(db: DB): ProductOption[] {
  const rows = db
    .prepare(
      `SELECT k, MAX(name) AS name FROM (
         SELECT i.item_key AS k, COALESCE(i.display_name, i.naver_name) AS name FROM items i WHERE i.level = 'product'
         UNION ALL
         SELECT DISTINCT 'P:' || po.product_id AS k, NULL AS name FROM product_orders po WHERE po.product_id IS NOT NULL
       ) GROUP BY k`
    )
    .all() as { k: string; name: string | null }[]
  const missing = rows.filter((r) => !r.name).map((r) => r.k.slice(2))
  const fallback = new Map<string, string>()
  if (missing.length) {
    const st = db.prepare(`SELECT product_name FROM product_orders WHERE product_id = ? AND product_name IS NOT NULL ORDER BY payment_at DESC LIMIT 1`)
    for (const pid of missing) {
      const r = st.get(pid) as { product_name: string } | undefined
      if (r) fallback.set(pid, r.product_name)
    }
  }
  return rows
    .map((r) => ({ key: r.k, name: r.name ?? fallback.get(r.k.slice(2)) ?? r.k.slice(2) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}
