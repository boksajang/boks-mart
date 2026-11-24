// 택배 엑셀 양식 편집기 (환경설정 > 택배 엑셀 양식) — props 없음, 자체적으로 IPC로 양식을 읽고 저장한다.
import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, CopyPlus, Download, FileSpreadsheet, FolderOpen, GripVertical, Plus, RotateCcw, Star, Trash2, Upload } from 'lucide-react'
import { Checkbox, Segmented, Select } from '@/components/Inputs'
import { useDialog } from '@/components/Modal'
import { useToast } from '@/components/Toast'
import { useIpc } from '@/hooks/useIpc'
import { api } from '@/lib/api'
import { useApp } from '@/lib/app-context'
import { CARRIERS, CARRIER_KEYS, carrierLabel, type CarrierKey } from '@shared/constants'
import { josa, stampTokens } from '@shared/format'
import type { FareType } from '@shared/settings'
import { TEMPLATE_FIELDS, type ExportFileType, type ExportTemplate, type ExportTemplateColumn, type ExportTemplateInput, type KeyMode, type TemplateField } from '@shared/ipc/invoice'
import { SampleColumnsDialog, type SampleApply } from './SampleColumnsDialog'
import { fileBaseName } from './cells'
import { ExportPickDialog, useImportReport } from './TemplateFileDialogs'
import './invoice.css'

const FIELD_LABEL = Object.fromEntries(TEMPLATE_FIELDS.map((f) => [f.field, f.label])) as Record<TemplateField, string>
const FARE_TYPES: FareType[] = ['신용', '선불', '착불']
const NAME_TOKENS = ['{택배사}', '{양식}', '{YYMMDD}', '{HHmm}', '{YYYY}', '{MM}', '{DD}', '{HH}', '{mm}']

/** 예시 값 (미리보기) */
const SAMPLE: Record<TemplateField, string> = {
  key: '261124-001',
  orderIds: '2026112412345678',
  receiverName: '홍길동',
  receiverTel: '02-123-4567',
  receiverMobile: '010-1234-5678',
  zip: '06236',
  address: '서울특별시 강남구 테헤란로 1 101호',
  addr1: '서울특별시 강남구 테헤란로 1',
  addr2: '101호',
  labelName: '수건 외 1건',
  contents: '수건 블루 ×2, ↳ 포장 리본 ×1',
  totalQty: '3',
  boxQty: '1',
  fareType: '신용',
  fare: '3500',
  deliveryMemo: '문 앞에 놓아 주세요',
  senderName: '보내는 분',
  senderTel: '02-000-0000',
  senderAddress: '보내는 주소',
  fixed: ''
}

function toInput(t: ExportTemplate): ExportTemplateInput {
  return { id: t.id, name: t.name, carrier: t.carrier, fileType: t.fileType, headerRow: t.headerRow, keyMode: t.keyMode, keySeparator: t.keySeparator, columns: t.columns.map((c) => ({ ...c })), fareTypeMap: { ...t.fareTypeMap } }
}

