// 현황 (7장) — 일자별 / 월별 / 품목별 매출
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronsDownUp, ChevronsUpDown, FileSpreadsheet, Printer } from 'lucide-react'
import { StatusBar, TabBar, Tabs, Toolbar } from '@/components/Layout'
import OrderStatusView, { STATUS_CHIPS, type StatusFilter } from './analytics/OrderStatusView'
import { DataTable, MoneyCell, type Column, type DataTableHandle } from '@/components/DataTable'
import { DateRange, Segmented, makeRange, type DatePreset, type DateRangeValue } from '@/components/Inputs'
import { useApp } from '@/lib/app-context'
import { api } from '@/lib/api'
import { useIpc } from '@/hooks/useIpc'
import { useToast } from '@/components/Toast'
import { daysInMonth, pct, todayKst, won } from '@shared/format'
import type { SalesBasis } from '@shared/settings'
import type { ItemStatsRow, MonthlyRow, PrintTableRequest, SalesRow } from '@shared/ipc/analytics'
import type { DataScope } from '@shared/ipc'
import { ComboChart, ComboLegend, type ComboPoint } from './analytics/ComboChart'
import { MultiSelect } from './analytics/MultiSelect'
import { dayWithDow, feeTitle, monthLabel, shortDay, weekendClass } from './analytics/common'
import './analytics/analytics.css'

type SalesTab = 'daily' | 'monthly' | 'items'
type StatsTab = SalesTab | 'status'
const TAB_IDS: StatsTab[] = ['daily', 'monthly', 'items', 'status']
const TAB_LABEL: Record<StatsTab, string> = { daily: '일자별', monthly: '월별', items: '품목별', status: '주문 상태' }
const STATUS_IDS = STATUS_CHIPS.map((c) => c.id) as string[]
const PRESETS: DatePreset[] = ['thisMonth', 'lastMonth', '3m', 'thisYear', 'custom']
const SCOPES: DataScope[] = ['orders', 'items', 'settings']
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/
const YM_RE = /^\d{4}-\d{2}$/

const n = (v: number) => v.toLocaleString('ko-KR')

