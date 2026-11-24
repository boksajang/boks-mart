// 분석 화면 공용 — 테마 변경 감지, 금액 축약, 증감 표시, 날짜 라벨
import { useEffect, useState } from 'react'
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'
import { dowLabel, pct, won } from '@shared/format'

/** data-theme / data-font가 바뀌면 숫자가 올라간다 (차트 색 다시 읽기용) */
export function useThemeVersion(): number {
  const [v, setV] = useState(0)
  useEffect(() => {
    const mo = new MutationObserver(() => setV((x) => x + 1))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-font'] })
    return () => mo.disconnect()
  }, [])
  return v
}

export function cssVar(name: string, fallback = ''): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

/** 축·좁은 칸용 금액 축약 (예: 1.2억, 350만) */
export function compactWon(n: number): string {
  const a = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (a >= 100_000_000) return `${sign}${trimZero((a / 100_000_000).toFixed(a >= 1_000_000_000 ? 0 : 1))}억`
  if (a >= 10_000) return `${sign}${Math.round(a / 10_000).toLocaleString('ko-KR')}만`
  return `${sign}${Math.round(a).toLocaleString('ko-KR')}`
}

function trimZero(s: string): string {
  return s.replace(/\.0$/, '')
}

export function Delta({ value, suffix }: { value: number | null; suffix?: string }) {
  if (value === null || !Number.isFinite(value)) {
    return (
      <span className="an-delta flat" title="비교할 전기 매출이 없습니다">
        <Minus size={12} />
        {suffix && <span className="an-delta-cap">{suffix}</span>}
      </span>
    )
  }
  const up = value > 0.05
  const down = value < -0.05
  return (
    <span className={`an-delta ${up ? 'up' : down ? 'down' : 'flat'}`}>
      {up ? <ArrowUpRight size={13} /> : down ? <ArrowDownRight size={13} /> : <Minus size={12} />}
      {pct(value)}
      {suffix && <span className="an-delta-cap">{suffix}</span>}
    </span>
  )
}

/** YYYY-MM-DD → '2026-11-24 (화)' */
export function dayWithDow(ymd: string): string {
  return `${ymd} (${dowLabel(ymd)})`
}

export function weekendClass(ymd: string): string {
  const d = dowLabel(ymd)
  return d === '토' ? 'an-sat' : d === '일' ? 'an-sun' : ''
}

/** 'MM/DD' */
export function shortDay(ymd: string): string {
  return `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`
}

/** 'YYYY-MM' → '2026년 11월' */
export function monthLabel(ym: string): string {
  return `${ym.slice(0, 4)}년 ${Number(ym.slice(5, 7))}월`
}

export function wonText(n: number | null | undefined): string {
  const s = won(n)
  return s ? `${s}원` : ''
}

/** 수수료 마우스 오버: 확정분 / 추정분 */
export function feeTitle(t: { feeConfirmed: number; feeEstimated: number }): string {
  return `확정분 ${won(t.feeConfirmed)}원 / 추정분 ${won(t.feeEstimated)}원`
}
