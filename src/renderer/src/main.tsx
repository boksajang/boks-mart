import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/base.css'
import './components/overlay.css'
import App from './App'
import { AppProvider, useApp } from './lib/app-context'
import { DialogProvider } from './components/Modal'
import { ToastProvider } from './components/Toast'
import SettingsWindow from './windows/SettingsWindow'
import PrintPreview from './windows/PrintPreview'
import { applyTheme, useThemeSync } from './lib/theme'
import { api } from './lib/api'

const params = new URLSearchParams(location.search)
const kind = params.get('window') ?? 'main'

// 첫 화면 깜빡임 방지: 설정 로드 전 운영체제 테마로
applyTheme(undefined)
void api('settings:get').then((s) => applyTheme(s.ui)).catch(() => {})

function ThemedSettings() {
  const { settings } = useApp()
  useThemeSync(settings?.ui)
  return <SettingsWindow initialSection={params.get('section') ?? undefined} />
}

function Root() {
  if (kind === 'print') return <PrintPreview docId={params.get('doc') ?? ''} />
  if (kind === 'settings') return <ThemedSettings />
  return <App />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <DialogProvider>
        <ToastProvider withNavigation={kind === 'main'}>
          <Root />
        </ToastProvider>
      </DialogProvider>
    </AppProvider>
  </StrictMode>
)
