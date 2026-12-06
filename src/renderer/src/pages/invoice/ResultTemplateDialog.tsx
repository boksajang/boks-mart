// 결과 파일 양식 대화상자 — 엑셀로 등록(결과 엑셀의 열 제목 행을 읽어 열 자동 맞춤)·편집 / 송장정보 등록의 '새 양식으로 저장'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FileSpreadsheet, FolderOpen } from 'lucide-react'
import { Checkbox, Select } from '@/components/Inputs'
import { Modal } from '@/components/Modal'
import { api } from '@/lib/api'
import { CARRIERS, CARRIER_KEYS, carrierLabel, type CarrierKey } from '@shared/constants'
import type { ResultFileInfo, ResultTemplate } from '@shared/ipc/invoice'
import { FileDrop } from './FileDrop'
import { HeaderRowPicker } from './HeaderRowPicker'
import { useErrorToast } from './cells'
import { normTitle } from '@shared/format'

export const RESULT_EXT = ['xls', 'xlsx', 'csv']

const normSpec = normTitle

/** 열 지정('#번호' 또는 제목) → 파일의 열 위치 (main resolveRuleCol과 같은 규칙) */
export function specIndex(spec: string | null | undefined, file: Pick<ResultFileInfo, 'columns'>): number | null {
  const s = (spec ?? '').trim()
  if (!s) return null
  const m = /^#(\d+)$/.exec(s)
  if (m) {
    const i = Number(m[1]) - 1
    return i >= 0 && i < Math.max(file.columns.length, 1) ? i : null
  }
  const i = file.columns.findIndex((c) => normSpec(c.title) === normSpec(s))
  return i >= 0 ? i : null
}

/** 열 위치 → 열 지정 (제목이 있으면 제목, 없으면 '#번호') */
export function specOf(index: number, file: Pick<ResultFileInfo, 'columns' | 'headerRow'>): string {
  const t = file.columns[index]?.title?.trim()
  return file.headerRow >= 0 && t ? t : `#${index + 1}`
}

/** 저장할 열 제목 행 — 직접 고른 행만 저장하고, 자동으로 찾은 행이면 다음 파일도 자동 감지(null) */
export const headerRowToSave = (file: Pick<ResultFileInfo, 'headerRow' | 'headerForced'>): number | null => (file.headerForced ? file.headerRow : null)

/** 양식의 열 제목 행 표시 */
export const headerRowText = (h: number | null): string => (h === null ? '자동' : h < 0 ? '없음' : `${h + 1}번째 행`)

type ColKey = 'keyCol' | 'trackingCol' | 'nameCol'
type Cols = Record<ColKey, number | null>

interface Draft {
  name: string
  carrier: CarrierKey
  isDefault: boolean
}