export default function StatsPage() {
  const { settings, nav } = useApp()
  const toast = useToast()
  const [tab, setTab] = useState<StatsTab>('daily')
  const [ranges, setRanges] = useState<Record<SalesTab, DateRangeValue>>(() => ({
    daily: makeRange('thisMonth'),
    monthly: makeRange('thisYear'),
    items: makeRange('thisMonth')
  }))
  const [basisOverride, setBasisOverride] = useState<SalesBasis | null>(null)
  const [productKeys, setProductKeys] = useState<string[]>([])
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const basis: SalesBasis = basisOverride ?? settings?.sales.basis ?? 'payment'
  /** 주문 상태 탭은 매출 표가 없으므로 매출 쪽 상태는 일자별 기준으로 둔다 */
  const salesTab: SalesTab = tab === 'status' ? 'daily' : tab
  const [statusParam, setStatusParam] = useState<StatusFilter | null>(null)
  const range = ranges[salesTab]
  const setRange = (v: DateRangeValue) => {
    setRanges((r) => ({ ...r, [salesTab]: v }))
    setFocusKey(null)
  }

  // 대시보드 등에서 이동해 온 경우: 탭·날짜·월 반영
  useEffect(() => {
    if (nav.page !== 'stats') return
    const t = nav.tab as StatsTab | undefined
    if (t && TAB_IDS.includes(t)) setTab(t)
    const st = nav.params?.status
    if (t === 'status' && st && STATUS_IDS.includes(st)) setStatusParam(st as StatusFilter)
    const today = todayKst()
    const date = nav.params?.date
    const month = nav.params?.month
    if (date && YMD_RE.test(date)) {
      const ym = date.slice(0, 7)
      const end = `${ym}-${String(daysInMonth(ym)).padStart(2, '0')}`
      const thisMonth = ym === today.slice(0, 7)
      setRanges((r) => ({ ...r, daily: thisMonth ? makeRange('thisMonth') : { preset: 'custom', from: `${ym}-01`, to: end < today ? end : today } }))
      setFocusKey(date)
    } else if (month && YM_RE.test(month)) {
      const y = month.slice(0, 4)
      const sameYear = y === today.slice(0, 4)
      const end = `${y}-12-31`
      setRanges((r) => ({ ...r, monthly: sameYear ? makeRange('thisYear') : { preset: 'custom', from: `${y}-01-01`, to: end < today ? end : today } }))
      setFocusKey(month)
    }
  }, [nav])

  const req = { from: range.from, to: range.to, basis, productKeys }
  const daily = useIpc('analytics:stats:daily', req, { scopes: SCOPES, enabled: tab === 'daily' })
  const monthly = useIpc('analytics:stats:monthly', req, { scopes: SCOPES, enabled: tab === 'monthly' })
  const items = useIpc('analytics:stats:items', req, { scopes: SCOPES, enabled: tab === 'items' })
  const products = useIpc('analytics:products', undefined, { scopes: ['items', 'orders'] })

  const dailyRef = useRef<DataTableHandle<SalesRow>>(null)
  const monthlyRef = useRef<DataTableHandle<MonthlyRow>>(null)
  const itemsRef = useRef<DataTableHandle<ItemStatsRow>>(null)

  const includeShipping = (tab === 'daily' ? daily.data?.includeShipping : tab === 'monthly' ? monthly.data?.includeShipping : undefined) ?? settings?.sales.includeShippingFee ?? false
  const today = todayKst()

  const dailyCols = useMemo(() => salesColumns<SalesRow>('daily'), [])
  const monthlyCols = useMemo(() => monthlyColumns(), [])
  const itemCols = useMemo(() => itemColumns(), [])

  const exportExcel = async () => {
    const name = `현황_${TAB_LABEL[tab]}_${range.from}_${range.to}`
    try {
      if (tab === 'daily') await dailyRef.current?.exportExcel(name, '일자별')
      else if (tab === 'monthly') await monthlyRef.current?.exportExcel(name, '월별')
      else await itemsRef.current?.exportExcel(name, '품목별')
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    }
  }

  const print = async () => {
    const doc = buildPrint(tab, { daily: daily.data, monthly: monthly.data, items: items.data }, range, basis, includeShipping)
    if (!doc) {
      toast({ level: 'warn', message: '출력할 내용이 없습니다. 조회가 끝난 뒤 다시 시도하세요.' })
      return
    }
    try {
      await api('analytics:printTable', doc)
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    }
  }

  const productOpts = useMemo(() => (products.data ?? []).map((p) => ({ value: p.key, label: p.name })), [products.data])
  const expandableIds = useMemo(() => (items.data?.rows ?? []).filter((r) => r.children?.length).map((r) => r.id), [items.data])

  // 그래프 점
  const dailyPoints = useMemo<ComboPoint[]>(() => (daily.data?.rows ?? []).map((r) => ({ ...r, partial: r.key === today })), [daily.data, today])
  const monthlyPoints = useMemo<ComboPoint[]>(() => (monthly.data?.rows ?? []).map((r) => ({ ...r })), [monthly.data])

  const current = tab === 'daily' ? daily : tab === 'monthly' ? monthly : items
  const totalRevenue = tab === 'items' ? items.data?.total.revenue : tab === 'daily' ? daily.data?.total.revenue : monthly.data?.total.revenue
  const totalEstimated = tab === 'items' ? items.data?.total.estimated : tab === 'daily' ? daily.data?.total.estimated : monthly.data?.total.estimated
  const rowCount = tab === 'items' ? (items.data?.rows.length ?? 0) : tab === 'daily' ? (daily.data?.rows.length ?? 0) : (monthly.data?.rows.length ?? 0)

  return (
    <div className="page">
      <TabBar>
        <Tabs value={tab} tabs={TAB_IDS.map((id) => ({ id, label: TAB_LABEL[id] }))} onChange={(t) => { setTab(t); setFocusKey(null) }} />
        <span className="spacer" />
        {tab === 'status' ? (
          <span className="an-tabbar-note">상품주문의 현재 상태 기준 · 결제일로 기간 조회</span>
        ) : (
          <span className="an-tabbar-note">
            매출액 = 결제금액{includeShipping && tab !== 'items' ? ' + 배송비' : ''} − 수수료 · 취소완료·반품완료 제외
          </span>
        )}
      </TabBar>
      {tab === 'status' ? (
        <OrderStatusView initialStatus={statusParam} />
      ) : (
        <>
          <Toolbar>
            <DateRange value={range} onChange={setRange} presets={PRESETS} />
            <span className="sep" />
            <span className="an-tb-label">기준일</span>
            <Segmented
              value={basis}
              options={[
                { value: 'payment', label: '결제일' },
                { value: 'dispatch', label: '발송일' }
              ]}
              onChange={(v) => setBasisOverride(v === settings?.sales.basis ? null : v)}
            />
            <MultiSelect label="상품" options={productOpts} value={productKeys} onChange={setProductKeys} allLabel="전체 상품" searchable width={190} popoverWidth={320} />
            <span className="spacer" />
            {tab === 'items' && (
              <>
                <button className="btn" onClick={() => setExpanded(new Set(expandableIds))} disabled={!expandableIds.length}>
                  <ChevronsUpDown size={14} /> 모두 펼치기
                </button>
                <button className="btn" onClick={() => setExpanded(new Set())} disabled={!expanded.size}>
                  <ChevronsDownUp size={14} /> 모두 접기
                </button>
                <span className="sep" />
              </>
            )}
            <button className="btn" onClick={() => void exportExcel()} disabled={!rowCount}>
              <FileSpreadsheet size={14} /> 엑셀 저장
            </button>
            <button className="btn" onClick={() => void print()} disabled={!rowCount}>
              <Printer size={14} /> 출력
            </button>
          </Toolbar>

          <div className="page-content flush an-stats">
            {current.error && <div className="banner red">현황을 불러오지 못했습니다. {current.error}</div>}

            {tab === 'daily' && (
              <>
                <div className="an-stats-chart">
                  <div className="an-card-head">
                    <span className="an-card-title">일별 매출</span>
                    <ComboLegend estimated={daily.data?.total.estimated} />
                  </div>
                  <ComboChart
                    points={dailyPoints}
                    tickLabel={shortDay}
                    tooltipTitle={dayWithDow}
                    highlightKey={focusKey}
                    onBarClick={(k) => setFocusKey((f) => (f === k ? null : k))}
                    clickHint="클릭하면 표에서 그날을 강조합니다"
                    ariaLabel="기간 내 일별 매출액과 주문건수"
                  />
                </div>
                <div className="an-stats-table">
                  <DataTable<SalesRow>
                    tableId="stats-daily"
                    ref={dailyRef}
                    columns={dailyCols}
                    rows={daily.data?.rows ?? []}
                    getRowId={(r) => r.key}
                    loading={daily.loading}
                    summaryRow={daily.data ? salesSummary(daily.data.total, '합계') : undefined}
                    rowClassName={(r) => (r.key === focusKey ? 'an-row-focus' : undefined)}
                    emptyText="기간 안에 매출이 없습니다."
                  />
                </div>
              </>
            )}

            {tab === 'monthly' && (
              <>
                <div className="an-stats-chart">
                  <div className="an-card-head">
                    <span className="an-card-title">월별 매출</span>
                    <ComboLegend estimated={monthly.data?.total.estimated} />
                    <span className="spacer" />
                    <span className="faint" style={{ fontSize: '0.86rem' }}>
                      막대를 누르거나 행을 두 번 누르면 그 달의 일자별 현황으로 이동합니다
                    </span>
                  </div>
                  <ComboChart
                    points={monthlyPoints}
                    tickLabel={(k) => `${k.slice(2, 4)}.${Number(k.slice(5))}`}
                    tooltipTitle={monthLabel}
                    highlightKey={focusKey}
                    onBarClick={(k) => openMonth(k)}
                    clickHint="클릭하면 그 달 일자별로 이동합니다"
                    ariaLabel="기간 내 월별 매출액과 주문건수"
                  />
                </div>
                <div className="an-stats-table">
                  <DataTable<MonthlyRow>
                    tableId="stats-monthly"
                    ref={monthlyRef}
                    columns={monthlyCols}
                    rows={monthly.data?.rows ?? []}
                    getRowId={(r) => r.key}
                    loading={monthly.loading}
                    summaryRow={monthly.data ? monthlySummary(monthly.data.rows, monthly.data.total) : undefined}
                    rowClassName={(r) => (r.key === focusKey ? 'an-row-focus' : undefined)}
                    onRowDoubleClick={(r) => openMonth(r.key)}
                    emptyText="기간 안에 매출이 없습니다."
                  />
                </div>
              </>
            )}

            {tab === 'items' && (
              <div className="an-stats-table">
                <DataTable<ItemStatsRow>
                  tableId="stats-items"
                  ref={itemsRef}
                  columns={itemCols}
                  rows={items.data?.rows ?? []}
                  getRowId={(r) => r.id}
                  getSubRows={(r) => r.children}
                  expanded={expanded}
                  onExpandedChange={setExpanded}
                  defaultSort={[{ id: 'revenue', desc: true }]}
                  loading={items.loading}
                  summaryRow={items.data ? itemSummary(items.data.total) : undefined}
                  emptyText="기간 안에 판매된 품목이 없습니다."
                />
              </div>
            )}
          </div>

          <StatusBar>
            <span>
              {range.from} ~ {range.to} · {basis === 'dispatch' ? '발송일' : '결제일'} 기준
            </span>
            <span>
              {tab === 'items' ? '품목' : tab === 'monthly' ? '월' : '일'} <b>{n(rowCount)}</b>
              {tab === 'items' ? '개' : tab === 'monthly' ? '개월' : '일'}
            </span>
            {totalRevenue !== undefined && (
              <span>
                매출액 합계 <b>{won(totalRevenue)}원</b>
                {totalEstimated && <span className="est">추정 포함</span>}
              </span>
            )}
            {productKeys.length > 0 && <span className="badge blue">상품 {productKeys.length}개 필터</span>}
          </StatusBar>
        </>
      )}
    </div>
  )

  function openMonth(ym: string) {
    const end = `${ym}-${String(daysInMonth(ym)).padStart(2, '0')}`
    const t = todayKst()
    setRanges((r) => ({ ...r, daily: ym === t.slice(0, 7) ? makeRange('thisMonth') : { preset: 'custom', from: `${ym}-01`, to: end < t ? end : t } }))
    setFocusKey(null)
    setTab('daily')
  }
}

