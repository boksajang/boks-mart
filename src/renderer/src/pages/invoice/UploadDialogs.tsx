// 송장정보 등록 대화상자 — 재출력 의심 번호 고르기 · 매칭 실패 포장 직접 연결 · 송장번호 직접 입력
import { useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/Modal'
import { SearchInput } from '@/components/Inputs'
import { api } from '@/lib/api'
import { TRACKING_ROLE_LABEL, type MatchRow, type MatchTracking, type PackageRow, type TrackingRole } from '@shared/ipc/invoice'
import { PackageStatusCell } from './cells'
import { carrierLabel, isValidTracking, normTracking, trackingRule, trackingRuleText } from '@shared/constants'
import { isEnterKey } from '@/lib/keys'

/** 재출력 의심·여러 박스 — 쓸 번호(1개)와 추가 박스·폐기 지정 */
export function TrackingPickerDialog({ row, onClose, onApply }: { row: MatchRow | null; onClose: () => void; onApply: (trackings: MatchTracking[]) => void }) {
  const [list, setList] = useState<MatchTracking[]>([])
  useEffect(() => {
    if (row) setList(row.trackings.map((t) => ({ ...t })))
  }, [row])
  if (!row) return null
  const setRole = (i: number, role: TrackingRole) =>
    setList((prev) =>
      prev.map((t, j) => {
        if (j === i) return { ...t, role }
        if (role === 'use' && t.role === 'use') return { ...t, role: 'discard' }
        return t
      })
    )
  const hasUse = list.some((t) => t.role === 'use' && t.valid)
  const expected = row.boxExport ?? 1
  const used = list.filter((t) => t.role !== 'discard').length
  return (
    <Modal
      open
      title={`송장번호 고르기 · ${row.packageNo ?? row.rawKey}`}
      onClose={onClose}
      width="md"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            취소
          </button>
          <button className="btn primary" disabled={!hasUse} onClick={() => onApply(list)}>
            적용
          </button>
        </>
      }
    >
      <p className="muted inv-dialog-text">
        네이버에는 ‘사용’ 번호 1개만 보냅니다. 재출력으로 버린 송장은 ‘폐기’, 실제로 붙인 다른 박스 송장은 ‘추가 박스’로 두세요.
        <br />
        엑셀 박스수량 <b>{expected}</b> · 남길 번호 <b className={used !== expected ? 'text-warn' : ''}>{used}</b>개
      </p>
      <table className="inv-pick-table">
        <thead>
          <tr>
            <th>순서</th>
            <th>송장번호</th>
            <th>출력 시각</th>
            {(['use', 'extra', 'discard'] as TrackingRole[]).map((r) => (
              <th key={r}>{TRACKING_ROLE_LABEL[r]}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {list.map((t, i) => (
            <tr key={`${t.no}-${t.seq}`} className={t.role === 'discard' ? 'discard' : ''}>
              <td className="num">{t.seq}행</td>
              <td className="inv-mono">
                {t.no || '(빈 값)'}
                {!t.valid && <span className="badge red" style={{ marginLeft: 6 }}>오류</span>}
              </td>
              <td className="faint">{t.printedAt ?? '–'}</td>
              {(['use', 'extra', 'discard'] as TrackingRole[]).map((r) => (
                <td key={r} className="center">
                  <input type="radio" name={`role-${i}`} checked={t.role === r} disabled={!t.valid && r !== 'discard'} onChange={() => setRole(i, r)} aria-label={TRACKING_ROLE_LABEL[r]} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  )
}

/** 매칭 실패 — 포장 직접 연결 */
export function LinkPackageDialog({ row, onClose, onPick }: { row: MatchRow | null; onClose: () => void; onPick: (packageNo: string) => void }) {
  const [rows, setRows] = useState<PackageRow[] | null>(null)
  const [q, setQ] = useState('')
  const [pick, setPick] = useState<string | null>(null)
  useEffect(() => {
    if (!row) return
    setPick(null)
    setQ('')
    let alive = true
    void api('invoice:list', { showAll: true }).then((r) => alive && setRows(r.rows.filter((x) => x.displayStatus !== 'dispatched' && x.status !== 'partial')))
    return () => {
      alive = false
    }
  }, [row])
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return (rows ?? []).filter((r) => !s || r.packageNo.includes(s) || r.receiverName.toLowerCase().includes(s) || r.orderIds.some((o) => o.includes(s)) || r.contentsFull.some((c) => c.toLowerCase().includes(s)))
  }, [rows, q])
  if (!row) return null
  return (
    <Modal
      open
      title="포장 직접 연결"
      onClose={onClose}
      width="lg"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            취소
          </button>
          <button className="btn primary" disabled={!pick} onClick={() => pick && onPick(pick)}>
            연결
          </button>
        </>
      }
    >
      <p className="muted inv-dialog-text">
        결과 파일의 고유번호 <b className="inv-mono">{row.rawKey || '(빈 값)'}</b> · 송장 {row.trackings.map((t) => t.no).filter(Boolean).join(', ')} — 이 송장을 넣을 포장을 고르세요.
      </p>
      <div className="row" style={{ marginBottom: 8 }}>
        <SearchInput value={q} onChange={setQ} placeholder="수취인·포장번호·주문번호·상품" width={260} delay={120} />
        <span className="faint">발송 전 포장 {rows?.length ?? 0}개</span>
      </div>
      <div className="inv-link-list">
        {rows === null && (
          <div className="empty">
            <span className="spinner" />
          </div>
        )}
        {rows !== null && !shown.length && <div className="empty">해당하는 포장이 없습니다.</div>}
        {shown.map((r) => (
          <label key={r.packageNo} className={`inv-link-item ${pick === r.packageNo ? 'on' : ''}`}>
            <input type="radio" name="link-pkg" checked={pick === r.packageNo} onChange={() => setPick(r.packageNo)} />
            <span className="inv-mono inv-link-no">{r.packageNo}</span>
            <span className="inv-link-name">{r.receiverName}</span>
            <span className="inv-link-contents ellipsis" title={r.contentsFull.join('\n')}>
              {r.contentsFull.join(', ')}
            </span>
            <PackageStatusCell row={r} />
          </label>
        ))}
      </div>
    </Modal>
  )
}

/** 송장번호 오류 — 직접 입력 */
export function ManualTrackingDialog({ row, onClose, onApply }: { row: MatchRow | null; onClose: () => void; onApply: (no: string) => void }) {
  const [v, setV] = useState('')
  useEffect(() => setV(''), [row])
  if (!row) return null
  const rule = trackingRule(row.carrier)
  const d = normTracking(v, rule)
  const ok = isValidTracking(d, rule)
  return (
    <Modal
      open
      title={`송장번호 직접 입력 · ${row.packageNo ?? row.rawKey}`}
      onClose={onClose}
      width="sm"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            취소
          </button>
          <button className="btn primary" disabled={!ok} onClick={() => onApply(d)}>
            적용
          </button>
        </>
      }
    >
      <p className="muted inv-dialog-text">파일 값: {row.trackings.map((t) => t.no || '(빈 값)').join(', ') || '(없음)'}</p>
      <div className="field">
        <label htmlFor="inv-manual-no">송장번호</label>
        <input id="inv-manual-no" className="input inv-mono" value={v} inputMode={rule.alnum ? 'text' : 'numeric'} placeholder={`${carrierLabel(row.carrier)} · ${trackingRuleText(rule)}`} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => isEnterKey(e) && ok && onApply(d)} data-autofocus />
        {v && !ok && <span className="hint text-warn">{trackingRuleText(rule)}로 입력하세요.</span>}
      </div>
    </Modal>
  )
}
