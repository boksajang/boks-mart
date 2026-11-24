// 공통 표 — 가상 스크롤(@tanstack/react-virtual) + 정렬·열 너비·숨김·순서(@tanstack/react-table)
// 기능: 제목 클릭 정렬, 열 너비 조절·숨김(화면별 저장), Shift/Ctrl 다중 선택, 우클릭 메뉴, 트리(접기/펼치기),
//       같은 그룹(주문번호) 연한 구분선, 상단 합계 행 고정, 현재 표 엑셀 저장(ref.exportExcel)
import {
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnSizingState,
  type ExpandedState,
  type Row,
  type SortingState,
  type VisibilityState
} from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Columns3 } from 'lucide-react'
import { api } from '@/lib/api'
import { Popover } from './ContextMenu'
import type { ExportTableColumn, TableState } from '@shared/ipc'
import './datatable.css'

export interface Column<T> {
  id: string
  header: ReactNode
  /** 열 설정·엑셀 제목용 문자열 (header가 문자열이 아니면 필수) */
  title?: string
  /** 정렬·엑셀 기본값 */
  value?: (row: T) => string | number | null | undefined
  cell?: (row: T, ctx: { depth: number; expanded: boolean; canExpand: boolean }) => ReactNode
  width?: number
  minWidth?: number
  align?: 'left' | 'right' | 'center'
  sortable?: boolean
  /** 처음 숨김 */
  defaultHidden?: boolean
  /** 숨길 수 없음 */
  alwaysVisible?: boolean
  /** 길면 말줄임 + 마우스 오버 전체 */
  ellipsis?: boolean
  /** 여러 줄 허용 (행 높이 가변) */
  wrap?: boolean
  exportValue?: (row: T) => string | number | null | undefined
  exportType?: ExportTableColumn['type']
  /** 엑셀에서 제외 */
  noExport?: boolean
  /** 셀 클릭이 행 선택을 바꾸지 않음 (편집 셀 등) */
  interactive?: boolean
  className?: string
}

export interface DataTableHandle<T> {
  exportExcel: (fileName: string, sheetName?: string) => Promise<void>
  /** 현재 정렬·펼침이 반영된 표시 순서의 행 */
  getVisibleRows: () => T[]
  scrollToTop: () => void
}

export interface DataTableProps<T> {
  /** 열 너비·숨김을 저장할 키 (화면별). 없으면 저장 안 함 */
  tableId?: string
  columns: Column<T>[]
  rows: T[]
  getRowId: (row: T) => string
  /** 체크박스 열 */
  selectable?: boolean
  selected?: Set<string>
  onSelectedChange?: (next: Set<string>) => void
  isRowSelectable?: (row: T) => boolean
  /** 행 클릭 시 선택도 함께 (기본 true) */
  clickSelects?: boolean
  rowClassName?: (row: T) => string | undefined
  /** 같은 값이 이어지면 연한 구분선으로 묶어 보임 */
  groupKey?: (row: T) => string
  getSubRows?: (row: T) => T[] | undefined
  expanded?: Set<string>
  onExpandedChange?: (next: Set<string>) => void
  defaultSort?: { id: string; desc: boolean }[]
  /** 정렬 끄기 (서버 정렬 등) */
  manualSort?: boolean
  summaryRow?: Partial<Record<string, ReactNode>>
  /** 엑셀 저장 시 맨 위에 넣을 합계 행 값 (열 id → 값) */
  summaryExport?: Partial<Record<string, string | number | null>>
  onRowDoubleClick?: (row: T, colId: string | null) => void
  onRowContextMenu?: (row: T, e: React.MouseEvent, selectedIds: Set<string>) => void
  emptyText?: ReactNode
  loading?: boolean
  rowHeight?: number
  ref?: Ref<DataTableHandle<T>>
  className?: string
}

const SELECT_COL = '__select'
/** 오른쪽 위 '열 설정' 버튼 자리 */
const COLBTN_W = 36