// ── 열 정의 ─────────────────────────────────────────────

type SalesLike = SalesRow

function salesColumns<T extends SalesLike>(kind: 'daily' | 'monthly'): Column<T>[] {
  return [
    kind === 'daily'
      ? {
          id: 'key',
          header: '날짜',
          width: 136,
          alwaysVisible: true,
          value: (r) => r.key,
          exportValue: (r) => dayWithDow(r.key),
          cell: (r) => <span className={weekendClass(r.key)}>{dayWithDow(r.key)}</span>
        }
      : {
          id: 'key',
          header: '월',
          width: 128,
          alwaysVisible: true,
          value: (r) => r.key,
          cell: (r) => (
            <span>
              {r.key}
              {(r as unknown as MonthlyRow).partial && <span className="badge blue an-partial">진행 중</span>}
            </span>
          )
        },
    { id: 'orders', header: '주문건수', width: 84, align: 'right', value: (r) => r.orders, cell: (r) => n(r.orders) },
    { id: 'productOrders', header: '상품주문건수', width: 100, align: 'right', value: (r) => r.productOrders, cell: (r) => n(r.productOrders) },
    { id: 'quantity', header: '판매수량', width: 84, align: 'right', value: (r) => r.quantity, cell: (r) => n(r.quantity) },
    { id: 'productAmount', header: '상품금액', title: '상품금액(할인 전)', width: 116, align: 'right', value: (r) => r.productAmount, cell: (r) => won(r.productAmount) },
    { id: 'discount', header: '할인', title: '할인(셀러 부담)', width: 100, align: 'right', value: (r) => r.discount, cell: (r) => won(r.discount) },
    { id: 'payment', header: '결제금액', width: 120, align: 'right', value: (r) => r.payment, cell: (r) => won(r.payment) },
    { id: 'shipping', header: '배송비', width: 100, align: 'right', value: (r) => r.shipping, cell: (r) => won(r.shipping) },
    {
      id: 'fee',
      header: '수수료',
      width: 128,
      align: 'right',
      value: (r) => r.fee,
      cell: (r) => (
        <span title={feeTitle(r)}>
          <MoneyCell value={r.fee} estimated={r.estimated && r.feeEstimated > 0} />
        </span>
      )
    },
    {
      id: 'revenue',
      header: '매출액',
      width: 130,
      align: 'right',
      alwaysVisible: true,
      value: (r) => r.revenue,
      cell: (r) => <span className={`an-strong ${r.revenue < 0 ? 'an-neg' : ''}`}>{won(r.revenue)}</span>
    },
    {
      id: 'canceled',
      header: '취소·반품',
      title: '취소·반품(건수 / 금액)',
      width: 140,
      align: 'right',
      value: (r) => r.canceledAmount,
      exportValue: (r) => (r.canceledCount ? `${r.canceledCount}건 / ${won(r.canceledAmount)}` : ''),
      exportType: 'text',
      cell: (r) => (r.canceledCount ? `${n(r.canceledCount)}건 / ${won(r.canceledAmount)}` : <span className="faint">–</span>)
    },
    {
      id: 'claim',
      header: '클레임 진행',
      width: 92,
      align: 'right',
      value: (r) => r.claimInProgress,
      cell: (r) => (r.claimInProgress ? <span className="an-claim">{n(r.claimInProgress)}건</span> : <span className="faint">–</span>)
    }
  ]
}

