// 상품 (8장) — 상품 > 옵션 / 추가상품 트리, 표시명·송장 물품명·피킹 순서 인라인 수정, 엑셀 내보내기·가져오기
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { ChevronsDownUp, ChevronsUpDown, FileDown, FileUp, History } from 'lucide-react'
import { StatusBar, Toolbar } from '@/components/Layout'
import { DataTable, type Column } from '@/components/DataTable'
import { Checkbox, NumberInput, SearchInput, Select } from '@/components/Inputs'
import { CountTable, useDialog } from '@/components/Modal'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { useIpc } from '@/hooks/useIpc'
import { fmtDate, won } from '@shared/format'
import type { ItemPatch, ItemRow } from '@shared/ipc/analytics'
import './analytics/analytics.css'

type View = 'all' | 'noDisplay' | 'hideStale'

interface Node extends ItemRow {
  children?: Node[]
}

const LEVEL_TEXT: Record<ItemRow['level'], string> = { product: '상품', option: '옵션', addon: '추가상품' }

export default function ItemsPage() {
  const toast = useToast()
  const dialog = useDialog()
  const q = useIpc('analytics:items:list', undefined, { scopes: ['items', 'orders'] })
  const [search, setSearch] = useState('')
  const [view, setView] = useState<View>('all')
  const [showInactive, setShowInactive] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  // 저장 직후 재조회 전까지 보여줄 값
  const [overrides, setOverrides] = useState<Map<string, ItemRow>>(new Map())
  useEffect(() => setOverrides(new Map()), [q.data])

  const all = useMemo(() => (q.data ?? []).map((r) => overrides.get(r.itemKey) ?? r), [q.data, overrides])

  const tree = useMemo(() => buildTree(all), [all])
  const filtered = useMemo(() => filterTree(tree, { search, view, showInactive }), [tree, search, view, showInactive])
  // 검색 중에는 일치한 하위 품목이 보이도록 펼친다
  const effectiveExpanded = useMemo(() => {
    if (!search.trim()) return expanded
    const s = new Set(expanded)
    for (const p of filtered) if (p.children?.length) s.add(p.itemKey)
    return s
  }, [expanded, filtered, search])

  const save = async (row: ItemRow, patch: ItemPatch) => {
    const optimistic: ItemRow = {
      ...row,
      ...('displayName' in patch ? { displayName: patch.displayName?.trim() || null } : {}),
      ...('labelName' in patch ? { labelName: patch.labelName?.trim() || null } : {}),
      ...('pickOrder' in patch ? { pickOrder: patch.pickOrder ?? null } : {}),
      ...('active' in patch ? { active: !!patch.active } : {})
    }
    setOverrides((m) => new Map(m).set(row.itemKey, optimistic))
    try {
      const updated = await api('analytics:items:update', { itemKey: row.itemKey, patch })
      if (updated) setOverrides((m) => new Map(m).set(row.itemKey, updated))
    } catch (e) {
      setOverrides((m) => {
        const n = new Map(m)
        n.delete(row.itemKey)
        return n
      })
      toast({ level: 'error', message: `저장하지 못했습니다. ${(e as Error).message}` })
    }
  }

  const exportXlsx = async () => {
    setBusy(true)
    try {
      const r = await api('analytics:items:export')
      if (r.saved) toast({ level: 'success', message: `상품 ${r.count ?? 0}개를 내보냈습니다.\n${r.filePath}` })
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  const importXlsx = async () => {
    const pick = await api('dialog:pickFile', { title: '상품 표시명 가져오기', filters: [{ name: 'Excel', extensions: ['xlsx', 'xls', 'csv'] }] })
    if (pick.canceled || !pick.path) return
    const ok = await dialog.confirm({
      title: '상품 표시명 가져오기',
      message: '내보낸 파일의 숨은 키 열로 품목을 찾아 표시명·송장 물품명·피킹 순서만 바꿉니다.\n파일에서 비워 둔 칸은 비운 값으로 저장됩니다.',
      okLabel: '가져오기'
    })
    if (!ok) return
    setBusy(true)
    try {
      const r = await api('analytics:items:import', { filePath: pick.path })
      await dialog.alert({
        title: '가져오기 결과',
        details: (
          <>
            <CountTable
              rows={[
                { label: '바뀐 품목', value: `${r.updated}건`, tone: r.updated ? 'green' : 'muted' },
                { label: '변경 없음', value: `${r.unchanged}건`, tone: 'muted' },
                { label: '건너뜀 (키 없음·모르는 품목)', value: `${r.skipped}건`, tone: r.skipped ? 'orange' : 'muted' },
                { label: '잘못된 값', value: `${r.invalid}건`, tone: r.invalid ? 'red' : 'muted' }
              ]}
            />
            {r.messages.length > 0 && (
              <ul className="faint" style={{ margin: '10px 0 0', paddingLeft: 18, lineHeight: 1.5, maxHeight: 160, overflow: 'auto' }}>
                {r.messages.map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            )}
          </>
        )
      })
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  const columns = useMemo<Column<Node>[]>(
    () => [
      {
        id: 'level',
        header: '구분',
        width: 116,
        alwaysVisible: true,
        value: (r) => LEVEL_TEXT[r.level],
        cell: (r) => <span className={`an-level ${r.level}`}>{LEVEL_TEXT[r.level]}</span>
      },
      {
        id: 'naverName',
        header: '네이버 이름',
        width: 300,
        ellipsis: true,
        value: (r) => r.naverName,
        cell: (r) => (
          <span className="an-item-name">
            {r.history.length > 0 && (
              <span
                className="an-hist"
                title={`이전 네이버 이름\n${r.history.map((h) => `${fmtDate(h.changedAt)}까지 · ${h.oldName}`).join('\n')}`}
                aria-label="이름 변경 이력"
              >
                <History size={13} />
              </span>
            )}
            <span className={r.active ? undefined : 'an-inactive'}>{r.naverName}</span>
          </span>
        )
      },
      {
        id: 'displayName',
        header: '표시명',
        width: 220,
        interactive: true,
        value: (r) => r.displayName ?? '',
        cell: (r) => <EditText value={r.displayName} placeholder={r.naverName} onSave={(v) => void save(r, { displayName: v })} ariaLabel="표시명" />
      },
      {
        id: 'labelName',
        header: '송장 물품명',
        width: 180,
        interactive: true,
        value: (r) => r.labelName ?? '',
        cell: (r) => <EditText value={r.labelName} placeholder={r.level === 'product' ? '환경설정 규칙' : '상품 물품명'} onSave={(v) => void save(r, { labelName: v })} ariaLabel="송장 물품명" />
      },
      {
        id: 'pickOrder',
        header: '피킹 순서',
        width: 88,
        align: 'right',
        interactive: true,
        value: (r) => r.pickOrder,
        cell: (r) => <NumberInput sm className="cell-input" width={70} value={r.pickOrder} min={-999999} max={999999} placeholder="–" onChange={(v) => void save(r, { pickOrder: v })} />
      },
      { id: 'lastPrice', header: '판매가', width: 96, align: 'right', value: (r) => r.lastPrice, cell: (r) => (r.lastPrice == null ? <span className="faint">–</span> : won(r.lastPrice)) },
      { id: 'qty30', header: '최근 30일 수량', width: 108, align: 'right', value: (r) => r.qty30, cell: (r) => (r.qty30 ? r.qty30.toLocaleString('ko-KR') : <span className="faint">0</span>) },
      { id: 'lastOrderedAt', header: '마지막 주문일', width: 108, value: (r) => r.lastOrderedAt ?? '', exportValue: (r) => fmtDate(r.lastOrderedAt), cell: (r) => fmtDate(r.lastOrderedAt) || <span className="faint">–</span> },
      {
        id: 'active',
        header: '사용',
        width: 64,
        align: 'center',
        interactive: true,
        value: (r) => (r.active ? 1 : 0),
        exportValue: (r) => (r.active ? '사용' : '사용 안 함'),
        cell: (r) => (
          <input
            type="checkbox"
            className="an-check"
            style={{ width: 15, height: 15, accentColor: 'var(--accent)', cursor: 'pointer' }}
            checked={r.active}
            title={r.active ? '끄면 목록에서 숨깁니다(집계에는 포함)' : '다시 사용'}
            onChange={(e) => void save(r, { active: e.target.checked })}
          />
        )
      }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  const stats = useMemo(() => {
    let p = 0,
      o = 0,
      a = 0,
      noDisp = 0,
      inactive = 0
    for (const r of all) {
      if (r.level === 'product') p++
      else if (r.level === 'option') o++
      else a++
      if (!r.displayName) noDisp++
      if (!r.active) inactive++
    }
    return { p, o, a, noDisp, inactive }
  }, [all])
  const expandable = filtered.filter((r) => r.children?.length).map((r) => r.itemKey)

  return (
    <div className="page">
      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="상품명·표시명·옵션명" width={240} />
        <Select<View>
          value={view}
          onChange={setView}
          width={210}
          options={[
            { value: 'all', label: '전체 보기' },
            { value: 'noDisplay', label: '표시명 없는 것만' },
            { value: 'hideStale', label: '최근 90일 판매 없는 것 숨김' }
          ]}
        />
        <Checkbox checked={showInactive} onChange={setShowInactive}>
          사용 안 함 포함{stats.inactive ? ` (${stats.inactive})` : ''}
        </Checkbox>
        <span className="sep" />
        <button className="btn" onClick={() => setExpanded(new Set(expandable))} disabled={!expandable.length}>
          <ChevronsUpDown size={14} /> 모두 펼치기
        </button>
        <button className="btn" onClick={() => setExpanded(new Set())} disabled={!expanded.size}>
          <ChevronsDownUp size={14} /> 모두 접기
        </button>
        <span className="spacer" />
        <button className="btn" onClick={() => void exportXlsx()} disabled={busy || !all.length} title="표시명 일괄 수정용 파일 (숨은 키 열 포함)">
          <FileDown size={14} /> 엑셀 내보내기
        </button>
        <button className="btn" onClick={() => void importXlsx()} disabled={busy} title="내보낸 파일을 고쳐서 가져오기">
          <FileUp size={14} /> 엑셀 가져오기
        </button>
      </Toolbar>
      <div className="page-content flush">
        {q.error && <div className="banner red">상품 목록을 불러오지 못했습니다. {q.error}</div>}
        <DataTable<Node>
          tableId="items"
          columns={columns}
          rows={filtered}
          getRowId={(r) => r.itemKey}
          getSubRows={(r) => r.children}
          expanded={effectiveExpanded}
          onExpandedChange={setExpanded}
          defaultSort={[{ id: 'lastOrderedAt', desc: true }]}
          loading={q.loading && !q.data}
          rowClassName={(r) => (r.active ? undefined : 'row-muted')}
          emptyText={all.length ? '조건에 맞는 품목이 없습니다.' : '아직 등록된 상품이 없습니다. 주문을 수집하면 자동으로 등록됩니다.'}
        />
      </div>
      <StatusBar>
        <span>
          상품 <b>{stats.p.toLocaleString('ko-KR')}</b> · 옵션 <b>{stats.o.toLocaleString('ko-KR')}</b> · 추가상품 <b>{stats.a.toLocaleString('ko-KR')}</b>
        </span>
        <span>
          표시명 없음 <b>{stats.noDisp.toLocaleString('ko-KR')}</b>
        </span>
        <span>
          보이는 상품 <b>{filtered.length.toLocaleString('ko-KR')}</b>
        </span>
        <span className="faint">표시명은 바로 저장되어 주문·피킹 리스트·포장 확인표·현황에 반영됩니다.</span>
      </StatusBar>
    </div>
  )
}

/** 셀 안 텍스트 편집 — Enter·포커스 이동 시 저장, Esc 되돌리기 */
function EditText({ value, placeholder, onSave, ariaLabel }: { value: string | null; placeholder: string; onSave: (v: string | null) => void; ariaLabel: string }) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText(value ?? ''), [value])
  const commit = () => {
    const v = text.replace(/\s+/g, ' ').trim()
    if (v !== (value ?? '')) onSave(v || null)
    else if (text !== (value ?? '')) setText(value ?? '')
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
    if (e.key === 'Escape') {
      setText(value ?? '')
      e.stopPropagation()
      requestAnimationFrame(() => (e.target as HTMLInputElement).blur())
    }
  }
  return <input className="cell-input" value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={onKey} aria-label={ariaLabel} maxLength={200} />
}

function buildTree(rows: ItemRow[]): Node[] {
  const byKey = new Map<string, Node>()
  for (const r of rows) byKey.set(r.itemKey, { ...r })
  const roots: Node[] = []
  for (const n of byKey.values()) {
    const parent = n.level !== 'product' && n.parentKey ? byKey.get(n.parentKey) : undefined
    if (parent) (parent.children ??= []).push(n)
    else roots.push(n)
  }
  for (const r of roots) r.children?.sort((a, b) => (a.level === b.level ? a.naverName.localeCompare(b.naverName, 'ko') : a.level === 'option' ? -1 : 1))
  return roots
}

function filterTree(tree: Node[], f: { search: string; view: View; showInactive: boolean }): Node[] {
  const q = f.search.trim().toLowerCase()
  const hit = (n: Node) => !q || n.naverName.toLowerCase().includes(q) || (n.displayName ?? '').toLowerCase().includes(q) || (n.labelName ?? '').toLowerCase().includes(q)
  const viewOk = (n: Node) => (f.view === 'noDisplay' ? !n.displayName : f.view === 'hideStale' ? n.sold90 : true)
  const out: Node[] = []
  for (const p of tree) {
    if (!f.showInactive && !p.active) continue
    const kids = (p.children ?? []).filter((c) => f.showInactive || c.active)
    const selfMatch = hit(p)
    // 검색: 상품이 맞으면 하위 전부, 아니면 맞은 하위만
    const searched = selfMatch ? kids : kids.filter(hit)
    const viewed = searched.filter(viewOk)
    const keep = (selfMatch || searched.length > 0) && (viewOk(p) || viewed.length > 0)
    if (!keep) continue
    out.push({ ...p, children: viewed.length ? viewed : undefined })
  }
  return out
}
