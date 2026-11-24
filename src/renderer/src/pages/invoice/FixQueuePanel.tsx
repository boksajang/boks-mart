// 네이버 송장 수정 대기 목록 (6-1) — 커머스API에 송장 수정이 없어 스마트스토어센터에서 직접 고친다
import { useMemo, useState } from 'react'
import { CheckCheck, ExternalLink, Ticket } from 'lucide-react'
import { Toolbar, StatusBar } from '@/components/Layout'
import { DataTable, type Column } from '@/components/DataTable'
import { Checkbox } from '@/components/Inputs'
import { useToast } from '@/components/Toast'
import { useIpc } from '@/hooks/useIpc'
import { api } from '@/lib/api'
import { SELLER_CENTER_URLS } from '@shared/constants'
import { fmtDateTime } from '@shared/format'
import type { FixRow } from '@shared/ipc/invoice'
import { CopyButton, useErrorToast } from './cells'
import TrackingChangeDialog from './TrackingChangeDialog'

export default function FixQueuePanel() {
  const toast = useToast()
  const errorToast = useErrorToast()
  const [includeDone, setIncludeDone] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [editPo, setEditPo] = useState<string | null>(null)
  const q = useIpc('invoice:fixList', { includeDone }, { scopes: ['trackingFix', 'orders', 'packages'] })
  const rows = useMemo(() => q.data ?? [], [q.data])
  const pending = rows.filter((r) => !r.doneAt)
  const needNumber = pending.filter((r) => !r.newTracking).length

  const openCenter = () => void api('app:openExternal', SELLER_CENTER_URLS.delivery).catch((e) => errorToast(e))
  const setDone = async (ids: number[], done: boolean) => {
    if (!ids.length) return
    try {
      const r = await api('invoice:fixDone', { ids, done })
      if (r.updated) toast({ level: 'success', message: done ? `${r.updated}건을 수정 완료로 표시했습니다.` : `${r.updated}건을 다시 대기로 돌렸습니다.` })
      setSelected(new Set())
    } catch (e) {
      errorToast(e)
    }
  }

  const columns = useMemo<Column<FixRow>[]>(
    () => [
      {
        id: 'po',
        header: '상품주문번호',
        value: (r) => r.productOrderId,
        width: 190,
        alwaysVisible: true,
        interactive: true,
        cell: (r) => (
          <span className="inline inv-mono">
            {r.productOrderId}
            <CopyButton text={r.productOrderId} label="상품주문번호 복사" />
          </span>
        )
      },
      { id: 'receiver', header: '수취인', value: (r) => r.receiverName, width: 90, ellipsis: true },
      { id: 'packageNo', header: '포장번호', value: (r) => r.packageNo ?? '', width: 104, className: 'inv-mono' },
      { id: 'carrier', header: '택배사', value: (r) => r.carrierLabel, width: 90 },
      { id: 'old', header: '기존 송장번호', title: '기존 송장번호 (네이버 등록)', value: (r) => r.oldTracking ?? '', width: 136, className: 'inv-mono' },
      {
        id: 'new',
        header: '새 송장번호',
        value: (r) => r.newTracking,
        width: 190,
        interactive: true,
        cell: (r) =>
          r.newTracking ? (
            <span className="inline inv-mono">
              {r.newTracking}
              <CopyButton text={r.newTracking} label="새 송장번호 복사" />
              {!r.doneAt && (
                <button className="copy-btn" title="새 번호 바꾸기" aria-label="새 번호 바꾸기" onClick={() => setEditPo(r.productOrderId)}>
                  <Ticket size={13} />
                </button>
              )}
            </span>
          ) : (
            <span className="inline">
              <span className="badge orange">새 번호 입력 필요</span>
              {!r.doneAt && (
                <button className="btn sm" onClick={() => setEditPo(r.productOrderId)}>
                  입력
                </button>
              )}
            </span>
          )
      },
      { id: 'status', header: '상태', value: (r) => r.statusLabel, width: 76, cell: (r) => <span className="badge">{r.statusLabel || '–'}</span> },
      { id: 'reason', header: '사유', value: (r) => r.reason ?? '', width: 160, ellipsis: true },
      { id: 'created', header: '등록', value: (r) => r.createdAt, width: 120, cell: (r) => fmtDateTime(r.createdAt) },
      {
        id: 'action',
        header: '처리',
        width: 210,
        interactive: true,
        noExport: true,
        cell: (r) => (
          <span className="inline">
            <button className="btn sm" onClick={openCenter} title="스마트스토어센터 발송관리 열기">
              <ExternalLink size={13} /> 센터 열기
            </button>
            <Checkbox checked={!!r.doneAt} onChange={(v) => void setDone([r.id], v)} disabled={!r.doneAt && !r.newTracking} title={!r.newTracking ? '새 송장번호를 먼저 입력하세요' : undefined}>
              {r.doneAt ? (r.doneBy === 'auto' ? '완료(자동 확인)' : '수정 완료') : '수정 완료'}
            </Checkbox>
          </span>
        )
      }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  const selIds = rows.filter((r) => selected.has(String(r.id)) && !r.doneAt && r.newTracking).map((r) => r.id)

  return (
    <>
      <Toolbar>
        <button className="btn primary" onClick={openCenter}>
          <ExternalLink size={15} /> 스마트스토어센터 열기
        </button>
        <button className="btn" onClick={() => void setDone(selIds, true)} disabled={!selIds.length}>
          <CheckCheck size={15} /> 선택 수정 완료{selIds.length ? ` (${selIds.length})` : ''}
        </button>
        <Checkbox checked={includeDone} onChange={setIncludeDone}>
          완료된 항목도 보기
        </Checkbox>
        <span className="spacer" />
        <span className="faint inv-toolbar-note">스마트스토어센터 › 발송관리에서 송장을 수정한 뒤 ‘수정 완료’를 체크하세요. 재수집 때 번호가 같아지면 자동으로 완료됩니다.</span>
      </Toolbar>
      {needNumber > 0 && <div className="banner orange">네이버가 오류 송장으로 표시한 {needNumber}건은 새 송장번호를 먼저 입력해야 합니다.</div>}
      <div className="page-content flush">
        <DataTable<FixRow>
          tableId="invoiceFixQueue"
          columns={columns}
          rows={rows}
          getRowId={(r) => String(r.id)}
          selectable
          selected={selected}
          onSelectedChange={setSelected}
          isRowSelectable={(r) => !r.doneAt}
          rowClassName={(r) => (r.doneAt ? 'row-muted' : !r.newTracking ? 'row-warn' : undefined)}
          loading={q.loading}
          emptyText={includeDone ? '송장 수정 기록이 없습니다.' : '네이버에서 송장을 수정할 건이 없습니다.'}
        />
      </div>
      <StatusBar>
        <span>
          수정 대기 <b>{pending.length.toLocaleString()}</b>건
        </span>
        {needNumber > 0 && <span className="text-warn">새 번호 입력 필요 {needNumber}건</span>}
        <span>
          선택 <b>{selected.size}</b>건
        </span>
      </StatusBar>
      <TrackingChangeDialog open={!!editPo} productOrderId={editPo} onClose={() => setEditPo(null)} />
    </>
  )
}