function monthlyColumns(): Column<MonthlyRow>[] {
  return [
    ...salesColumns<MonthlyRow>('monthly'),
    { id: 'businessDays', header: '영업일수', title: '영업일수(주문 있던 날)', width: 84, align: 'right', value: (r) => r.businessDays, cell: (r) => `${r.businessDays}일` },
    {
      id: 'dailyAvg',
      header: '일평균 매출액',
      width: 120,
      align: 'right',
      value: (r) => r.dailyAvgRevenue,
      cell: (r) => <span title={`경과 ${r.elapsedDays}일 기준`}>{won(r.dailyAvgRevenue)}</span>
    },
    {
      id: 'changePct',
      header: '전월 대비',
      width: 104,
      align: 'right',
      value: (r) => r.changePct,
      exportValue: (r) => (r.changePct === null ? '' : pct(r.changePct)),
      exportType: 'text',
      cell: (r) => (
        <span
          className={r.changePct === null ? 'faint' : r.changePct > 0 ? 'text-accent' : r.changePct < 0 ? 'text-danger' : ''}
          title={`전월${r.partial ? ' 같은 날짜까지' : ''} 매출액 ${won(r.prevRevenue)}원`}
        >
          {pct(r.changePct)}
        </span>
      )
    }
  ]
}

