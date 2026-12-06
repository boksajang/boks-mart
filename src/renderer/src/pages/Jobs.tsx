// 처리 내역 (9장) — 작업 단위 기록, 건별 상세·실패 재시도
import { useMemo, useRef, useState } from 'react'
import { FileSpreadsheet, FolderOpen } from 'lucide-react'
import { StatusBar, Toolbar } from '@/components/Layout'
import { DataTable, type Column, type DataTableHandle } from '@/components/DataTable'
import { DateRange, SearchInput, Segmented, makeRange, type DateRangeValue } from '@/components/Inputs'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { useIpc } from '@/hooks/useIpc'
import { JOB_TYPES, type JobType } from '@shared/constants'
import { fmtDateTimeSec } from '@shared/format'
import type { JobRow } from '@shared/ipc/analytics'
import { MultiSelect } from '@/components/MultiSelect'
import { JobDetailDialog } from './analytics/JobDetailDialog'
import './analytics/analytics.css'

const TYPE_OPTIONS = (Object.keys(JOB_TYPES) as JobType[]).map((k) => ({ value: k, label: JOB_TYPES[k] }))

function baseName(p: string): string {
  const parts = p.split(/[\\/]/)
  return parts[parts.length - 1] || p
}

export default function JobsPage() {
  const toast = useToast()
  const [range, setRange] = useState<DateRangeValue>(() => makeRange('30d'))
  const [types, setTypes] = useState<JobType[]>([])
  const [failedOnly, setFailedOnly] = useState(false)
  const [search, setSearch] = useState('')
  const [detailId, setDetailId] = useState<number | null>(null)
  const tableRef = useRef<DataTableHandle<JobRow>>(null)

  const q = useIpc('analytics:jobs:list', { from: range.from, to: range.to, types, failedOnly, search: search.trim() || undefined }, { scopes: ['jobs'] })
  const rows = q.data?.rows ?? []

  const openFile = async (file: string) => {
    try {
      await api('app:showItemInFolder', file)
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    }
  }

  const columns = useMemo<Column<JobRow>[]>(
    () => [
      { id: 'startedAt', header: '일시', width: 156, value: (r) => r.startedAt, exportValue: (r) => fmtDateTimeSec(r.startedAt), cell: (r) => fmtDateTimeSec(r.startedAt) },
      {
        id: 'label',
        header: '작업',
        width: 170,
        value: (r) => r.label,
        cell: (r) => (
          <span className="an-job-type">
            <span>{r.label}</span>
            {r.status === 'running' && <span className="badge blue">진행 중</span>}
            {r.status === 'interrupted' && (
              <span className="badge orange" title="앱이 작업 도중 종료되었습니다. 결과는 다음 수집 때 재조회로 정리됩니다.">
                중단됨
              </span>
            )}
            {r.retryOf && (
              <span className="badge" title={`#${r.retryOf} 작업의 재시도`}>
                재시도
              </span>
            )}
          </span>
        )
      },
      {
        id: 'target',
        header: '대상',
        width: 150,
        align: 'right',
        value: (r) => r.total,
        exportValue: (r) => `상품주문 ${r.total}${r.totalPackages != null ? ` (포장 ${r.totalPackages})` : ''}`,
        exportType: 'text',
        cell: (r) =>
          r.total || r.totalPackages ? (
            <span>
              상품주문 {r.total.toLocaleString('ko-KR')}
              {r.totalPackages != null && <span className="faint"> (포장 {r.totalPackages.toLocaleString('ko-KR')})</span>}
            </span>
          ) : (
            <span className="faint">–</span>
          )
      },
      { id: 'success', header: '성공', width: 66, align: 'right', value: (r) => r.success, cell: (r) => r.success.toLocaleString('ko-KR') },
      {
        id: 'failed',
        header: '실패',
        width: 66,
        align: 'right',
        value: (r) => r.failed,
        cell: (r) => (r.failed > 0 ? <span className="an-fail">{r.failed.toLocaleString('ko-KR')}</span> : '0')
      },
      { id: 'excluded', header: '제외', width: 66, align: 'right', value: (r) => r.excluded, cell: (r) => r.excluded.toLocaleString('ko-KR') },
      {
        id: 'file',
        header: '파일',
        width: 200,
        interactive: true,
        value: (r) => r.file ?? '',
        exportValue: (r) => (r.file ? baseName(r.file) : ''),
        cell: (r) =>
          r.file ? (
            <button className="an-file" title={`${r.file}\n클릭하면 폴더를 엽니다`} onClick={() => void openFile(r.file!)}>
              <FolderOpen size={13} />
              <span>{baseName(r.file)}</span>
            </button>
          ) : (
            <span className="faint">–</span>
          )
      },
      { id: 'memo', header: '메모', width: 380, ellipsis: true, value: (r) => r.memo ?? '' }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  const sums = useMemo(() => {
    let failedJobs = 0
    let running = 0
    for (const r of rows) {
      if (r.failed > 0) failedJobs++
      if (r.status === 'running') running++
    }
    return { failedJobs, running }
  }, [rows])

  return (
    <div className="page">
      <Toolbar>
        <DateRange value={range} onChange={setRange} presets={['today', '7d', '30d', '90d', 'custom']} />
        <span className="sep" />
        <MultiSelect<JobType> label="작업" options={TYPE_OPTIONS} value={types} onChange={setTypes} allLabel="전체" width={170} popoverWidth={220} />
        <Segmented<'all' | 'failed'>
          value={failedOnly ? 'failed' : 'all'}
          onChange={(v) => setFailedOnly(v === 'failed')}
          options={[
            { value: 'all', label: '전체' },
            { value: 'failed', label: '실패 포함만' }
          ]}
        />
        <SearchInput value={search} onChange={setSearch} placeholder="주문번호·송장번호·포장번호" width={230} />
        <span className="spacer" />
        <button
          className="btn"
          disabled={!rows.length}
          onClick={() =>
            void tableRef.current?.exportExcel(`처리내역_${range.from}_${range.to}`, '처리 내역').catch((e: Error) => toast({ level: 'error', message: e.message }))
          }
        >
          <FileSpreadsheet size={14} /> 엑셀 저장
        </button>
      </Toolbar>
      <div className="page-content flush">
        {q.error && <div className="banner red">처리 내역을 불러오지 못했습니다. {q.error}</div>}
        {q.data?.truncated && <div className="banner orange">최근 {rows.length.toLocaleString('ko-KR')}건만 표시합니다. 기간이나 조건을 좁혀 주세요.</div>}
        <DataTable<JobRow>
          tableId="jobs"
          ref={tableRef}
          columns={columns}
          rows={rows}
          getRowId={(r) => String(r.jobId)}
          loading={q.loading}
          rowClassName={(r) => (r.failed > 0 ? 'row-danger' : r.status === 'interrupted' ? 'row-warn' : undefined)}
          onRowDoubleClick={(r) => setDetailId(r.jobId)}
          emptyText={search || types.length || failedOnly ? '조건에 맞는 처리 내역이 없습니다.' : '기간 안에 처리 내역이 없습니다.'}
        />
      </div>
      <StatusBar>
        <span>
          작업 <b>{rows.length.toLocaleString('ko-KR')}</b>건
        </span>
        {sums.failedJobs > 0 && (
          <span>
            실패 포함 <b className="text-danger">{sums.failedJobs.toLocaleString('ko-KR')}</b>건
          </span>
        )}
        {sums.running > 0 && <span className="badge blue">진행 중 {sums.running}</span>}
        <span className="faint">행을 두 번 누르면 건별 상세와 실패 사유를 볼 수 있습니다.</span>
      </StatusBar>
      <JobDetailDialog jobId={detailId} onClose={() => setDetailId(null)} />
    </div>
  )
}
