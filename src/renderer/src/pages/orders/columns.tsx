// 주문 표 열 구성 (4장 열 구성 26개) — 탭별 전용 열 포함
import { Boxes } from 'lucide-react'
import { MoneyCell, type Column } from '@/components/DataTable'
import { fmtDate, fmtDateTime, won } from '@shared/format'
import type { OrderRow, OrdersTab } from '@shared/ipc/orders'
import { AddressBadgeView, ADDRESS_BADGE_LABEL, addressText, claimText, DelayBadge, LEVEL_LABEL, StatusBadge, statusLabel } from './common'

/** 표 행 — 주문번호로 묶기를 켜면 주문 단위 합성 행(group)이 위에 붙는다 */
export interface TRow extends OrderRow {
  group?: { count: number; children: TRow[]; statuses: OrderRow[] }
}

/** 합성 행(주문 단위) id 앞머리 */
export const GROUP_PREFIX = 'G:'

/** 주문번호로 묶기 — 상품주문이 2건 이상인 주문만 합성 행 아래로 접는다 */
/** 묶음 행이면 첫 상품주문, 아니면 그 행 (상세·우클릭 메뉴 기준) */
export function representative(r: TRow): OrderRow {
  return r.group ? r.group.children[0] : r
}

export function buildTree(rows: OrderRow[]): TRow[] {
  const byOrder = new Map<string, OrderRow[]>()
  for (const r of rows) {
    const list = byOrder.get(r.orderId)
    if (list) list.push(r)
    else byOrder.set(r.orderId, [r])
  }
  const out: TRow[] = []
  for (const list of byOrder.values()) {
    if (list.length === 1) {
      out.push(list[0])
      continue
    }
    const first = list[0]
    const statuses = [...new Map(list.map((r) => [`${r.uiStatus}:${r.claimStatus ?? ''}`, r])).values()]
    const sum = (f: (r: OrderRow) => number) => list.reduce((s, r) => s + f(r), 0)
    const dues = list.map((r) => r.delayDueAt ?? r.dispatchDueAt).filter((x): x is string => !!x).sort()
    out.push({
      ...first,
      productOrderId: `${GROUP_PREFIX}${first.orderId}`,
      uiStatus: list.some((r) => r.uiStatus === 'CANCEL_REQ') ? 'CANCEL_REQ' : first.uiStatus,
      dispatchDueAt: dues[0] ?? null,
      delayDueAt: null,
      overdue: list.some((r) => r.overdue),
      quantity: sum((r) => r.quantity),
      productAmount: sum((r) => r.productAmount),
      discountAmount: sum((r) => r.discountAmount),
      paymentAmount: sum((r) => r.paymentAmount),
      fee: sum((r) => r.fee),
      feeEstimated: list.some((r) => r.feeEstimated),
      settle: sum((r) => r.settle),
      bundleWith: [...new Set(list.flatMap((r) => r.bundleWith))],
      addressBadge: list.find((r) => r.addressBadge === 'conflict')?.addressBadge ?? first.addressBadge,
      group: { count: list.length, children: list, statuses }
    })
  }
  return out
}

export interface ColumnHandlers {
  onAddressBadge: (row: TRow) => void
}

const due = (r: OrderRow) => r.delayDueAt ?? r.dispatchDueAt

/** 배송비는 주문(그룹)의 첫 행에만 */
export function deliveryFeeOf(r: TRow, depth = 0): number | null {
  if (r.group) return r.orderDeliveryFee
  if (depth > 0) return null
  return r.isOrderFirst ? r.orderDeliveryFee : null
}

