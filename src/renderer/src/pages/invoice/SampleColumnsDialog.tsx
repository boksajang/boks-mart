// 택배 엑셀 양식 — 엑셀로 등록(택배사 업로드 엑셀의 열 제목 행을 읽어 열·항목 자동 맞춤) / 빈 양식 / 지금 양식에 엑셀 열 적용
import { useEffect, useRef, useState } from 'react'
import { FileSpreadsheet, FolderOpen } from 'lucide-react'
import { Checkbox, Segmented, Select } from '@/components/Inputs'
import { Modal } from '@/components/Modal'
import { api } from '@/lib/api'
import { CARRIERS, CARRIER_KEYS, carrierLabel, type CarrierKey } from '@shared/constants'
import { TEMPLATE_FIELDS, type ExportFileType, type ExportTemplateColumn, type SampleColumn, type SampleTemplateResult, type TemplateField } from '@shared/ipc/invoice'
import { FileDrop } from './FileDrop'
import { HeaderRowPicker } from './HeaderRowPicker'
import { useErrorToast } from './cells'

const FIELD_LABEL = Object.fromEntries(TEMPLATE_FIELDS.map((f) => [f.field, f.label])) as Record<TemplateField, string>
const FIELD_OPTIONS = TEMPLATE_FIELDS.map((f) => ({ value: f.field, label: f.label }))
export const EXCEL_EXT = ['xlsx', 'xls', 'csv']
const NAME_MAX = 40

export interface SampleApply {
  name: string
  carrier: CarrierKey
  fileType: ExportFileType
  headerRow: boolean
  columns: ExportTemplateColumn[]
}

/** excel: 엑셀로 새 양식 등록 / blank: 빈 양식 / apply: 지금 양식에 엑셀 열 적용 */
export type SampleMode = 'excel' | 'blank' | 'apply'

/** 겹치지 않는 양식 이름 제안 — '이름', '이름 2', '이름 3' … */
export function suggestName(base: string, taken: string[]): string {
  const b = Array.from(base.trim() || '새 양식').slice(0, NAME_MAX).join('')
  if (!taken.includes(b)) return b
  for (let i = 2; ; i++) {
    const tail = ` ${i}`
    const n = Array.from(b).slice(0, NAME_MAX - tail.length).join('') + tail
    if (!taken.includes(n)) return n
  }
}

