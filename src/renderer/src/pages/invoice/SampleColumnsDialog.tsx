// 택배 엑셀 양식 — 새 양식 만들기 / 샘플 파일에서 열 가져오기 (추정 결과를 확인·고친 뒤 적용)
import { useEffect, useState } from 'react'
import { Checkbox, Segmented, Select } from '@/components/Inputs'
import { Modal } from '@/components/Modal'
import { api } from '@/lib/api'
import { CARRIERS, CARRIER_KEYS, type CarrierKey } from '@shared/constants'
import { TEMPLATE_FIELDS, type ExportFileType, type ExportTemplateColumn, type SampleColumn, type SampleTemplateResult, type TemplateField } from '@shared/ipc/invoice'
import { FileDrop } from './FileDrop'
import { useErrorToast } from './cells'

const FIELD_LABEL = Object.fromEntries(TEMPLATE_FIELDS.map((f) => [f.field, f.label])) as Record<TemplateField, string>
const FIELD_OPTIONS = TEMPLATE_FIELDS.map((f) => ({ value: f.field, label: f.label }))
const SAMPLE_EXT = ['xlsx', 'xls', 'csv']

export interface SampleApply {
  name: string
  carrier: CarrierKey
  fileType: ExportFileType
  headerRow: boolean
  columns: ExportTemplateColumn[]
}

type Start = 'blank' | 'sample'

