// 파일 끌어다 놓기 영역 — 눌러서 선택 또는 끌어다 놓기. 끄는 동안 영역 자체를 강조하고 안내 문구를 바꾼다
import { useRef, useState, type ReactNode } from 'react'
import { FileSpreadsheet, Upload } from 'lucide-react'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'

export interface FileDropProps {
  /** 받을 확장자 (소문자, 점 없이) */
  extensions: string[]
  filterName: string
  pickTitle: string
  onPath: (path: string) => void
  /** 읽은 파일 이름 — 있으면 한 줄 모양 */
  fileName?: string | null
  busy?: boolean
  title?: ReactNode
  hint?: ReactNode
  disabled?: boolean
  className?: string
}

/** 끌어다 놓은 파일 목록에서 경로 얻기 */
export function droppedPath(e: React.DragEvent): string | null {
  const f = e.dataTransfer.files?.[0]
  if (!f) return null
  return window.boks.pathForFile(f) || null
}

/** 끌고 있는 것이 파일인지 */
export function isFileDrag(e: React.DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files')
}

export function FileDrop({ extensions, filterName, pickTitle, onPath, fileName, busy, title, hint, disabled, className = '' }: FileDropProps) {
  const toast = useToast()
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const re = new RegExp(`\\.(${extensions.join('|')})$`, 'i')
  const extText = extensions.join(', ')

  const accept = (p: string | null) => {
    if (!p) return toast({ level: 'warn', message: '파일 경로를 확인할 수 없습니다. 눌러서 파일을 골라 주세요.' })
    if (!re.test(p)) return toast({ level: 'warn', message: `${extText} 파일만 열 수 있습니다.` })
    onPath(p)
  }

  const pick = async () => {
    if (disabled || busy) return
    try {
      const r = await api('dialog:pickFile', { title: pickTitle, filters: [{ name: filterName, extensions }] })
      if (!r.canceled && r.path) accept(r.path)
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    }
  }

  const compact = !!fileName
  return (
    <div
      className={`inv-drop ${compact ? 'compact' : ''} ${over ? 'drag' : ''} ${disabled ? 'disabled' : ''} ${className}`}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      onClick={() => void pick()}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), void pick())}
      onDragEnter={(e) => {
        if (disabled || !isFileDrag(e)) return
        e.preventDefault()
        depth.current++
        setOver(true)
      }}
      onDragOver={(e) => {
        if (disabled || !isFileDrag(e)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'copy'
        if (!over) setOver(true)
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1)
        if (!depth.current) setOver(false)
      }}
      onDrop={(e) => {
        if (disabled) return
        e.preventDefault()
        e.stopPropagation()
        depth.current = 0
        setOver(false)
        accept(droppedPath(e))
      }}
    >
      {busy ? (
        <span className="spinner" />
      ) : over ? (
        <>
          <Upload size={compact ? 16 : 26} />
          <span className="inv-drop-title">여기에 놓으면 파일을 읽습니다</span>
        </>
      ) : compact ? (
        <>
          <FileSpreadsheet size={16} />
          <span className="inv-drop-file" title={fileName ?? ''}>
            {fileName}
          </span>
          <span className="faint nowrap">· 다른 파일은 눌러서 고르거나 끌어다 놓으세요</span>
        </>
      ) : (
        <>
          <Upload size={26} />
          <span className="inv-drop-title">{title ?? '파일을 여기에 끌어다 놓으세요'}</span>
          <span className="faint">{hint ?? `또는 눌러서 파일 선택 · ${extText}`}</span>
        </>
      )}
    </div>
  )
}