export function SampleColumnsDialog({
  open,
  mode,
  path,
  defaultCarrier,
  existingNames,
  onClose,
  onApply
}: {
  open: boolean
  mode: SampleMode
  /** 미리 고른 엑셀 파일 (excel·apply) */
  path: string | null
  defaultCarrier: CarrierKey
  existingNames: string[]
  onClose: () => void
  onApply: (r: SampleApply) => Promise<void> | void
}) {
  const errorToast = useErrorToast()
  const [name, setName] = useState('')
  const [carrier, setCarrier] = useState<CarrierKey>(defaultCarrier)
  const [filePath, setFilePath] = useState<string | null>(null)
  const [sample, setSample] = useState<SampleTemplateResult | null>(null)
  const [forced, setForced] = useState(false)
  const [cols, setCols] = useState<SampleColumn[]>([])
  const [fileType, setFileType] = useState<ExportFileType>('xlsx')
  const [headerRow, setHeaderRow] = useState(true)
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)

  const load = async (p: string, hr?: number) => {
    const my = ++seq.current
    setBusy(true)
    try {
      const r = await api('invoice:templateFromSample', { path: p, headerRow: hr ?? null })
      if (my !== seq.current) return
      // 제목 행만 바꾼 경우(hr 지정)는 이름·택배사·파일 형식을 그대로 둔다
      const first = hr === undefined
      setFilePath(p)
      setSample(r)
      setForced(hr !== undefined)
      setCols(r.columns.map((c) => ({ ...c })))
      setHeaderRow(r.headerRow)
      if (first) {
        setFileType(r.fileType)
        if (mode === 'excel') {
          setName(suggestName(r.fileName.replace(/\.[^.]+$/, ''), existingNames))
          setCarrier(r.carrierGuess ?? defaultCarrier)
        }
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
    setName(mode === 'blank' ? suggestName(`${carrierLabel(defaultCarrier).replace(/택배$/, '')} 내 양식`, existingNames) : '')
    setCarrier(defaultCarrier)
    setFilePath(null)
    setSample(null)
    setForced(false)
    setCols([])
    setFileType('xlsx')
    setHeaderRow(true)
    setBusy(false)
    if (mode !== 'blank' && path) void load(path)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const repick = async () => {
    const r = await api('dialog:pickFile', { title: '택배사 업로드용 엑셀 파일 선택', filters: [{ name: '엑셀 파일', extensions: EXCEL_EXT }] })
    if (!r.canceled && r.path) {
      await load(r.path)
    }
  }

  const setCol = (i: number, p: Partial<SampleColumn>) => setCols((cs) => cs.map((c, j) => (j === i ? { ...c, ...p } : c)))

  const nameTrim = name.trim()
  const dupName = mode !== 'apply' && existingNames.includes(nameTrim)
  const needFile = mode !== 'blank' && !cols.length
  const canApply = !busy && !needFile && (mode === 'apply' || (!!nameTrim && !dupName))

  const apply = async () => {
    const columns: ExportTemplateColumn[] =
      mode === 'blank' ? [{ title: '고유번호', field: 'key' }] : cols.map((c) => (c.field === 'fixed' ? { title: c.title, field: 'fixed', fixed: c.fixed ?? '' } : { title: c.title, field: c.field }))
    setBusy(true)
    try {
      await onApply({ name: nameTrim, carrier, fileType: mode === 'blank' ? 'xlsx' : fileType, headerRow: mode === 'blank' ? true : headerRow, columns })
    } finally {
      setBusy(false)
    }
  }

  const guessed = cols.filter((c) => c.field !== 'fixed').length
  const title = mode === 'excel' ? '엑셀로 양식 등록' : mode === 'blank' ? '빈 양식 만들기' : '엑셀에서 열 가져오기'

  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      width={mode === 'blank' ? 'sm' : 'lg'}
      persistent={busy}
      footer={
        <>
          {mode !== 'blank' && cols.length > 0 && (
            <span className="faint smp-foot-note">
              {cols.length}개 열 중 {guessed}개 자동 맞춤 · 모르는 열은 빈칸으로 둡니다
            </span>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={busy}>
            취소
          </button>
          <button className="btn primary" onClick={() => void apply()} disabled={!canApply}>
            {mode === 'excel' ? '양식 등록' : mode === 'blank' ? '양식 만들기' : '열 적용'}
          </button>
        </>
      }
    >
      <div className="smp">
        {mode !== 'apply' && (
          <div className="smp-grid">
            <div className="field">
              <label>양식 이름</label>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={NAME_MAX} placeholder="예: 로젠 내 양식" data-autofocus />
              {dupName && <span className="hint text-danger">같은 이름의 양식이 있습니다.</span>}
            </div>
            <div className="field">
              <label>택배사</label>
              <Select<CarrierKey> value={carrier} options={CARRIER_KEYS.map((k) => ({ value: k, label: CARRIERS[k].label }))} onChange={setCarrier} />
              {mode === 'excel' && sample?.carrierGuess && sample.carrierGuess === carrier && <span className="hint">파일 이름으로 골랐습니다.</span>}
            </div>
          </div>
        )}

        {mode === 'blank' ? (
          <div className="inv-note">고유번호 열 하나로 시작합니다. 만든 뒤 ‘열 추가’로 택배사 프로그램의 엑셀 업로드 순서대로 열을 넣어 주세요. 택배사 엑셀 파일이 있으면 ‘엑셀로 등록’이 더 빠릅니다.</div>
        ) : !sample ? (
          <FileDrop
            extensions={EXCEL_EXT}
            filterName="엑셀 파일"
            pickTitle="택배사 업로드용 엑셀 파일 선택"
            onPath={(p) => void load(p)}
            busy={busy}
            title="택배사 프로그램에 올리는 엑셀 파일을 끌어다 놓으세요"
            hint="또는 눌러서 파일 선택 · xlsx, xls, csv — 열 제목을 읽어 항목을 자동으로 맞춥니다"
          />
        ) : (
          <>
            <div className="smp-file">
              <FileSpreadsheet size={15} />
              <b className="ellipsis" title={sample.fileName}>
                {sample.fileName}
              </b>
              <span className="faint nowrap">
                {sample.sheetName} 시트 · 데이터 {sample.dataRowCount.toLocaleString('ko-KR')}행
              </span>
              <span className="spacer" />
              <button className="btn sm" onClick={() => void repick()} disabled={busy}>
                <FolderOpen size={13} /> 다른 파일
              </button>
            </div>
            <HeaderRowPicker rows={sample.topRows} value={sample.headerIndex} forced={forced} busy={busy} onChange={(r) => filePath && void load(filePath, r)} />
            <div className="smp-opts">
              <span className="field-label">만들 파일 형식</span>
              <Segmented<ExportFileType>
                value={fileType}
                options={[
                  { value: 'xlsx', label: 'xlsx' },
                  { value: 'xls', label: 'xls' },
                  { value: 'csv', label: 'csv' }
                ]}
                onChange={setFileType}
              />
              <Checkbox checked={headerRow} onChange={setHeaderRow}>
                첫 행에 열 제목 넣기
              </Checkbox>
            </div>
            <div className="smp-cols" role="list" aria-label="열 맞춤">
              <div className="smp-head">
                <span>#</span>
                <span>열 제목</span>
                <span>들어갈 값</span>
                <span>고정값</span>
                <span>파일 값</span>
              </div>
              {cols.map((c, i) => (
                <div key={i} className={`smp-row ${c.field === 'fixed' && !c.guessed ? 'unknown' : ''}`} role="listitem">
                  <span className="tpl-col-no">{i + 1}</span>
                  <input className="input" value={c.title} placeholder={FIELD_LABEL[c.field]} onChange={(e) => setCol(i, { title: e.target.value })} aria-label={`${i + 1}번 열 제목`} />
                  <span className="smp-field">
                    <Select<TemplateField> value={c.field} options={FIELD_OPTIONS} onChange={(v) => setCol(i, { field: v, ...(v === 'fixed' ? { fixed: c.fixed ?? '' } : {}) })} />
                    {c.guessed && c.field !== 'fixed' ? <span className="badge green">자동</span> : c.field === 'fixed' && !c.guessed ? <span className="badge orange">모름</span> : null}
                  </span>
                  {c.field === 'fixed' ? (
                    <input className="input" value={c.fixed ?? ''} placeholder="빈칸" onChange={(e) => setCol(i, { fixed: e.target.value })} aria-label={`${i + 1}번 열 고정값`} />
                  ) : (
                    <span className="faint">–</span>
                  )}
                  <span className="smp-sample" title={c.sample}>
                    {c.sample || <span className="faint">(비어 있음)</span>}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