export function SampleColumnsDialog({
  open,
  mode,
  defaultCarrier,
  existingNames,
  onClose,
  onApply
}: {
  open: boolean
  /** new: 새 양식 만들기 / apply: 지금 양식에 샘플 열 적용 */
  mode: 'new' | 'apply'
  defaultCarrier: CarrierKey
  existingNames: string[]
  onClose: () => void
  onApply: (r: SampleApply) => Promise<void> | void
}) {
  const errorToast = useErrorToast()
  const [name, setName] = useState('')
  const [carrier, setCarrier] = useState<CarrierKey>(defaultCarrier)
  const [start, setStart] = useState<Start>(mode === 'apply' ? 'sample' : 'blank')
  const [sample, setSample] = useState<SampleTemplateResult | null>(null)
  const [cols, setCols] = useState<SampleColumn[]>([])
  const [fileType, setFileType] = useState<ExportFileType>('xlsx')
  const [headerRow, setHeaderRow] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setCarrier(defaultCarrier)
    setStart(mode === 'apply' ? 'sample' : 'blank')
    setSample(null)
    setCols([])
    setFileType('xlsx')
    setHeaderRow(true)
    setBusy(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const load = async (path: string) => {
    setBusy(true)
    try {
      const r = await api('invoice:templateFromSample', { path })
      setSample(r)
      setCols(r.columns.map((c) => ({ ...c })))
      setFileType(r.fileType)
      setHeaderRow(r.headerRow)
      if (mode === 'new' && !name.trim()) setName(r.fileName.replace(/\.[^.]+$/, '').slice(0, 40))
    } catch (e) {
      errorToast(e)
    } finally {
      setBusy(false)
    }
  }

  const setCol = (i: number, p: Partial<SampleColumn>) => setCols((cs) => cs.map((c, j) => (j === i ? { ...c, ...p } : c)))

  const nameTrim = name.trim()
  const dupName = mode === 'new' && existingNames.includes(nameTrim)
  const needSample = start === 'sample' && !cols.length
  const canApply = !busy && !needSample && (mode === 'apply' || (!!nameTrim && !dupName))

  const apply = async () => {
    const columns: ExportTemplateColumn[] =
      start === 'blank' ? [{ title: '고유번호', field: 'key' }] : cols.map((c) => (c.field === 'fixed' ? { title: c.title, field: 'fixed', fixed: c.fixed ?? '' } : { title: c.title, field: c.field }))
    setBusy(true)
    try {
      await onApply({ name: nameTrim, carrier, fileType: start === 'blank' ? 'xlsx' : fileType, headerRow: start === 'blank' ? true : headerRow, columns })
    } finally {
      setBusy(false)
    }
  }

  const guessed = cols.filter((c) => c.field !== 'fixed').length

  return (
    <Modal
      open={open}
      title={mode === 'new' ? '새 택배 엑셀 양식' : '샘플 파일에서 열 가져오기'}
      onClose={onClose}
      width={start === 'sample' ? 'lg' : 'md'}
      persistent={busy}
      footer={
        <>
          {start === 'sample' && cols.length > 0 && (
            <span className="faint">
              {cols.length}개 열 중 {guessed}개 항목 추정 · 모르는 열은 고정값(빈칸)으로 둡니다
            </span>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={busy}>
            취소
          </button>
          <button className="btn primary" onClick={() => void apply()} disabled={!canApply}>
            {mode === 'new' ? '양식 만들기' : '열 적용'}
          </button>
        </>
      }
    >
      <div className="smp">
        {mode === 'new' && (
          <div className="smp-grid">
            <div className="field">
              <label>양식 이름</label>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="예: 로젠 내 양식" data-autofocus />
              {dupName && <span className="hint text-danger">같은 이름의 양식이 있습니다.</span>}
            </div>
            <div className="field">
              <label>택배사</label>
              <Select<CarrierKey> value={carrier} options={CARRIER_KEYS.map((k) => ({ value: k, label: CARRIERS[k].label }))} onChange={setCarrier} />
            </div>
            <div className="field smp-start">
              <label>시작 방법</label>
              <Segmented<Start>
                value={start}
                options={[
                  { value: 'blank', label: '빈 양식' },
                  { value: 'sample', label: '샘플 파일에서 열 가져오기' }
                ]}
                onChange={setStart}
              />
            </div>
          </div>
        )}

        {start === 'blank' ? (
          <div className="inv-note">고유번호 열 하나로 시작합니다. 만든 뒤 ‘열 추가’로 택배사 프로그램의 엑셀 업로드 순서대로 열을 넣어 주세요.</div>
        ) : (
          <>
            <FileDrop
              extensions={SAMPLE_EXT}
              filterName="택배사 업로드 샘플"
              pickTitle="택배사 엑셀 업로드 샘플 파일 선택"
              onPath={(p) => void load(p)}
              busy={busy && !cols.length}
              fileName={sample?.fileName}
              title="택배사 프로그램의 엑셀 업로드 샘플 파일을 끌어다 놓으세요"
              hint="또는 눌러서 파일 선택 · xlsx, xls, csv — 첫 행의 열 제목으로 항목을 추정합니다"
            />
            {sample && (
              <>
                <div className="smp-opts">
                  <span className="field-label">파일 형식</span>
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
                  <span className="faint">
                    {sample.headerRow ? '샘플 첫 행을 열 제목으로 읽었습니다.' : '샘플에 제목 행이 없어 값으로 항목을 추정했습니다.'}
                    {sample.skippedTopRows > 0 && ` 제목 위 ${sample.skippedTopRows}행은 건너뛰었습니다.`}
                  </span>
                </div>
                <div className="smp-cols" role="list" aria-label="가져온 열">
                  <div className="smp-head">
                    <span>#</span>
                    <span>열 제목</span>
                    <span>들어갈 값</span>
                    <span>고정값</span>
                    <span>샘플 값</span>
                  </div>
                  {cols.map((c, i) => (
                    <div key={i} className={`smp-row ${c.field === 'fixed' && !c.guessed ? 'unknown' : ''}`} role="listitem">
                      <span className="tpl-col-no">{i + 1}</span>
                      <input className="input" value={c.title} placeholder={FIELD_LABEL[c.field]} onChange={(e) => setCol(i, { title: e.target.value })} aria-label={`${i + 1}번 열 제목`} />
                      <span className="smp-field">
                        <Select<TemplateField> value={c.field} options={FIELD_OPTIONS} onChange={(v) => setCol(i, { field: v, ...(v === 'fixed' ? { fixed: c.fixed ?? '' } : {}) })} />
                        {c.guessed && c.field !== 'fixed' ? <span className="badge green">추정</span> : c.field === 'fixed' && !c.guessed ? <span className="badge orange">모름</span> : null}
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
          </>
        )}
      </div>
    </Modal>
  )
}
