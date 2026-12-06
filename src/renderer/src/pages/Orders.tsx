// 주문 화면 (4장) — 탭·필터·발주확인·발송지연·취소 승인·피킹 리스트·주문 내역서·배송지 변경
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Ban, CheckCheck, Clock, Copy, Download, ExternalLink, FileText, ListChecks, MapPin, Printer, RefreshCw, Send, Truck } from 'lucide-react'
import { DataTable, type DataTableHandle } from '@/components/DataTable'
import { ContextMenu, type MenuEntry, type MenuState } from '@/components/ContextMenu'
import { CountTable, useDialog } from '@/components/Modal'
import { Checkbox, SearchInput } from '@/components/Inputs'
import { StatusBar, TabBar, Tabs, Toolbar } from '@/components/Layout'
import { useToast } from '@/components/Toast'
import { useIpc } from '@/hooks/useIpc'
import { api, copyText } from '@/lib/api'
import { useApp } from '@/lib/app-context'
import { ORDER_UI_STATUS_LABEL, SELLER_CENTER_URLS, type OrderUiStatus } from '@shared/constants'
import { fmtDateTime, won } from '@shared/format'
import type { ActionOutcomeDto } from '@shared/ipc/naver'
import { ORDERS_TABS, TAB_STATUSES, type OrderRow, type OrdersTab, type PrepareActionRes } from '@shared/ipc/orders'
import { MultiSelect } from '@/components/MultiSelect'
import TrackingChangeDialog from '@/pages/invoice/TrackingChangeDialog'
import AddressChangeDialog from './orders/AddressChangeDialog'
import OrderDetailDialog from './orders/OrderDetailDialog'
import { AddressConflictDialog } from './orders/AddressConflictPanel'
import { DelayDialog, type DelayInput } from './orders/DelayDialog'
import { makePeriod, PeriodFilter, periodRange, ProductFilter, type PeriodValue } from './orders/Filters'
import { buildColumns, buildTree, DEFAULT_SORT, GROUP_PREFIX, type TRow } from './orders/columns'
import { errorMessage, isPending, TAB_LABEL } from './orders/common'
import './orders/orders.css'


const DEFAULT_PERIODS: Record<OrdersTab, PeriodValue> = {
  new: makePeriod('all'),
  ready: makePeriod('all'),
  cancel: makePeriod('all'),
  shipped: makePeriod('30d'),
  all: makePeriod('30d')
}

const realIds = (s: Set<string>) => [...s].filter((id) => !id.startsWith(GROUP_PREFIX))

