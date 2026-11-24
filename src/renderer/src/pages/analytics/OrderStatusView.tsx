// 현황 › 주문 상태 — 현재 상태별(신규·배송준비·배송중·배송완료·구매확정·취소·반품·교환) 주문 조회
// 주문 화면과 같은 열·주문번호 묶기를 쓰고, 행(묶음 행 포함)을 더블클릭하면 주문 상세를 연다.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Download, ExternalLink, FileText, ListChecks } from 'lucide-react'
import { DataTable, type DataTableHandle } from '@/components/DataTable'
import { ContextMenu, type MenuEntry, type MenuState } from '@/components/ContextMenu'
import { Checkbox, SearchInput } from '@/components/Inputs'
import { StatusBar, Toolbar } from '@/components/Layout'
import { useToast } from '@/components/Toast'
import { useIpc } from '@/hooks/useIpc'
import { api, copyText } from '@/lib/api'
import { SELLER_CENTER_URLS, type OrderUiStatus } from '@shared/constants'
import { won } from '@shared/format'
import type { OrderRow } from '@shared/ipc/orders'
import OrderDetailDialog from '@/pages/orders/OrderDetailDialog'
import { makePeriod, PeriodFilter, periodRange, ProductFilter, type PeriodValue } from '@/pages/orders/Filters'
import { buildColumns, buildTree, type TRow } from '@/pages/orders/columns'
import { errorMessage, isPending } from '@/pages/orders/common'
import '@/pages/orders/orders.css'

export type StatusFilter = 'all' | OrderUiStatus

interface Chip {
  id: StatusFilter
  label: string
  tone?: 'blue' | 'green' | 'orange' | 'red' | 'muted'
  /** 0건이면 숨김 */
  hideEmpty?: boolean
}

/** 진행 순서대로 */
export const STATUS_CHIPS: Chip[] = [
  { id: 'all', label: '전체' },
  { id: 'NEW', label: '신규', tone: 'blue' },
  { id: 'READY', label: '배송준비중', tone: 'blue' },
  { id: 'DELIVERING', label: '배송중', tone: 'green' },
  { id: 'DELIVERED', label: '배송완료', tone: 'green' },
  { id: 'DECIDED', label: '구매확정', tone: 'muted' },
  { id: 'CANCEL_REQ', label: '취소요청', tone: 'red' },
  { id: 'CANCELED', label: '취소완료', tone: 'muted' },
  { id: 'CLAIM', label: '반품·교환 요청', tone: 'orange' },
  { id: 'RETURNED', label: '반품', tone: 'orange' },
  { id: 'EXCHANGED', label: '교환', tone: 'orange' },
  { id: 'WAITING', label: '결제대기', tone: 'muted', hideEmpty: true }
]

const chipLabel = (id: StatusFilter) => STATUS_CHIPS.find((c) => c.id === id)?.label ?? '전체'

/** 상태별 건수 (상품주문 기준) — 순수 함수 */
export function countByStatus(rows: Pick<OrderRow, 'uiStatus'>[]): Record<StatusFilter, number> {
  const out = Object.fromEntries(STATUS_CHIPS.map((c) => [c.id, 0])) as Record<StatusFilter, number>
  for (const r of rows) {
    out.all++
    if (r.uiStatus in out) out[r.uiStatus]++
  }
  return out
}

