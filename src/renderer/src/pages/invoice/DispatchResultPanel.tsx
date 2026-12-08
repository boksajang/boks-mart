// 발송처리 결과 (6장 6단계, 11-4 화면) — 성공·실패·제외 건수와 건별 사유
import { useMemo } from 'react'
import { CircleCheck, CircleMinus, CircleX } from 'lucide-react'
import { DataTable, type Column } from '@/components/DataTable'
import { carrierLabel } from '@shared/constants'
import { fmtDateTime } from '@shared/format'
import type { DispatchGroupView, DispatchView } from '@shared/ipc/invoice'

const RESULT_LABEL: Record<DispatchGroupView['result'], string> = { success: '성공', partial: '일부 실패', fail: '실패', excluded: '제외' }
const RESULT_TONE: Record<DispatchGroupView['result'], string> = { success: 'green', partial: 'orange', fail: 'red', excluded: '' }
const ORDER: Record<DispatchGroupView['result'], number> = { fail: 0, partial: 1, excluded: 2, success: 3 }

export function groupReason(g: DispatchGroupView): string {
  const msgs = g.items.filter((i) => i.result !== 'success').map((i) => [i.code, i.message].filter(Boolean).join(' '))
  return [...new Set([g.reason, ...msgs].filter(Boolean))].join(' / ')
}

export function countResults(view: DispatchView) {
  const pkg = { success: 0, fail: 0, excluded: 0 }
  const po = { success: 0, fail: 0, excluded: 0 }
  for (const g of view.groups) {
    if (g.result === 'success') pkg.success++
    else if (g.result === 'excluded') pkg.excluded++
    else pkg.fail++
    for (const i of g.items) po[i.result]++
  }
  return { pkg, po }
}

export default function DispatchResultPanel({ view, preExcluded }: { view: DispatchView; preExcluded: number }) {
  const { pkg, po } = countResults(view)
  const rows = useMemo(() => [...view.groups].sort((a, b) => ORDER[a.result] - ORDER[b.result] || a.packageNo.localeCompare(b.packageNo)), [view])
  const carriers = [...new Set(view.groups.map((g) => g.carrier ?? view.carrier))]
  const carriersSummary = carriers.length > 1 ? `${carrierLabel(carriers[0])} 외 ${carriers.length - 1}곳` : carrierLabel(carriers[0] ?? view.carrier)
  const columns = useMemo<Column<DispatchGroupView>[]>(
    () => [
      { id: 'result', header: '결과', value: (g) => RESULT_LABEL[g.result], width: 86, cell: (g) => <span className={`badge ${RESULT_TONE[g.result]}`}>{RESULT_LABEL[g.result]}</span> },
      { id: 'packageNo', header: '포장번호', value: (g) => g.packageNo, width: 104, className: 'inv-mono' },
      { id: 'orderIds', header: '주문번호', value: (g) => g.orderIds.join(', '), width: 150, ellipsis: true, className: 'inv-mono' },
      { id: 'receiver', header: '수취인', value: (g) => g.receiverName, width: 86, ellipsis: true },
      { id: 'items', header: '표시명·옵션', value: (g) => g.items.map((i) => i.display).join(', '), width: 220, ellipsis: true },
      { id: 'carrier', header: '택배사', value: (g) => carrierLabel(g.carrier ?? view.carrier), width: 100, ellipsis: true },
      { id: 'tracking', header: '적용 송장번호', value: (g) => g.trackingNo, width: 130, className: 'inv-mono' },
      { id: 'extra', header: '추가 송장번호', value: (g) => g.extraTrackings.join(', '), width: 140, ellipsis: true, className: 'inv-mono' },
      {
        id: 'count',
        header: '상품주문',
        title: '상품주문 성공 / 전체',
        value: (g) => g.items.length,
        width: 80,
        align: 'right',
        cell: (g) => `${g.items.filter((i) => i.result === 'success').length} / ${g.items.length}`
      },
      { id: 'reason', header: '사유', value: (g) => groupReason(g), width: 320, ellipsis: true }
    ],
    [view.carrier]
  )
  return (
    <div className="upl-result">
      <div className="upl-result-cards">
        <div className="upl-card ok">
          <CircleCheck size={20} />
          <div>
            <div className="upl-card-num">{pkg.success.toLocaleString()}</div>
            <div className="upl-card-label">성공 · 상품주문 {po.success}건</div>
          </div>
        </div>
        <div className={`upl-card ${pkg.fail ? 'fail' : ''}`}>
          <CircleX size={20} />
          <div>
            <div className="upl-card-num">{pkg.fail.toLocaleString()}</div>
            <div className="upl-card-label">실패 · 상품주문 {po.fail}건</div>
          </div>
        </div>
        <div className="upl-card">
          <CircleMinus size={20} />
          <div>
            <div className="upl-card-num">{(pkg.excluded + preExcluded).toLocaleString()}</div>
            <div className="upl-card-label">
              제외 · 재확인 중 {view.excludedOnRecheck}건{preExcluded ? ` · 미리보기 ${preExcluded}건` : ''}
            </div>
          </div>
        </div>
        <div className="upl-result-meta">
          <span>{fmtDateTime(view.processedAt)}</span>
          <span>{carriersSummary}</span>
          <span>처리 내역 #{view.jobId}</span>
        </div>
      </div>
      <DataTable<DispatchGroupView>
        tableId="invoiceDispatchResult"
        columns={columns}
        rows={rows}
        getRowId={(g) => g.packageNo}
        rowClassName={(g) => (g.result === 'fail' ? 'row-danger' : g.result === 'partial' ? 'row-warn' : g.result === 'excluded' ? 'row-muted' : undefined)}
        emptyText="발송처리한 포장이 없습니다."
      />
    </div>
  )
}