export function ResultTemplateDialog({
  open,
  editing,
  path,
  defaultCarrier,
  templates,
  onClose,
  onSaved
}: {
  open: boolean
  /** 편집할 양식 (없으면 엑셀로 새 양식 등록) */
  editing: ResultTemplate | null
  /** 미리 고른 결과 엑셀 */
  path: string | null
  defaultCarrier: CarrierKey
  templates: ResultTemplate[]
  onClose: () => void
  onSaved: (t: ResultTemplate) => void
}) {
  const errorToast = useErrorToast()
  const [d, setD] = useState<Draft>({ name: '', carrier: defaultCarrier, isDefault: false })
  const [file, setFile] = useState<ResultFileInfo | null>(null)
  const [cols, setCols] = useState<Cols>({ keyCol: null, trackingCol: null, nameCol: null })
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)

  const suggest = (carrier: CarrierKey, base: string) => {
    let n = Array.from(base.trim() || `${carrierLabel(carrier).replace(/택배$/, '')} 결과 양식`).slice(0, 36).join('')
    const b = n
    for (let i = 2; templates.some((t) => t.carrier === carrier && t.name === n); i++) n = `${b} ${i}`
    return n
  }

  const load = async (p: string, headerRow?: number) => {
    const my = ++seq.current
    setBusy(true)
    try {
      const first = headerRow === undefined
      // 편집: 이 양식을 적용해 읽는다 (양식의 열·제목 행) / 새 양식: 자동 감지
      const carrier = editing?.carrier ?? defaultCarrier
      const info = await api('invoice:readResult', { path: p, carrier, templateId: editing && first ? editing.id : null, headerRow: headerRow ?? null })
      if (my !== seq.current) return
      setFile(info)
      setCols({ keyCol: info.detected.keyCol, trackingCol: info.detected.trackingCol, nameCol: info.detected.nameCol })
      if (first && !editing) {
        const c = info.carrierGuess ?? defaultCarrier
        setD({ name: suggest(c, info.fileName.replace(/\.[^.]+$/, '')), carrier: c, isDefault: !templates.some((t) => t.carrier === c && t.isDefault) })
      }
    } catch (e) {
      if (my === seq.current) errorToast(e)
    } finally {
      if (my === seq.current) setBusy(false)
    }
  }

  useEffect(() => {
    if (!open) return
    seq.current++
    setFile(null)
    setCols({ keyCol: null, trackingCol: null, nameCol: null })
    setBusy(false)
    if (editing) setD({ name: editing.name, carrier: editing.carrier, isDefault: editing.isDefault })
    else setD({ name: '', carrier: defaultCarrier, isDefault: !templates.some((t) => t.carrier === defaultCarrier && t.isDefault) })
    if (path) void load(path)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const repick = async () => {
    const r = await api('dialog:pickFile', { title: '택배사 결과 엑셀 파일 선택', filters: [{ name: '엑셀 파일', extensions: RESULT_EXT }] })
    if (!r.canceled && r.path) await load(r.path)
  }

  const patch = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }))
  const setCol = (k: ColKey, v: number | null) => setCols((c) => ({ ...c, [k]: v }))

  const specs = useMemo(
    () =>
      file
        ? {
            keyCol: cols.keyCol !== null ? specOf(cols.keyCol, file) : '',
            trackingCol: cols.trackingCol !== null ? specOf(cols.trackingCol, file) : '',
            nameCol: cols.nameCol !== null ? specOf(cols.nameCol, file) : null
          }
        : editing
          ? { keyCol: editing.keyCol, trackingCol: editing.trackingCol, nameCol: editing.nameCol }
          : null,
    [file, cols, editing]
  )

  const carrierHasOtherDefault = templates.some((t) => t.carrier === d.carrier && t.isDefault && t.id !== editing?.id)
  const nameTrim = d.name.trim()
  const dupName = templates.some((t) => t.carrier === d.carrier && t.name === nameTrim && t.id !== editing?.id)
  const picked = [cols.keyCol, cols.trackingCol, cols.nameCol].filter((v) => v !== null)
  const conflict = !!file && new Set(picked).size !== picked.length
  const colsOk = !!specs && !!specs.keyCol && !!specs.trackingCol && !conflict
  const canSave = !busy && !!nameTrim && !dupName && colsOk

  const save = async () => {
    if (!specs) return
    setBusy(true)
    try {
      const t = await api('invoice:resultTemplateSave', {
        id: editing?.id,
        name: nameTrim,
        carrier: d.carrier,
        keyCol: specs.keyCol,
        trackingCol: specs.trackingCol,
        nameCol: specs.nameCol,
        headerRow: file ? headerRowToSave(file) : (editing?.headerRow ?? null),
        isDefault: d.isDefault
      })
      onSaved(t)
    } catch (e) {
      errorToast(e)
    } finally {
      setBusy(false)
    }
  }

  const colField = (label: string, key: ColKey, required: boolean, help: string) => (
    <div className="field rt-colfield">
      <label>
        {label} {required ? <span className="rt-req">필수</span> : <span className="rt-opt">선택</span>}
      </label>
      {file ? (
        <Select<number>
          value={cols[key] ?? -1}
          options={[{ value: -1, label: required ? '선택하세요' : '없음 (대조 안 함)' }, ...file.columns.map((c) => ({ value: c.index, label: `${c.letter}${c.title ? ` · ${c.title}` : ''}` }))]}
          onChange={(v) => setCol(key, v < 0 ? null : v)}
          className={required && cols[key] === null ? 'need' : ''}
        />
      ) : (
        <div className="rt-spec-now" title={(specs && specs[key]) || ''}>
          {(specs && specs[key]) || <span className="faint">없음</span>}
        </div>
      )}
      <span className="hint">{help}</span>
    </div>
  )

  const showForm = !!editing || !!file

  return (
    <Modal
      open={open}
      title={editing ? '결과 파일 양식 편집' : '엑셀로 결과 파일 양식 등록'}
      onClose={onClose}
      width="lg"
      persistent={busy}
      footer={
        <>
          {conflict && <span className="text-danger">같은 열을 두 번 고를 수 없습니다.</span>}
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={busy}>
            취소
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={!canSave}>
            {editing ? '저장' : '양식 등록'}
          </button>
        </>
      }
    >
      <div className="rt">
        {showForm && (
          <div className="rt-grid">
            <div className="field">
              <label>양식 이름</label>
              <input className="input" value={d.name} onChange={(e) => patch({ name: e.target.value })} maxLength={40} placeholder={`예: ${carrierLabel(d.carrier).replace(/택배$/, '')} 결과 양식`} data-autofocus />
              {dupName && <span className="hint text-danger">같은 택배사에 이 이름의 양식이 있습니다.</span>}
            </div>
            <div className="field">
              <label>택배사</label>
              <Select<CarrierKey>
                value={d.carrier}
                options={CARRIER_KEYS.map((k) => ({ value: k, label: CARRIERS[k].label }))}
                onChange={(v) => patch({ carrier: v, isDefault: editing && editing.carrier === v ? editing.isDefault : !templates.some((t) => t.carrier === v && t.isDefault && t.id !== editing?.id) })}
              />
              {!editing && file?.carrierGuess && file.carrierGuess === d.carrier && <span className="hint">파일 이름으로 골랐습니다.</span>}
            </div>
            <div className="field">
              <label>기본 양식</label>
              <Checkbox checked={d.isDefault} onChange={(v) => patch({ isDefault: v })}>
                이 택배사 기본으로
              </Checkbox>
              <span className="hint">{d.isDefault && carrierHasOtherDefault ? '지금 기본 양식 대신 이 양식을 기본으로 씁니다.' : '파일을 올리면 이 양식을 먼저 적용합니다.'}</span>
            </div>
          </div>
        )}

        {file ? (
          <div className="smp-file">
            <FileSpreadsheet size={15} />
            <b className="ellipsis" title={file.fileName}>
              {file.fileName}
            </b>
            <span className="faint nowrap">
              {file.sheetName} 시트 · 데이터 {file.dataRowCount.toLocaleString('ko-KR')}행
            </span>
            <span className="spacer" />
            <button className="btn sm" onClick={() => void repick()} disabled={busy}>
              <FolderOpen size={13} /> 다른 파일
            </button>
          </div>
        ) : (
          <FileDrop
            extensions={RESULT_EXT}
            filterName="택배사 결과 엑셀"
            pickTitle="택배사 결과 엑셀 파일 선택"
            onPath={(p) => void load(p)}
            busy={busy}
            title={editing ? '열을 다시 고르려면 택배사 결과 엑셀을 끌어다 놓으세요' : '택배사 프로그램에서 받은 결과 엑셀을 끌어다 놓으세요'}
            hint="또는 눌러서 파일 선택 · xls, xlsx, csv — 열 제목을 읽어 송장번호·고유번호 열을 자동으로 맞춥니다. 파일은 읽기만 합니다"
          />
        )}

        {file && <HeaderRowPicker rows={file.topRows} value={file.headerRow} forced={file.headerForced} busy={busy} onChange={(r) => void load(file.path, r)} cols={cols} />}

        {showForm && (
          <div className="rt-cols">
            {colField('고유번호 열', 'keyCol', true, '택배 엑셀에 넣은 포장번호·상품주문번호가 돌아오는 열')}
            {colField('송장번호 열', 'trackingCol', true, '운송장번호가 들어 있는 열')}
            {colField('이름 열', 'nameCol', false, '수취인 이름 — 주문 이름과 다르면 체크를 해제합니다')}
          </div>
        )}
        {editing && !file && <div className="faint rt-fileinfo">열 제목 행: {headerRowText(editing.headerRow)} · 열을 바꾸려면 위에 결과 엑셀을 넣어 주세요.</div>}
      </div>
    </Modal>
  )
}