export default function OrderStatusView({ initialStatus }: { initialStatus?: StatusFilter | null }) {
  const toast = useToast()
  const tableRef = useRef<DataTableHandle<TRow>>(null)
  const [period, setPeriod] = useState<PeriodValue>(() => makePeriod('30d'))
  const [search, setSearch] = useState('')
  const [products, setProducts] = useState<string[]>([])
  const [status, setStatus] = useState<StatusFilter>(initialStatus ?? 'all')
  const [grouped, setGrouped] = useState(true)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [detailId, setDetailId] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)

  useEffect(() => {
    if (initialStatus) setStatus(initialStatus)
  }, [initialStatus])

  const range = periodRange(period)
  const q = useIpc('orders:list', { tab: 'all', from: range.from, to: range.to, search: search.trim(), products }, { scopes: ['orders', 'packages'] })
  const all = useMemo(() => (q.data?.tab === 'all' ? q.data.rows : []), [q.data])
  const counts = useMemo(() => countByStatus(all), [all])
  const rows = useMemo(() => (status === 'all' ? all : all.filter((r) => r.uiStatus === status)), [all, status])
  const tableRows = useMemo<TRow[]>(() => (grouped ? buildTree(rows) : rows), [rows, grouped])
  const totals = useMemo(
    () => ({
      orders: new Set(rows.map((r) => r.orderId)).size,
      qty: rows.reduce((s, r) => s + r.quantity, 0),
      pay: rows.reduce((s, r) => s + r.paymentAmount, 0)
    }),
    [rows]
  )

  const columns = useMemo(() => buildColumns('all', { onAddressBadge: (r) => setDetailId(representative(r).productOrderId) }, grouped, { tracking: true }), [grouped])

  const copy = async (text: string, label: string) => {
    try {
      await copyText(text)
      toast({ level: 'success', message: `${label}를 복사했습니다.` })
    } catch (e) {
      toast({ level: 'error', message: errorMessage(e) })
    }
  }

  const openRowMenu = (row: TRow, e: React.MouseEvent) => {
    const r = representative(row)
    const sellerUrl = isPending(r) ? SELLER_CENTER_URLS.delivery : r.uiStatus === 'CANCEL_REQ' ? SELLER_CENTER_URLS.cancel : SELLER_CENTER_URLS.home
    const items: MenuEntry[] = [
      { label: '주문 상세', icon: <FileText size={14} />, hint: '더블클릭', onClick: () => setDetailId(r.productOrderId) },
      'sep',
      { label: '주문번호 복사', icon: <Copy size={14} />, onClick: () => void copy(r.orderId, '주문번호') },
      ...(row.group ? [] : [{ label: '상품주문번호 복사', icon: <Copy size={14} />, onClick: () => void copy(r.productOrderId, '상품주문번호') } as MenuEntry]),
      ...(r.trackingNo ? [{ label: '송장번호 복사', icon: <Copy size={14} />, onClick: () => void copy(r.trackingNo!, '송장번호') } as MenuEntry] : []),
      'sep',
      { label: '스마트스토어센터 열기', icon: <ExternalLink size={14} />, onClick: () => void api('app:openExternal', sellerUrl) }
    ]
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  const exportExcel = async () => {
    try {
      await tableRef.current?.exportExcel('주문상태', chipLabel(status))
    } catch (e) {
      toast({ level: 'error', title: '엑셀 저장 실패', message: errorMessage(e) })
    }
  }

  const filtered = !!(search.trim() || products.length)

  return (
    <>
      <Toolbar>
        <PeriodFilter label="결제일" value={period} onChange={setPeriod} />
        <SearchInput value={search} onChange={setSearch} placeholder="주문자·수취인·연락처 끝 4자리·상품·주문번호" width={250} />
        <ProductFilter value={products} onChange={setProducts} />
        <span className="spacer" />
        <Checkbox
          checked={grouped}
          onChange={(v) => {
            setGrouped(v)
            setExpanded(new Set())
          }}
          title="같은 주문번호의 상품을 한 줄로 접어 보여줍니다. 줄을 더블클릭하면 주문 상세를 엽니다."
        >
          <ListChecks size={14} /> 주문번호로 묶기
        </Checkbox>
        <button className="btn" onClick={() => void exportExcel()} disabled={!rows.length}>
          <Download size={14} /> 엑셀 저장
        </button>
      </Toolbar>

      <div className="an-status-chips" role="tablist" aria-label="주문 상태">
        {STATUS_CHIPS.filter((c) => !c.hideEmpty || counts[c.id] > 0 || status === c.id).map((c) => (
          <button
            key={c.id}
            role="tab"
            aria-selected={status === c.id}
            className={`an-chip ${status === c.id ? 'active' : ''} ${c.tone ? `tone-${c.tone}` : ''} ${counts[c.id] ? '' : 'is-empty'}`}
            onClick={() => {
              setStatus(c.id)
              setExpanded(new Set())
            }}
          >
            {c.label}
            <b>{counts[c.id].toLocaleString()}</b>
          </button>
        ))}
      </div>

      {q.error && <div className="banner red">주문 목록을 불러오지 못했습니다: {q.error}</div>}

      <div className="page-content flush">
        <DataTable<TRow>
          key={`status:${grouped ? 1 : 0}`}
          ref={tableRef}
          tableId="stats.status"
          columns={columns}
          rows={tableRows}
          getRowId={(r) => r.productOrderId}
          rowClassName={(r) => (r.uiStatus === 'CANCEL_REQ' || r.group?.children.some((c) => c.uiStatus === 'CANCEL_REQ') ? 'row-danger' : undefined)}
          groupKey={(r) => r.orderId}
          getSubRows={grouped ? (r) => r.group?.children : undefined}
          expanded={expanded}
          onExpandedChange={setExpanded}
          defaultSort={[{ id: 'paymentAt', desc: true }]}
          onRowDoubleClick={(r) => setDetailId(representative(r).productOrderId)}
          onRowContextMenu={(r, e) => openRowMenu(r, e)}
          loading={q.loading}
          emptyText={filtered ? '조건에 맞는 주문이 없습니다. 기간·검색어·상품 선택을 바꿔 보세요.' : `${period.preset === 'all' ? '' : '기간 안에 '}${status === 'all' ? '' : `‘${chipLabel(status)}’ 상태인 `}주문이 없습니다.`}
        />
      </div>

      <StatusBar>
        <span>
          {chipLabel(status)} · 상품주문 <b>{rows.length.toLocaleString()}</b>건 (주문 {totals.orders.toLocaleString()}건)
        </span>
        <span>
          수량 합계 <b>{totals.qty.toLocaleString()}</b>
        </span>
        <span>
          결제금액 합계 <b>{won(totals.pay)}</b>원
        </span>
        <span className="faint">줄을 더블클릭하면 주문 상세를 엽니다</span>
      </StatusBar>

      <ContextMenu state={menu} onClose={() => setMenu(null)} />
      <OrderDetailDialog open={!!detailId} productOrderId={detailId} onClose={() => setDetailId(null)} />
    </>
  )
}

function representative(r: TRow): OrderRow {
  return r.group ? r.group.children[0] : r
}
