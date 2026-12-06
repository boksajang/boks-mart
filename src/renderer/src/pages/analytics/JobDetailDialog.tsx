// 처리 내역 건별 상세 창 (9장) — 결과·사유 확인, 실패 건 다시 시도
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, FileSpreadsheet, RotateCcw } from 'lucide-react'
import { Modal, CountTable, useDialog } from '@/components/Modal'
import { DataTable, type Column, type DataTableHandle } from '@/components/DataTable'
import { Segmented, Select } from '@/components/Inputs'
import { useToast } from '@/components/Toast'
import { useApp } from '@/lib/app-context'
import { api } from '@/lib/api'
import { useIpc } from '@/hooks/useIpc'
import { DELAY_REASONS, ORDER_UI_STATUS_LABEL, type OrderUiStatus } from '@shared/constants'
import { addDays, fmtDateTimeSec, todayKst } from '@shared/format'
import type { JobDetail, JobItemRow } from '@shared/ipc/analytics'

type ResultFilter = 'all' | 'fail' | 'excluded' | 'success'
const RESULT_LABEL: Record<JobItemRow['result'], string> = { success: '성공', fail: '실패', excluded: '제외' }
const RESULT_TONE: Record<JobItemRow['result'], string> = { success: 'green', fail: 'red', excluded: 'orange' }

/** 다시 시도 가능한 작업과, 재조회 후 다시 보낼 수 있는 현재 상태 */
const RETRY_ELIGIBLE: Partial<Record<string, OrderUiStatus[]>> = {
  CONFIRM: ['NEW'],
  DELAY: ['NEW', 'READY'],
  CANCEL_APPROVE: ['CANCEL_REQ']
}

