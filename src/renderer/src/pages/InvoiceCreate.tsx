// 송장 만들기 (5장) — 한 행 = 포장 그룹 1개 (택배 엑셀의 한 줄)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Ban,
  Boxes,
  ChevronDown,
  ClipboardList,
  Copy,
  FileSpreadsheet,
  FolderOpen,
  Link2,
  ListChecks,
  MapPin,
  PackageOpen,
  Printer,
  RefreshCw,
  SlidersHorizontal,
  Ticket,
  Unlink,
  X
} from 'lucide-react'
import { Toolbar, StatusBar } from '@/components/Layout'
import { DataTable, type Column, type DataTableHandle } from '@/components/DataTable'
import { ContextMenu, type MenuEntry, type MenuState } from '@/components/ContextMenu'
import { Checkbox, SearchInput, Select } from '@/components/Inputs'
import { CountTable, useDialog } from '@/components/Modal'
import { useToast } from '@/components/Toast'
import { useIpc } from '@/hooks/useIpc'
import { api, copyText } from '@/lib/api'
import { useApp } from '@/lib/app-context'
import { normalizeTel, won } from '@shared/format'
import type { FareType } from '@shared/settings'
import type { ExportResult, PackagePatch, PackageRow } from '@shared/ipc/invoice'
import { EditableNumber, EditableText, PackageStatusCell, WarningIcons, fileBaseName, useErrorToast, warningText } from './invoice/cells'
import BatchEditPopover from './invoice/BatchEditPopover'
import TrackingChangeDialog from './invoice/TrackingChangeDialog'
import AddressChangeDialog from './orders/AddressChangeDialog'
import './invoice/invoice.css'

const FARE_TYPES: FareType[] = ['신용', '선불', '착불']

function matches(r: PackageRow, q: string): boolean {
  if (!q) return true
  const s = q.trim().toLowerCase()
  if (!s) return true
  const digits = s.replace(/[^0-9]/g, '')
  return (
    r.packageNo.includes(s) ||
    r.receiverName.toLowerCase().includes(s) ||
    r.orderIds.some((o) => o.includes(s)) ||
    r.labelName.toLowerCase().includes(s) ||
    r.lines.some((l) => l.text.toLowerCase().includes(s)) ||
    (digits.length >= 4 && (normalizeTel(r.tel1).endsWith(digits) || normalizeTel(r.tel2).endsWith(digits)))
  )
}