const LEVEL_TEXT: Record<ItemStatsRow['level'], string> = { product: '상품', option: '옵션', addon: '추가상품', base: '기본' }

function itemColumns(): Column<ItemStatsRow>[] {
  return [
    {
      id: 'name',
      header: '품목',
      width: 320,
      alwaysVisible: true,
      ellipsis: true,
      value: (r) => r.name,
      exportValue: (r) => (r.level === 'addon' ? `↳ ${r.name} (추가)` : r.name),
      cell: (r) =>
        r.level === 'addon' ? (
          <span className="an-item-name">
            <span className="faint">↳</span>
            <span className="badge an-addon">추가</span>
            <span>{r.name}</span>
          </span>
        ) : r.level === 'base' ? (
          <span className="muted">{r.name}</span>
        ) : (
          <span className={r.level === 'product' ? 'an-strong' : undefined}>{r.name}</span>
        )
    },
    { id: 'level', header: '구분', width: 80, value: (r) => LEVEL_TEXT[r.level], cell: (r) => <span className={`an-level ${r.level}`}>{LEVEL_TEXT[r.level]}</span> },
    { id: 'orders', header: '주문건수', width: 84, align: 'right', value: (r) => r.orders, cell: (r) => n(r.orders) },
    { id: 'quantity', header: '판매수량', width: 84, align: 'right', value: (r) => r.quantity, cell: (r) => n(r.quantity) },
    { id: 'payment', header: '결제금액', width: 120, align: 'right', value: (r) => r.payment, cell: (r) => won(r.payment) },
    {
      id: 'fee',
      header: '수수료',
      width: 120,
      align: 'right',
      value: (r) => r.fee,
      cell: (r) => (
        <span title={feeTitle(r)}>
          <MoneyCell value={r.fee} estimated={r.estimated && r.feeEstimated > 0} />
        </span>
      )
    },
    { id: 'revenue', header: '매출액', width: 124, align: 'right', alwaysVisible: true, value: (r) => r.revenue, cell: (r) => <span className="an-strong">{won(r.revenue)}</span> },
    {
      id: 'share',
      header: '매출 비중',
      width: 170,
      value: (r) => r.share,
      exportValue: (r) => `${r.share.toFixed(1)}%`,
      exportType: 'text',
      cell: (r) => (
        <span className="an-share">
          <span className="an-share-bar">
            <i style={{ width: `${Math.min(100, Math.max(0, r.share))}%` }} />
          </span>
          <span className="an-share-num">{r.share.toFixed(1)}%</span>
        </span>
      )
    },
    { id: 'avgPrice', header: '평균 판매가', width: 104, align: 'right', value: (r) => r.avgPrice, cell: (r) => (r.quantity ? won(r.avgPrice) : <span className="faint">–</span>) },
    {
      id: 'canceledQty',
      header: '취소·반품 수량',
      width: 108,
      align: 'right',
      value: (r) => r.canceledQty,
      cell: (r) => (r.canceledQty ? n(r.canceledQty) : <span className="faint">–</span>)
    }
  ]
}

