// 메인 창 — 타이틀바 + 화면 7개 (한 번 연 화면은 상태 유지)
import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react'
import type { PageId } from '@shared/ipc'
import { TitleBar } from '@/components/TitleBar'
import { useApp } from '@/lib/app-context'
import { useThemeSync } from '@/lib/theme'
import SetupWizard from '@/windows/SetupWizard'
import { api } from '@/lib/api'

const PAGES: Record<PageId, ComponentType> = {
  dashboard: lazy(() => import('@/pages/Dashboard')),
  orders: lazy(() => import('@/pages/Orders')),
  invoiceCreate: lazy(() => import('@/pages/InvoiceCreate')),
  invoiceUpload: lazy(() => import('@/pages/InvoiceUpload')),
  stats: lazy(() => import('@/pages/Stats')),
  items: lazy(() => import('@/pages/Items')),
  jobs: lazy(() => import('@/pages/Jobs'))
}

export default function App() {
  const { settings, page, updateSettings } = useApp()
  useThemeSync(settings?.ui)
  const [visited, setVisited] = useState<Set<PageId>>(new Set(['dashboard']))
  useEffect(() => {
    setVisited((v) => (v.has(page) ? v : new Set([...v, page])))
  }, [page])

  if (!settings) {
    return (
      <div className="app">
        <TitleBar />
        <div className="empty" style={{ flex: 1 }}>
          <div className="spinner" />
        </div>
      </div>
    )
  }

  if (!settings.wizardDone) {
    return (
      <div className="app">
        <TitleBar />
        <SetupWizard
          onDone={async () => {
            await updateSettings({ wizardDone: true })
            void api('sync:run', { reason: 'manual' }).catch(() => {})
          }}
        />
      </div>
    )
  }

  return (
    <div className="app">
      <TitleBar />
      <main className="app-body">
        {[...visited].map((id) => {
          const P = PAGES[id]
          return (
            <div key={id} className="page-host" style={{ display: id === page ? 'flex' : 'none' }}>
              <Suspense fallback={<div className="empty"><div className="spinner" /></div>}>
                <P />
              </Suspense>
            </div>
          )
        })}
      </main>
    </div>
  )
}
