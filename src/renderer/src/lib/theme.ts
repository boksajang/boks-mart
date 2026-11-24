// 테마·글자 크기 적용 — 처음엔 운영체제 설정을 따른다
import { useEffect } from 'react'
import type { Settings } from '@shared/settings'

export function applyTheme(ui: Settings['ui'] | undefined): void {
  const root = document.documentElement
  const mode = ui?.theme ?? 'system'
  const sysDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  root.dataset.theme = mode === 'system' ? (sysDark ? 'dark' : 'light') : mode
  root.dataset.font = ui?.fontSize ?? 'normal'
}

export function useThemeSync(ui: Settings['ui'] | undefined): void {
  useEffect(() => {
    applyTheme(ui)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const on = () => applyTheme(ui)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [ui])
}
