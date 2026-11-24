// 앱 전역 상태 — 설정, 배지, 수집 상태, 화면 이동
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { BadgeCounts, NavigateTarget, PageId, SyncStatus } from '@shared/ipc'
import type { Settings } from '@shared/settings'
import { api, onEvent } from './api'

interface AppCtx {
  settings: Settings | null
  updateSettings: (patch: Parameters<typeof api<'settings:update'>>[1]) => Promise<void>
  badges: BadgeCounts
  sync: SyncStatus | null
  page: PageId
  /** 화면 이동 요청 (탭·파라미터 포함). 페이지는 navParams를 읽어 반영 */
  navigate: (t: NavigateTarget) => void
  nav: NavigateTarget
}

const EMPTY_BADGES: BadgeCounts = { newOrders: 0, cancelRequests: 0, readyToShip: 0, readyBoxes: 0, delayRisk: 0, trackingFixPending: 0, addressConflicts: 0 }

const Ctx = createContext<AppCtx | null>(null)

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [badges, setBadges] = useState<BadgeCounts>(EMPTY_BADGES)
  const [sync, setSync] = useState<SyncStatus | null>(null)
  const [nav, setNav] = useState<NavigateTarget>({ page: 'dashboard' })

  useEffect(() => {
    void api('settings:get').then(setSettings)
    void api('status:badges').then(setBadges)
    void api('status:sync').then(setSync)
    const offs = [
      onEvent('badges', setBadges),
      onEvent('sync:status', setSync),
      onEvent('settings:changed', () => void api('settings:get').then(setSettings)),
      onEvent('data:changed', ({ scopes }) => {
        if (scopes.includes('settings')) void api('settings:get').then(setSettings)
        if (scopes.includes('store')) void api('status:sync').then(setSync)
      }),
      onEvent('navigate', (t) => setNav({ ...t }))
    ]
    return () => offs.forEach((f) => f())
  }, [])

  const updateSettings = useCallback(async (patch: Parameters<typeof api<'settings:update'>>[1]) => {
    const next = await api('settings:update', patch)
    setSettings(next)
  }, [])

  const navigate = useCallback((t: NavigateTarget) => setNav({ ...t }), [])

  const value = useMemo<AppCtx>(
    () => ({ settings, updateSettings, badges, sync, page: nav.page, navigate, nav }),
    [settings, updateSettings, badges, sync, nav, navigate]
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useApp(): AppCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('AppProvider 밖에서 useApp 호출')
  return c
}

/** 설정이 로드된 뒤에만 쓰는 화면용 */
export function useSettings(): Settings {
  const { settings } = useApp()
  if (!settings) throw new Error('설정이 아직 로드되지 않았습니다.')
  return settings
}