// ── 합계 행 ─────────────────────────────────────────────

function salesSummary(t: SalesRow, label: string): Partial<Record<string, ReactNode>> {
  return {
    key: label,
    orders: n(t.orders),
    productOrders: n(t.productOrders),
    quantity: n(t.quantity),
    productAmount: won(t.productAmount),
    discount: won(t.discount),
    payment: won(t.payment),
    shipping: won(t.shipping),
    fee: (
      <span title={feeTitle(t)}>
        <MoneyCell value={t.fee} estimated={t.estimated && t.feeEstimated > 0} />
      </span>
    ),
    revenue: won(t.revenue),
    canceled: t.canceledCount ? `${n(t.canceledCount)}건 / ${won(t.canceledAmount)}` : '–',
    claim: t.claimInProgress ? <span className="an-claim">{n(t.claimInProgress)}건</span> : '–'
  }
}

function monthlyTotals(rows: MonthlyRow[], total: SalesRow) {
  const bd = rows.reduce((s, r) => s + r.businessDays, 0)
  const el = rows.reduce((s, r) => s + r.elapsedDays, 0)
  const prev = rows.reduce((s, r) => s + r.prevRevenue, 0)
  return { bd, avg: el ? Math.round(total.revenue / el) : 0, change: prev ? ((total.revenue - prev) / Math.abs(prev)) * 100 : null, el }
}

function monthlySummary(rows: MonthlyRow[], total: SalesRow): Partial<Record<string, ReactNode>> {
  const m = monthlyTotals(rows, total)
  return {
    ...salesSummary(total, '합계'),
    businessDays: `${m.bd}일`,
    dailyAvg: <span title={`경과 ${m.el}일 기준`}>{won(m.avg)}</span>,
    changePct: pct(m.change)
  }
}

function itemSummary(t: { orders: number; quantity: number; payment: number; fee: number; feeConfirmed: number; feeEstimated: number; estimated: boolean; revenue: number; canceledQty: number }): Partial<Record<string, ReactNode>> {
  return {
    name: '합계',
    orders: n(t.orders),
    quantity: n(t.quantity),
    payment: won(t.payment),
    fee: (
      <span title={feeTitle(t)}>
        <MoneyCell value={t.fee} estimated={t.estimated && t.feeEstimated > 0} />
      </span>
    ),
    revenue: won(t.revenue),
    share: t.revenue > 0 ? '100.0%' : '–',
    avgPrice: t.quantity ? won(Math.round(t.payment / t.quantity)) : '–',
    canceledQty: t.canceledQty ? n(t.canceledQty) : '–'
  }
}

// ── 출력 ────────────────────────────────────────────────

const feeText = (t: { fee: number; estimated: boolean; feeEstimated: number }) => `${won(t.fee)}${t.estimated && t.feeEstimated > 0 ? ' (추정)' : ''}`

