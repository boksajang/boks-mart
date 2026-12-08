// 송장정보 등록 (6장, 6-1) — ① 파일 넣기 → ② 열 확인 → ③ 매칭 미리보기 → 발송처리 / 네이버 송장 수정 대기
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookmarkPlus, ChevronDown, ChevronUp, FileText, FileUp, FolderOpen, History, Printer, RotateCcw, Save, Send, TriangleAlert, Upload, X } from 'lucide-react'
import { Tabs, TabBar, Toolbar, StatusBar } from '@/components/Layout'
import { DataTable, type Column } from '@/components/DataTable'
import { ContextMenu, type MenuState } from '@/components/ContextMenu'
import { Select } from '@/components/Inputs'
import { CountTable, useDialog } from '@/components/Modal'
import { useToast } from '@/components/Toast'
import { api, copyText } from '@/lib/api'
import { useApp } from '@/lib/app-context'
import { useIpc } from '@/hooks/useIpc'
import { carrierLabel, type CarrierKey } from '@shared/constants'
import { CarrierSelect } from '@/components/CarrierSelect'
import { fmtDateTime, josa } from '@shared/format'
import {
  MATCH_VERDICT_LABEL,
  TRACKING_ROLE_LABEL,
  type DetectSource,
  type DispatchView,
  type MatchResult,
  type MatchRow,
  type MatchTracking,
  type MatchVerdict,
  type ReportExcludedRow,
  type ResultFileInfo,
  type RetryJobInfo,
  type UploadSaveRow
} from '@shared/ipc/invoice'
import { VerdictBadge, useErrorToast } from './invoice/cells'
import { LinkPackageDialog, ManualTrackingDialog, TrackingPickerDialog } from './invoice/UploadDialogs'
import DispatchResultPanel, { countResults } from './invoice/DispatchResultPanel'
import FixQueuePanel from './invoice/FixQueuePanel'
import { ResultFilePreview } from './invoice/ResultFilePreview'
import { SaveAsTemplateDialog, headerRowToSave, specOf } from './invoice/ResultTemplateDialog'
import { HeaderRowSelect } from './invoice/HeaderRowPicker'
import { isFileDrag } from './invoice/FileDrop'
import './invoice/invoice.css'

type TabId = 'upload' | 'fix'
const DISPATCHABLE: MatchVerdict[] = ['ok', 'multi', 'reprint']
const VERDICT_ORDER: MatchVerdict[] = ['ok', 'multi', 'reprint', 'change', 'unmatched', 'invalid', 'cancel', 'dispatched', 'notOrder']
const FILE_FILTERS = [{ name: '택배사 결과 파일', extensions: ['xls', 'xlsx', 'csv'] }]

interface Cols {
  trackingCol: number | null
  keyCol: number | null
  printedAtCol: number | null
  nameCol: number | null
}

const AUTO_TEMPLATE = -1
const HOW_LABEL = { default: '택배사 기본 양식', auto: '열 제목이 맞아 자동 선택', selected: '' } as const

