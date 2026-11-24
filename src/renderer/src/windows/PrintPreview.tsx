// 출력 미리보기 창 — A4 미리보기 + 인쇄 + PDF 저장 (도구 줄은 인쇄 시 숨김)
import { useEffect, useState } from 'react'
import { FileDown, Printer, ZoomIn, ZoomOut } from 'lucide-react'
import { SubTitleBar } from '@/components/TitleBar'
import { api } from '@/lib/api'
import { useToast } from '@/components/Toast'
import './print-preview.css'

type Doc = NonNullable<Awaited<ReturnType<typeof api<'print:getDoc'>>>>

export default function PrintPreview({ docId }: { docId: string }) {
  const [doc, setDoc] = useState<Doc | null | undefined>(undefined)
  const [zoom, setZoom] = useState(1)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  useEffect(() => {
    void api('print:getDoc', docId).then((d) => {
      setDoc(d)
      if (d) document.title = d.title
    })
  }, [docId])

  if (doc === undefined) return <div className="empty"><div className="spinner" /></div>
  if (doc === null) return <div className="empty">출력할 문서를 찾을 수 없습니다. 창을 닫고 다시 시도하세요.</div>

  return (
    <div className="app print-app">
      <div className="no-print">
        <SubTitleBar title={`출력 미리보기 · ${doc.title}`}>
          <button className="btn sm" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))} title="축소">
            <ZoomOut size={15} />
          </button>
          <span className="muted" style={{ color: 'var(--tb-text-2)', width: 44, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
          <button className="btn sm" onClick={() => setZoom((z) => Math.min(2, +(z + 0.1).toFixed(2)))} title="확대">
            <ZoomIn size={15} />
          </button>
          <span style={{ width: 12 }} />
          <button
            className="btn sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                const r = await api('print:pdf', docId)
                if (r.saved) toast({ level: 'success', message: `PDF를 저장했습니다.\n${r.filePath}` })
              } catch (e) {
                toast({ level: 'error', message: (e as Error).message })
              } finally {
                setBusy(false)
              }
            }}
          >
            <FileDown size={15} /> PDF 저장
          </button>
          <button
            className="btn sm primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                const r = await api('print:print', docId)
                if (!r.ok && r.error) toast({ level: 'error', message: `인쇄하지 못했습니다: ${r.error}` })
              } finally {
                setBusy(false)
              }
            }}
          >
            <Printer size={15} /> 인쇄
          </button>
        </SubTitleBar>
      </div>
      <style>{doc.baseCss + (doc.css ?? '')}</style>
      <div className="print-stage">
        <div className="print-paper-wrap" style={{ zoom }}>
          <div className="print-doc print-paper" dangerouslySetInnerHTML={{ __html: doc.bodyHtml }} />
        </div>
      </div>
    </div>
  )
}