export default function InvoiceCreatePage() {
  const { settings, nav, navigate } = useApp()
  const dialog = useDialog()
  const toast = useToast()
  const errorToast = useErrorToast()
  const [showAll, setShowAll] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [batchAnchor, setBatchAnchor] = useState<HTMLElement | null>(null)
  const [addrTarget, setAddrTarget] = useState<string[] | null>(null)
  const [trackTarget, setTrackTarget] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [lastExport, setLastExport] = useState<{ file: string; fileName: string; count: number } | null>(null)
  const [templateId, setTemplateId] = useState<number | null>(null)
  const tableRef = useRef<DataTableHandle<PackageRow>>(null)

  const list = useIpc('invoice:list', { showAll }, { scopes: ['packages', 'orders', 'trackingFix', 'items', 'settings'], enabled: loaded })
  const templates = useIpc('invoice:templates', undefined, { scopes: ['settings'] })
  const bundleMode = settings?.shipping.bundleMode ?? 'app'

  // 처음 열 때 배송준비 주문을 포장으로 불러온다
  const load = useCallback(
    async (manual: boolean) => {
      setBusy('load')
      try {
        const r = await api('invoice:load')
        if (manual) {
          const parts = [r.created ? `새 포장 ${r.created}건` : '', r.added ? `기존 포장에 ${r.added}건 추가` : '', r.removedCanceled ? `취소완료 ${r.removedCanceled}건 제외` : ''].filter(Boolean)
          toast({ level: parts.length ? 'success' : 'info', message: parts.length ? `배송준비 주문을 불러왔습니다. ${parts.join(', ')}` : '새로 불러올 배송준비 주문이 없습니다.' })
        }
      } catch (e) {
        errorToast(e, '배송준비 주문을 불러오지 못했습니다.')
      } finally {
        setBusy(null)
        setLoaded(true)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )
  useEffect(() => {
    void load(false)
  }, [load])

  // 기본 양식
  useEffect(() => {
    if (!templates.data?.length) return
    setTemplateId((cur) => {
      if (cur !== null && templates.data!.some((t) => t.id === cur)) return cur
      const def = settings?.export.defaultTemplateId
      return templates.data!.find((t) => t.id === def)?.id ?? templates.data![0].id
    })
  }, [templates.data, settings?.export.defaultTemplateId])

  const allRows = useMemo(() => list.data?.rows ?? [], [list.data])
  const rows = useMemo(() => allRows.filter((r) => matches(r, query)), [allRows, query])
  const rowMap = useMemo(() => new Map(allRows.map((r) => [r.packageNo, r])), [allRows])

  // 사라진 행은 선택에서 뺀다
  useEffect(() => {
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => rowMap.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [rowMap])

  // 다른 화면에서 넘어온 선택
  // params.productOrderIds: 주문 '송장 만들기로 보내기' (불러온 뒤 그 주문의 포장 선택)
  // params.reexport: 배송지 변경 후 다시 저장할 포장번호
  const [pending, setPending] = useState<{ ids: Set<string>; reexport: boolean } | null>(null)
  useEffect(() => {
    if (nav.page !== 'invoiceCreate') return
    const p = nav.params ?? {}
    const split = (v?: string) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean)
    const pos = split(p.productOrderIds ?? p.select)
    const re = split(p.reexport)
    if (!pos.length && !re.length) return
    setQuery('')
    setPending({ ids: new Set([...pos, ...re]), reexport: re.length > 0 })
    if (pos.length) void load(false).then(() => list.reload())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav])
  useEffect(() => {
    if (!pending || !list.data || list.loading || busy === 'load') return
    const hit = list.data.rows.filter((r) => pending.ids.has(r.packageNo) || r.productOrderIds.some((po) => pending.ids.has(po))).map((r) => r.packageNo)
    const wantedPkgs = [...pending.ids].filter((x) => /^\d{6}-\d{3,4}$/.test(x)).length
    if (!showAll && (hit.length === 0 || (pending.reexport && hit.length < wantedPkgs))) {
      setShowAll(true)
      return
    }
    setSelected(new Set(hit))
    setPending(null)
    if (!hit.length) toast({ level: 'info', message: '넘겨받은 주문의 포장을 찾지 못했습니다. 배송준비 상태인지 확인하세요.' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, list.data, list.loading, busy])

  const selRows = useMemo(() => rows.filter((r) => selected.has(r.packageNo)), [rows, selected])
  const targetRows = (): PackageRow[] => {
    const visible = tableRef.current?.getVisibleRows() ?? rows
    return selected.size ? visible.filter((r) => selected.has(r.packageNo)) : visible
  }

  const mutate = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    try {
      await fn()
    } catch (e) {
      errorToast(e)
    } finally {
      setBusy(null)
    }
  }

  const update = (nos: string[], patch: PackagePatch) =>
    mutate('update', async () => {
      const r = await api('invoice:update', { packageNos: nos, patch })
      if (r.reexportMarked) toast({ level: 'warn', message: `이미 엑셀을 만든 포장 ${r.reexportMarked}건이 바뀌었습니다. 택배 엑셀을 다시 만들고 송장을 재출력해야 합니다.` })
    })

  // ── 합포장 ──
  const bundleAll = async () => {
    const n = list.data?.candidateGroups ?? 0
    if (!n) return toast({ level: 'info', message: '묶을 합포장 후보가 없습니다. (작성 전 포장만 자동으로 묶습니다)' })
    const ok = await dialog.confirm({
      title: '합포장 후보 모두 묶기',
      message: '수취인 이름·휴대폰·주소가 모두 같은 작성 전 포장을 하나로 묶습니다.\n묶은 포장은 박스수량 1, 운임은 기본값으로 바뀝니다.',
      details: <CountTable rows={[{ label: '묶을 후보', value: `${n}묶음`, tone: 'green' }]} />,
      okLabel: '묶기'
    })
    if (!ok) return
    await mutate('bundle', async () => {
      const r = await api('invoice:bundleAll')
      toast({ level: 'success', message: `${r.groups}묶음으로 합포장했습니다. (포장 ${r.merged}개 합침)` })
    })
  }

  const bundleSelected = async (nos: string[]) => {
    const rs = nos.map((n) => rowMap.get(n)).filter((r): r is PackageRow => !!r)
    if (rs.length < 2) return toast({ level: 'info', message: '묶을 포장을 2개 이상 선택하세요.' })
    const blocked = rs.filter((r) => r.cancelRequested || r.displayStatus === 'dispatched')
    if (blocked.length) return toast({ level: 'warn', message: `취소요청이 있거나 이미 발송된 포장 ${blocked.length}건은 묶을 수 없습니다.` })
    const keys = new Set(rs.map((r) => r.bundleKey ?? ''))
    const exported = rs.filter((r) => r.exportCount > 0).length
    if (keys.size > 1 || exported) {
      const ok = await dialog.confirm({
        title: '선택 묶기',
        message: [
          keys.size > 1 ? '수취인·연락처·주소가 서로 다른 포장이 있습니다. 묶으면 가장 먼저 만든 포장의 배송지로 발송됩니다.' : '',
          exported ? '이미 택배 엑셀을 만든 포장이 있습니다. 택배사 프로그램에서 기존 접수 건을 지우고 다시 접수해야 합니다.' : ''
        ]
          .filter(Boolean)
          .join('\n\n'),
        details: <CountTable rows={[{ label: '묶을 포장', value: `${rs.length}개` }, ...(exported ? [{ label: '이미 엑셀을 만든 포장', value: `${exported}개`, tone: 'orange' as const }] : [])]} />,
        okLabel: '묶기'
      })
      if (!ok) return
    }
    await mutate('bundle', async () => {
      const r = await api('invoice:bundle', { packageNos: rs.map((x) => x.packageNo) })
      setSelected(new Set([r.packageNo]))
      toast({ level: 'success', message: `포장 ${r.packageNo}(으)로 ${r.merged + 1}개를 묶었습니다.` })
    })
  }

  const unbundle = async (nos: string[]) => {
    const rs = nos.map((n) => rowMap.get(n)).filter((r): r is PackageRow => !!r && r.orderIds.length > 1)
    if (!rs.length) return toast({ level: 'info', message: '선택한 포장 중 묶음(합포장)이 없습니다.' })
    const ok = await dialog.confirm({
      title: '묶음 풀기',
      message: '주문번호마다 포장을 하나씩 다시 만듭니다. 첫 주문은 지금 포장번호를 그대로 씁니다.',
      details: <CountTable rows={[{ label: '풀 묶음', value: `${rs.length}개` }, { label: '새로 만들 포장', value: `${rs.reduce((a, r) => a + r.orderIds.length - 1, 0)}개` }]} />,
      okLabel: '풀기'
    })
    if (!ok) return
    await mutate('unbundle', async () => {
      const r = await api('invoice:unbundle', { packageNos: rs.map((x) => x.packageNo) })
      toast({ level: 'success', message: `묶음을 풀어 포장 ${r.created}개를 새로 만들었습니다.` })
    })
  }

  // ── 택배 엑셀 저장 ──
  const exportRows = async (targets: PackageRow[], opts: { reexport?: boolean; saveAs?: boolean } = {}) => {
    if (!targets.length) return toast({ level: 'info', message: '저장할 포장이 없습니다.' })
    const cancel = targets.filter((r) => r.cancelRequested)
    const shipped = targets.filter((r) => !r.cancelRequested && (r.displayStatus === 'dispatched' || r.status === 'partial'))
    const ok = targets.filter((r) => !r.cancelRequested && r.displayStatus !== 'dispatched' && r.status !== 'partial')
    if (!ok.length) return toast({ level: 'warn', message: '선택한 포장이 모두 취소요청이거나 이미 발송되어 엑셀을 만들 수 없습니다.' })
    const dup = ok.filter((r) => r.exportCount > 0)
    const noAddr = ok.filter((r) => r.warnings.includes('noAddress') || r.warnings.includes('noPhone'))
    const tpl = templates.data?.find((t) => t.id === templateId)
    if (dup.length || cancel.length || shipped.length || noAddr.length) {
      const confirmed = await dialog.confirm({
        title: '택배 엑셀 저장',
        message: dup.length
          ? opts.reexport
            ? '이미 택배사에 접수한 포장을 다시 저장합니다. 택배사 프로그램에서 기존 접수 건을 지우고 새 파일로 다시 접수한 뒤 송장을 재출력하세요.'
            : '이미 엑셀을 만든 포장이 있습니다. 다시 저장해 택배사에 올리면 중복 접수될 수 있습니다.'
          : '아래 포장은 엑셀에서 빠지거나 확인이 필요합니다.',
        details: (
          <CountTable
            rows={[
              { label: `저장할 포장${tpl ? ` (${tpl.name} 양식)` : ''}`, value: `${ok.length}건`, tone: 'green' },
              ...(dup.length ? [{ label: '이미 엑셀을 만든 포장 (중복 접수 주의)', value: `${dup.length}건`, tone: 'orange' as const }] : []),
              ...(noAddr.length ? [{ label: '주소·연락처 누락', value: `${noAddr.length}건`, tone: 'orange' as const }] : []),
              ...(cancel.length ? [{ label: '취소요청 포함 — 제외', value: `${cancel.length}건`, tone: 'red' as const }] : []),
              ...(shipped.length ? [{ label: '이미 발송 — 제외', value: `${shipped.length}건`, tone: 'muted' as const }] : [])
            ]}
          />
        ),
        okLabel: '저장',
        width: 'md'
      })
      if (!confirmed) return
    }
    let saved: ExportResult | null = null
    await mutate('export', async () => {
      const r = await api('invoice:export', { packageNos: ok.map((x) => x.packageNo), templateId, saveAs: !!opts.saveAs })
      if ('canceled' in r) return
      saved = r
      setLastExport({ file: r.file, fileName: r.fileName, count: r.count })
      setSelected(new Set())
    })
    if (saved) await afterExport(saved)
  }

  /** 저장 완료 안내 → (설정에 따라) 송장 올리기로 이동 */
  const afterExport = async (r: ExportResult) => {
    const summary = `${r.count}건${r.bundledCount ? ` (합포장 ${r.bundledCount}건)` : ''}`
    if (!settings?.export.goToUploadAfterExport) {
      toast({ level: 'success', message: `택배 엑셀을 저장했습니다. ${summary}` })
      return
    }
    await dialog.alert({
      title: '택배 엑셀 저장 완료',
      message: '택배사 프로그램에 이 파일을 올려 송장을 출력한 뒤, 택배사에서 받은 결과 파일을 송장 올리기에 넣어 주세요. 확인을 누르면 송장 올리기 화면으로 이동합니다.',
      details: (
        <div className="col" style={{ gap: 10 }}>
          <CountTable
            rows={[
              { label: '저장한 포장', value: summary, tone: 'green' },
              { label: '파일', value: r.fileName }
            ]}
          />
          <div>
            <button className="btn sm" onClick={() => void api('app:showItemInFolder', r.file).catch((e) => errorToast(e))}>
              <FolderOpen size={14} /> 저장 폴더 열기
            </button>
          </div>
        </div>
      ),
      okLabel: '송장 올리기로 이동'
    })
    navigate({ page: 'invoiceUpload' })
  }

  // ── 출력 ──
  const printPicking = async () => {
    const t = targetRows()
    if (!t.length) return toast({ level: 'info', message: '출력할 포장이 없습니다.' })
    await mutate('print', async () => {
      const r = await api('orders:printPicking', { productOrderIds: t.flatMap((x) => x.productOrderIds) })
      if (r.excludedCancel) toast({ level: 'warn', message: `취소요청 ${r.excludedCancel}건은 피킹 리스트에서 뺐습니다.` })
    })
  }
  const printPacking = async () => {
    const t = targetRows()
    if (!t.length) return toast({ level: 'info', message: '출력할 포장이 없습니다.' })
    const cancel = t.filter((r) => r.cancelRequested)
    if (cancel.length) {
      const ok = await dialog.confirm({
        title: '포장 확인표 출력',
        message: '취소요청이 생긴 포장은 포장 확인표에 넣지 않습니다. 스마트스토어센터에서 먼저 처리하세요.',
        details: (
          <CountTable
            rows={[
              { label: '출력할 포장', value: `${t.length - cancel.length}건`, tone: 'green' },
              { label: '취소요청 — 제외', value: `${cancel.length}건`, tone: 'red' }
            ]}
          />
        ),
        okLabel: '출력'
      })
      if (!ok || t.length === cancel.length) return
    }
    await mutate('print', async () => {
      const r = await api('invoice:printPacking', { packageNos: t.map((x) => x.packageNo) })
      if (!r.opened) toast({ level: 'info', message: '출력할 포장이 없습니다.' })
    })
  }

  // ── 우클릭 ──
  const onContext = (row: PackageRow, e: React.MouseEvent, ids: Set<string>) => {
    const sel = ids.size ? [...ids] : [row.packageNo]
    const shipped = row.displayStatus === 'dispatched'
    const items: MenuEntry[] = [
      { label: '배송지 변경', icon: <MapPin size={14} />, disabled: shipped, onClick: () => setAddrTarget(row.productOrderIds) },
      { label: '송장번호 변경', icon: <Ticket size={14} />, onClick: () => setTrackTarget(row.packageNo) },
      'sep'
    ]
    if (bundleMode === 'app') {
      items.push(
        { label: `선택 묶기 (${sel.length}개)`, icon: <Link2 size={14} />, disabled: sel.length < 2, onClick: () => void bundleSelected(sel) },
        { label: '묶음 풀기', icon: <Unlink size={14} />, disabled: !sel.some((n) => (rowMap.get(n)?.orderIds.length ?? 0) > 1), onClick: () => void unbundle(sel) }
      )
    }
    if (bundleMode !== 'none' && row.candidateCount > 0 && row.bundleKey) {
      items.push({
        label: `같은 배송지 후보 선택 (${row.candidateCount + 1}개)`,
        icon: <ListChecks size={14} />,
        onClick: () => setSelected(new Set(rows.filter((r) => r.bundleKey === row.bundleKey).map((r) => r.packageNo)))
      })
    }
    if (items[items.length - 1] !== 'sep') items.push('sep')
    items.push(
      { label: '포장번호 복사', icon: <Copy size={14} />, hint: row.packageNo, onClick: () => void copyText(sel.join('\n')).then(() => toast({ level: 'success', message: '포장번호를 복사했습니다.' })) },
      { label: '주문번호 복사', icon: <Copy size={14} />, onClick: () => void copyText(row.orderIds.join('\n')).then(() => toast({ level: 'success', message: '주문번호를 복사했습니다.' })) },
      'sep',
      { label: '택배 엑셀 저장 (선택)', icon: <FileSpreadsheet size={14} />, onClick: () => void exportRows(sel.map((n) => rowMap.get(n)).filter((r): r is PackageRow => !!r)) }
    )
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  // ── 열 ──
  const columns = useMemo<Column<PackageRow>[]>(() => {
    const editable = (r: PackageRow) => r.displayStatus !== 'dispatched' && r.status !== 'partial'
    const cols: Column<PackageRow>[] = [
      { id: 'packageNo', header: '포장번호', value: (r) => r.packageNo, width: 104, alwaysVisible: true, className: 'inv-mono' },
      {
        id: 'bundle',
        header: '합포장',
        title: '합포장',
        width: 70,
        align: 'center',
        value: (r) => (r.orderIds.length > 1 ? r.orderIds.length : r.candidateCount ? 0.5 : 0),
        exportValue: (r) => (r.orderIds.length > 1 ? `합 ${r.orderIds.length}` : r.candidateCount ? `후보 ${r.candidateCount + 1}` : ''),
        cell: (r) =>
          r.orderIds.length > 1 ? (
            <span className="inv-bundle" title={`주문 ${r.orderIds.length}개를 한 상자로 묶었습니다`}>
              합 {r.orderIds.length}
            </span>
          ) : r.candidateCount > 0 && bundleMode !== 'none' ? (
            <span className="inv-candidate" title={`같은 배송지 포장 ${r.candidateCount + 1}개 — 합포장 후보`}>
              <Boxes size={13} /> {r.candidateCount + 1}
            </span>
          ) : null
      },
      { id: 'receiver', header: '수취인', value: (r) => r.receiverName, width: 84, ellipsis: true },
      { id: 'tel', header: '연락처', value: (r) => r.tel1 || r.tel2, width: 116 },
      { id: 'address', header: '주소', value: (r) => [r.addr1, r.addr2].filter(Boolean).join(' '), width: 200, ellipsis: true, exportValue: (r) => `${r.zip ? `(${r.zip}) ` : ''}${[r.addr1, r.addr2].filter(Boolean).join(' ')}` },
      {
        id: 'contents',
        header: '내용물',
        value: (r) => r.contentsFull.join(', '),
        exportValue: (r) => r.contentsFull.join('\n'),
        width: 210,
        wrap: true,
        cell: (r) => (
          <div className="inv-contents" title={r.contentsFull.join('\n')}>
            {r.contentsText}
          </div>
        )
      },
      {
        id: 'label',
        header: '물품명',
        value: (r) => r.labelName,
        width: 150,
        interactive: true,
        // 입력칸은 줄바꿈을 담을 수 없어 ' / '로 보여 주고, '줄바꿈' 방식이면 저장할 때 다시 줄바꿈으로 바꾼다
        cell: (r) => {
          const shown = r.labelName.replace(/\n/g, ' / ')
          const newlineMode = settings?.print.labelMulti === 'newline'
          return (
            <EditableText
              value={shown}
              overridden={r.labelOverridden}
              disabled={!editable(r)}
              title={r.labelOverridden ? `직접 입력함 — 비우면 자동(${r.labelAuto.replace(/\n/g, ' / ')})으로 되돌립니다` : `송장 물품명 (자동 규칙)${newlineMode ? " — ' / '는 엑셀에서 줄바꿈으로 들어갑니다" : ''}`}
              placeholder={r.labelAuto.replace(/\n/g, ' / ')}
              maxLength={(settings?.print.labelMaxLength ?? 30) * (newlineMode ? 10 : 2)}
              onCommit={(v) => {
                const t = v.trim()
                const stored = newlineMode ? t.split(/\s+\/\s+/).map((x) => x.trim()).filter(Boolean).join('\n') : t
                void update([r.packageNo], { labelName: stored || null })
              }}
            />
          )
        }
      },
      { id: 'qty', header: '총 수량', value: (r) => r.totalQty, width: 62, align: 'right' },
      {
        id: 'box',
        header: '박스',
        title: '박스수량',
        value: (r) => r.boxQty,
        width: 60,
        align: 'right',
        interactive: true,
        cell: (r) => <EditableNumber value={r.boxQty} min={1} max={99} disabled={!editable(r)} onCommit={(v) => v && void update([r.packageNo], { boxQty: v })} />
      },
      {
        id: 'fareType',
        header: '운임구분',
        value: (r) => r.fareType,
        width: 78,
        interactive: true,
        cell: (r) => (
          <select className="cell-input" value={r.fareType} disabled={!editable(r)} onChange={(e) => void update([r.packageNo], { fareType: e.target.value as FareType })}>
            {FARE_TYPES.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        )
      },
      {
        id: 'fare',
        header: '운임',
        value: (r) => r.fare ?? null,
        width: 80,
        align: 'right',
        interactive: true,
        exportType: 'number',
        cell: (r) => <EditableNumber value={r.fare} min={0} max={9999999} allowEmpty placeholder="–" disabled={!editable(r)} onCommit={(v) => void update([r.packageNo], { fare: v })} />
      },
      {
        id: 'memo',
        header: '배송메시지',
        value: (r) => r.deliveryMemo,
        width: 160,
        interactive: true,
        cell: (r) => (
          <EditableText
            value={r.deliveryMemo}
            overridden={r.memoOverridden}
            disabled={!editable(r)}
            title={r.memoOverridden ? `송장용으로 고침 — 비우면 주문 메시지(${r.memoAuto || '없음'})로 되돌립니다` : r.deliveryMemo || '배송메시지 없음'}
            placeholder={r.memoAuto || '없음'}
            onCommit={(v) => void update([r.packageNo], { deliveryMemo: v.trim() || null })}
          />
        )
      },
      { id: 'orderIds', header: '주문번호', value: (r) => r.orderIds.join(', '), width: 150, ellipsis: true, className: 'inv-mono' },
      {
        id: 'status',
        header: '상태',
        value: (r) => (r.cancelRequested ? '취소요청' : r.displayStatus),
        exportValue: (r) => (r.cancelRequested ? '취소요청' : r.displayStatus === 'exported' ? `엑셀 생성됨 ${fileBaseName(r.exportedFile)}` : r.displayStatus === 'dispatched' ? '발송완료' : '작성 전'),
        width: 160,
        cell: (r) => <PackageStatusCell row={r} />
      },
      {
        id: 'warn',
        header: '경고',
        value: (r) => r.warnings.length,
        exportValue: (r) => warningText(r.warnings),
        width: 92,
        cell: (r) => <WarningIcons warnings={r.warnings} />
      }
    ]
    return cols
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bundleMode, settings?.print.labelMaxLength])

  // ── 요약 ──
  const summaryOf = selRows.length ? selRows : rows
  const boxes = summaryOf.reduce((a, r) => a + r.boxQty, 0)
  const fareSum = summaryOf.reduce((a, r) => a + (r.fare ?? 0), 0)
  const bundledCount = summaryOf.filter((r) => r.orderIds.length > 1).length
  const cancelPkgs = allRows.filter((r) => r.cancelRequested)
  const reexport = allRows.filter((r) => r.needsReexport && !r.cancelRequested)
  const tplOptions = (templates.data ?? []).map((t) => ({ value: t.id, label: `${t.name}${t.needsSampleCheck ? ' (확인 필요)' : ''}` }))

  const defaults = {
    boxQty: selRows[0]?.boxQty ?? settings?.shipping.boxQty ?? 1,
    fareType: selRows[0]?.fareType ?? settings?.shipping.fareType ?? '신용',
    fare: selRows[0]?.fare ?? settings?.shipping.fare ?? null
  }

  return (
    <div className="page inv-page">
      <Toolbar>
        <button className="btn" onClick={() => void load(true)} disabled={busy === 'load'}>
          <RefreshCw size={15} className={busy === 'load' ? 'spin' : ''} /> 배송준비 <span className="lbl-c">주문 </span>불러오기
        </button>
        <Checkbox checked={showAll} onChange={setShowAll} title="이미 엑셀을 만든 포장과 발송된 포장도 함께 봅니다">
          작성된 것도 보기
        </Checkbox>
        <SearchInput value={query} onChange={setQuery} placeholder="수취인·포장번호·주문번호·상품" width={190} />
        {bundleMode === 'app' && (
          <>
            <span className="sep" />
            <button className="btn" onClick={() => void bundleAll()} disabled={!!busy || !(list.data?.candidateGroups ?? 0)} title="같은 수취인·휴대폰·주소의 작성 전 포장을 모두 묶습니다">
              <Boxes size={15} /> <span className="lbl-c">후보 모두 묶기</span>{list.data?.candidateGroups ? ` (${list.data.candidateGroups})` : ''}
            </button>
            <button className="btn" onClick={() => void bundleSelected([...selected])} disabled={!!busy || selected.size < 2} title="선택 묶기">
              <Link2 size={15} /> <span className="lbl-c">선택 묶기</span>
            </button>
            <button className="btn" onClick={() => void unbundle([...selected])} disabled={!!busy || !selRows.some((r) => r.orderIds.length > 1)} title="묶음 풀기">
              <Unlink size={15} /> <span className="lbl-c">묶음 풀기</span>
            </button>
          </>
        )}
        <span className="sep" />
        <button className="btn" onClick={(e) => setBatchAnchor(e.currentTarget)} disabled={!selected.size} title="선택 항목 일괄 변경 (박스수량·운임구분·운임)">
          <SlidersHorizontal size={15} /> <span className="lbl-c">일괄 변경</span>
        </button>
        <span className="sep" />
        <Select value={templateId ?? 0} options={tplOptions.length ? tplOptions : [{ value: 0, label: '양식 불러오는 중' }]} onChange={(v) => setTemplateId(v)} width={150} title="택배사 양식" />
        <div className="btn-split">
          <button className="btn primary" onClick={() => void exportRows(targetRows())} disabled={!!busy || !rows.length || !templateId} title={settings?.export.askSaveLocation ? '저장할 위치를 고른 뒤 저장합니다' : '환경설정의 저장 폴더에 저장합니다'}>
            <FileSpreadsheet size={15} /> 택배 엑셀 저장{selected.size ? ` (${selected.size})` : ''}
          </button>
          <button
            className="btn primary btn-split-more"
            disabled={!!busy || !rows.length || !templateId}
            aria-label="저장 방법 더 보기"
            title="다른 위치에 저장"
            onClick={(e) => {
              const b = e.currentTarget.getBoundingClientRect()
              setMenu({
                x: b.left,
                y: b.bottom + 4,
                items: [
                  { label: '다른 위치에 저장…', icon: <FolderOpen size={14} />, onClick: () => void exportRows(targetRows(), { saveAs: true }) },
                  { label: '저장 폴더 열기', icon: <FolderOpen size={14} />, onClick: () => void api('app:openPath', settings?.export.outputDir || 'output').catch((err) => errorToast(err)) },
                  'sep',
                  { label: '저장 위치·파일명 설정', icon: <SlidersHorizontal size={14} />, onClick: () => void api('win:openSettings', 'export') }
                ]
              })
            }}
          >
            <ChevronDown size={14} />
          </button>
        </div>
        <span className="sep" />
        <button className="btn" onClick={() => void printPicking()} disabled={!!busy || !rows.length} title="피킹 리스트 출력">
          <ClipboardList size={15} /> <span className="lbl-c">피킹 리스트</span>
        </button>
        <button className="btn" onClick={() => void printPacking()} disabled={!!busy || !rows.length} title="포장 확인표 출력">
          <Printer size={15} /> <span className="lbl-c">포장 확인표</span>
        </button>
      </Toolbar>

      {(list.data?.excludedCancel ?? 0) > 0 && (
        <div className="banner red">
          <Ban size={15} /> 취소요청 {list.data!.excludedCancel.toLocaleString()}건 제외됨 — 스마트스토어센터에서 처리한 뒤 다시 불러오세요.
          <span className="spacer" />
          <button className="btn sm" onClick={() => navigate({ page: 'orders', tab: 'cancel' })}>
            취소요청 보기
          </button>
        </div>
      )}
      {cancelPkgs.length > 0 && (
        <div className="banner red">
          포장 {cancelPkgs.length}건에 나중에 취소요청이 생겼습니다. 택배 엑셀·포장 확인표·발송처리에서 제외됩니다.
          <span className="spacer" />
          <button className="btn sm" onClick={() => setSelected(new Set(cancelPkgs.map((r) => r.packageNo)))}>
            해당 포장 선택
          </button>
        </div>
      )}
      {reexport.length > 0 && (
        <div className="banner orange">
          <RefreshCw size={15} /> 배송지·송장 값이 바뀌어 택배 엑셀을 다시 만들어야 하는 포장 {reexport.length}건 — 다시 저장한 뒤 송장을 재출력하세요.
          <span className="spacer" />
          <button className="btn sm" onClick={() => void exportRows(reexport, { reexport: true })} disabled={!!busy}>
            그 포장만 다시 저장
          </button>
        </div>
      )}
      {lastExport && (
        <div className="banner green">
          <FileSpreadsheet size={15} /> 저장됨: {lastExport.fileName} ({lastExport.count}건)
          <span className="spacer" />
          <button className="btn sm" onClick={() => void api('app:showItemInFolder', lastExport.file).catch((e) => errorToast(e))}>
            <FolderOpen size={14} /> 폴더 열기
          </button>
          <button className="btn ghost sm icon" onClick={() => setLastExport(null)} aria-label="닫기">
            <X size={14} />
          </button>
        </div>
      )}
      {list.error && <div className="banner red">목록을 불러오지 못했습니다: {list.error}</div>}

      <div className="page-content flush">
        <DataTable<PackageRow>
          ref={tableRef}
          tableId="invoiceCreate"
          columns={columns}
          rows={rows}
          getRowId={(r) => r.packageNo}
          selectable
          selected={selected}
          onSelectedChange={setSelected}
          rowClassName={(r) => (r.cancelRequested ? 'row-danger' : r.needsReexport || r.warnings.includes('addressConflict') || r.warnings.includes('bundleMismatch') ? 'row-warn' : r.displayStatus === 'dispatched' ? 'row-muted' : undefined)}
          onRowContextMenu={onContext}
          onRowDoubleClick={(r, col) => {
            if (col === 'address' || col === 'receiver' || col === 'tel') {
              if (r.displayStatus !== 'dispatched') setAddrTarget(r.productOrderIds)
            }
          }}
          loading={list.loading || busy === 'load'}
          defaultSort={[{ id: 'packageNo', desc: false }]}
          emptyText={
            <div className="empty">
              <PackageOpen size={32} />
              <div>{query ? '검색 결과가 없습니다.' : showAll ? '포장이 없습니다.' : '엑셀을 만들 배송준비 주문이 없습니다.'}</div>
              {!query && !showAll && <div className="faint">주문 화면에서 발주확인한 주문이 여기에 포장으로 나타납니다.</div>}
            </div>
          }
        />
      </div>

      <StatusBar>
        <span>
          포장 <b>{rows.length.toLocaleString()}</b>건
        </span>
        <span>
          선택 <b>{selected.size.toLocaleString()}</b>건
        </span>
        <span>
          {selRows.length ? '선택 ' : ''}박스 <b>{boxes.toLocaleString()}</b>개
        </span>
        <span>
          {selRows.length ? '선택 ' : ''}운임 합계 <b>{won(fareSum)}</b>원
        </span>
        {bundledCount > 0 && (
          <span>
            합포장 <b>{bundledCount}</b>건
          </span>
        )}
        {(list.data?.excludedCancel ?? 0) + cancelPkgs.length > 0 && (
          <span className="text-danger">취소요청 {((list.data?.excludedCancel ?? 0) + cancelPkgs.length).toLocaleString()}건</span>
        )}
      </StatusBar>

      <ContextMenu state={menu} onClose={() => setMenu(null)} />
      <BatchEditPopover
        anchor={batchAnchor}
        open={!!batchAnchor}
        count={selected.size}
        defaults={defaults}
        onClose={() => setBatchAnchor(null)}
        onApply={(patch) => {
          setBatchAnchor(null)
          void update([...selected], patch)
        }}
      />
      <AddressChangeDialog open={!!addrTarget} productOrderIds={addrTarget ?? []} onClose={() => setAddrTarget(null)} />
      <TrackingChangeDialog open={!!trackTarget} packageNo={trackTarget} onClose={() => setTrackTarget(null)} />
    </div>
  )
}