/** 송장정보 등록 — 지금 고른 열을 새 결과 양식으로 저장 (이름 + 기본 여부만 묻는다) */
export function SaveAsTemplateDialog({
  open,
  carrier,
  templates,
  summary,
  onClose,
  onSave
}: {
  open: boolean
  carrier: CarrierKey
  templates: ResultTemplate[]
  /** 저장할 열 설명 */
  summary: { label: string; value: string }[]
  onClose: () => void
  onSave: (name: string, isDefault: boolean) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [isDefault, setIsDefault] = useState(false)
  const [busy, setBusy] = useState(false)
  const mine = templates.filter((t) => t.carrier === carrier)
  const hasDefault = mine.some((t) => t.isDefault)
  useEffect(() => {
    if (!open) return
    const base = `${carrierLabel(carrier).replace(/택배$/, '')} 결과 양식`
    let n = base
    for (let i = 2; mine.some((t) => t.name === n); i++) n = `${base} ${i}`
    setName(n)
    setIsDefault(!hasDefault)
    setBusy(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const trimmed = name.trim()
  const dup = mine.some((t) => t.name === trimmed)
  const submit = async () => {
    if (!trimmed || dup) return
    setBusy(true)
    try {
      await onSave(trimmed, isDefault)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open={open}
      title="새 결과 파일 양식으로 저장"
      onClose={onClose}
      width="sm"
      persistent={busy}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            취소
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={busy || !trimmed || dup}>
            저장
          </button>
        </>
      }
    >
      <div className="rt-saveas">
        <div className="field">
          <label>양식 이름</label>
          <input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void submit()} data-autofocus />
          {dup && <span className="hint text-danger">같은 택배사에 이 이름의 양식이 있습니다.</span>}
        </div>
        <table className="count-table">
          <tbody>
            <tr>
              <th>택배사</th>
              <td>{carrierLabel(carrier)}</td>
            </tr>
            {summary.map((s) => (
              <tr key={s.label}>
                <th>{s.label}</th>
                <td>{s.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Checkbox checked={isDefault} onChange={setIsDefault}>
          이 택배사 기본으로 {hasDefault && <span className="faint">(지금 기본 양식 대신)</span>}
        </Checkbox>
      </div>
    </Modal>
  )
}
