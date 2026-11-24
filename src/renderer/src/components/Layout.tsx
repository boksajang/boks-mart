// 화면 공통 틀 — 도구 줄(48px), 요약 줄(32px), 탭, 배지
import type { ReactNode } from 'react'
import { useApp } from '@/lib/app-context'
import type { ProgressInfo } from '@shared/ipc'
import { useEffect, useState } from 'react'
import { onEvent } from '@/lib/api'

export function Toolbar({ children }: { children: ReactNode }) {
  return <div className="toolbar">{children}</div>
}

/** 요약 줄 — 오른쪽 끝에 진행 중 작업 상태를 자동 표시 */
export function StatusBar({ children }: { children?: ReactNode }) {
  return (
    <div className="statusbar">
      {children}
      <span className="spacer" />
      <ProgressIndicator />
    </div>
  )
}

function ProgressIndicator() {
  const [items, setItems] = useState<Record<string, ProgressInfo>>({})
  const { sync } = useApp()
  useEffect(
    () =>
      onEvent('progress', (p) =>
        setItems((prev) => {
          const next = { ...prev }
          if (p.finished) delete next[p.key]
          else next[p.key] = p
          return next
        })
      ),
    []
  )
  const list = Object.values(items)
  return (
    <span className="inline" style={{ gap: 14 }}>
      {sync?.running && (
        <span className="inline">
          <span className="spinner" style={{ width: 12, height: 12 }} />
          주문 수집 중{sync.phase ? ` · ${sync.phase}` : ''}
        </span>
      )}
      {list.map((p) => (
        <span key={p.key} className="inline">
          <span className="spinner" style={{ width: 12, height: 12 }} />
          {p.label} {p.total > 0 ? `${p.done} / ${p.total}` : ''}
          {p.total > 0 && (
            <span className="progress" style={{ width: 80, display: 'inline-block' }}>
              <div style={{ width: `${Math.round((p.done / p.total) * 100)}%` }} />
            </span>
          )}
        </span>
      ))}
    </span>
  )
}

export function Tabs<T extends string>({ value, tabs, onChange }: { value: T; tabs: { id: T; label: ReactNode; count?: number; tone?: 'red' | 'blue' }[]; onChange: (v: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} className={`tab ${value === t.id ? 'active' : ''}`} onClick={() => onChange(t.id)} role="tab" aria-selected={value === t.id}>
          {t.label}
          {t.count !== undefined && t.count > 0 && <span className={`badge ${t.tone === 'red' ? 'red' : t.tone === 'blue' ? 'blue' : ''}`}>{t.count.toLocaleString()}</span>}
        </button>
      ))}
    </div>
  )
}

/** 탭 + 도구 줄이 함께 있는 화면용 상단 탭 줄 (40px) */
export function TabBar({ children }: { children: ReactNode }) {
  return <div className="tabbar">{children}</div>
}
