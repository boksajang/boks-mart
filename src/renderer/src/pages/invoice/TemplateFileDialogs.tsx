// 양식 파일(.json) 내보내기 대상 고르기 · 가져오기 결과 알림 — 택배 엑셀 양식·결과 파일 양식 공용
import { useEffect, useState, type ReactNode } from 'react'
import { Checkbox } from '@/components/Inputs'
import { Modal, useDialog } from '@/components/Modal'
import type { TemplateImportSkip } from '@shared/ipc/invoice'

export interface PickItem {
  id: number
  name: string
  meta?: ReactNode
}

export function ExportPickDialog({ open, title, items, initial, onClose, onExport }: { open: boolean; title: string; items: PickItem[]; initial?: number[]; onClose: () => void; onExport: (ids: number[]) => void }) {
  const [sel, setSel] = useState<Set<number>>(new Set())
  useEffect(() => {
    if (open) setSel(new Set(initial?.length ? initial : items.map((i) => i.id)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const all = items.length > 0 && items.every((i) => sel.has(i.id))
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      width="sm"
      footer={
        <>
          <span className="faint">{sel.size}개 선택</span>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            취소
          </button>
          <button className="btn primary" disabled={!sel.size} onClick={() => onExport(items.filter((i) => sel.has(i.id)).map((i) => i.id))}>
            파일로 내보내기
          </button>
        </>
      }
    >
      <p className="inv-dialog-text faint">고른 양식을 파일(.json)로 저장합니다. 다른 PC의 boks-mart에서 ‘가져오기’로 불러올 수 있습니다.</p>
      <div className="tf-list">
        <label className="tf-item tf-all">
          <Checkbox checked={all} onChange={(v) => setSel(v ? new Set(items.map((i) => i.id)) : new Set())}>
            전체 선택
          </Checkbox>
        </label>
        {items.map((i) => (
          <div key={i.id} className="tf-item">
            <Checkbox
              checked={sel.has(i.id)}
              onChange={(v) =>
                setSel((s) => {
                  const n = new Set(s)
                  if (v) n.add(i.id)
                  else n.delete(i.id)
                  return n
                })
              }
            >
              <span className="tf-name">{i.name}</span>
            </Checkbox>
            {i.meta && <span className="tf-meta">{i.meta}</span>}
          </div>
        ))}
      </div>
    </Modal>
  )
}

/** 가져오기 결과 알림 — 건너뛴 항목이 있으면 사유를 보여 준다 */
export function useImportReport(): (r: { imported: { name: string }[]; skipped: TemplateImportSkip[] }, what: string) => Promise<void> {
  const dialog = useDialog()
  return async (r, what) => {
    const message = r.imported.length
      ? `${what} ${r.imported.length}개를 가져왔습니다.${r.skipped.length ? ` 형식이 맞지 않는 ${r.skipped.length}개는 건너뛰었습니다.` : ''}`
      : `가져온 ${what}이 없습니다. 모든 항목의 형식이 맞지 않습니다.`
    await dialog.alert({
      title: `${what} 가져오기`,
      message,
      details: (
        <div className="tf-report">
          {r.imported.length > 0 && (
            <div>
              <div className="tf-report-head">추가한 양식</div>
              <ul>
                {r.imported.map((t, i) => (
                  <li key={i}>{t.name}</li>
                ))}
              </ul>
            </div>
          )}
          {r.skipped.length > 0 && (
            <div>
              <div className="tf-report-head text-danger">건너뛴 항목</div>
              <ul>
                {r.skipped.map((s) => (
                  <li key={s.index}>
                    {s.index}번째 ‘{s.name}’ — {s.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ),
      width: 'md'
    })
  }
}
