// 결과 파일 양식 관리 (환경설정 > 송장 올리기) — props 없음, 자체적으로 IPC로 양식을 읽고 저장한다.
import { useMemo, useState } from 'react'
import { CopyPlus, Download, Pencil, Plus, Star, Trash2, Upload } from 'lucide-react'
import { useDialog } from '@/components/Modal'
import { useToast } from '@/components/Toast'
import { useIpc } from '@/hooks/useIpc'
import { api } from '@/lib/api'
import { useApp } from '@/lib/app-context'
import { CARRIERS, carrierLabel } from '@shared/constants'
import type { ResultTemplate } from '@shared/ipc/invoice'
import { ResultTemplateDialog } from './ResultTemplateDialog'
import { ExportPickDialog, useImportReport } from './TemplateFileDialogs'
import { fileBaseName } from './cells'
import './invoice.css'
import { josa } from '@shared/format'

const colText = (spec: string | null) => (spec ? spec : '–')

export default function ResultTemplatesEditor() {
  const { settings } = useApp()
  const dialog = useDialog()
  const toast = useToast()
  const importReport = useImportReport()
  const q = useIpc('invoice:resultTemplates', {}, { scopes: ['settings'] })
  const list = useMemo(() => q.data ?? [], [q.data])
  const [edit, setEdit] = useState<{ t: ResultTemplate | null } | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const err = (e: unknown) => toast({ level: 'error', message: (e as Error).message })

  const duplicate = async (t: ResultTemplate) => {
    try {
      const r = await api('invoice:resultTemplateDuplicate', { id: t.id })
      await q.reload()
      toast({ level: 'success', message: `‘${r.name}’ 양식을 만들었습니다.` })
    } catch (e) {
      err(e)
    }
  }

  const remove = async (t: ResultTemplate) => {
    const ok = await dialog.confirm({
      title: '결과 파일 양식 삭제',
      message: `‘${t.name}’ 양식을 삭제할까요? 되돌릴 수 없습니다.${t.isDefault ? `\n${carrierLabel(t.carrier)} 기본 양식이라 삭제하면 파일을 올릴 때 열 제목이 맞는 다른 양식이나 자동 감지를 씁니다.` : ''}`,
      okLabel: '삭제',
      danger: true
    })
    if (!ok) return
    try {
      await api('invoice:resultTemplateDelete', { id: t.id })
      await q.reload()
      toast({ level: 'success', message: `‘${t.name}’ 양식을 삭제했습니다.` })
    } catch (e) {
      err(e)
    }
  }

  const toggleDefault = async (t: ResultTemplate) => {
    try {
      await api('invoice:resultTemplateSetDefault', { id: t.id, isDefault: !t.isDefault })
      await q.reload()
      toast({ level: 'success', message: t.isDefault ? `‘${t.name}’의 기본 지정을 해제했습니다.` : `${josa(`‘${t.name}’`, '을/를')} ${carrierLabel(t.carrier)} 기본 양식으로 정했습니다.` })
    } catch (e) {
      err(e)
    }
  }

  const exportFile = async (ids: number[]) => {
    try {
      const r = await api('invoice:resultTemplateExportFile', { ids })
      setExportOpen(false)
      if (r.saved) toast({ level: 'success', message: `결과 파일 양식 ${r.count}개를 파일로 저장했습니다. (${fileBaseName(r.file)})` })
    } catch (e) {
      err(e)
    }
  }

  const importFile = async () => {
    try {
      const r = await api('invoice:resultTemplateImportFile', {})
      if (r.canceled) return
      await q.reload()
      await importReport(r, '결과 파일 양식')
    } catch (e) {
      err(e)
    }
  }

  if (q.loading && !q.data) {
    return (
      <div className="empty">
        <span className="spinner" />
      </div>
    )
  }
  if (q.error) return <div className="banner red">결과 파일 양식을 불러오지 못했습니다: {q.error}</div>

  return (
    <div className="rtl">
      <div className="rtl-bar">
        <button className="btn sm primary" onClick={() => setEdit({ t: null })}>
          <Plus size={13} /> 새 양식
        </button>
        <span className="spacer" />
        <button className="btn sm" onClick={() => void importFile()} title="다른 PC에서 내보낸 양식 파일(.json)을 가져옵니다">
          <Download size={13} /> 가져오기
        </button>
        <button className="btn sm" onClick={() => setExportOpen(true)} disabled={!list.length} title="양식을 파일(.json)로 저장해 다른 PC로 옮깁니다">
          <Upload size={13} /> 내보내기
        </button>
      </div>
      <div className="rr-wrap">
        <table className="rr-table rtl-table">
          <thead>
            <tr>
              <th className="rtl-star-col" aria-label="기본" />
              <th>양식 이름</th>
              <th>택배사</th>
              <th>고유번호 열</th>
              <th>송장번호 열</th>
              <th>이름 열</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!list.length && (
              <tr>
                <td colSpan={7} className="rtl-empty">
                  저장한 결과 파일 양식이 없습니다. 지금은 파일마다 열 제목·값 패턴으로 자동 감지합니다.
                  <br />‘새 양식’을 누르거나 송장 올리기 화면에서 열을 고른 뒤 ‘새 양식으로 저장’을 눌러 만드세요.
                </td>
              </tr>
            )}
            {list.map((t) => (
              <tr key={t.id} onDoubleClick={() => setEdit({ t })}>
                <td className="rtl-star-col">
                  <button className={`btn ghost sm icon rtl-star ${t.isDefault ? 'on' : ''}`} onClick={() => void toggleDefault(t)} title={t.isDefault ? '기본 지정 해제' : `${carrierLabel(t.carrier)} 기본 양식으로 지정`} aria-label={t.isDefault ? '기본 지정 해제' : '기본으로 지정'} aria-pressed={t.isDefault}>
                    <Star size={14} />
                  </button>
                </td>
                <td>
                  <span className="rtl-name">
                    <span className="ellipsis" title={t.name}>
                      {t.name}
                    </span>
                    {t.isDefault && <span className="badge green">기본</span>}
                  </span>
                </td>
                <td className="nowrap">{CARRIERS[t.carrier]?.label ?? t.carrier}</td>
                <td className="rtl-spec" title={t.keyCol}>
                  {colText(t.keyCol)}
                </td>
                <td className="rtl-spec" title={t.trackingCol}>
                  {colText(t.trackingCol)}
                </td>
                <td className="rtl-spec" title={t.nameCol ?? ''}>
                  {colText(t.nameCol)}
                </td>
                <td className="nowrap rtl-actions">
                  <button className="btn ghost sm icon" onClick={() => setEdit({ t })} title="편집" aria-label="편집">
                    <Pencil size={14} />
                  </button>
                  <button className="btn ghost sm icon" onClick={() => void duplicate(t)} title="복제" aria-label="복제">
                    <CopyPlus size={14} />
                  </button>
                  <button className="btn ghost sm icon" onClick={() => void remove(t)} title="삭제" aria-label="삭제">
                    <Trash2 size={14} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="rr-hint">
        파일을 올리면 택배사 기본 양식(★)을 먼저 적용하고, 맞지 않으면 열 제목이 모두 맞는 다른 양식을 고르며, 그래도 없으면 열 제목 → 값 패턴으로 자동 감지합니다.
        <br />
        이름 열을 지정하면 파일의 수취인 이름을 주문과 대조합니다(마스킹 *·○는 한 글자로 봅니다). 송장번호 자리수는 택배사 기본값으로 확인합니다.
      </p>

      <ResultTemplateDialog
        open={!!edit}
        editing={edit?.t ?? null}
        defaultCarrier={settings?.shipping.carrier ?? 'LOGEN'}
        templates={list}
        onClose={() => setEdit(null)}
        onSaved={(t) => {
          setEdit(null)
          void q.reload()
          toast({ level: 'success', message: `‘${t.name}’ 양식을 저장했습니다.` })
        }}
      />
      <ExportPickDialog
        open={exportOpen}
        title="결과 파일 양식 내보내기"
        items={list.map((t) => ({ id: t.id, name: t.name, meta: `${carrierLabel(t.carrier)}${t.isDefault ? ' · 기본' : ''}` }))}
        onClose={() => setExportOpen(false)}
        onExport={(ids) => void exportFile(ids)}
      />
    </div>
  )
}
