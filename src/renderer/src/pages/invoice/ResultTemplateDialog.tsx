// 결과 파일 양식 대화상자 — 새로 만들기·편집 (샘플 결과 파일로 열 고르기 + 위 5행 미리보기) / 송장 올리기의 '새 양식으로 저장'
import { useEffect, useMemo, useState } from 'react'
import { Checkbox, Select } from '@/components/Inputs'
import { Modal } from '@/components/Modal'
import { api } from '@/lib/api'
import { CARRIERS, CARRIER_KEYS, carrierLabel, type CarrierKey } from '@shared/constants'
import type { ResultFileInfo, ResultTemplate } from '@shared/ipc/invoice'
import { FileDrop } from './FileDrop'
import { ResultFilePreview } from './ResultFilePreview'
import { useErrorToast } from './cells'

const RESULT_EXT = ['xls', 'xlsx', 'csv']

const normSpec = (s: string) => s.normalize('NFC').replace(/[\s_\-()[\].·:]/g, '').toLowerCase()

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

interface Draft {
  name: string
  carrier: CarrierKey
  keyCol: string
  trackingCol: string
  nameCol: string
  isDefault: boolean
}

export function ResultTemplateDialog({
  open,
  editing,
  defaultCarrier,
  templates,
  onClose,
  onSaved
}: {
  open: boolean
  /** 편집할 양식 (없으면 새 양식) */
  editing: ResultTemplate | null
  defaultCarrier: CarrierKey
  templates: ResultTemplate[]
  onClose: () => void
  onSaved: (t: ResultTemplate) => void
}) {
  const errorToast = useErrorToast()
  const [d, setD] = useState<Draft>({ name: '', carrier: defaultCarrier, keyCol: '', trackingCol: '', nameCol: '', isDefault: false })
  const [file, setFile] = useState<ResultFileInfo | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setFile(null)
    setBusy(false)
    if (editing) setD({ name: editing.name, carrier: editing.carrier, keyCol: editing.keyCol, trackingCol: editing.trackingCol, nameCol: editing.nameCol ?? '', isDefault: editing.isDefault })
    else setD({ name: '', carrier: defaultCarrier, keyCol: '', trackingCol: '', nameCol: '', isDefault: !templates.some((t) => t.carrier === defaultCarrier && t.isDefault) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const patch = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }))

  const load = async (path: string) => {
    setBusy(true)
    try {
      const info = await api('invoice:readResult', { path, carrier: d.carrier, templateId: null })
      setFile(info)
      // 비어 있는 열만 자동 감지 결과로 채운다
      setD((x) => ({
        ...x,
        keyCol: x.keyCol || (info.detected.keyCol !== null ? specOf(info.detected.keyCol, info) : ''),
        trackingCol: x.trackingCol || (info.detected.trackingCol !== null ? specOf(info.detected.trackingCol, info) : ''),
        nameCol: x.nameCol || (!editing && info.detected.nameCol !== null ? specOf(info.detected.nameCol, info) : x.nameCol)
      }))
    } catch (e) {
      errorToast(e)
    } finally {
      setBusy(false)
    }
  }

  const idx = useMemo(
    () => (file ? { keyCol: specIndex(d.keyCol, file), trackingCol: specIndex(d.trackingCol, file), nameCol: specIndex(d.nameCol, file) } : null),
    [file, d.keyCol, d.trackingCol, d.nameCol]
  )

  const carrierHasOtherDefault = templates.some((t) => t.carrier === d.carrier && t.isDefault && t.id !== editing?.id)
  const nameTrim = d.name.trim()
  const dupName = templates.some((t) => t.carrier === d.carrier && t.name === nameTrim && t.id !== editing?.id)
  const same = (a: string, b: string) => !!a.trim() && !!b.trim() && normSpec(a) === normSpec(b)
  const conflict = same(d.keyCol, d.trackingCol) || same(d.nameCol, d.keyCol) || same(d.nameCol, d.trackingCol)
  const canSave = !busy && !!nameTrim && !dupName && !!d.keyCol.trim() && !!d.trackingCol.trim() && !conflict

  const save = async () => {
    setBusy(true)
    try {
      const t = await api('invoice:resultTemplateSave', { id: editing?.id, name: nameTrim, carrier: d.carrier, keyCol: d.keyCol.trim(), trackingCol: d.trackingCol.trim(), nameCol: d.nameCol.trim() || null, isDefault: d.isDefault })
      onSaved(t)
    } catch (e) {
      errorToast(e)
    } finally {
      setBusy(false)
    }
  }

  const colField = (label: string, key: 'keyCol' | 'trackingCol' | 'nameCol', required: boolean, help: string) => {
    const value = d[key]
    const at = idx ? idx[key] : null
    const missing = !!file && !!value.trim() && at === null
    return (
      <div className="field rt-colfield">
        <label>
          {label} {required ? <span className="rt-req">필수</span> : <span className="rt-opt">선택</span>}
        </label>
        {file ? (
          <Select<number>
            value={missing ? -2 : (at ?? -1)}
            options={[
              { value: -1, label: required ? '선택하세요' : '없음 (대조 안 함)' },
              ...(missing ? [{ value: -2, label: `${value} (이 파일에 없음)` }] : []),
              ...file.columns.map((c) => ({ value: c.index, label: `${c.letter}${c.title ? ` · ${c.title}` : ''}` }))
            ]}
            onChange={(v) => v !== -2 && patch({ [key]: v < 0 ? '' : specOf(v, file) } as Partial<Draft>)}
            className={(required && !value.trim()) || missing ? 'need' : ''}
          />
        ) : (
          <input className={`input ${required && !value.trim() ? 'need' : ''}`} value={value} onChange={(e) => patch({ [key]: e.target.value } as Partial<Draft>)} placeholder="열 제목 또는 #열번호" maxLength={60} />
        )}
        <span className="hint">{missing ? '샘플 파일에 이 열 제목이 없습니다. 열을 다시 골라 주세요.' : help}</span>
      </div>
    )
  }

  return (
    <Modal
      open={open}
      title={editing ? '결과 파일 양식 편집' : '새 결과 파일 양식'}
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
            {editing ? '저장' : '양식 만들기'}
          </button>
        </>
      }
    >
      <div className="rt">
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
          </div>
          <div className="field">
            <label>기본 양식</label>
            <Checkbox checked={d.isDefault} onChange={(v) => patch({ isDefault: v })}>
              이 택배사 기본으로
            </Checkbox>
            <span className="hint">{d.isDefault && carrierHasOtherDefault ? '지금 기본 양식 대신 이 양식을 기본으로 씁니다.' : '파일을 올리면 이 양식을 먼저 적용합니다.'}</span>
          </div>
        </div>

        <FileDrop
          extensions={RESULT_EXT}
          filterName="택배사 결과 파일"
          pickTitle="샘플 결과 파일 선택"
          onPath={(p) => void load(p)}
          busy={busy && !file}
          fileName={file?.fileName}
          title="택배사 결과 파일 샘플을 끌어다 놓으면 열을 골라 쓸 수 있습니다"
          hint="또는 눌러서 파일 선택 · xls, xlsx, csv — 파일은 읽기만 하고 저장하지 않습니다"
        />

        <div className="rt-cols">
          {colField('고유번호 열', 'keyCol', true, '택배 엑셀에 넣은 포장번호·상품주문번호가 돌아오는 열')}
          {colField('송장번호 열', 'trackingCol', true, '운송장번호가 들어 있는 열')}
          {colField('이름 열', 'nameCol', false, '수취인 이름 — 주문 이름과 다르면 체크를 해제합니다')}
        </div>

        {file ? (
          <>
            <div className="faint rt-fileinfo">
              {file.sheetName} 시트 · {file.headerRow >= 0 ? `제목 ${file.headerRow + 1}행` : '제목 행 없음 (#열번호로 저장)'} · 데이터 {file.dataRowCount.toLocaleString()}행 · 위 5행 미리보기
            </div>
            <ResultFilePreview file={file} cols={{ keyCol: idx?.keyCol ?? null, trackingCol: idx?.trackingCol ?? null, nameCol: idx?.nameCol ?? null }} className="rt-preview" />
          </>
        ) : (
          <div className="inv-note">열은 결과 파일의 열 제목(예: 운송장번호) 또는 제목 행이 없는 파일이면 #열번호(예: #3)로 지정합니다. 샘플 파일을 넣으면 목록에서 고를 수 있습니다.</div>
        )}
      </div>
    </Modal>
  )
}

/** 송장 올리기 — 지금 고른 열을 새 결과 양식으로 저장 (이름 + 기본 여부만 묻는다) */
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