export default function InvoiceUploadPage() {
  const { settings, nav, navigate, badges } = useApp()
  const dialog = useDialog()
  const toast = useToast()
  const errorToast = useErrorToast()

  const [tab, setTab] = useState<TabId>('upload')
  const [carrier, setCarrier] = useState<CarrierKey>(settings?.shipping.carrier ?? 'LOGEN')
  /** 계약 택배사 없음 — 송장 입력 엑셀을 올리는 흐름 */
  const selfMode = settings?.shipping.contract === false
  const [file, setFile] = useState<ResultFileInfo | null>(null)
  const [cols, setCols] = useState<Cols>({ trackingCol: null, keyCol: null, printedAtCol: null, nameCol: null })
  const [saveAsOpen, setSaveAsOpen] = useState(false)
  const dragDepth = useRef(0)
  const [showPreview, setShowPreview] = useState(true)
  const [match, setMatch] = useState<MatchResult | null>(null)
  const [manualLinks, setManualLinks] = useState<Record<string, string>>({})
  const [manualTracking, setManualTracking] = useState<Record<string, string>>({})
  const [overrides, setOverrides] = useState<Record<string, MatchTracking[]>>({})
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState<MatchVerdict | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [result, setResult] = useState<{ view: DispatchView; excluded: ReportExcludedRow[] } | null>(null)
  const [retryJob, setRetryJob] = useState<RetryJobInfo | null>(null)
  const [lastReport, setLastReport] = useState<{ file: string; fileName: string } | null>(null)
  const [picker, setPicker] = useState<MatchRow | null>(null)
  const [linkRow, setLinkRow] = useState<MatchRow | null>(null)
  const [manualRow, setManualRow] = useState<MatchRow | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const carrierTouched = useRef(false)
  const matchRef = useRef<MatchResult | null>(null)
  const tplQ = useIpc('invoice:resultTemplates', { carrier }, { scopes: ['settings'] })
  const templates = useMemo(() => tplQ.data ?? [], [tplQ.data])

  useEffect(() => {
    if (!carrierTouched.current && settings?.shipping.carrier) setCarrier(settings.shipping.carrier)
  }, [settings?.shipping.carrier])

  // ── 다른 화면에서 넘어온 요청: params.view='trackingFix', params.retryJob='<jobId>' ──
  useEffect(() => {
    if (nav.page !== 'invoiceUpload') return
    const p = nav.params ?? {}
    if (p.view === 'trackingFix' || nav.tab === 'trackingFix' || nav.tab === 'fix') setTab('fix')
    else if (nav.tab === 'upload') setTab('upload')
    if (p.retryJob) {
      setTab('upload')
      setBusy('retryLoad')
      api('invoice:retryJob', { jobId: Number(p.retryJob) })
        .then((r) => {
          setRetryJob(r)
          setResult(null)
          if (!r.groups.length) toast({ level: 'info', message: `처리 내역 #${r.jobId}에 다시 보낼 실패 건이 없습니다. (이미 발송되었거나 실패 건 없음)` })
        })
        .catch((e) => errorToast(e))
        .finally(() => setBusy(null))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav])

  // ── ① 파일 읽기 ──
  const runMatch = useCallback(
    async (f: ResultFileInfo, c: Cols, links: Record<string, string>, manual: Record<string, string>, keep: { checked?: Set<string>; overrides?: Record<string, MatchTracking[]>; autoCheck?: string[]; carrier?: CarrierKey } = {}) => {
      if (c.trackingCol === null || c.keyCol === null) {
        matchRef.current = null
        setMatch(null)
        return
      }
      setBusy('match')
      try {
        const r = await api('invoice:match', { path: f.path, carrier: keep.carrier ?? carrier, headerRow: f.headerRow, trackingCol: c.trackingCol, keyCol: c.keyCol, printedAtCol: c.printedAtCol, nameCol: c.nameCol, carrierCol: f.selfSheet?.carrierCol ?? null, manualLinks: links, manualTracking: manual })
        // 다시 매칭: 이전에 있던 행은 체크 상태 유지, 새로 생긴 행은 기본값, 직접 고친 행은 체크
        const prevIds = keep.checked ? new Set((matchRef.current?.rows ?? []).map((x) => x.id)) : null
        matchRef.current = r
        setMatch(r)
        const ids = new Set(r.rows.map((x) => x.id))
        const sel = new Set<string>()
        for (const x of r.rows) {
          if (!x.selectable) continue
          const on = keep.autoCheck?.includes(x.id) || (prevIds && keep.checked && prevIds.has(x.id) ? keep.checked.has(x.id) : x.defaultChecked)
          if (on) sel.add(x.id)
        }
        setChecked(sel)
        setOverrides(Object.fromEntries(Object.entries(keep.overrides ?? {}).filter(([k]) => ids.has(k))))
      } catch (e) {
        errorToast(e, '매칭하지 못했습니다.')
      } finally {
        setBusy(null)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [carrier]
  )

  /** templateId: 생략 = 기본 양식·자동 선택 / null = 자동 감지 / 번호 = 그 양식. headerRow: 직접 고른 열 제목 행 */
  const openFile = async (path: string, c: CarrierKey = carrier, templateId?: number | null, headerRow?: number) => {
    if (!/\.(xlsx?|csv)$/i.test(path)) return toast({ level: 'warn', message: 'xls, xlsx, csv 파일만 올릴 수 있습니다.' })
    setBusy('read')
    setResult(null)
    setRetryJob(null)
    setLastReport(null)
    setFilter(null)
    try {
      const info = await api('invoice:readResult', { path, carrier: c, templateId, headerRow: headerRow ?? null })
      const nc: Cols = { trackingCol: info.detected.trackingCol, keyCol: info.detected.keyCol, printedAtCol: info.detected.printedAtCol, nameCol: info.detected.nameCol }
      setFile(info)
      setCols(nc)
      // 택배사는 네이버 발송처리에 쓰이므로 자동으로 바꾸지 않고 알리기만 한다
      if (!info.selfSheet && templateId === undefined && headerRow === undefined && info.carrierGuess && info.carrierGuess !== c)
        toast({ level: 'warn', message: `파일 이름으로 보면 ${carrierLabel(info.carrierGuess)} 결과 파일 같습니다. 택배사가 ${josa(carrierLabel(c), '으로/로')} 되어 있으니 확인해 주세요.` })
      setManualLinks({})
      setManualTracking({})
      setOverrides({})
      setShowPreview(!info.selfSheet && (nc.trackingCol === null || nc.keyCol === null || info.detectedBy.tracking === 'pattern' || info.detectedBy.key === 'pattern'))
      setBusy(null)
      if (nc.trackingCol === null || nc.keyCol === null) {
        matchRef.current = null
        setMatch(null)
        toast({ level: 'warn', message: '송장번호 열이나 고유번호 열을 찾지 못했습니다. 아래에서 열을 골라 주세요.' })
        return
      }
      await runMatch(info, nc, {}, {}, { carrier: c })
    } catch (e) {
      setBusy(null)
      errorToast(e)
    }
  }

  const pickFile = async () => {
    const r = await api('dialog:pickFile', { title: '택배사 결과 파일 선택', filters: FILE_FILTERS })
    if (!r.canceled && r.path) await openFile(r.path)
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    dragDepth.current = 0
    setDragOver(false)
    const f = e.dataTransfer.files?.[0]
    if (!f) return
    const p = window.boks.pathForFile(f)
    if (!p) return toast({ level: 'warn', message: '파일 경로를 확인할 수 없습니다. ‘파일 선택’으로 열어 주세요.' })
    void openFile(p)
  }

  const reset = () => {
    setFile(null)
    matchRef.current = null
    setMatch(null)
    setResult(null)
    setRetryJob(null)
    setChecked(new Set())
    setOverrides({})
    setLastReport(null)
  }

  // ── ② 열 변경·규칙 저장 ──
  const changeCol = (k: keyof Cols, v: number | null) => {
    if (!file) return
    const nc = { ...cols, [k]: v }
    setCols(nc)
    void runMatch(file, nc, manualLinks, manualTracking)
  }

  const specs = () => {
    if (!file || cols.trackingCol === null || cols.keyCol === null) return null
    return { keyCol: specOf(cols.keyCol, file), trackingCol: specOf(cols.trackingCol, file), nameCol: cols.nameCol !== null ? specOf(cols.nameCol, file) : null, headerRow: headerRowToSave(file) }
  }

  /** 결과 양식 고르기 — 바로 다시 읽어 적용 */
  const pickTemplate = (id: number) => {
    if (!file) return
    void openFile(file.path, carrier, id === AUTO_TEMPLATE ? null : id)
  }

  const curTemplate = file?.template ? (templates.find((t) => t.id === file.template!.id) ?? null) : null

  const saveToTemplate = async () => {
    const sp = specs()
    if (!file || !sp || !curTemplate) return
    try {
      const t = await api('invoice:resultTemplateSave', { id: curTemplate.id, name: curTemplate.name, carrier: curTemplate.carrier, ...sp })
      setFile({ ...file, template: { id: t.id, name: t.name, isDefault: t.isDefault, how: file.template?.how ?? 'selected' }, templateNote: null })
      void tplQ.reload()
      toast({ level: 'success', message: `‘${t.name}’ 양식에 지금 고른 열을 저장했습니다.` })
    } catch (e) {
      errorToast(e)
    }
  }

  const saveAsTemplate = async (name: string, isDefault: boolean) => {
    const sp = specs()
    if (!file || !sp) return
    try {
      const t = await api('invoice:resultTemplateSave', { name, carrier, ...sp, isDefault })
      setFile({ ...file, template: { id: t.id, name: t.name, isDefault: t.isDefault, how: 'selected' }, templateNote: null })
      setSaveAsOpen(false)
      void tplQ.reload()
      toast({ level: 'success', message: `‘${t.name}’ 결과 양식을 만들었습니다.${t.isDefault ? ` 다음부터 ${carrierLabel(carrier)} 파일에 먼저 적용합니다.` : ''}` })
    } catch (e) {
      errorToast(e)
    }
  }

  // ── ③ 행별 상태 ──
  const rowsAll = useMemo(() => match?.rows ?? [], [match])
  const rows = useMemo(() => (filter ? rowsAll.filter((r) => r.verdict === filter) : rowsAll), [rowsAll, filter])
  const trackingsOf = useCallback((r: MatchRow) => overrides[r.id] ?? r.trackings, [overrides])
  const appliedOf = useCallback((r: MatchRow) => trackingsOf(r).find((t) => t.role === 'use')?.no ?? r.applied, [trackingsOf])

  const setUse = (r: MatchRow, no: string) => {
    const base = trackingsOf(r)
    const next = base.map((t) => (t.no === no ? { ...t, role: 'use' as const } : t.role === 'use' ? { ...t, role: r.verdict === 'multi' ? ('extra' as const) : ('discard' as const) } : t))
    setOverrides((o) => ({ ...o, [r.id]: next }))
    if (r.selectable) setChecked((c) => new Set([...c, r.id]))
  }

  const onDouble = (r: MatchRow, col: string | null) => {
    if (r.verdict === 'unmatched' || (r.verdict === 'notOrder' && r.rawKey)) setLinkRow(r)
    else if (r.verdict === 'invalid' || (col === 'trackings' && r.packageNo && !['dispatched', 'cancel'].includes(r.verdict))) setManualRow(r)
    else if ((r.verdict === 'reprint' || r.verdict === 'multi' || r.verdict === 'change') && r.trackings.length > 1) setPicker(r)
  }

  const askRule = match?.multiBoxRule === 'ask'

  const columns = useMemo<Column<MatchRow>[]>(
    () => [
      { id: 'verdict', header: '판정', value: (r) => VERDICT_ORDER.indexOf(r.verdict), exportValue: (r) => MATCH_VERDICT_LABEL[r.verdict], width: 96, cell: (r) => <VerdictBadge verdict={r.verdict} /> },
      { id: 'packageNo', header: '포장번호', value: (r) => r.packageNo ?? r.rawKey, width: 120, className: 'inv-mono', cell: (r) => r.packageNo ?? <span className="faint">{r.rawKey || '(빈 값)'}</span> },
      {
        id: 'receiver',
        header: '수취인',
        value: (r) => r.receiverName,
        width: 96,
        cell: (r) =>
          r.nameMismatch ? (
            <span className="upl-name-diff" title={`결과 파일 이름: ${r.fileReceiverName ?? ''}`}>
              <TriangleAlert size={13} />
              <span className="ellipsis">{r.receiverName}</span>
            </span>
          ) : (
            <span className="ellipsis" title={r.fileReceiverName ? `결과 파일 이름: ${r.fileReceiverName}` : undefined}>
              {r.receiverName}
            </span>
          )
      },
      { id: 'contents', header: '내용물', value: (r) => r.contentsText, width: 210, wrap: true, cell: (r) => <div className="inv-contents">{r.contentsText}</div> },
      {
        id: 'trackings',
        header: '결과 송장번호',
        value: (r) => trackingsOf(r).map((t) => t.no).join(', '),
        exportValue: (r) => trackingsOf(r).map((t) => `${t.no}(${TRACKING_ROLE_LABEL[t.role]})`).join('\n'),
        width: 170,
        wrap: true,
        cell: (r) => (
          <div className="upl-trk-list">
            {trackingsOf(r).map((t) => (
              <span key={`${t.no}-${t.seq}`} className={`upl-trk ${t.role} ${t.valid ? '' : 'invalid'}`} title={`${t.seq}행${t.printedAt ? ` · 출력 ${t.printedAt}` : ''} · ${TRACKING_ROLE_LABEL[t.role]}`}>
                {t.no || '(빈 값)'}
              </span>
            ))}
            {manualTracking[r.id] && <span className="badge blue">직접 입력</span>}
          </div>
        )
      },
      {
        id: 'applied',
        header: '적용 송장번호',
        value: (r) => appliedOf(r) ?? '',
        width: 156,
        interactive: true,
        cell: (r) => {
          const valid = trackingsOf(r).filter((t) => t.valid)
          const applied = appliedOf(r)
          if ((r.verdict === 'multi' || r.verdict === 'reprint' || r.verdict === 'change') && valid.length > 1) {
            return (
              <span className="inline">
                <select className={`cell-input inv-mono ${r.verdict === 'multi' && askRule && !overrides[r.id] ? 'need' : ''}`} value={applied ?? ''} onChange={(e) => setUse(r, e.target.value)}>
                  {valid.map((t) => (
                    <option key={t.no} value={t.no}>
                      {t.no}
                    </option>
                  ))}
                </select>
                {r.verdict === 'reprint' && (
                  <button className="btn sm" onClick={() => setPicker(r)} title="번호별로 사용·추가 박스·폐기 지정">
                    확인
                  </button>
                )}
              </span>
            )
          }
          return <span className="inv-mono">{applied ?? ''}</span>
        }
      },
      {
        id: 'box',
        header: '박스 수',
        title: '결과 파일 송장 개수 / 엑셀 박스수량',
        value: (r) => r.boxFile,
        width: 70,
        align: 'right',
        cell: (r) => (r.boxExport === null ? <span className="faint">{r.boxFile} / –</span> : <span className={r.boxFile !== r.boxExport ? 'text-warn' : ''}>{`${r.boxFile} / ${r.boxExport}`}</span>)
      },
      { id: 'carrier', header: '택배사', value: (r) => carrierLabel(r.carrier), width: 84 },
      { id: 'poCount', header: '상품주문', title: '상품주문 수', value: (r) => r.productOrderIds.length, width: 70, align: 'right' },
      { id: 'reason', header: '사유', value: (r) => r.reason, width: 340, ellipsis: true }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overrides, askRule, manualTracking, trackingsOf, appliedOf]
  )

  // ── 집계 ──
  const checkedRows = rowsAll.filter((r) => checked.has(r.id) && r.selectable)
  const dispatchRows = checkedRows.filter((r) => DISPATCHABLE.includes(r.verdict) && appliedOf(r))
  const changeRows = checkedRows.filter((r) => r.verdict === 'change')
  const dispatchPo = dispatchRows.reduce((a, r) => a + r.productOrderIds.length, 0)
  const excludedRows = rowsAll.filter((r) => r.verdict !== 'notOrder' && !(checked.has(r.id) && r.selectable))
  const notOrderCount = match?.counts.notOrder ?? 0
  const needAsk = askRule ? dispatchRows.filter((r) => r.verdict === 'multi' && !overrides[r.id]).length : 0
  const nameDiffCount = rowsAll.filter((r) => r.nameMismatch).length

  const saveRows = (): UploadSaveRow[] =>
    rowsAll
      .filter((r) => r.packageNo && r.verdict !== 'unmatched' && r.verdict !== 'notOrder' && r.verdict !== 'invalid')
      .map((r) => ({
        packageNo: r.packageNo!,
        carrier: r.carrier,
        verdict: r.verdict,
        trackings: trackingsOf(r).filter((t) => t.no).map((t) => ({ no: t.no, seq: t.seq, printedAt: t.printedAt, role: t.role })),
        applyChange: r.verdict === 'change' ? checked.has(r.id) : undefined
      }))

  const reportExcluded = (): ReportExcludedRow[] =>
    excludedRows.map((r) => ({
      packageNo: r.packageNo,
      rawKey: r.rawKey,
      verdict: r.verdict,
      reason: DISPATCHABLE.includes(r.verdict) ? '선택하지 않음' : r.reason,
      trackings: trackingsOf(r).map((t) => t.no).filter(Boolean)
    }))

  const saveOnly = async () => {
    if (!file || !match) return
    setBusy('save')
    try {
      const r = await api('invoice:saveUpload', { filePath: file.path, carrier, rows: saveRows() })
      toast({ level: 'success', message: `송장번호를 저장했습니다. 포장 ${r.packages}건 · 송장 ${r.trackings}개${r.fixQueued ? ` · 네이버 송장 수정 대기 ${r.fixQueued}건` : ''}` })
    } catch (e) {
      errorToast(e)
    } finally {
      setBusy(null)
    }
  }

  const dispatch = async () => {
    if (!file || !match) return
    if (!dispatchRows.length && !changeRows.length) return toast({ level: 'info', message: '발송처리할 포장을 선택하세요.' })
    if (needAsk) return toast({ level: 'warn', message: `여러 박스 ${needAsk}건의 적용 송장번호를 골라 주세요. (환경설정: 매번 선택)` })
    const ok = await dialog.confirm({
      title: dispatchRows.length ? '발송처리' : '송장 변경 반영',
      message: dispatchRows.length
        ? '선택한 포장의 최신 상태를 네이버에서 다시 확인한 뒤 발송처리합니다. 그 사이 취소요청이 생긴 포장은 자동으로 뺍니다.'
        : '발송완료 포장의 송장번호를 바꾸고 네이버 송장 수정 대기 목록에 올립니다.',
      details: (
        <CountTable
          rows={[
            ...(dispatchRows.length ? [{ label: '처리', value: `${dispatchRows.length}건 (상품주문 ${dispatchPo}건)`, tone: 'green' as const }] : []),
            ...(changeRows.length ? [{ label: '송장 변경 반영', value: `${changeRows.length}건`, tone: 'orange' as const }] : []),
            { label: '제외', value: `${excludedRows.length}건`, tone: excludedRows.length ? ('red' as const) : ('muted' as const) },
            ...(notOrderCount ? [{ label: '주문 아님 (무시)', value: `${notOrderCount}건`, tone: 'muted' as const }] : [])
          ]}
        />
      ),
      okLabel: dispatchRows.length ? `발송처리 ${dispatchRows.length}건` : '반영',
      width: 'md'
    })
    if (!ok) return
    setBusy('dispatch')
    try {
      const saved = await api('invoice:saveUpload', { filePath: file.path, carrier, rows: saveRows() })
      if (!dispatchRows.length) {
        toast({ level: 'success', message: `송장 변경 ${saved.changes}건을 반영했습니다. 네이버 송장 수정 대기 ${saved.fixQueued}건` })
        await runMatch(file, cols, manualLinks, manualTracking, { checked, overrides })
        return
      }
      const view = await api('invoice:dispatch', {
        carrier,
        fileName: file.path,
        groups: dispatchRows.map((r) => ({ packageNo: r.packageNo!, carrier: r.carrier, trackingNo: appliedOf(r)!, productOrderIds: r.productOrderIds }))
      })
      setResult({ view, excluded: reportExcluded() })
      const c = countResults(view)
      toast({
        level: c.pkg.fail ? 'warn' : 'success',
        message: `발송처리 결과: 성공 ${c.pkg.success}건 · 실패 ${c.pkg.fail}건 · 제외 ${c.pkg.excluded}건`,
        action: { label: '처리 내역 보기', navigate: { page: 'jobs' } }
      })
    } catch (e) {
      errorToast(e, '발송처리를 시작하지 못했습니다.')
    } finally {
      setBusy(null)
    }
  }

  // ── 결과: 실패 건 다시 시도 ──
  const retryFailed = async () => {
    if (!result) return
    const failed = result.view.groups.filter((g) => g.result === 'fail' || g.result === 'partial')
    if (!failed.length) return
    const groups = failed.map((g) => ({ packageNo: g.packageNo, carrier: g.carrier, trackingNo: g.trackingNo, productOrderIds: g.items.filter((i) => i.result === 'fail').map((i) => i.productOrderId) }))
    const ok = await dialog.confirm({
      title: '실패 건 다시 시도',
      message: '최신 상태를 다시 확인한 뒤 실패한 상품주문만 다시 보냅니다.',
      details: <CountTable rows={[{ label: '다시 보낼 포장', value: `${groups.length}건 (상품주문 ${groups.reduce((a, g) => a + g.productOrderIds.length, 0)}건)`, tone: 'green' }]} />,
      okLabel: '다시 시도'
    })
    if (!ok) return
    setBusy('dispatch')
    try {
      const view = await api('invoice:dispatch', { carrier: result.view.carrier, fileName: file?.path ?? null, retryOf: result.view.jobId, groups })
      setResult({ view: mergeViews(result.view, view), excluded: result.excluded })
      const c = countResults(view)
      toast({ level: c.pkg.fail ? 'warn' : 'success', message: `다시 시도 결과: 성공 ${c.pkg.success}건 · 실패 ${c.pkg.fail}건 · 제외 ${c.pkg.excluded}건` })
    } catch (e) {
      errorToast(e)
    } finally {
      setBusy(null)
    }
  }

  const retryFromJob = async () => {
    if (!retryJob?.groups.length) return
    const ok = await dialog.confirm({
      title: '실패 건 다시 시도',
      message: `처리 내역 #${retryJob.jobId}에서 실패한 상품주문을 최신 상태로 다시 확인한 뒤 같은 송장번호로 다시 보냅니다.`,
      details: <CountTable rows={[{ label: '다시 보낼 포장', value: `${retryJob.groups.length}건 (상품주문 ${retryJob.groups.reduce((a, g) => a + g.productOrderIds.length, 0)}건)`, tone: 'green' }]} />,
      okLabel: '다시 시도'
    })
    if (!ok) return
    setBusy('dispatch')
    try {
      const view = await api('invoice:dispatch', {
        carrier: retryJob.carrier,
        fileName: retryJob.fileName,
        retryOf: retryJob.jobId,
        groups: retryJob.groups.map((g) => ({ packageNo: g.packageNo, carrier: g.carrier, trackingNo: g.trackingNo, productOrderIds: g.productOrderIds }))
      })
      setResult({ view, excluded: [] })
      setRetryJob(null)
    } catch (e) {
      errorToast(e)
    } finally {
      setBusy(null)
    }
  }

  // ── 결과: 이번에 발송한 주문으로 피킹 리스트·주문 내역서 출력 (발송완료 탭에서는 이번 묶음을 가려낼 수 없음) ──
  const dispatchedIds = useMemo(
    () => (result ? [...new Set(result.view.groups.flatMap((g) => g.items.filter((i) => i.result === 'success').map((i) => i.productOrderId)))] : []),
    [result]
  )
  const printDispatched = async (kind: 'picking' | 'orderSheet') => {
    const label = kind === 'picking' ? '피킹 리스트' : '주문 내역서'
    if (!dispatchedIds.length) {
      toast({ level: 'warn', message: `이번에 발송처리된 주문이 없어 ${label}를 출력할 수 없습니다.` })
      return
    }
    setBusy(kind)
    try {
      const r = await api(kind === 'picking' ? 'orders:printPicking' : 'orders:printOrderSheet', { productOrderIds: dispatchedIds })
      if (!r.opened) toast({ level: 'warn', message: `출력할 주문이 없습니다.${r.excludedCancel ? ` (취소요청 ${r.excludedCancel}건 제외)` : ''}` })
      else if (r.excludedCancel) toast({ level: 'info', message: `취소요청이 있는 ${r.excludedCancel}건은 ${label}에서 제외했습니다.` })
    } catch (e) {
      errorToast(e, `${label}를 출력하지 못했습니다.`)
    } finally {
      setBusy(null)
    }
  }

  const saveReport = async () => {
    if (!result) return
    try {
      const r = await api('invoice:saveReport', { view: result.view, excluded: result.excluded })
      setLastReport(r)
      toast({ level: 'success', message: `발송 결과 리포트를 저장했습니다: ${r.fileName}` })
    } catch (e) {
      errorToast(e)
    }
  }

  // ── 우클릭 ──
  const onContext = (r: MatchRow, e: React.MouseEvent) => {
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: '포장 직접 연결', disabled: !(r.verdict === 'unmatched' || r.verdict === 'notOrder'), onClick: () => setLinkRow(r) },
        { label: '송장번호 직접 입력', disabled: !r.packageNo || r.verdict === 'cancel' || r.verdict === 'dispatched', onClick: () => setManualRow(r) },
        { label: '송장번호 고르기', disabled: r.trackings.length < 2 || !r.packageNo, onClick: () => setPicker(r) },
        'sep',
        { label: '포장번호 복사', disabled: !r.packageNo, onClick: () => r.packageNo && void copyText(r.packageNo) },
        { label: '적용 송장번호 복사', disabled: !appliedOf(r), onClick: () => void copyText(appliedOf(r) ?? '') }
      ]
    })
  }

  const counts = match?.counts
  const pendingFix = badges.trackingFixPending

  // ── 화면 ──
  return (
    <div className="page inv-page">
      <TabBar>
        <Tabs<TabId>
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'upload', label: '송장정보 등록' },
            { id: 'fix', label: '네이버 송장 수정 대기', count: pendingFix, tone: 'red' }
          ]}
        />
      </TabBar>

      {tab === 'fix' ? (
        <FixQueuePanel />
      ) : (
        <>
          <Toolbar>
            <button className="btn" onClick={() => void pickFile()} disabled={!!busy}>
              <FileUp size={15} /> 파일 선택
            </button>
            {!file?.selfSheet && (
              <CarrierSelect
                value={carrier}
                onChange={(v) => {
                  carrierTouched.current = true
                  setCarrier(v)
                  if (file && !result) void openFile(file.path, v)
                }}
                width={150}
                title="택배사 (결과 파일 전체에 적용)"
              />
            )}
            {file && (
              <span className="upl-file-chip" title={file.path}>
                {file.fileName}
                <span className="faint"> · {file.dataRowCount.toLocaleString()}행</span>
                <button className="copy-btn" onClick={reset} aria-label="파일 닫기" title="파일 닫기">
                  <X size={13} />
                </button>
              </span>
            )}
            {file && !result && (
              <button className="btn" onClick={() => void runMatch(file, cols, manualLinks, manualTracking, { checked, overrides })} disabled={!!busy}>
                <RotateCcw size={15} /> 다시 매칭
              </button>
            )}
            <span className="spacer" />
            {result ? (
              <>
                <button className="btn" onClick={() => void retryFailed()} disabled={!!busy || !result.view.groups.some((g) => g.result === 'fail' || g.result === 'partial')}>
                  <RotateCcw size={15} /> 실패 건 다시 시도
                </button>
                <button className="btn" onClick={() => void printDispatched('picking')} disabled={!!busy || !dispatchedIds.length} title={`이번에 발송처리한 주문 ${dispatchedIds.length}건으로 피킹 리스트를 출력합니다`}>
                  <Printer size={15} /> <span className="lbl-c">피킹 리스트</span>
                </button>
                <button className="btn" onClick={() => void printDispatched('orderSheet')} disabled={!!busy || !dispatchedIds.length} title={`이번에 발송처리한 주문 ${dispatchedIds.length}건으로 주문 내역서를 출력합니다 (포장 1개당 1장)`}>
                  <FileText size={15} /> <span className="lbl-c">주문 내역서</span>
                </button>
                <button className="btn" onClick={() => void saveReport()} disabled={!!busy}>
                  <Save size={15} /> 발송 결과 리포트 저장
                </button>
                <button className="btn" onClick={() => navigate({ page: 'jobs' })}>
                  <History size={15} /> 처리 내역
                </button>
                <button className="btn primary" onClick={reset}>
                  <Upload size={15} /> 새 파일 올리기
                </button>
              </>
            ) : (
              <>
                <button className="btn" onClick={() => void saveOnly()} disabled={!!busy || !match} title="발송처리 없이 결과 파일의 송장번호만 앱에 저장합니다">
                  <Save size={15} /> 송장번호만 저장
                </button>
                <button className="btn primary" onClick={() => void dispatch()} disabled={!!busy || !match || (!dispatchRows.length && !changeRows.length)}>
                  <Send size={15} /> {dispatchRows.length ? `발송처리 ${dispatchRows.length}건` : changeRows.length ? `송장 변경 반영 ${changeRows.length}건` : '발송처리'}
                </button>
              </>
            )}
          </Toolbar>

          {pendingFix > 0 && (
            <div className="banner orange">
              <TriangleAlert size={15} /> 네이버 송장 수정 필요 {pendingFix.toLocaleString()}건 — 스마트스토어센터에서 송장번호를 고쳐 주세요.
              <span className="spacer" />
              <button className="btn sm" onClick={() => setTab('fix')}>
                목록 보기
              </button>
            </div>
          )}
          {lastReport && (
            <div className="banner green">
              <Save size={15} /> 리포트 저장됨: {lastReport.fileName}
              <span className="spacer" />
              <button className="btn sm" onClick={() => void api('app:showItemInFolder', lastReport.file).catch((e) => errorToast(e))}>
                <FolderOpen size={14} /> 폴더 열기
              </button>
            </div>
          )}

          <div
            className={`page-content flush upl-body ${dragOver ? 'drag' : ''}`}
            onDragEnter={(e) => {
              if (result || busy || !isFileDrag(e)) return
              e.preventDefault()
              dragDepth.current++
              setDragOver(true)
            }}
            onDragOver={(e) => {
              if (result || busy || !isFileDrag(e)) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
              if (!dragOver) setDragOver(true)
            }}
            onDragLeave={() => {
              dragDepth.current = Math.max(0, dragDepth.current - 1)
              if (!dragDepth.current) setDragOver(false)
            }}
            onDrop={(e) => (result || busy ? undefined : onDrop(e))}
          >
            {result ? (
              <DispatchResultPanel view={result.view} preExcluded={result.excluded.length} />
            ) : retryJob ? (
              <RetryJobPanel job={retryJob} busy={!!busy} onRetry={() => void retryFromJob()} onCancel={() => setRetryJob(null)} />
            ) : !file ? (
              <div className={`upl-drop ${dragOver ? 'drag' : ''}`} onClick={() => void pickFile()} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && void pickFile()}>
                {busy === 'read' || busy === 'retryLoad' ? (
                  <span className="spinner" />
                ) : dragOver ? (
                  <>
                    <Upload size={34} />
                    <div className="upl-drop-title">여기에 놓으면 파일을 읽습니다</div>
                    <div className="faint">{selfMode ? '송장 입력 엑셀' : `${carrierLabel(carrier)} 결과 파일`} · xls, xlsx, csv</div>
                  </>
                ) : (
                  <>
                    <Upload size={34} />
                    <div className="upl-drop-title">{selfMode ? '송장번호를 적은 송장 입력 엑셀을 여기에 끌어다 놓으세요' : '택배사 결과 파일을 여기에 끌어다 놓으세요'}</div>
                    <div className="faint">또는 눌러서 파일 선택 · xls, xlsx, csv</div>
                    <ol className="upl-steps-hint">
                      <li>
                        <b>1</b> 파일 넣기
                      </li>
                      <li>
                        <b>2</b> {selfMode ? '택배사·송장번호 확인' : '열 확인'}
                      </li>
                      <li>
                        <b>3</b> 매칭 미리보기 → 발송처리
                      </li>
                    </ol>
                  </>
                )}
              </div>
            ) : (
              <>
                {file.selfSheet ? (
                  <div className="upl-colbar">
                    <span className="upl-step-no">2</span>
                    <span className="badge blue">송장 입력 엑셀</span>
                    <span className="muted upl-by">앱에서 만든 파일입니다. 열을 알아서 읽고, 택배사는 행마다 엑셀의 택배사 칸 값을 씁니다.</span>
                    <span className="spacer" />
                    <button className="btn ghost sm" onClick={() => setShowPreview((v) => !v)}>
                      {showPreview ? <ChevronUp size={14} /> : <ChevronDown size={14} />} 파일 위 5행
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="upl-colbar">
                      <span className="upl-step-no">2</span>
                      <label className="upl-colsel">
                        <span>결과 양식</span>
                        <Select<number>
                          value={file.template?.id ?? AUTO_TEMPLATE}
                          options={[
                            { value: AUTO_TEMPLATE, label: '자동 감지' },
                            ...templates.map((t) => ({ value: t.id, label: `${t.name}${t.isDefault ? ' (기본)' : ''}` })),
                            ...(file.template && !templates.some((t) => t.id === file.template!.id) ? [{ value: file.template.id, label: file.template.name }] : [])
                          ]}
                          onChange={pickTemplate}
                          width={210}
                          className="sm"
                          disabled={!!busy}
                          title="결과 파일 양식 — 고르면 바로 다시 읽습니다"
                        />
                      </label>
                      {file.template && HOW_LABEL[file.template.how] && <span className="faint nowrap upl-by">{HOW_LABEL[file.template.how]}</span>}
                      {!file.template && <span className="faint nowrap upl-by">열 제목·값 패턴으로 찾음</span>}
                      <button className="btn sm" onClick={() => void saveToTemplate()} disabled={!curTemplate || cols.trackingCol === null || cols.keyCol === null || !!busy} title={curTemplate ? `‘${curTemplate.name}’ 양식을 지금 고른 열로 바꿉니다` : '결과 양식을 고르면 쓸 수 있습니다'}>
                        <Save size={13} /> 이 양식에 저장
                      </button>
                      <button className="btn sm" onClick={() => setSaveAsOpen(true)} disabled={cols.trackingCol === null || cols.keyCol === null || !!busy} title="지금 고른 열을 새 결과 양식으로 저장합니다">
                        <BookmarkPlus size={13} /> 새 양식으로 저장
                      </button>
                      <span className="spacer" />
                      <button className="btn ghost sm" onClick={() => setShowPreview((v) => !v)}>
                        {showPreview ? <ChevronUp size={14} /> : <ChevronDown size={14} />} 파일 위 5행
                      </button>
                    </div>
                    <div className="upl-colbar sub">
                      <ColSelect label="송장번호 열" value={cols.trackingCol} file={file} onChange={(v) => changeCol('trackingCol', v)} by={file.detectedBy.tracking} />
                      <ColSelect label="고유번호 열" value={cols.keyCol} file={file} onChange={(v) => changeCol('keyCol', v)} by={file.detectedBy.key} />
                      <ColSelect label="이름 열" value={cols.nameCol} file={file} onChange={(v) => changeCol('nameCol', v)} by={file.detectedBy.name} optional title="수취인 이름 — 주문 이름과 다르면 체크를 해제합니다" />
                      <ColSelect label="출력시각 열" value={cols.printedAtCol} file={file} onChange={(v) => changeCol('printedAtCol', v)} optional />
                      <span className="upl-hdrsel">
                        <span className="faint nowrap">제목 행</span>
                        <HeaderRowSelect rows={file.topRows} value={file.headerRow} width={180} className="sm" disabled={!!busy} onChange={(r) => void openFile(file.path, carrier, file.template?.id ?? null, r)} />
                      </span>
                      <span className="faint nowrap">
                        자리수 {match?.digitsMin ?? file.digitsMin}~{match?.digitsMax ?? file.digitsMax}
                      </span>
                    </div>
                  </>
                )}
                {file.templateNote && (
                  <div className="upl-tplnote">
                    <TriangleAlert size={14} /> {file.templateNote}
                  </div>
                )}
                {showPreview && <ResultFilePreview file={file} cols={cols} />}
                {counts && (
                  <div className="upl-verdicts">
                    <span className="upl-step-no">3</span>
                    <button className={`upl-chip ${filter === null ? 'on' : ''}`} onClick={() => setFilter(null)}>
                      전체 {rowsAll.length - notOrderCount}
                    </button>
                    {VERDICT_ORDER.filter((v) => counts[v] > 0).map((v) => (
                      <button key={v} className={`upl-chip ${filter === v ? 'on' : ''} v-${v}`} onClick={() => setFilter(filter === v ? null : v)}>
                        {MATCH_VERDICT_LABEL[v]} {counts[v]}
                      </button>
                    ))}
                    {needAsk > 0 && <span className="text-warn">적용 번호를 골라야 하는 여러 박스 {needAsk}건</span>}
                    {nameDiffCount > 0 && (
                      <span className="text-warn nowrap" title="결과 파일의 이름이 주문 수취인과 달라 체크를 해제했습니다. 확인 후 직접 체크하세요.">
                        <TriangleAlert size={13} /> 수취인 이름 다름 {nameDiffCount}건
                      </span>
                    )}
                  </div>
                )}
                {match ? (
                  <DataTable<MatchRow>
                    tableId="invoiceUploadMatch"
                    columns={columns}
                    rows={rows}
                    getRowId={(r) => r.id}
                    selectable
                    selected={checked}
                    onSelectedChange={setChecked}
                    isRowSelectable={(r) => r.selectable}
                    clickSelects={false}
                    manualSort
                    rowClassName={(r) =>
                      r.verdict === 'cancel' || r.verdict === 'unmatched' || r.verdict === 'invalid' ? 'row-danger' : r.verdict === 'reprint' || r.verdict === 'change' || r.nameMismatch ? 'row-warn' : r.verdict === 'notOrder' || r.verdict === 'dispatched' ? 'row-muted' : undefined
                    }
                    onRowDoubleClick={onDouble}
                    onRowContextMenu={onContext}
                    loading={busy === 'match'}
                    emptyText="결과 파일에 매칭할 행이 없습니다."
                  />
                ) : (
                  <div className="empty">{busy === 'match' ? <span className="spinner" /> : '송장번호 열과 고유번호 열을 골라 주세요.'}</div>
                )}
              </>
            )}
            {dragOver && file && (
              <div className="upl-drag-overlay">
                <div className="upl-drag-card">
                  <Upload size={28} />
                  <div className="upl-drop-title">파일을 놓으면 새로 읽습니다</div>
                  <div className="faint">지금 파일({file.fileName})의 매칭 결과는 지워집니다.</div>
                </div>
              </div>
            )}
          </div>

          <StatusBar>
            {result ? (
              <>
                <span>
                  발송처리 <b>{result.view.groups.length}</b>건
                </span>
                <span>처리 내역 #{result.view.jobId}</span>
                <span>{fmtDateTime(result.view.processedAt)}</span>
              </>
            ) : match ? (
              <>
                <span>
                  처리 <b>{dispatchRows.length.toLocaleString()}</b>건 (상품주문 <b>{dispatchPo.toLocaleString()}</b>건)
                </span>
                {changeRows.length > 0 && (
                  <span>
                    송장 변경 <b>{changeRows.length}</b>건
                  </span>
                )}
                <span>
                  제외 <b>{excludedRows.length.toLocaleString()}</b>건
                </span>
                {notOrderCount > 0 && <span className="faint">주문 아님 {notOrderCount}건</span>}
              </>
            ) : (
              <span className="faint">{carrierLabel(carrier)} 결과 파일을 올려 주세요.</span>
            )}
          </StatusBar>
        </>
      )}

      <ContextMenu state={menu} onClose={() => setMenu(null)} />
      <TrackingPickerDialog
        row={picker ? { ...picker, trackings: trackingsOf(picker) } : null}
        onClose={() => setPicker(null)}
        onApply={(list) => {
          if (picker) {
            setOverrides((o) => ({ ...o, [picker.id]: list }))
            if (picker.selectable) setChecked((c) => new Set([...c, picker.id]))
          }
          setPicker(null)
        }}
      />
      <SaveAsTemplateDialog
        open={saveAsOpen}
        carrier={carrier}
        templates={templates}
        summary={
          file
            ? [
                { label: '고유번호 열', value: cols.keyCol !== null ? specOf(cols.keyCol, file) : '–' },
                { label: '송장번호 열', value: cols.trackingCol !== null ? specOf(cols.trackingCol, file) : '–' },
                { label: '이름 열', value: cols.nameCol !== null ? specOf(cols.nameCol, file) : '없음' }
              ]
            : []
        }
        onClose={() => setSaveAsOpen(false)}
        onSave={saveAsTemplate}
      />
      <LinkPackageDialog
        row={linkRow}
        onClose={() => setLinkRow(null)}
        onPick={(no) => {
          if (!file || !linkRow) return
          const links = { ...manualLinks, [linkRow.rawKey]: no }
          setManualLinks(links)
          setLinkRow(null)
          void runMatch(file, cols, links, manualTracking, { checked, overrides, autoCheck: [`P:${no}`] })
        }}
      />
      <ManualTrackingDialog
        row={manualRow}
        onClose={() => setManualRow(null)}
        onApply={(no) => {
          if (!file || !manualRow) return
          const mt = { ...manualTracking, [manualRow.id]: no }
          const ov = { ...overrides }
          delete ov[manualRow.id]
          setManualTracking(mt)
          setManualRow(null)
          void runMatch(file, cols, manualLinks, mt, { checked, overrides: ov, autoCheck: [manualRow.id] })
        }}
      />
    </div>
  )
}

