// 결과 파일 위 몇 행 미리보기 — 고른 열(송장번호·고유번호·이름·출력시각)을 색으로 표시
import type { ResultFileInfo } from '@shared/ipc/invoice'

export interface PreviewCols {
  trackingCol: number | null
  keyCol: number | null
  nameCol?: number | null
  printedAtCol?: number | null
}

/** 고른 열 표시 — 칸 색(class)과 머리글 꼬리표. 고른 열이 아니면 빈 문자열 */
export function colTag(cols: PreviewCols | undefined, i: number): { cls: string; label: string } {
  if (!cols) return { cls: '', label: '' }
  if (i === cols.trackingCol) return { cls: 'col-tracking', label: '송장번호' }
  if (i === cols.keyCol) return { cls: 'col-key', label: '고유번호' }
  if (i === cols.nameCol) return { cls: 'col-name', label: '이름' }
  if (i === cols.printedAtCol) return { cls: 'col-printed', label: '출력시각' }
  return { cls: '', label: '' }
}

export function ResultFilePreview({ file, cols, className = '' }: { file: Pick<ResultFileInfo, 'columns' | 'preview' | 'headerRow'>; cols: PreviewCols; className?: string }) {
  const width = Math.max(file.columns.length, ...file.preview.map((r) => r.length))
  const tag = (i: number) => colTag(cols, i).cls
  const tagLabel = (i: number) => colTag(cols, i).label
  return (
    <div className={`upl-preview ${className}`}>
      <table>
        <thead>
          <tr>
            <th className="upl-rowno" />
            {Array.from({ length: width }, (_, i) => (
              <th key={i} className={tag(i)}>
                {file.columns[i]?.letter ?? ''}
                {tagLabel(i) && <span className="upl-coltag">{tagLabel(i)}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {file.preview.map((r, ri) => (
            <tr key={ri} className={ri === 0 && file.headerRow >= 0 ? 'hdr' : ''}>
              <td className="upl-rowno">{ri === 0 && file.headerRow >= 0 ? '제목' : ri + (file.headerRow >= 0 ? 0 : 1)}</td>
              {Array.from({ length: width }, (_, i) => (
                <td key={i} className={tag(i)} title={r[i] ?? ''}>
                  {r[i] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
