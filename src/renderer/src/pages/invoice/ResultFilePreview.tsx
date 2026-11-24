// 결과 파일 위 몇 행 미리보기 — 고른 열(송장번호·고유번호·이름·출력시각)을 색으로 표시
import type { ResultFileInfo } from '@shared/ipc/invoice'

export interface PreviewCols {
  trackingCol: number | null
  keyCol: number | null
  nameCol?: number | null
  printedAtCol?: number | null
}

export function ResultFilePreview({ file, cols, className = '' }: { file: Pick<ResultFileInfo, 'columns' | 'preview' | 'headerRow'>; cols: PreviewCols; className?: string }) {
  const width = Math.max(file.columns.length, ...file.preview.map((r) => r.length))
  const tag = (i: number) =>
    i === cols.trackingCol ? 'col-tracking' : i === cols.keyCol ? 'col-key' : i === cols.nameCol ? 'col-name' : i === cols.printedAtCol ? 'col-printed' : ''
  const tagLabel = (i: number) => (i === cols.trackingCol ? '송장번호' : i === cols.keyCol ? '고유번호' : i === cols.nameCol ? '이름' : i === cols.printedAtCol ? '출력시각' : '')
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