export default function OrdersPage() {
  const { nav, navigate, badges, sync, settings } = useApp()
  const dialog = useDialog()
  const toast = useToast()
  const tableRef = useRef<DataTableHandle<TRow>>(null)

  const [tab, setTab] = useState<OrdersTab>('new')
  const [periods, setPeriods] = useState<Record<OrdersTab, PeriodValue>>(DEFAULT_PERIODS)
  const [search, setSearch] = useState('')
  const [products, setProducts] = useState<string[]>([])
  /** 상태 필터 — 발송완료·전체 탭마다 따로 */
  const [statuses, setStatuses] = useState<Partial<Record<OrdersTab, OrderUiStatus[]>>>({})
  const [grouped, setGrouped] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [addrIds, setAddrIds] = useState<string[] | null>(null)
  const [conflictIds, setConflictIds] = useState<string[] | null>(null)
  const [trackingFor, setTrackingFor] = useState<string | null>(null)
  const [delayPrep, setDelayPrep] = useState<PrepareActionRes | null>(null)
  /** 대시보드 '주소 확인 필요'에서 이동: 충돌 건만 보기 */
  const [conflictOnly, setConflictOnly] = useState(false)
  /** 발송완료 탭: 마지막 발송처리 묶음만 보기 */
  const [lastOnly, setLastOnly] = useState(false)
  /** 신규 탭에서 사용자가 해제한 행 — 같은 화면 동안 유지 */
  const uncheckedRef = useRef<Set<string>>(new Set())

  // 대시보드 등에서 탭·검색어를 지정해 이동해 온 경우
  useEffect(() => {
    if (nav.page !== 'orders') return
    const onlyConflict = nav.params?.filter === 'addressConflict'
    setConflictOnly(onlyConflict)
    // 충돌 건은 신규·배송준비 어디에나 있을 수 있으므로 전체 탭에서 모아 보여 준다
    if (onlyConflict) changeTab('all')
    else if (nav.tab && (ORDERS_TABS as string[]).includes(nav.tab)) changeTab(nav.tab as OrdersTab)
    if (nav.params?.search !== undefined) setSearch(nav.params.search)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav])

  const range = periodRange(periods[tab])
  const tabStatuses = TAB_STATUSES[tab]
  const pickedStatuses = tabStatuses ? (statuses[tab] ?? []) : []
  const lastDispatch = tab === 'shipped' && lastOnly
  const q = useIpc(
    'orders:list',
    { tab, from: range.from, to: range.to, search: search.trim(), products, statuses: pickedStatuses, ...(lastDispatch ? { lastDispatch: true } : {}) },
    { scopes: ['orders', 'packages'] }
  )
  const data = q.data && q.data.tab === tab ? q.data : undefined
  const rows = useMemo(() => (data?.rows ?? []).filter((r) => !conflictOnly || r.addressBadge === 'conflict'), [data, conflictOnly])
  const rowById = useMemo(() => new Map(rows.map((r) => [r.productOrderId, r])), [rows])
  const tableRows = useMemo<TRow[]>(() => (grouped ? buildTree(rows) : rows), [rows, grouped])
  const groupChildren = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const r of tableRows) if (r.group) m.set(r.productOrderId, r.group.children.map((c) => c.productOrderId))
    return m
  }, [tableRows])

  /** 합성 행 선택 상태를 자식에 맞춰 다시 계산 */
  const withParents = useCallback(
    (ids: Set<string>) => {
      const next = new Set(realIds(ids))
      for (const [gid, kids] of groupChildren) if (kids.length && kids.every((k) => next.has(k))) next.add(gid)
      return next
    },
    [groupChildren]
  )

  // 데이터가 새로 오면 선택 정리 — 신규 탭은 기본 전체 선택(해제한 행은 유지)
  useEffect(() => {
    if (!data) return
    const ids = data.rows.map((r) => r.productOrderId)
    if (data.tab === 'new') {
      setSelected(withParents(new Set(ids.filter((id) => !uncheckedRef.current.has(id)))))
    } else {
      const alive = new Set(ids)
      setSelected((prev) => withParents(new Set(realIds(prev).filter((id) => alive.has(id)))))
    }
  }, [data, withParents])

  const onSelectedChange = (next: Set<string>) => {
    // 합성 행을 켜고 끄면 자식 전체를 함께
    const out = new Set(realIds(next))
    for (const [gid, kids] of groupChildren) {
      const was = selected.has(gid)
      const now = next.has(gid)
      if (was !== now) kids.forEach((k) => (now ? out.add(k) : out.delete(k)))
    }
    const normalized = withParents(out)
    setSelected(normalized)
    if (tab === 'new') uncheckedRef.current = new Set(rows.map((r) => r.productOrderId).filter((id) => !normalized.has(id)))
  }

  function changeTab(t: OrdersTab) {
    if (t === tab) return
    uncheckedRef.current = new Set()
    setSelected(new Set())
    setExpanded(new Set())
    setTab(t)
  }

  const selIds = useMemo(() => realIds(selected).filter((id) => rowById.has(id)), [selected, rowById])
  const selRows = useMemo(() => selIds.map((id) => rowById.get(id)!), [selIds, rowById])
  const totals = useMemo(
    () => ({
      qty: selRows.reduce((s, r) => s + r.quantity, 0),
      pay: selRows.reduce((s, r) => s + r.paymentAmount, 0),
      settle: selRows.reduce((s, r) => s + r.settle, 0),
      est: selRows.some((r) => r.feeEstimated)
    }),
    [selRows]
  )

  const counts = {
    new: data?.counts.new ?? badges.newOrders,
    ready: data?.counts.ready ?? badges.readyToShip,
    cancel: data?.counts.cancel ?? badges.cancelRequests
  }

  // ── 결과 알림 ──
  const reportOutcome = (label: string, out: ActionOutcomeDto) => {
    const ok = out.results.filter((r) => r.result === 'success').length
    const fail = out.results.filter((r) => r.result === 'fail').length
    const ex = out.results.filter((r) => r.result === 'excluded').length
    const parts = [`성공 ${ok}건`, fail ? `실패 ${fail}건` : '', ex ? `제외 ${ex}건` : ''].filter(Boolean).join(' · ')
    toast({
      level: fail ? (ok ? 'warn' : 'error') : 'success',
      title: `${label} ${fail ? '일부 실패' : '완료'}`,
      message: parts,
      action: fail || ex ? { label: '처리 내역 보기', navigate: { page: 'jobs' } } : undefined
    })
  }
  const reportError = (label: string, e: unknown) =>
    toast({ level: 'error', title: `${label} 실패`, message: errorMessage(e), action: { label: '처리 내역 보기', navigate: { page: 'jobs' } } })

  const run = async (key: string, fn: () => Promise<void>) => {
    if (busy) return
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  // ── 동작 ──
  const doSync = () =>
    run('sync', async () => {
      try {
        const r = await api('sync:run', { reason: 'manual' })
        if (r.error && settings?.testMode?.naverLock) toast({ level: 'warn', title: '테스트 모드', message: r.error })
        else if (r.error) toast({ level: 'error', title: '주문 가져오기 실패', message: r.error, action: { label: '처리 내역 보기', navigate: { page: 'jobs' } } })
        else toast({ level: 'success', message: `주문을 가져왔습니다. 새 주문 ${r.newOrders}건 · 취소요청 ${r.newCancelRequests}건 · 변경 ${r.changed}건` })
      } catch (e) {
        reportError('주문 가져오기', e)
      }
      await q.reload()
    })

  const needSelection = (what: string) => {
    toast({ level: 'warn', message: `${what}할 주문을 선택해 주세요.` })
  }

  const doConfirm = () =>
    run('confirm', async () => {
      if (!selIds.length) return needSelection('발주확인')
      const p = await api('orders:prepareAction', { action: 'confirm', productOrderIds: selIds })
      if (!p.eligible.length) {
        await dialog.alert({ title: '발주확인', message: '선택한 주문 중 발주확인할 수 있는 신규 주문이 없습니다.' })
        return
      }
      const ok = await dialog.confirm({
        title: '발주확인',
        message: '체크한 주문만 발주확인합니다. 체크를 해제한 주문은 신규 탭에 결제완료 상태로 남습니다.',
        details: (
          <CountTable
            rows={[
              { label: '발주확인', value: `${p.eligible.length}건 (주문 ${p.orderCount}개)`, tone: 'green' },
              { label: '남겨둘 주문', value: `${p.remainingNew}건` },
              ...(p.excluded.length ? [{ label: '제외 (신규 주문 아님)', value: `${p.excluded.length}건`, tone: 'muted' as const }] : [])
            ]}
          />
        ),
        okLabel: `발주확인 ${p.eligible.length}건`
      })
      if (!ok) return
      let out: ActionOutcomeDto
      try {
        out = await api('naver:confirm', { productOrderIds: p.eligible })
      } catch (e) {
        reportError('발주확인', e)
        await q.reload()
        return
      }
      await q.reload()
      const success = out.results.filter((r) => r.result === 'success').length
      const fail = out.results.filter((r) => r.result === 'fail').length
      const ex = out.results.filter((r) => r.result === 'excluded').length
      // 하나도 성공하지 못하면 신규 탭에 그대로 두고 알림만 띄운다
      if (!success) return reportOutcome('발주확인', out)
      await dialog.alert({
        title: fail ? '발주확인 일부 완료' : '발주확인 완료',
        message: fail
          ? `${success}건을 발주확인했고 ${fail}건은 실패했습니다. 실패한 주문은 신규 탭에 남아 있으며, 처리 내역에서 사유를 볼 수 있습니다.`
          : `${success}건을 발주확인했습니다. 확인을 누르면 배송준비 화면으로 이동합니다.`,
        details: (
          <CountTable
            rows={[
              { label: '발주확인 완료', value: `${success}건`, tone: 'green' },
              ...(fail ? [{ label: '실패', value: `${fail}건`, tone: 'red' as const }] : []),
              ...(ex ? [{ label: '제외', value: `${ex}건`, tone: 'muted' as const }] : [])
            ]}
          />
        ),
        okLabel: '배송준비로 이동'
      })
      changeTab('ready')
    })

  const openDelay = () =>
    run('delay-prep', async () => {
      if (!selIds.length) return needSelection('발송지연 처리')
      const p = await api('orders:prepareAction', { action: 'delay', productOrderIds: selIds })
      if (!p.eligible.length) {
        await dialog.alert({ title: '발송지연 처리', message: '선택한 주문 중 발송지연 처리할 수 있는 발송 전 주문이 없습니다.' })
        return
      }
      setDelayPrep(p)
    })

  const submitDelay = async (v: DelayInput) => {
    if (!delayPrep) return
    try {
      reportOutcome('발송지연 처리', await api('naver:delay', { productOrderIds: delayPrep.eligible, ...v }))
      setDelayPrep(null)
    } catch (e) {
      reportError('발송지연 처리', e)
    }
    await q.reload()
  }

  const doCancelApprove = () =>
    run('cancel', async () => {
      if (!selIds.length) return needSelection('취소 승인')
      const p = await api('orders:prepareAction', { action: 'cancelApprove', productOrderIds: selIds })
      if (!p.eligible.length) {
        await dialog.alert({ title: '취소 승인', message: '선택한 주문 중 취소요청 상태인 주문이 없습니다.' })
        return
      }
      const ok = await dialog.confirm({
        title: '선택 취소 승인',
        message: '승인하면 네이버에서 취소가 확정되고 구매자에게 환불됩니다. 승인한 뒤에는 되돌릴 수 없습니다.',
        details: (
          <CountTable
            rows={[
              { label: '환불 대상', value: `${p.eligible.length}건 (주문 ${p.orderCount}개)`, tone: 'red' },
              { label: '환불 금액 (결제금액 합계)', value: `${won(p.amount)}원`, tone: 'red' },
              ...(p.excluded.length ? [{ label: '제외 (취소요청 아님)', value: `${p.excluded.length}건`, tone: 'muted' as const }] : [])
            ]}
          />
        ),
        okLabel: `취소 승인 ${p.eligible.length}건`,
        danger: true
      })
      if (!ok) return
      try {
        reportOutcome('취소 승인', await api('naver:approveCancel', { productOrderIds: p.eligible }))
      } catch (e) {
        reportError('취소 승인', e)
      }
      await q.reload()
    })

  /** 출력 대상 — 고른 주문 / 없으면 배송준비 탭 전체·발송완료 탭은 '최종 발송건만'일 때 그 목록 전체 */
  const canPrintAll = tab === 'ready' || lastDispatch
  const printIds = () => (selIds.length ? selIds : canPrintAll ? rows.map((r) => r.productOrderId) : [])
  const printTitle = (what: string, extra = '') =>
    selIds.length
      ? `고른 주문으로 ${what}를 출력합니다${extra}`
      : tab === 'ready'
        ? `배송준비 주문 전체로 ${what}를 출력합니다${extra}`
        : lastDispatch
          ? `최종 발송건 전체로 ${what}를 출력합니다${extra}`
          : `출력할 주문을 고르거나 '최종 발송건만'을 켜 주세요`

  const doPicking = () =>
    run('picking', async () => {
      const ids = printIds()
      if (!ids.length) {
        toast({ level: 'warn', message: '피킹 리스트에 넣을 주문이 없습니다.' })
        return
      }
      try {
        const r = await api('orders:printPicking', { productOrderIds: ids })
        if (!r.opened) toast({ level: 'warn', message: `출력할 주문이 없습니다.${r.excludedCancel ? ` (취소요청 ${r.excludedCancel}건 제외)` : ''}` })
        else if (r.excludedCancel) toast({ level: 'info', message: `취소요청 ${r.excludedCancel}건은 피킹 리스트에서 제외했습니다.` })
      } catch (e) {
        reportError('피킹 리스트 출력', e)
      }
    })

  /** 주문 내역서 — 포장 1개당 1장 */
  const doOrderSheet = () =>
    run('orderSheet', async () => {
      const ids = printIds()
      if (!ids.length) {
        toast({ level: 'warn', message: '주문 내역서를 출력할 주문을 골라 주세요.' })
        return
      }
      try {
        const r = await api('orders:printOrderSheet', { productOrderIds: ids })
        if (!r.opened) toast({ level: 'warn', message: `출력할 주문이 없습니다.${r.excludedCancel ? ` (취소요청 ${r.excludedCancel}건 제외)` : ''}` })
        else if (r.excludedCancel) toast({ level: 'info', message: `취소요청이 있는 ${r.excludedCancel}건은 주문 내역서에서 제외했습니다.` })
      } catch (e) {
        reportError('주문 내역서 출력', e)
      }
    })

  const doExport = () =>
    run('excel', async () => {
      try {
        await tableRef.current?.exportExcel('주문목록', TAB_LABEL[tab])
      } catch (e) {
        reportError('엑셀 저장', e)
      }
    })

  const toInvoice = () => navigate({ page: 'invoiceCreate', params: selIds.length ? { productOrderIds: selIds.join(',') } : undefined })

  // ── 우클릭·더블클릭 ──
  const orderPendingIds = (orderId: string) => rows.filter((r) => r.orderId === orderId && isPending(r)).map((r) => r.productOrderId)
  const orderConflictIds = (orderId: string) => rows.filter((r) => r.orderId === orderId && r.addressBadge === 'conflict').map((r) => r.productOrderId)
  const representative = (r: TRow): OrderRow => (r.group ? r.group.children[0] : r)

  const copy = async (text: string, label: string) => {
    try {
      await copyText(text)
      toast({ level: 'success', message: `${label}를 복사했습니다.` })
    } catch (e) {
      reportError('복사', e)
    }
  }

  const openRowMenu = (row: TRow, e: React.MouseEvent) => {
    const r = representative(row)
    const pending = orderPendingIds(r.orderId)
    const conflicts = orderConflictIds(r.orderId)
    const pkgRow = row.group ? row.group.children.find((c) => c.packageNo) : r.packageNo ? r : undefined
    const sellerUrl = isPending(r) ? SELLER_CENTER_URLS.delivery : r.uiStatus === 'CANCEL_REQ' ? SELLER_CENTER_URLS.cancel : SELLER_CENTER_URLS.home
    const items: MenuEntry[] = [
      { label: '주문 상세', icon: <FileText size={14} />, hint: '더블클릭', onClick: () => setDetailId(r.productOrderId) },
      {
        label: '배송지 변경',
        icon: <MapPin size={14} />,
        disabled: !pending.length || r.piiDeleted,
        hint: pending.length ? undefined : '발송 전 주문만',
        onClick: () => setAddrIds(pending)
      },
      ...(conflicts.length ? [{ label: '주소 확인 필요 해결', icon: <MapPin size={14} />, onClick: () => setConflictIds(conflicts) } as MenuEntry] : []),
      ...(pkgRow ? [{ label: '송장번호 변경', icon: <Truck size={14} />, onClick: () => setTrackingFor(pkgRow.productOrderId) } as MenuEntry] : []),
      'sep',
      { label: '주문번호 복사', icon: <Copy size={14} />, onClick: () => void copy(r.orderId, '주문번호') },
      ...(row.group ? [] : [{ label: '상품주문번호 복사', icon: <Copy size={14} />, onClick: () => void copy(r.productOrderId, '상품주문번호') } as MenuEntry]),
      'sep',
      { label: '스마트스토어센터 열기', icon: <ExternalLink size={14} />, onClick: () => void api('app:openExternal', sellerUrl) }
    ]
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  const columns = useMemo(
    () =>
      buildColumns(
        tab,
        {
          onAddressBadge: (r) => {
            const ids = r.group ? r.group.children.filter((c) => c.addressBadge === 'conflict').map((c) => c.productOrderId) : [r.productOrderId]
            setConflictIds(ids)
          }
        },
        grouped
      ),
    [tab, grouped]
  )

  const tableId = tab === 'cancel' ? 'orders.cancel' : tab === 'shipped' ? 'orders.shipped' : 'orders'
  const syncing = busy === 'sync' || !!sync?.running
  const dateLabel = tab === 'shipped' ? '발송일' : '결제일'

  return (
    <div className="page ord-page">
      <TabBar>
        <Tabs
          value={tab}
          onChange={changeTab}
          tabs={[
            { id: 'new', label: TAB_LABEL.new, count: counts.new, tone: 'blue' },
            { id: 'ready', label: TAB_LABEL.ready, count: counts.ready },
            { id: 'cancel', label: TAB_LABEL.cancel, count: counts.cancel, tone: 'red' },
            { id: 'shipped', label: TAB_LABEL.shipped },
            { id: 'all', label: TAB_LABEL.all }
          ]}
        />
        <span className="spacer" />
        <span className="inline">
          <Checkbox
            checked={grouped}
            onChange={(v) => {
              setGrouped(v)
              setExpanded(new Set())
            }}
            title="같은 주문번호의 상품을 한 줄로 접어 보여줍니다"
          >
            <ListChecks size={14} /> 주문번호로 묶기
          </Checkbox>
          <button className="btn sm" onClick={() => void doExport()} disabled={!!busy || !rows.length}>
            <Download size={14} /> 엑셀 저장
          </button>
        </span>
      </TabBar>

      <Toolbar>
        {tab === 'shipped' && (
          <Checkbox
            checked={lastOnly}
            onChange={(v) => {
              setLastOnly(v)
              setSelected(new Set())
            }}
            disabled={!data?.lastDispatch && !lastOnly}
            title={
              data?.lastDispatch
                ? `마지막 발송처리(처리 내역 #${data.lastDispatch.jobId}, ${fmtDateTime(data.lastDispatch.at)})에서 발송된 주문만 봅니다. 켜면 기간 조건은 쓰지 않습니다.`
                : '발송처리한 기록이 없습니다'
            }
          >
            최종 발송건만
            {data?.lastDispatch && <span className="faint ord-last-info">{fmtDateTime(data.lastDispatch.at)} · {data.lastDispatch.count.toLocaleString('ko-KR')}건</span>}
          </Checkbox>
        )}
        {!lastDispatch && <PeriodFilter label={dateLabel} value={periods[tab]} onChange={(v) => setPeriods((p) => ({ ...p, [tab]: v }))} />}
        <SearchInput value={search} onChange={setSearch} placeholder="주문자·수취인·연락처 끝 4자리·상품·주문번호" width={250} />
        <ProductFilter value={products} onChange={setProducts} />
        {tabStatuses && (
          <MultiSelect<OrderUiStatus>
            label="상태"
            options={tabStatuses.map((s) => ({ value: s, label: ORDER_UI_STATUS_LABEL[s], count: data?.statusCounts[s] ?? 0 }))}
            value={pickedStatuses}
            onChange={(v) => setStatuses((p) => ({ ...p, [tab]: v }))}
            width={150}
            popoverWidth={200}
          />
        )}
        <span className="sep" />
        <button className="btn" onClick={() => void doSync()} disabled={syncing}>
          <RefreshCw size={14} className={syncing ? 'ord-spin' : ''} /> 주문 가져오기
        </button>
        {tab === 'new' && (
          <button className="btn primary" onClick={() => void doConfirm()} disabled={!!busy || !selIds.length}>
            <CheckCheck size={14} /> 발주확인{selIds.length ? ` ${selIds.length}` : ''}
          </button>
        )}
        {(tab === 'new' || tab === 'ready') && (
          <button className="btn" onClick={() => void openDelay()} disabled={!!busy || !selIds.length} title="발송지연 처리">
            <Clock size={14} /> <span className="lbl-c">발송지연 처리</span>
          </button>
        )}
        {tab === 'ready' && (
          <button className="btn primary" onClick={toInvoice} disabled={!rows.length}>
            <Send size={14} /> 송장 만들기로 보내기
          </button>
        )}
        {tab === 'cancel' && (
          <>
            <button className="btn danger" onClick={() => void doCancelApprove()} disabled={!!busy || !selIds.length}>
              <Ban size={14} /> 선택 취소 승인
            </button>
            <button className="btn" onClick={() => void api('app:openExternal', SELLER_CENTER_URLS.cancel)}>
              <ExternalLink size={14} /> 스마트스토어센터에서 처리
            </button>
          </>
        )}
        {(tab === 'ready' || tab === 'shipped') && (
          <>
            <button className="btn" onClick={() => void doPicking()} disabled={!!busy || !rows.length || (!selIds.length && !canPrintAll)} title={printTitle('피킹 리스트')}>
              <Printer size={14} /> <span className="lbl-c">피킹 리스트</span>
            </button>
            <button className="btn" onClick={() => void doOrderSheet()} disabled={!!busy || !rows.length || (!selIds.length && !canPrintAll)} title={printTitle('주문 내역서', ' (포장 1개당 1장)')}>
              <FileText size={14} /> <span className="lbl-c">주문 내역서</span>
            </button>
          </>
        )}
      </Toolbar>

      {conflictOnly && (
        <div className="banner orange">
          주소 확인 필요 주문만 보고 있습니다. 행을 우클릭해 사용할 주소를 고르세요.
          <span className="spacer" />
          <button className="btn sm" onClick={() => setConflictOnly(false)}>
            전체 보기
          </button>
        </div>
      )}
      {q.error && <div className="banner red">주문 목록을 불러오지 못했습니다: {q.error}</div>}

      <div className="page-content flush">
        <DataTable<TRow>
          key={`${tab}:${grouped ? 1 : 0}`}
          ref={tableRef}
          tableId={tableId}
          columns={columns}
          rows={tableRows}
          getRowId={(r) => r.productOrderId}
          selectable
          selected={selected}
          onSelectedChange={onSelectedChange}
          rowClassName={(r) => (r.uiStatus === 'CANCEL_REQ' || r.group?.children.some((c) => c.uiStatus === 'CANCEL_REQ') ? 'row-danger' : undefined)}
          groupKey={(r) => r.orderId}
          getSubRows={grouped ? (r) => r.group?.children : undefined}
          expanded={expanded}
          onExpandedChange={setExpanded}
          defaultSort={DEFAULT_SORT[tab]}
          onRowDoubleClick={(r) => setDetailId(representative(r).productOrderId)}
          onRowContextMenu={(r, e) => openRowMenu(r, e)}
          loading={q.loading}
          emptyText={emptyText(tab, !!(search.trim() || products.length || pickedStatuses.length || periods[tab].preset !== DEFAULT_PERIODS[tab].preset))}
        />
      </div>

      <StatusBar>
        <span>
          선택 <b>{selIds.length.toLocaleString()}</b>건
          {rows.length > 0 && <span className="faint"> / {rows.length.toLocaleString()}건</span>}
        </span>
        <span>
          수량 합계 <b>{totals.qty.toLocaleString()}</b>
        </span>
        <span>
          결제금액 합계 <b>{won(totals.pay)}</b>원
        </span>
        <span>
          정산예정 합계 <b>{won(totals.settle)}</b>원{totals.est && <span className="est">추정</span>}
        </span>
      </StatusBar>

      <ContextMenu state={menu} onClose={() => setMenu(null)} />
      <OrderDetailDialog open={!!detailId} productOrderId={detailId} onClose={() => setDetailId(null)} />
      <AddressChangeDialog
        open={!!addrIds}
        productOrderIds={addrIds ?? []}
        onClose={(changed) => {
          setAddrIds(null)
          if (changed) void q.reload()
        }}
      />
      <AddressConflictDialog
        open={!!conflictIds}
        productOrderIds={conflictIds ?? []}
        onClose={(changed) => {
          setConflictIds(null)
          if (changed) void q.reload()
        }}
      />
      <TrackingChangeDialog open={!!trackingFor} productOrderId={trackingFor} onClose={() => setTrackingFor(null)} />
      <DelayDialog open={!!delayPrep} prep={delayPrep} onCancel={() => setDelayPrep(null)} onSubmit={submitDelay} />
    </div>
  )
}

function emptyText(tab: OrdersTab, filtered: boolean): string {
  if (filtered) return '조건에 맞는 주문이 없습니다. 기간·검색어·상품·상태 선택을 바꿔 보세요.'
  switch (tab) {
    case 'new':
      return '새로 들어온 주문이 없습니다. ‘주문 가져오기’로 최신 주문을 확인할 수 있습니다.'
    case 'ready':
      return '발송을 기다리는 주문이 없습니다.'
    case 'cancel':
      return '처리할 취소요청이 없습니다.'
    case 'shipped':
      return '이 기간에 발송한 주문이 없습니다.'
    default:
      return '표시할 주문이 없습니다.'
  }
}
