// 열 제목 행 고르기 — 엑셀 위쪽 몇 행을 보여 주고 '몇 번째 행이 열 제목인지'만 고르게 한다 (택배 엑셀 양식·결과 파일 양식·송장정보 등록 공용)
import { Select } from '@/components/Inputs'
import type { PreviewCols } from './ResultFilePreview'

const NO_HEADER = -1

function colLetter(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

const rowText = (r: string[]) =>
  r
    .filter((c) => c && c.trim())
    .slice(0, 3)
    .join(' · ')

const cut = (s: string, n: number) => (Array.from(s).length > n ? Array.from(s).slice(0, n).join('') + '…' : s)

/** 열 제목 행 드롭다운 — 'N번째 행 · 앞 칸 내용' / '제목 행 없음' */
export function HeaderRowSelect({
  rows,
  value,
  onChange,
  disabled,
  width = 240,
  className = ''
}: {
  rows: string[][]
  /** 0부터, -1 = 제목 행 없음 */
  value: number
  onChange: (row: number) => void
  disabled?: boolean
  width?: number
  className?: string
}) {
  const options = [
    ...rows.flatMap((r, i) => (r.some((c) => c && c.trim()) ? [{ value: i, label: `${i + 1}번째 행 · ${cut(rowText(r), 24)}` }] : [])),
    { value: NO_HEADER, label: '제목 행 없음 (열 번호로)' }
  ]
  // 위쪽 행 밖의 제목 행(드문 경우)도 값은 보이게
  if (value >= 0 && !options.some((o) => o.value === value)) options.unshift({ value, label: `${value + 1}번째 행` })
  return <Select<number> value={value} options={options} onChange={onChange} disabled={disabled} width={width} className={className} title="엑셀에서 열 제목이 있는 행" />
}

/** 위쪽 행 표 + 열 제목 행 고르기. 행을 누르거나 드롭다운에서 고르면 바로 다시 맞춘다 */
export function HeaderRowPicker({
  rows,
  value,
  forced,
  onChange,
  busy,
  cols
}: {
  rows: string[][]
  value: number
  /** 직접 고른 행인지 (아니면 자동으로 찾은 행) */
  forced: boolean
  onChange: (row: number) => void
  busy?: boolean
  /** 고른 열 표시 (결과 파일 양식) */
  cols?: PreviewCols
}) {
  const width = Math.min(60, Math.max(1, ...rows.map((r) => r.length)))
  const tag = (i: number) =>
    !cols ? '' : i === cols.trackingCol ? 'col-tracking' : i === cols.keyCol ? 'col-key' : i === cols.nameCol ? 'col-name' : i === cols.printedAtCol ? 'col-printed' : ''
  const tagLabel = (i: number) =>
    !cols ? '' : i === cols.trackingCol ? '송장번호' : i === cols.keyCol ? '고유번호' : i === cols.nameCol ? '이름' : i === cols.printedAtCol ? '출력시각' : ''
  return (
    <div className={`hrp ${busy ? 'busy' : ''}`}>
      <div className="hrp-bar">
        <span className="field-label">열 제목 행</span>
        <HeaderRowSelect rows={rows} value={value} onChange={onChange} disabled={busy} width={300} />
        <span className="faint hrp-how">
          {value < 0 ? '제목 행 없이 열 순서(A, B, C…)로 맞춥니다.' : forced ? '직접 고른 행입니다.' : '자동으로 찾은 행입니다. 다르면 아래 표에서 제목 행을 눌러 주세요.'}
        </span>
      </div>
      <div className="upl-preview hrp-table" role="listbox" aria-label="파일 위쪽 행 — 눌러서 열 제목 행 고르기">
        <table>
          <thead>
            <tr>
              <th className="upl-rowno">행</th>
              {Array.from({ length: width }, (_, i) => (
                <th key={i} className={tag(i)}>
                  {colLetter(i)}
                  {tagLabel(i) && <span className="upl-coltag">{tagLabel(i)}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => {
              const empty = !r.some((c) => c && c.trim())
              const cls = ri === value ? 'hdr on' : value >= 0 && ri < value ? 'skip' : ''
              return (
                <tr
                  key={ri}
                  className={`${cls} ${empty ? 'empty' : ''}`}
                  role="option"
                  aria-selected={ri === value}
                  onClick={() => !busy && !empty && ri !== value && onChange(ri)}
                  title={empty ? '' : ri === value ? '열 제목 행' : '이 행을 열 제목 행으로'}
                >
                  <td className="upl-rowno">{ri === value ? <span className="hrp-badge">제목</span> : ri + 1}</td>
                  {Array.from({ length: width }, (_, i) => (
                    <td key={i} className={tag(i)} title={r[i] ?? ''}>
                      {r[i] ?? ''}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