export function buildColumns(tab: OrdersTab, h: ColumnHandlers, grouped: boolean, opts: { tracking?: boolean } = {}): Column<TRow>[] {
  const cols: Column<TRow>[] = [
    {
      id: 'status',
      header: '상태',
      width: 150,
      alwaysVisible: true,
      value: (r) => statusLabel(r),
      cell: (r) =>
        r.group && r.group.statuses.length > 1 ? (
          <span className="inline ord-cell-badges">
            {r.group.statuses.map((s) => (
              <StatusBadge key={`${s.uiStatus}:${s.claimStatus}`} row={s} />
            ))}
          </span>
        ) : (
          <span className="inline ord-cell-badges">
            <StatusBadge row={r} />
            <DelayBadge row={r} />
          </span>
        )
    },
    { id: 'paymentAt', header: '결제일시', width: 128, value: (r) => r.paymentAt, cell: (r) => fmtDateTime(r.paymentAt), exportValue: (r) => fmtDateTime(r.paymentAt) },
    {
      id: 'dispatchDue',
      header: '발송기한',
      width: 96,
      value: (r) => due(r),
      cell: (r) => <span className={r.overdue ? 'text-danger ord-strong' : ''} title={r.overdue ? '발송기한이 지났습니다.' : r.delayDueAt ? '발송지연 처리한 예정일입니다.' : undefined}>{fmtDate(due(r))}</span>,
      exportValue: (r) => fmtDate(due(r))
    },
    { id: 'orderId', header: '주문번호', width: 150, value: (r) => r.orderId, cell: (r) => (r.group ? <b>{r.orderId}</b> : r.orderId) },
    { id: 'productOrderId', header: '상품주문번호', width: 150, defaultHidden: true, value: (r) => (r.group ? '' : r.productOrderId) },
    { id: 'orderer', header: '주문자', width: 84, value: (r) => r.ordererName },
    {
      id: 'receiver',
      header: '수취인',
      width: 92,
      value: (r) => r.receiverName,
      cell: (r) => (
        <span className="inline ord-receiver">
          {r.receiverName ?? (r.piiDeleted ? <span className="faint">삭제됨</span> : '')}
          {r.receiverDiffers && <span className="ord-dot" title="주문자와 다른 수취인" aria-label="주문자와 다른 수취인" />}
        </span>
      )
    },
    { id: 'tel', header: '연락처', width: 122, value: (r) => r.receiverTel1 },
    {
      id: 'address',
      header: '주소',
      width: 280,
      ellipsis: true,
      value: (r) => addressText(r),
      exportValue: (r) => addressText(r) + (r.addressBadge ? ` [${ADDRESS_BADGE_LABEL[r.addressBadge]}]` : ''),
      cell: (r) => (
        <>
          {r.addressBadge && (
            <span className="ord-addr-badge">
              <AddressBadgeView badge={r.addressBadge} onClick={r.addressBadge === 'conflict' ? () => h.onAddressBadge(r) : undefined} />
            </span>
          )}
          {r.piiDeleted ? <span className="faint">개인정보 보관 기간이 지나 삭제되었습니다.</span> : addressText(r)}
        </>
      )
    },
    { id: 'zip', header: '우편번호', width: 72, defaultHidden: true, value: (r) => r.zip },
    {
      id: 'product',
      header: '상품',
      width: 220,
      ellipsis: true,
      value: (r) => (r.group ? `${r.group.children[0]?.productName ?? ''}${r.group.count > 1 ? ` 외 ${r.group.count - 1}건` : ''}` : r.productName)
    },
    { id: 'option', header: '옵션', width: 170, ellipsis: true, value: (r) => (r.group ? '' : r.optionName) },
    { id: 'level', header: '구분', width: 70, value: (r) => (r.group ? '' : r.itemLevel ? LEVEL_LABEL[r.itemLevel] : '') },
    { id: 'quantity', header: '수량', width: 56, align: 'right', value: (r) => r.quantity, exportType: 'number' },
    { id: 'productAmount', header: '상품금액', width: 92, align: 'right', defaultHidden: true, value: (r) => r.productAmount, cell: (r) => won(r.productAmount), exportType: 'number' },
    { id: 'discount', header: '할인', width: 80, align: 'right', defaultHidden: true, value: (r) => r.discountAmount, cell: (r) => (r.discountAmount ? won(r.discountAmount) : <span className="faint">0</span>), exportType: 'number' },
    { id: 'payment', header: '결제금액', width: 96, align: 'right', value: (r) => r.paymentAmount, cell: (r) => (r.group ? <b>{won(r.paymentAmount)}</b> : won(r.paymentAmount)), exportType: 'number' },
    {
      id: 'deliveryFee',
      header: '배송비',
      width: 76,
      align: 'right',
      value: (r) => deliveryFeeOf(r) ?? undefined,
      cell: (r, ctx) => {
        const v = deliveryFeeOf(r, grouped ? ctx.depth : 0)
        return v === null ? null : v === 0 ? <span className="faint">무료</span> : won(v)
      },
      exportValue: (r) => deliveryFeeOf(r) ?? '',
      exportType: 'number'
    },
    {
      id: 'fee',
      header: '수수료',
      width: 104,
      align: 'right',
      defaultHidden: true,
      value: (r) => r.fee,
      cell: (r) => <MoneyCell value={r.fee} estimated={r.feeEstimated} />,
      exportValue: (r) => r.fee,
      exportType: 'number'
    },
    { id: 'settle', header: '정산예정', width: 96, align: 'right', defaultHidden: true, value: (r) => r.settle, cell: (r) => won(r.settle), exportType: 'number' },
    { id: 'memo', header: '배송메시지', width: 160, ellipsis: true, value: (r) => r.deliveryMemo },
    {
      id: 'bundle',
      header: '합포장 후보',
      title: '합포장 후보',
      width: 92,
      align: 'center',
      value: (r) => r.bundleWith.length || undefined,
      cell: (r) =>
        r.bundleWith.length > 0 ? (
          <span className="ord-bundle" title={`같은 수취인·연락처·주소의 다른 미발송 주문\n${r.bundleWith.join('\n')}`}>
            <Boxes size={14} /> {r.bundleWith.length}
          </span>
        ) : null,
      exportValue: (r) => (r.bundleWith.length ? r.bundleWith.join(', ') : '')
    }
  ]
  if (tab === 'cancel') {
    cols.push({ id: 'claim', header: '클레임', width: 280, ellipsis: true, value: (r) => claimText(r), cell: (r) => <span className="text-danger">{claimText(r)}</span> })
  }
  if (tab === 'shipped' || opts.tracking) {
    cols.push(
      {
        id: 'tracking',
        header: '택배사·송장번호',
        width: 190,
        value: (r) => [r.carrierLabel, r.trackingNo].filter(Boolean).join(' '),
        cell: (r) =>
          r.trackingNo ? (
            <span className="inline">
              <span className="muted">{r.carrierLabel}</span>
              {r.trackingNo}
            </span>
          ) : (
            <span className="faint">–</span>
          )
      },
      { id: 'dispatchedAt', header: '발송일시', width: 128, value: (r) => r.dispatchedAt, cell: (r) => fmtDateTime(r.dispatchedAt), exportValue: (r) => fmtDateTime(r.dispatchedAt) }
    )
  }
  return cols
}

export const DEFAULT_SORT: Record<OrdersTab, { id: string; desc: boolean }[]> = {
  new: [{ id: 'paymentAt', desc: false }],
  ready: [{ id: 'dispatchDue', desc: false }],
  cancel: [],
  shipped: [{ id: 'dispatchedAt', desc: true }],
  all: [{ id: 'paymentAt', desc: true }]
}