function headerTitle<T>(c: Column<T>): string {
  return c.title ?? (typeof c.header === 'string' ? c.header : c.id)
}

export function DataTable<T>(props: DataTableProps<T>) {
  const {
    tableId,
    columns,
    rows,
    getRowId,
    selectable,
    selected,
    onSelectedChange,
    isRowSelectable,
    clickSelects = true,
    rowClassName,
    groupKey,
    getSubRows,
    expanded: expandedProp,
    onExpandedChange,
    defaultSort,
    manualSort,
    summaryRow,
    summaryExport,
    onRowDoubleClick,
    onRowContextMenu,
    emptyText = '표시할 항목이 없습니다.',
    loading,
    rowHeight,
    ref,
    className
  } = props

  // ── 저장된 표 상태 ──
  const [loaded, setLoaded] = useState(!tableId)
  const [sorting, setSorting] = useState<SortingState>(defaultSort ?? [])
  const [sizing, setSizing] = useState<ColumnSizingState>({})
  const [visibility, setVisibility] = useState<VisibilityState>(() => Object.fromEntries(columns.filter((c) => c.defaultHidden).map((c) => [c.id, false])))
  const [colOrder, setColOrder] = useState<string[]>([])
  const [expandedLocal, setExpandedLocal] = useState<Set<string>>(new Set())
  const expandedSet = expandedProp ?? expandedLocal

  useEffect(() => {
    if (!tableId) return
    let alive = true
    void api('table:getState', tableId).then((st) => {
      if (!alive) return
      if (st?.widths) setSizing(st.widths)
      if (st?.hidden) {
        const v: VisibilityState = {}
        for (const c of columns) if (!c.alwaysVisible) v[c.id] = !st.hidden.includes(c.id)
        setVisibility(v)
      }
      if (st?.order) setColOrder(st.order)
      if (st?.sort && !defaultSort) setSorting(st.sort)
      setLoaded(true)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableId])

  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const persist = useCallback(
    (next: Partial<{ sizing: ColumnSizingState; visibility: VisibilityState; order: string[] }>) => {
      if (!tableId || !loaded) return
      if (persistTimer.current) clearTimeout(persistTimer.current)
      persistTimer.current = setTimeout(() => {
        const s = next.sizing ?? sizing
        const v = next.visibility ?? visibility
        const state: TableState = {
          widths: s,
          hidden: Object.entries(v)
            .filter(([, on]) => !on)
            .map(([k]) => k),
          order: next.order ?? colOrder
        }
        void api('table:setState', { tableId, state })
      }, 400)
    },
    [tableId, loaded, sizing, visibility, colOrder]
  )

  // ── 열 정의 → react-table ──
  const colDefs = useMemo<ColumnDef<T>[]>(() => {
    const defs: ColumnDef<T>[] = columns.map((c) => ({
      id: c.id,
      accessorFn: c.value ? (r: T) => c.value!(r) ?? null : undefined,
      header: () => c.header,
      size: c.width ?? 120,
      minSize: c.minWidth ?? 44,
      enableSorting: c.sortable !== false && !!c.value && !manualSort,
      enableHiding: !c.alwaysVisible,
      sortUndefined: 'last',
      sortingFn: 'auto',
      meta: c
    }))
    if (selectable) defs.unshift({ id: SELECT_COL, size: 36, minSize: 36, maxSize: 36, enableResizing: false, enableSorting: false, enableHiding: false, header: () => null })
    return defs
  }, [columns, selectable, manualSort])

  const expandedState: ExpandedState = useMemo(() => Object.fromEntries([...expandedSet].map((k) => [k, true])), [expandedSet])

  const table = useReactTable<T>({
    data: rows,
    columns: colDefs,
    getRowId: (r) => getRowId(r),
    getSubRows,
    state: {
      sorting,
      columnSizing: sizing,
      columnVisibility: visibility,
      columnOrder: colOrder.length ? [SELECT_COL, ...colOrder.filter((x) => x !== SELECT_COL)] : undefined,
      expanded: expandedState
    },
    onSortingChange: (u) => setSorting((prev) => (typeof u === 'function' ? u(prev) : u)),
    onColumnSizingChange: (u) =>
      setSizing((prev) => {
        const n = typeof u === 'function' ? u(prev) : u
        persist({ sizing: n })
        return n
      }),
    onColumnVisibilityChange: (u) =>
      setVisibility((prev) => {
        const n = typeof u === 'function' ? u(prev) : u
        persist({ visibility: n })
        return n
      }),
    onExpandedChange: (u) => {
      const prev = expandedState
      const n = typeof u === 'function' ? u(prev) : u
      const set = n === true ? new Set(table.getCoreRowModel().flatRows.map((r) => r.id)) : new Set(Object.keys(n).filter((k) => (n as Record<string, boolean>)[k]))
      if (onExpandedChange) onExpandedChange(set)
      else setExpandedLocal(set)
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: manualSort ? undefined : getSortedRowModel(),
    getExpandedRowModel: getSubRows ? getExpandedRowModel() : undefined,
    manualSorting: !!manualSort,
    columnResizeMode: 'onChange',
    enableSortingRemoval: true,
    isMultiSortEvent: () => false
  })

  const visibleRows = table.getRowModel().rows
  const leafCols = table.getVisibleLeafColumns()
  const totalWidth = leafCols.reduce((s, c) => s + c.getSize(), 0)

  // ── 선택 ──
  const lastClicked = useRef<number | null>(null)
  const sel = selected ?? EMPTY_SET
  const canSelect = useCallback((r: T) => (isRowSelectable ? isRowSelectable(r) : true), [isRowSelectable])
  const selectableIds = useMemo(() => visibleRows.filter((r) => canSelect(r.original)).map((r) => r.id), [visibleRows, canSelect])
  const allChecked = selectableIds.length > 0 && selectableIds.every((id) => sel.has(id))
  const someChecked = !allChecked && selectableIds.some((id) => sel.has(id))

  const setSel = (next: Set<string>) => onSelectedChange?.(next)

  const handleRowClick = (e: React.MouseEvent, row: Row<T>, index: number, viaCheckbox: boolean) => {
    if (!onSelectedChange) return
    const id = row.id
    if (!canSelect(row.original)) {
      if (!viaCheckbox && clickSelects && !(e.ctrlKey || e.metaKey || e.shiftKey)) setSel(new Set())
      return
    }
    if (e.shiftKey && lastClicked.current !== null) {
      const [a, b] = [Math.min(lastClicked.current, index), Math.max(lastClicked.current, index)]
      const next = new Set(e.ctrlKey || e.metaKey || viaCheckbox ? sel : [])
      for (let i = a; i <= b; i++) {
        const r = visibleRows[i]
        if (r && canSelect(r.original)) next.add(r.id)
      }
      setSel(next)
      return
    }
    if (viaCheckbox || e.ctrlKey || e.metaKey) {
      const next = new Set(sel)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      setSel(next)
    } else if (clickSelects) {
      setSel(new Set([id]))
    }
    lastClicked.current = index
  }

  // ── 가상 스크롤 ──
  const scrollRef = useRef<HTMLDivElement>(null)
  const summaryRef = useRef<HTMLDivElement>(null)
  const baseRowH = rowHeight ?? 32
  const hasWrap = columns.some((c) => c.wrap)
  const virtualizer = useVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => baseRowH,
    overscan: 12,
    measureElement: hasWrap ? (el) => el.getBoundingClientRect().height : undefined,
    getItemKey: (i) => visibleRows[i]?.id ?? i
  })

  useImperativeHandle(
    ref,
    () => ({
      async exportExcel(fileName: string, sheetName?: string) {
        const cols = table
          .getVisibleLeafColumns()
          .map((c) => c.columnDef.meta as Column<T> | undefined)
          .filter((c): c is Column<T> => !!c && !c.noExport)
        const flat = table.getRowModel().rows
        // 합계 행: summaryExport가 있으면 그 값, 없으면 화면의 합계 행 글자를 그대로 사용
        let head: Record<string, unknown>[] = []
        if (summaryExport) head = [Object.fromEntries(cols.map((c) => [c.id, summaryExport[c.id] ?? '']))]
        else if (summaryRow && summaryRef.current) {
          const o: Record<string, unknown> = {}
          for (const c of cols) {
            const el = summaryRef.current.querySelector<HTMLElement>(`[data-col="${CSS.escape(c.id)}"]`)
            const txt = (el?.textContent ?? '').replace(/추정$/, '').trim()
            const asNum = txt.replace(/,/g, '')
            o[c.id] = (c.exportType === 'number' || c.align === 'right') && /^-?\d+(\.\d+)?$/.test(asNum) ? Number(asNum) : txt === '–' ? '' : txt
          }
          head = [o]
        }
        await api('table:exportExcel', {
          fileName,
          sheetName,
          columns: cols.map((c) => ({ id: c.id, title: headerTitle(c), type: c.exportType ?? (c.align === 'right' ? 'number' : 'text'), width: table.getColumn(c.id)?.getSize() })),
          rows: [...head, ...flat.map((r) => {
            const o: Record<string, unknown> = {}
            for (const c of cols) {
              const v = c.exportValue ? c.exportValue(r.original) : c.value ? c.value(r.original) : ''
              o[c.id] = r.depth > 0 && c === cols[0] ? `${'  '.repeat(r.depth)}${v ?? ''}` : (v ?? '')
            }
            return o
          })]
        })
      },
      getVisibleRows: () => table.getRowModel().rows.map((r) => r.original),
      scrollToTop: () => scrollRef.current?.scrollTo({ top: 0 })
    }),
    [table, summaryExport, summaryRow]
  )

  // 열 설정 팝오버
  const [colMenuAnchor, setColMenuAnchor] = useState<HTMLElement | null>(null)

  const items = virtualizer.getVirtualItems()
  const padTop = items.length ? items[0].start : 0
  const padBottom = items.length ? virtualizer.getTotalSize() - items[items.length - 1].end : 0

  const cellStyle = (w: number, c?: Column<T>): CSSProperties => ({ width: w, minWidth: w, maxWidth: w, textAlign: c?.align ?? 'left' })

  return (
    <div className={`dt ${className ?? ''}`} style={{ ['--dt-row-h' as string]: `${baseRowH}px` }}>
      <div className="dt-scroll" ref={scrollRef}>
        <div className="dt-inner" style={{ width: Math.max(totalWidth, 0) + COLBTN_W, minWidth: '100%' }}>
          {/* 머리글 */}
          <div className="dt-head" role="row">
            {table.getHeaderGroups()[0].headers.map((h) => {
              const c = h.column.columnDef.meta as Column<T> | undefined
              const w = h.getSize()
              if (h.id === SELECT_COL) {
                return (
                  <div key={h.id} className="dt-th dt-check" style={cellStyle(w)}>
                    <input
                      type="checkbox"
                      checked={allChecked}
                      ref={(el) => {
                        if (el) el.indeterminate = someChecked
                      }}
                      onChange={() => setSel(allChecked ? new Set([...sel].filter((x) => !selectableIds.includes(x))) : new Set([...sel, ...selectableIds]))}
                      aria-label="전체 선택"
                    />
                  </div>
                )
              }
              const sorted = h.column.getIsSorted()
              return (
                <div
                  key={h.id}
                  className={`dt-th ${h.column.getCanSort() ? 'sortable' : ''} ${sorted ? 'sorted' : ''}`}
                  style={cellStyle(w, c)}
                  onClick={h.column.getCanSort() ? h.column.getToggleSortingHandler() : undefined}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setColMenuAnchor(e.currentTarget)
                  }}
                  title={c ? headerTitle(c) : undefined}
                >
                  <span className="dt-th-label">{c?.header}</span>
                  {sorted === 'asc' && <ArrowUp size={12} className="dt-sort" />}
                  {sorted === 'desc' && <ArrowDown size={12} className="dt-sort" />}
                  {h.column.getCanResize() && (
                    <span
                      className={`dt-resizer ${h.column.getIsResizing() ? 'active' : ''}`}
                      onMouseDown={(e) => {
                        e.stopPropagation()
                        h.getResizeHandler()(e)
                      }}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => {
                        e.stopPropagation()
                        h.column.resetSize()
                      }}
                    />
                  )}
                </div>
              )
            })}
            <div className="dt-th dt-colbtn-pad" />
          </div>

          {/* 합계 행 (상단 고정) */}
          {summaryRow && visibleRows.length > 0 && (
            <div className="dt-summary" role="row" ref={summaryRef}>
              {leafCols.map((col) => {
                const c = col.columnDef.meta as Column<T> | undefined
                return (
                  <div key={col.id} className="dt-td" data-col={col.id} style={cellStyle(col.getSize(), c)}>
                    {summaryRow[col.id] ?? null}
                  </div>
                )
              })}
            </div>
          )}

          {/* 본문 */}
          <div className="dt-body">
            {padTop > 0 && <div style={{ height: padTop }} />}
            {items.map((vi) => {
              const row = visibleRows[vi.index]
              if (!row) return null
              const prev = visibleRows[vi.index - 1]
              const g = groupKey ? groupKey(row.original) : null
              const sameGroup = !!(g && prev && row.depth === prev.depth && groupKey!(prev.original) === g)
              const isSel = sel.has(row.id)
              const extra = rowClassName?.(row.original) ?? ''
              return (
                <div
                  key={row.id}
                  data-index={vi.index}
                  ref={hasWrap ? virtualizer.measureElement : undefined}
                  className={`dt-tr ${isSel ? 'selected' : ''} ${sameGroup ? 'grp-cont' : ''} ${row.depth > 0 ? 'child' : ''} ${extra}`}
                  style={hasWrap ? undefined : { height: baseRowH }}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return
                    if ((e.target as HTMLElement).closest('input,button,select,textarea,a,[data-interactive]')) return
                    if (e.shiftKey) e.preventDefault()
                  }}
                  onClick={(e) => {
                    const t = e.target as HTMLElement
                    if (t.closest('input,button,select,textarea,a,[data-interactive]')) return
                    handleRowClick(e, row, vi.index, false)
                  }}
                  onDoubleClick={(e) => {
                    const t = e.target as HTMLElement
                    if (t.closest('input,button,select,textarea,a,[data-interactive]')) return
                    const cell = t.closest('[data-col]') as HTMLElement | null
                    onRowDoubleClick?.(row.original, cell?.dataset.col ?? null)
                  }}
                  onContextMenu={(e) => {
                    if (!onRowContextMenu) return
                    e.preventDefault()
                    let cur = sel
                    if (!sel.has(row.id) && canSelect(row.original) && onSelectedChange) {
                      cur = new Set([row.id])
                      setSel(cur)
                    }
                    onRowContextMenu(row.original, e, cur)
                  }}
                >
                  {row.getVisibleCells().map((cell, ci) => {
                    const c = cell.column.columnDef.meta as Column<T> | undefined
                    const w = cell.column.getSize()
                    if (cell.column.id === SELECT_COL) {
                      const can = canSelect(row.original)
                      return (
                        <div key={cell.id} className="dt-td dt-check" style={cellStyle(w)}>
                          <input
                            type="checkbox"
                            checked={isSel}
                            disabled={!can}
                            onClick={(e) => {
                              e.stopPropagation()
                              handleRowClick(e, row, vi.index, true)
                            }}
                            onChange={() => {}}
                            aria-label="선택"
                          />
                        </div>
                      )
                    }
                    if (!c) return null
                    const isFirstData = selectable ? ci === 1 : ci === 0
                    const content = c.cell ? c.cell(row.original, { depth: row.depth, expanded: row.getIsExpanded(), canExpand: row.getCanExpand() }) : (c.value?.(row.original) ?? '')
                    const titleText = c.ellipsis ? String(c.exportValue?.(row.original) ?? c.value?.(row.original) ?? '') : undefined
                    return (
                      <div
                        key={cell.id}
                        data-col={c.id}
                        {...(c.interactive ? { 'data-interactive': '' } : {})}
                        className={`dt-td ${c.ellipsis ? 'ellipsis' : ''} ${c.wrap ? 'wrap' : ''} ${c.className ?? ''}`}
                        style={cellStyle(w, c)}
                        title={titleText || undefined}
                      >
                        {isFirstData && getSubRows && (
                          <span className="dt-tree" style={{ paddingLeft: row.depth * 18 }}>
                            {row.getCanExpand() ? (
                              <button
                                className="dt-expander"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  row.toggleExpanded()
                                }}
                                aria-label={row.getIsExpanded() ? '접기' : '펼치기'}
                              >
                                {row.getIsExpanded() ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              </button>
                            ) : (
                              <span className="dt-expander-pad" />
                            )}
                          </span>
                        )}
                        {content}
                      </div>
                    )
                  })}
                </div>
              )
            })}
            {padBottom > 0 && <div style={{ height: padBottom }} />}
          </div>
        </div>
        {!loading && visibleRows.length === 0 && <div className="dt-empty">{emptyText}</div>}
      </div>
      <button className="dt-colbtn" title="열 설정 (머리글 우클릭으로도 열 수 있습니다)" onClick={(e) => setColMenuAnchor(e.currentTarget)}>
        <Columns3 size={14} />
      </button>
      {loading && (
        <div className="dt-loading">
          <div className="spinner" />
        </div>
      )}
      <Popover anchor={colMenuAnchor} open={!!colMenuAnchor} onClose={() => setColMenuAnchor(null)} align="right" width={230}>
        <div className="dt-colmenu">
          <div className="dt-colmenu-title">표시할 열</div>
          {table
            .getAllLeafColumns()
            .filter((c) => c.id !== SELECT_COL)
            .map((col) => {
              const c = col.columnDef.meta as Column<T>
              return (
                <label key={col.id} className={`checkbox dt-colmenu-item ${!col.getCanHide() ? 'disabled' : ''}`}>
                  <input type="checkbox" checked={col.getIsVisible()} disabled={!col.getCanHide()} onChange={col.getToggleVisibilityHandler()} />
                  {headerTitle(c)}
                </label>
              )
            })}
          <div className="dt-colmenu-foot">
            <button
              className="btn sm"
              onClick={() => {
                const v: VisibilityState = Object.fromEntries(columns.map((c) => [c.id, !c.defaultHidden]))
                setVisibility(v)
                setSizing({})
                persist({ visibility: v, sizing: {} })
              }}
            >
              기본값으로
            </button>
          </div>
        </div>
      </Popover>
    </div>
  )
}

const EMPTY_SET = new Set<string>()

/** 셀 헬퍼: 금액 + 추정 라벨 */
export function MoneyCell({ value, estimated, className }: { value: number | null | undefined; estimated?: boolean; className?: string }) {
  if (value === null || value === undefined) return <span className="faint">–</span>
  return (
    <span className={className}>
      {Math.round(value).toLocaleString('ko-KR')}
      {estimated && <span className="est">추정</span>}
    </span>
  )
}