/** 파일명 패턴 미리보기 (main과 같은 규칙) */
function previewName(pattern: string, t: { carrier: CarrierKey; name: string } | null): string {
  const tk = stampTokens()
  const map: Record<string, string> = { 택배사: t ? carrierLabel(t.carrier).replace(/택배$/, '') || t.name : '로젠', 양식: t?.name ?? '로젠', ...tk }
  return (pattern || '{택배사}_{YYMMDD}_{HHmm}').replace(/\{([^{}]+)\}/g, (m, k: string) => map[k.trim()] ?? m).normalize('NFC').replace(/[\\/:*?"<>|]/g, '_')
}

export default function TemplateEditor() {
  const { settings, updateSettings } = useApp()
  const dialog = useDialog()
  const toast = useToast()
  const q = useIpc('invoice:templates', undefined, { scopes: ['settings'] })
  const list = useMemo(() => q.data ?? [], [q.data])
  const [selId, setSelId] = useState<number | null>(null)
  const [draft, setDraft] = useState<ExportTemplateInput | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [overIdx, setOverIdx] = useState<number | null>(null)
  const [sampleMode, setSampleMode] = useState<'new' | 'apply' | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const importReport = useImportReport()
  const [pattern, setPattern] = useState(settings?.export.fileNamePattern ?? '')
  useEffect(() => setPattern(settings?.export.fileNamePattern ?? ''), [settings?.export.fileNamePattern])

  const defaultId = settings?.export.defaultTemplateId ?? null
  const cur = list.find((t) => t.id === selId) ?? null

  useEffect(() => {
    if (!list.length) return
    if (selId === null || !list.some((t) => t.id === selId)) setSelId(list.find((t) => t.id === defaultId)?.id ?? list[0].id)
  }, [list, selId, defaultId])

  useEffect(() => {
    if (cur && !dirty) setDraft(toInput(cur))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur])

  const err = (e: unknown) => toast({ level: 'error', message: (e as Error).message })

  const select = async (id: number) => {
    if (id === selId) return
    if (dirty && !(await dialog.confirm({ title: '저장하지 않은 변경', message: '고친 내용을 저장하지 않고 다른 양식으로 넘어갈까요?', okLabel: '넘어가기', danger: true }))) return
    setDirty(false)
    setSelId(id)
    const t = list.find((x) => x.id === id)
    if (t) setDraft(toInput(t))
  }

  const patch = (p: Partial<ExportTemplateInput>) => {
    setDraft((d) => (d ? { ...d, ...p } : d))
    setDirty(true)
  }
  const setCols = (fn: (cols: ExportTemplateColumn[]) => ExportTemplateColumn[]) => {
    setDraft((d) => (d ? { ...d, columns: fn(d.columns) } : d))
    setDirty(true)
  }
  const move = (from: number, to: number) =>
    setCols((cols) => {
      if (to < 0 || to >= cols.length || from === to) return cols
      const next = [...cols]
      const [x] = next.splice(from, 1)
      next.splice(to, 0, x)
      return next
    })

  const save = async () => {
    if (!draft) return
    setSaving(true)
    try {
      const t = await api('invoice:templateSave', draft)
      setDirty(false)
      setDraft(toInput(t))
      await q.reload()
      toast({ level: 'success', message: `‘${t.name}’ 양식을 저장했습니다.` })
    } catch (e) {
      err(e)
    } finally {
      setSaving(false)
    }
  }

  const duplicate = async () => {
    if (!cur) return
    try {
      const t = await api('invoice:templateDuplicate', { id: cur.id })
      await q.reload()
      setDirty(false)
      setSelId(t.id)
      setDraft(toInput(t))
      toast({ level: 'success', message: `${josa(`‘${t.name}’`, '을/를')} 만들었습니다.` })
    } catch (e) {
      err(e)
    }
  }

  const confirmLeave = async () => !dirty || (await dialog.confirm({ title: '저장하지 않은 변경', message: '고친 내용을 저장하지 않고 넘어갈까요?', okLabel: '넘어가기', danger: true }))

  const openNew = async () => {
    if (!(await confirmLeave())) return
    setSampleMode('new')
  }

  const applySample = async (r: SampleApply) => {
    if (sampleMode === 'new') {
      try {
        const t = await api('invoice:templateSave', { name: r.name, carrier: r.carrier, fileType: r.fileType, headerRow: r.headerRow, keyMode: 'package', keySeparator: ',', columns: r.columns, fareTypeMap: { 신용: '신용', 선불: '선불', 착불: '착불' } })
        await q.reload()
        setDirty(false)
        setSelId(t.id)
        setDraft(toInput(t))
        setSampleMode(null)
        toast({ level: 'success', message: `‘${t.name}’ 양식을 만들었습니다. 열 구성을 확인한 뒤 필요하면 고쳐 주세요.` })
      } catch (e) {
        err(e)
      }
      return
    }
    patch({ fileType: r.fileType, headerRow: r.headerRow, columns: r.columns })
    setSampleMode(null)
    toast({ level: 'info', message: `샘플 파일의 열 ${r.columns.length}개를 넣었습니다. 확인한 뒤 ‘양식 저장’을 눌러 주세요.` })
  }

  const exportFile = async (ids: number[]) => {
    try {
      const r = await api('invoice:templateExportFile', { ids })
      setExportOpen(false)
      if (r.saved) toast({ level: 'success', message: `택배 엑셀 양식 ${r.count}개를 파일로 저장했습니다. (${fileBaseName(r.file)})` })
    } catch (e) {
      err(e)
    }
  }

  const importFile = async (path?: string) => {
    if (!(await confirmLeave())) return
    try {
      const r = await api('invoice:templateImportFile', path ? { path } : {})
      if (r.canceled) return
      await q.reload()
      if (r.imported.length) {
        setDirty(false)
        setSelId(r.imported[0].id)
        setDraft(toInput(r.imported[0]))
      }
      await importReport(r, '택배 엑셀 양식')
    } catch (e) {
      err(e)
    }
  }

  const remove = async () => {
    if (!cur || cur.isPreset) return
    if (!(await dialog.confirm({ title: '양식 삭제', message: `‘${cur.name}’ 양식을 삭제할까요? 되돌릴 수 없습니다.`, okLabel: '삭제', danger: true }))) return
    try {
      await api('invoice:templateDelete', { id: cur.id })
      setDirty(false)
      setSelId(null)
      await q.reload()
    } catch (e) {
      err(e)
    }
  }

  const resetPreset = async () => {
    if (!cur?.isPreset) return
    if (!(await dialog.confirm({ title: '기본값으로 되돌리기', message: `‘${cur.name}’ 프리셋의 열 구성을 처음 값으로 되돌릴까요?`, okLabel: '되돌리기' }))) return
    try {
      const t = await api('invoice:templateReset', { id: cur.id })
      setDirty(false)
      setDraft(toInput(t))
      await q.reload()
    } catch (e) {
      err(e)
    }
  }

  const setDefault = async () => {
    if (!cur) return
    try {
      await updateSettings({ export: { defaultTemplateId: cur.id } })
      toast({ level: 'success', message: `${josa(`‘${cur.name}’`, '을/를')} 기본 양식으로 정했습니다.` })
    } catch (e) {
      err(e)
    }
  }

  const pickFolder = async () => {
    try {
      const r = await api('dialog:pickFolder', { title: '택배 엑셀 저장 폴더', defaultPath: settings?.export.outputDir || 'output' })
      if (r.canceled || !r.stored) return
      await updateSettings({ export: { outputDir: r.stored } })
      toast({ level: 'success', message: '저장 폴더를 바꿨습니다.' })
    } catch (e) {
      err(e)
    }
  }

  const savePattern = async (p: string) => {
    const v = p.trim() || '{택배사}_{YYMMDD}_{HHmm}'
    if (v === settings?.export.fileNamePattern) return
    try {
      await updateSettings({ export: { fileNamePattern: v } })
      setPattern(v)
    } catch (e) {
      err(e)
    }
  }

  if (q.loading && !list.length) {
    return (
      <div className="empty">
        <span className="spinner" />
      </div>
    )
  }

  const fieldOptions = TEMPLATE_FIELDS.map((f) => ({ value: f.field, label: f.label }))
  const outDir = settings?.export.outputDir || 'output'
  const senderOff = !settings?.shipping.sender.include
  const usesSender = !!draft?.columns.some((c) => c.field.startsWith('sender'))

  return (
    <div>
      <div className="tpl">
        <div className="tpl-list" role="listbox" aria-label="양식 목록">
          <div className="tpl-list-head">
            양식
            <span className="spacer" />
            <button className="btn sm" onClick={() => void openNew()} title="빈 양식이나 택배사 샘플 파일로 새 양식을 만듭니다">
              <Plus size={13} /> 새 양식
            </button>
            <button className="btn sm" onClick={() => void duplicate()} disabled={!cur} title="선택한 양식을 복제해 새 양식을 만듭니다">
              <CopyPlus size={13} /> 복제
            </button>
          </div>
          {list.map((t) => (
            <button key={t.id} className={`tpl-item ${t.id === selId ? 'on' : ''}`} onClick={() => void select(t.id)} role="option" aria-selected={t.id === selId}>
              <span className="tpl-item-name">
                <span>{t.name}</span>
                {t.id === defaultId && <Star size={13} className="tpl-star" aria-label="기본 양식" />}
              </span>
              <span className="tpl-item-meta">
                <span>{carrierLabel(t.carrier)}</span>
                <span>· {t.fileType}</span>
                {t.isPreset && <span className="badge">프리셋</span>}
                {t.needsSampleCheck && <span className="badge orange">샘플 확인 필요</span>}
              </span>
            </button>
          ))}
          <div className="tpl-list-foot">
            <button className="btn sm" onClick={() => void importFile()} title="다른 PC에서 내보낸 양식 파일(.json)을 가져옵니다">
              <Download size={13} /> 가져오기
            </button>
            <button className="btn sm" onClick={() => setExportOpen(true)} disabled={!list.length} title="양식을 파일(.json)로 저장해 다른 PC로 옮깁니다">
              <Upload size={13} /> 내보내기
            </button>
          </div>
        </div>

        {draft && cur ? (
          <div className="tpl-form">
            <div className="tpl-form-head">
              <b>{cur.name}</b>
              {cur.id === defaultId ? <span className="badge green">기본 양식</span> : null}
              <span className="spacer" />
              <button className="btn sm" onClick={() => setSampleMode('apply')} title="택배사 프로그램의 엑셀 업로드 샘플에서 열 순서·제목을 가져옵니다">
                <FileSpreadsheet size={13} /> 샘플에서 열 가져오기
              </button>
              {cur.id !== defaultId && (
                <button className="btn sm" onClick={() => void setDefault()}>
                  <Star size={13} /> 기본으로 지정
                </button>
              )}
              {cur.isPreset ? (
                <button className="btn sm" onClick={() => void resetPreset()}>
                  <RotateCcw size={13} /> 기본값으로 되돌리기
                </button>
              ) : (
                <button className="btn sm" onClick={() => void remove()}>
                  <Trash2 size={13} /> 삭제
                </button>
              )}
            </div>
            {cur.needsSampleCheck && (
              <div className="inv-note warn">이 프리셋은 일반적인 열 배치입니다. 실제 {carrierLabel(cur.carrier)} 프로그램의 엑셀 업로드 샘플과 열 순서·제목이 맞는지 확인한 뒤 쓰세요.</div>
            )}

            <div className="tpl-grid">
              <div className="field">
                <label>양식 이름</label>
                <input className="input" value={draft.name} onChange={(e) => patch({ name: e.target.value })} maxLength={40} />
              </div>
              <div className="field">
                <label>택배사</label>
                <Select<CarrierKey> value={draft.carrier} options={CARRIER_KEYS.map((k) => ({ value: k, label: CARRIERS[k].label }))} onChange={(v) => patch({ carrier: v })} />
              </div>
              <div className="field">
                <label>파일 형식</label>
                <Segmented<ExportFileType>
                  value={draft.fileType}
                  options={[
                    { value: 'xlsx', label: 'xlsx' },
                    { value: 'xls', label: 'xls' },
                    { value: 'csv', label: 'csv' }
                  ]}
                  onChange={(v) => patch({ fileType: v })}
                />
              </div>
              <div className="field">
                <label>첫 행 제목</label>
                <Checkbox checked={draft.headerRow} onChange={(v) => patch({ headerRow: v })}>
                  열 제목 행 포함
                </Checkbox>
              </div>
              <div className="field">
                <label>고유번호 방식</label>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <Segmented<KeyMode>
                    value={draft.keyMode}
                    options={[
                      { value: 'package', label: '포장번호' },
                      { value: 'productOrders', label: '상품주문번호 직접 기입' }
                    ]}
                    onChange={(v) => patch({ keyMode: v })}
                  />
                  {draft.keyMode === 'productOrders' && (
                    <label className="inline faint">
                      구분자
                      <input className="input sm" style={{ width: 52 }} value={draft.keySeparator} maxLength={3} onChange={(e) => patch({ keySeparator: e.target.value })} />
                    </label>
                  )}
                </div>
                {draft.keyMode === 'productOrders' && <span className="hint">여러 상품주문번호를 이어 붙이면 택배사 열 길이 제한에 걸릴 수 있습니다.</span>}
              </div>
              <div className="field">
                <label>운임구분 표기</label>
                <div className="tpl-fare">
                  {FARE_TYPES.map((f) => (
                    <label key={f}>
                      {f} →
                      <input className="input sm" value={draft.fareTypeMap[f] ?? f} maxLength={10} onChange={(e) => patch({ fareTypeMap: { ...draft.fareTypeMap, [f]: e.target.value } })} />
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div className="tpl-cols" role="list" aria-label="열 구성">
              <div className="tpl-cols-head">
                <span />
                <span>#</span>
                <span>열 제목</span>
                <span>들어갈 값</span>
                <span>고정값</span>
                <span />
              </div>
              {draft.columns.map((c, i) => (
                <div
                  key={i}
                  className={`tpl-col ${dragIdx === i ? 'dragging' : ''} ${overIdx === i && dragIdx !== null && dragIdx !== i ? 'drop-before' : ''}`}
                  role="listitem"
                  onDragOver={(e) => {
                    if (dragIdx === null) return
                    e.preventDefault()
                    setOverIdx(i)
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (dragIdx !== null) move(dragIdx, dragIdx < i ? i - 1 : i) // 놓은 행 앞에 넣기
                    setDragIdx(null)
                    setOverIdx(null)
                  }}
                >
                  <span
                    className="tpl-grip"
                    draggable
                    onDragStart={(e) => {
                      setDragIdx(i)
                      e.dataTransfer.effectAllowed = 'move'
                      e.dataTransfer.setData('text/plain', String(i))
                    }}
                    onDragEnd={() => {
                      setDragIdx(null)
                      setOverIdx(null)
                    }}
                    title="끌어서 순서 바꾸기"
                  >
                    <GripVertical size={15} />
                  </span>
                  <span className="tpl-col-no">{i + 1}</span>
                  <input className="input" value={c.title} placeholder={FIELD_LABEL[c.field]} onChange={(e) => setCols((cols) => cols.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} aria-label={`${i + 1}번 열 제목`} />
                  <Select<TemplateField>
                    value={c.field}
                    options={fieldOptions}
                    onChange={(v) => setCols((cols) => cols.map((x, j) => (j === i ? { title: x.title || FIELD_LABEL[v], field: v, ...(v === 'fixed' ? { fixed: x.fixed ?? '' } : {}) } : x)))}
                  />
                  {c.field === 'fixed' ? (
                    <input className="input" value={c.fixed ?? ''} placeholder="예: 0" onChange={(e) => setCols((cols) => cols.map((x, j) => (j === i ? { ...x, fixed: e.target.value } : x)))} aria-label={`${i + 1}번 열 고정값`} />
                  ) : (
                    <span className="faint tpl-col-fixed-empty">–</span>
                  )}
                  <span className="tpl-col-actions">
                    <button className="btn ghost sm icon" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label="위로">
                      <ArrowUp size={14} />
                    </button>
                    <button className="btn ghost sm icon" onClick={() => move(i, i + 1)} disabled={i === draft.columns.length - 1} aria-label="아래로">
                      <ArrowDown size={14} />
                    </button>
                    <button className="btn ghost sm icon" onClick={() => setCols((cols) => cols.filter((_, j) => j !== i))} disabled={draft.columns.length <= 1} aria-label="열 삭제">
                      <Trash2 size={14} />
                    </button>
                  </span>
                </div>
              ))}
              <div
                className={`tpl-cols-foot ${overIdx === -1 && dragIdx !== null ? 'drop-before' : ''}`}
                onDragOver={(e) => {
                  if (dragIdx === null) return
                  e.preventDefault()
                  setOverIdx(-1)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (dragIdx !== null) move(dragIdx, draft.columns.length - 1)
                  setDragIdx(null)
                  setOverIdx(null)
                }}
              >
                <button className="btn sm" onClick={() => setCols((cols) => [...cols, { title: '고정값', field: 'fixed', fixed: '' }])} disabled={draft.columns.length >= 100}>
                  <Plus size={13} /> 열 추가
                </button>
                <span className="faint">{draft.columns.length}개 열 · 택배사 프로그램에서 이 순서대로 엑셀 타입(레이아웃)을 한 번 저장해 두세요.</span>
              </div>
            </div>
            {usesSender && senderOff && <div className="inv-note warn">보내는 사람 열은 환경설정 › 발송 기본값의 ‘택배 엑셀에 포함’을 켜야 값이 들어갑니다. 지금은 빈칸으로 저장됩니다.</div>}

            <div className="tpl-preview" aria-label="미리보기">
              <table>
                {draft.headerRow && (
                  <thead>
                    <tr>
                      {draft.columns.map((c, i) => (
                        <th key={i}>{c.title || FIELD_LABEL[c.field]}</th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody>
                  <tr>
                    {draft.columns.map((c, i) => (
                      <td key={i}>
                        {c.field === 'fixed'
                          ? c.fixed
                          : c.field === 'fareType'
                            ? (draft.fareTypeMap['신용'] ?? '신용')
                            : c.field === 'key' && draft.keyMode === 'productOrders'
                              ? `2026112400000001${draft.keySeparator}2026112400000002`
                              : c.field.startsWith('sender') && senderOff
                                ? ''
                                : SAMPLE[c.field]}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="tpl-save">
              {dirty && <span className="text-warn">저장하지 않은 변경이 있습니다.</span>}
              <span className="spacer" />
              <button
                className="btn"
                disabled={!dirty || saving}
                onClick={() => {
                  setDirty(false)
                  setDraft(toInput(cur))
                }}
              >
                되돌리기
              </button>
              <button className="btn primary" disabled={!dirty || saving} onClick={() => void save()}>
                {saving ? '저장 중…' : '양식 저장'}
              </button>
            </div>
          </div>
        ) : (
          <div className="tpl-form empty">양식을 골라 주세요.</div>
        )}
      </div>

      <SampleColumnsDialog
        open={sampleMode !== null}
        mode={sampleMode ?? 'new'}
        defaultCarrier={cur?.carrier ?? settings?.shipping.carrier ?? 'LOGEN'}
        existingNames={list.map((t) => t.name)}
        onClose={() => setSampleMode(null)}
        onApply={applySample}
      />
      <ExportPickDialog
        open={exportOpen}
        title="택배 엑셀 양식 내보내기"
        items={list.map((t) => ({ id: t.id, name: t.name, meta: `${carrierLabel(t.carrier)} · ${t.fileType}${t.isPreset ? ' · 프리셋' : ''}` }))}
        onClose={() => setExportOpen(false)}
        onExport={(ids) => void exportFile(ids)}
      />

      <div className="tpl-out">
        <div className="tpl-out-row">
          <span className="field-label">저장 폴더</span>
          <div className="tpl-out-ctl">
            <input className="input tpl-path" readOnly value={outDir === 'output' ? '앱폴더/output (기본)' : outDir} title={outDir} />
            <button className="btn sm" onClick={() => void pickFolder()}>
              <FolderOpen size={13} /> 폴더 선택
            </button>
            <button className="btn sm" onClick={() => void api('app:openPath', outDir).catch(err)}>
              열기
            </button>
            {outDir !== 'output' && (
              <button className="btn sm" onClick={() => void updateSettings({ export: { outputDir: 'output' } }).catch(err)}>
                기본값
              </button>
            )}
          </div>
        </div>
        <div className="tpl-out-row">
          <span className="field-label">저장 방법</span>
          <div className="tpl-out-ctl">
            <Checkbox checked={!!settings?.export.askSaveLocation} onChange={(v) => void updateSettings({ export: { askSaveLocation: v } }).catch(err)}>
              저장할 때마다 위치 묻기
            </Checkbox>
            <span className="faint">끄면 위 폴더에 바로 저장합니다. 송장 만들기의 저장 버튼 옆 ▾에서 ‘다른 위치에 저장’도 고를 수 있습니다.</span>
          </div>
        </div>
        <div className="tpl-out-row">
          <span className="field-label">저장 후</span>
          <div className="tpl-out-ctl">
            <Checkbox checked={settings?.export.goToUploadAfterExport ?? true} onChange={(v) => void updateSettings({ export: { goToUploadAfterExport: v } }).catch(err)}>
              송장 올리기 화면으로 이동
            </Checkbox>
          </div>
        </div>
        <div className="tpl-out-row">
          <span className="field-label">파일명 패턴</span>
          <div className="tpl-out-ctl">
            <input className="input tpl-path" value={pattern} onChange={(e) => setPattern(e.target.value)} onBlur={() => void savePattern(pattern)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} placeholder="{택배사}_{YYMMDD}_{HHmm}" />
            <div className="tpl-tokens">
              {NAME_TOKENS.map((t) => (
                <button
                  key={t}
                  className="tpl-token"
                  onClick={() => {
                    const v = pattern + t
                    setPattern(v)
                    void savePattern(v)
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="tpl-out-row">
          <span className="field-label">예시</span>
          <span className="muted">
            {previewName(pattern, draft ? { carrier: draft.carrier, name: draft.name } : null)}.{draft?.fileType ?? 'xlsx'}
            <span className="faint"> · 같은 이름이 있으면 _2, _3을 붙입니다. 폴더가 없으면 앱폴더/output에 저장하고 알려 드립니다.</span>
          </span>
        </div>
      </div>
    </div>
  )
}