/** 재시도 결과를 기존 결과에 합친다 (같은 포장은 상품주문별로 갱신) */
function mergeViews(base: DispatchView, next: DispatchView): DispatchView {
  const groups = base.groups.map((g) => {
    const n = next.groups.find((x) => x.packageNo === g.packageNo)
    if (!n) return g
    const items = g.items.map((it) => n.items.find((x) => x.productOrderId === it.productOrderId) ?? it)
    const ok = items.filter((i) => i.result === 'success').length
    const result: DispatchView['groups'][number]['result'] = ok === items.length ? 'success' : items.every((i) => i.result === 'excluded') ? 'excluded' : ok ? 'partial' : n.result === 'excluded' ? 'excluded' : 'fail'
    return { ...g, items, result, reason: n.reason || (result === 'success' ? '' : g.reason) }
  })
  return { ...base, jobId: next.jobId, processedAt: next.processedAt, excludedOnRecheck: base.excludedOnRecheck + next.excludedOnRecheck, groups }
}

function ColSelect({ label, value, file, onChange, optional, by, title }: { label: string; value: number | null; file: ResultFileInfo; onChange: (v: number | null) => void; optional?: boolean; by?: DetectSource | null; title?: string }) {
  const opts = [{ value: -1, label: optional ? '없음' : '선택하세요' }, ...file.columns.map((c) => ({ value: c.index, label: `${c.letter}${c.title ? ` · ${c.title}` : ''}` }))]
  const byLabel = by === 'template' ? '양식' : by === 'title' ? '열 제목' : by === 'pattern' ? '값 패턴' : null
  return (
    <label className="upl-colsel" title={title}>
      <span>{label}</span>
      <Select<number> value={value ?? -1} options={opts} onChange={(v) => onChange(v < 0 ? null : v)} width={150} className={`sm ${value === null && !optional ? 'need' : ''}`} />
      {byLabel && value !== null && <span className="faint upl-by">{byLabel}</span>}
    </label>
  )
}