export function JobDetailDialog({ jobId, onClose }: { jobId: number | null; onClose: () => void }) {
  const open = jobId !== null
  const q = useIpc('analytics:jobs:detail', { jobId: jobId ?? 0 }, { enabled: open, scopes: ['jobs', 'orders'] })
  const d = open && q.data?.job.jobId === jobId ? q.data : undefined
  const [filter, setFilter] = useState<ResultFilter>('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [delayAsk, setDelayAsk] = useState<{ ids: string[]; meta: JobDetail['meta'] } | null>(null)
  const tableRef = useRef<DataTableHandle<JobItemRow>>(null)
  const toast = useToast()
  const dialog = useDialog()
  const { navigate } = useApp()

  useEffect(() => {
    setFilter('all')
    setSelected(new Set())
  }, [jobId])

  const type = d?.job.type
  const retryable = !!type && !!RETRY_ELIGIBLE[type]
  const rows = useMemo(() => (d?.items ?? []).filter((r) => filter === 'all' || r.result === filter), [d, filter])
  const counts = useMemo(() => {
    const c = { success: 0, fail: 0, excluded: 0 }
    for (const r of d?.items ?? []) c[r.result]++
    return c
  }, [d])
  const failIds = useMemo(() => (d?.items ?? []).filter((r) => r.result === 'fail' && r.productOrderId).map((r) => String(r.id)), [d])

  const columns = useMemo<Column<JobItemRow>[]>(
    () => [
      { id: 'productOrderId', header: '상품주문번호', width: 150, value: (r) => r.productOrderId ?? '' },
      { id: 'orderId', header: '주문번호', width: 140, defaultHidden: true, value: (r) => r.orderId ?? '' },
      { id: 'packageNo', header: '포장번호', width: 104, value: (r) => r.packageNo ?? '' },
      {
        id: 'receiver',
        header: '수취인',
        width: 96,
        value: (r) => (r.piiDeleted ? '(삭제됨)' : (r.receiverName ?? '')),
        cell: (r) => (r.piiDeleted ? <span className="faint">(삭제됨)</span> : (r.receiverName ?? <span className="faint">–</span>))
      },
      { id: 'product', header: '상품', width: 200, ellipsis: true, defaultHidden: true, value: (r) => r.product ?? '' },
      { id: 'trackingNo', header: '송장번호', width: 130, value: (r) => r.trackingNo ?? '' },
      {
        id: 'result',
        header: '결과',
        width: 72,
        align: 'center',
        value: (r) => RESULT_LABEL[r.result],
        cell: (r) => <span className={`badge ${RESULT_TONE[r.result]}`}>{RESULT_LABEL[r.result]}</span>
      },
      {
        id: 'reason',
        header: '사유',
        width: 380,
        wrap: true,
        value: (r) => reasonText(r),
        cell: (r) =>
          r.errorCode || r.message ? (
            <span>
              {r.errorCode && <b className={r.result === 'fail' ? 'text-danger' : undefined}>[{r.errorCode}] </b>}
              {r.errorText && r.errorText !== '알 수 없는 오류' && <span>{r.errorText}</span>}
              {r.message && <span className="faint">{r.errorText && r.errorText !== '알 수 없는 오류' ? ' · ' : ''}{r.message}</span>}
            </span>
          ) : (
            <span className="faint">–</span>
          )
      },
      {
        id: 'uiStatus',
        header: '현재 상태',
        width: 90,
        value: (r) => (r.uiStatus ? (ORDER_UI_STATUS_LABEL[r.uiStatus as OrderUiStatus] ?? r.uiStatus) : ''),
        cell: (r) => (r.uiStatus ? <span className="muted">{ORDER_UI_STATUS_LABEL[r.uiStatus as OrderUiStatus] ?? r.uiStatus}</span> : <span className="faint">–</span>)
      }
    ],
    []
  )

  const runRetry = async () => {
    if (!d || !type) return
    const picked = d.items.filter((r) => selected.has(String(r.id)) && r.result === 'fail' && r.productOrderId)
    const ids = [...new Set(picked.map((r) => r.productOrderId!))]
    if (!ids.length) return
    setBusy(true)
    try {
      // 1) 최신 상태 재조회
      try {
        await api('naver:refresh', { productOrderIds: ids })
      } catch (e) {
        toast({ level: 'error', message: `최신 상태를 확인하지 못해 다시 시도하지 않았습니다. ${(e as Error).message}` })
        return
      }
      const fresh = await api('analytics:jobs:detail', { jobId: d.job.jobId })
      const statusOf = new Map(fresh.items.filter((r) => r.productOrderId).map((r) => [r.productOrderId!, r.uiStatus]))
      const allowed = RETRY_ELIGIBLE[type] ?? []
      const eligible = ids.filter((id) => allowed.includes(statusOf.get(id) as OrderUiStatus))
      const skipped = ids.length - eligible.length
      if (!eligible.length) {
        await dialog.alert({ title: '다시 시도할 건이 없습니다', message: '선택한 건이 모두 이미 처리되었거나 상태가 바뀌었습니다.' })
        void q.reload()
        return
      }
      const ok = await dialog.confirm({
        title: `${d.job.label} 다시 시도`,
        details: (
          <CountTable
            rows={[
              { label: '다시 시도', value: `${eligible.length}건`, tone: 'green' },
              { label: '제외 (상태 변경·이미 처리)', value: `${skipped}건`, tone: skipped ? 'orange' : 'muted' }
            ]}
          />
        ),
        okLabel: '다시 시도'
      })
      if (!ok) return
      if (type === 'DELAY') {
        setDelayAsk({ ids: eligible, meta: d.meta })
        return
      }
      const out = type === 'CONFIRM' ? await api('naver:confirm', { productOrderIds: eligible }) : await api('naver:approveCancel', { productOrderIds: eligible })
      reportOutcome(out.results)
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  const reportOutcome = (results: { result: string }[]) => {
    const s = results.filter((r) => r.result === 'success').length
    const f = results.filter((r) => r.result === 'fail').length
    const x = results.length - s - f
    toast({
      level: f ? 'warn' : 'success',
      message: `다시 시도 결과: 성공 ${s}건${f ? ` · 실패 ${f}건` : ''}${x ? ` · 제외 ${x}건` : ''}. 새 작업으로 처리 내역에 기록했습니다.`
    })
    setSelected(new Set())
    void q.reload()
  }

  const exportExcel = async () => {
    if (!d) return
    try {
      await tableRef.current?.exportExcel(`처리내역_${d.job.label}_${d.job.jobId}`, '건별 상세')
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    }
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        width="xl"
        persistent={busy}
        title={d ? `처리 내역 상세 · ${d.job.label}` : '처리 내역 상세'}
        footer={
          <>
            {type === 'DISPATCH' && counts.fail > 0 && (
              <span className="an-hint">
                발송처리 실패 건은 송장정보 등록 화면에서 다시 시도합니다.
                <button
                  className="btn sm"
                  onClick={() => {
                    onClose()
                    navigate({ page: 'invoiceUpload', params: { retryJob: String(d?.job.jobId ?? '') } })
                  }}
                >
                  송장정보 등록 <ArrowRight size={13} />
                </button>
              </span>
            )}
            <span className="spacer" />
            <button className="btn" onClick={() => void exportExcel()} disabled={!d || !rows.length}>
              <FileSpreadsheet size={14} /> 엑셀 저장
            </button>
            {retryable && (
              <button className="btn primary" onClick={() => void runRetry()} disabled={busy || !selected.size}>
                <RotateCcw size={14} /> 다시 시도{selected.size ? ` (${selected.size})` : ''}
              </button>
            )}
            <button className="btn" onClick={onClose} disabled={busy}>
              닫기
            </button>
          </>
        }
      >
        {!d ? (
          q.error ? (
            <div className="banner red an-round">{q.error}</div>
          ) : (
            <div className="empty">
              <div className="spinner" />
            </div>
          )
        ) : (
          <>
            <dl className="an-detail-sum">
              <div>
                <dt>일시</dt>
                <dd>{fmtDateTimeSec(d.job.startedAt)}</dd>
              </div>
              <div>
                <dt>대상</dt>
                <dd>
                  상품주문 {d.job.total.toLocaleString('ko-KR')}
                  {d.job.totalPackages != null ? ` (포장 ${d.job.totalPackages.toLocaleString('ko-KR')})` : ''}
                </dd>
              </div>
              <div>
                <dt>성공</dt>
                <dd className="text-accent">{d.job.success.toLocaleString('ko-KR')}</dd>
              </div>
              <div>
                <dt>실패</dt>
                <dd className={d.job.failed ? 'text-danger' : undefined}>{d.job.failed.toLocaleString('ko-KR')}</dd>
              </div>
              <div>
                <dt>제외</dt>
                <dd>{d.job.excluded.toLocaleString('ko-KR')}</dd>
              </div>
              <div style={{ gridColumn: 'span 2' }}>
                <dt>메모</dt>
                <dd title={d.job.memo ?? undefined}>{d.job.memo || '–'}</dd>
              </div>
            </dl>
            <div className="an-detail-bar">
              <Segmented<ResultFilter>
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'all', label: `전체 ${d.items.length}` },
                  { value: 'fail', label: `실패 ${counts.fail}` },
                  { value: 'excluded', label: `제외 ${counts.excluded}` },
                  { value: 'success', label: `성공 ${counts.success}` }
                ]}
              />
              <span className="spacer" />
              {retryable && failIds.length > 0 && (
                <button className="btn sm" onClick={() => setSelected(new Set(failIds))}>
                  실패 건 모두 선택 ({failIds.length})
                </button>
              )}
              {d.job.retryOf && <span className="badge blue">#{d.job.retryOf} 작업의 재시도</span>}
            </div>
            <div className="an-detail-table">
              <DataTable<JobItemRow>
                tableId="job-detail"
                ref={tableRef}
                columns={columns}
                rows={rows}
                getRowId={(r) => String(r.id)}
                selectable={retryable}
                selected={selected}
                onSelectedChange={setSelected}
                isRowSelectable={(r) => r.result === 'fail' && !!r.productOrderId}
                rowClassName={(r) => (r.result === 'fail' ? 'row-danger' : undefined)}
                emptyText={d.items.length ? '이 결과의 건이 없습니다.' : '건별 기록이 없는 작업입니다.'}
              />
            </div>
          </>
        )}
      </Modal>
      <DelayRetryDialog
        ask={delayAsk}
        onCancel={() => {
          setDelayAsk(null)
          setBusy(false)
        }}
        onSubmit={async (v) => {
          const ids = delayAsk?.ids ?? []
          setDelayAsk(null)
          setBusy(true)
          try {
            const out = await api('naver:delay', { productOrderIds: ids, ...v })
            reportOutcome(out.results)
          } catch (e) {
            toast({ level: 'error', message: (e as Error).message })
          } finally {
            setBusy(false)
          }
        }}
      />
    </>
  )
}

function reasonText(r: JobItemRow): string {
  const parts = [r.errorCode ? `[${r.errorCode}]` : '', r.errorText && r.errorText !== '알 수 없는 오류' ? r.errorText : '', r.message ?? ''].filter(Boolean)
  return parts.join(' ')
}

/** 발송지연 재시도 — 사유·발송예정일 (원래 작업 기록에 있으면 미리 채움) */
function DelayRetryDialog({ ask, onCancel, onSubmit }: { ask: { ids: string[]; meta: JobDetail['meta'] } | null; onCancel: () => void; onSubmit: (v: { reason: string; detail: string; dueDate: string }) => void }) {
  const tomorrow = addDays(todayKst(), 1)
  const [reason, setReason] = useState<string>('PRODUCT_PREPARE')
  const [detail, setDetail] = useState('')
  const [dueDate, setDueDate] = useState(tomorrow)
  useEffect(() => {
    if (!ask) return
    const m = ask.meta ?? {}
    const str = (...keys: string[]) => {
      for (const k of keys) {
        const v = m[k]
        if (typeof v === 'string' && v) return v
      }
      return ''
    }
    const r = str('reason', 'delayedDispatchReason', 'delayReason')
    setReason(DELAY_REASONS.some((x) => x.code === r) ? r : 'PRODUCT_PREPARE')
    setDetail(str('detail', 'dispatchDelayedDetailedReason', 'delayDetail'))
    const due = str('dueDate', 'dispatchDueDate').slice(0, 10)
    setDueDate(/^\d{4}-\d{2}-\d{2}$/.test(due) && due >= tomorrow ? due : tomorrow)
  }, [ask, tomorrow])
  const valid = !!reason && detail.trim().length > 0 && dueDate >= tomorrow
  return (
    <Modal
      open={!!ask}
      onClose={onCancel}
      width="sm"
      title={`발송지연 다시 시도 (${ask?.ids.length ?? 0}건)`}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            취소
          </button>
          <button className="btn primary" disabled={!valid} onClick={() => onSubmit({ reason, detail: detail.trim(), dueDate })}>
            발송지연 처리
          </button>
        </>
      }
    >
      <div className="an-delay-form">
        <div className="field">
          <label>지연 사유</label>
          <Select value={reason} onChange={setReason} options={DELAY_REASONS.map((r) => ({ value: r.code as string, label: r.label }))} />
        </div>
        <div className="field">
          <label>상세 사유</label>
          <input className="input" value={detail} maxLength={300} placeholder="구매자에게 안내될 사유를 입력하세요" onChange={(e) => setDetail(e.target.value)} />
        </div>
        <div className="field">
          <label>발송 예정일</label>
          <input type="date" className="input" style={{ width: 160 }} value={dueDate} min={tomorrow} onChange={(e) => setDueDate(e.target.value)} />
          <span className="hint">내일 이후 날짜만 지정할 수 있습니다.</span>
        </div>
      </div>
    </Modal>
  )
}