function buildPrint(
  tab: StatsTab,
  data: {
    daily?: { rows: SalesRow[]; total: SalesRow }
    monthly?: { rows: MonthlyRow[]; total: SalesRow }
    items?: { rows: ItemStatsRow[]; total: { orders: number; quantity: number; payment: number; fee: number; feeConfirmed: number; feeEstimated: number; estimated: boolean; revenue: number; canceledQty: number } }
  },
  range: DateRangeValue,
  basis: SalesBasis,
  includeShipping: boolean
): PrintTableRequest | null {
  const meta = [
    { label: '기간', value: `${range.from} ~ ${range.to}` },
    { label: '기준일', value: basis === 'dispatch' ? '발송일' : '결제일' },
    { label: '매출액', value: `결제금액${includeShipping && tab !== 'items' ? ' + 배송비' : ''} − 수수료` }
  ]
  const R = 'right' as const
  const baseCols = [
    { title: '주문', align: R },
    { title: '상품주문', align: R },
    { title: '수량', align: R },
    { title: '상품금액', align: R },
    { title: '할인', align: R },
    { title: '결제금액', align: R },
    { title: '배송비', align: R },
    { title: '수수료', align: R },
    { title: '매출액', align: R },
    { title: '취소·반품', align: R },
    { title: '클레임', align: R }
  ]
  const baseCells = (r: SalesRow) => [
    n(r.orders),
    n(r.productOrders),
    n(r.quantity),
    won(r.productAmount),
    won(r.discount),
    won(r.payment),
    won(r.shipping),
    feeText(r),
    won(r.revenue),
    r.canceledCount ? `${n(r.canceledCount)}건 / ${won(r.canceledAmount)}` : '',
    r.claimInProgress ? `${n(r.claimInProgress)}건` : ''
  ]
  const stamp = `${range.from}_${range.to}`
  if (tab === 'daily' && data.daily?.rows.length) {
    return {
      title: '매출 현황 · 일자별',
      meta,
      columns: [{ title: '날짜' }, ...baseCols],
      rows: data.daily.rows.map((r) => [dayWithDow(r.key), ...baseCells(r)]),
      summary: ['합계', ...baseCells(data.daily.total)],
      defaultFileName: `현황_일자별_${stamp}`
    }
  }
  if (tab === 'monthly' && data.monthly?.rows.length) {
    const m = monthlyTotals(data.monthly.rows, data.monthly.total)
    return {
      title: '매출 현황 · 월별',
      meta,
      columns: [{ title: '월' }, ...baseCols, { title: '영업일수', align: R }, { title: '일평균 매출', align: R }, { title: '전월 대비', align: R }],
      rows: data.monthly.rows.map((r) => [`${r.key}${r.partial ? ' (진행 중)' : ''}`, ...baseCells(r), `${r.businessDays}일`, won(r.dailyAvgRevenue), pct(r.changePct)]),
      summary: ['합계', ...baseCells(data.monthly.total), `${m.bd}일`, won(m.avg), pct(m.change)],
      defaultFileName: `현황_월별_${stamp}`
    }
  }
  if (tab === 'items' && data.items?.rows.length) {
    const flat: string[][] = []
    const push = (r: ItemStatsRow, depth: number) => {
      const label = depth === 0 ? r.name : `${'   '}${r.level === 'addon' ? '↳ ' : ''}${r.name}${r.level === 'addon' ? ' (추가)' : ''}`
      flat.push([label, LEVEL_TEXT[r.level], n(r.orders), n(r.quantity), won(r.payment), feeText(r), won(r.revenue), `${r.share.toFixed(1)}%`, r.quantity ? won(r.avgPrice) : '', r.canceledQty ? n(r.canceledQty) : ''])
      r.children?.forEach((c) => push(c, depth + 1))
    }
    const sorted = [...data.items.rows].sort((a, b) => b.revenue - a.revenue)
    sorted.forEach((r) => push(r, 0))
    const t = data.items.total
    return {
      title: '매출 현황 · 품목별',
      meta,
      columns: [
        { title: '품목' },
        { title: '구분', align: 'center' },
        { title: '주문', align: R },
        { title: '수량', align: R },
        { title: '결제금액', align: R },
        { title: '수수료', align: R },
        { title: '매출액', align: R },
        { title: '비중', align: R },
        { title: '평균가', align: R },
        { title: '취소·반품', align: R }
      ],
      rows: flat,
      summary: ['합계', '', n(t.orders), n(t.quantity), won(t.payment), feeText(t), won(t.revenue), t.revenue > 0 ? '100.0%' : '', t.quantity ? won(Math.round(t.payment / t.quantity)) : '', t.canceledQty ? n(t.canceledQty) : ''],
      defaultFileName: `현황_품목별_${stamp}`,
      landscape: false
    }
  }
  return null
}