function RetryJobPanel({ job, busy, onRetry, onCancel }: { job: RetryJobInfo; busy: boolean; onRetry: () => void; onCancel: () => void }) {
  return (
    <div className="upl-retry">
      <div className="upl-retry-head">
        <div>
          <div className="section-title">처리 내역 #{job.jobId} 실패 건 다시 시도</div>
          <div className="faint">
            {fmtDateTime(job.startedAt)} · {carrierLabel(job.carrier)} · 실패 포장 {job.groups.length}건
          </div>
        </div>
        <span className="spacer" />
        <button className="btn" onClick={onCancel}>
          닫기
        </button>
        <button className="btn primary" onClick={onRetry} disabled={busy || !job.groups.length}>
          <RotateCcw size={15} /> 다시 시도 {job.groups.length}건
        </button>
      </div>
      <div className="upl-retry-list">
        {!job.groups.length && <div className="empty">다시 보낼 실패 건이 없습니다.</div>}
        {job.groups.map((g) => (
          <div key={g.packageNo} className="upl-retry-item">
            <span className="inv-mono">{g.packageNo}</span>
            <span>{g.receiverName}</span>
            <span className="inv-mono">{g.trackingNo}</span>
            <span className="faint">상품주문 {g.productOrderIds.length}건</span>
            <span className="text-danger ellipsis" title={g.reason}>
              {g.reason}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
