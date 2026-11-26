// 창 관리 — 커스텀 타이틀바(frame 없음), 최소 1280×720, 창 위치 기억
import { app, BrowserWindow, screen, shell } from 'electron'
import path from 'node:path'
import { readConfig, writeConfig } from './services/config'
import { notifyChanged } from './ipc'
import { APP_NAME } from '@shared/constants'

let mainWindow: BrowserWindow | null = null
let settingsWindow: BrowserWindow | null = null

const isMac = process.platform === 'darwin'

function rendererUrl(query: Record<string, string>): { url?: string; file?: string; query: Record<string, string> } {
  if (process.env.ELECTRON_RENDERER_URL) {
    const u = new URL(process.env.ELECTRON_RENDERER_URL)
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v)
    return { url: u.toString(), query }
  }
  return { file: path.join(__dirname, '../renderer/index.html'), query }
}

function load(win: BrowserWindow, query: Record<string, string>): void {
  const t = rendererUrl(query)
  if (t.url) void win.loadURL(t.url)
  else void win.loadFile(t.file!, { query })
}

function appIcon(): string | undefined {
  if (isMac) return undefined
  // 개발 모드: 프로젝트 resources, 배포판: exe에 포함된 아이콘 사용
  return app.isPackaged ? undefined : path.join(app.getAppPath(), 'resources', 'icon.png')
}

function baseOptions(): Electron.BrowserWindowConstructorOptions {
  return {
    show: false,
    icon: appIcon(),
    frame: false,
    titleBarStyle: isMac ? 'hidden' : undefined,
    trafficLightPosition: isMac ? { x: 14, y: 20 } : undefined,
    backgroundColor: '#2B2D31',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  }
}

function hardenWebContents(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = process.env.ELECTRON_RENDERER_URL ? url.startsWith(process.env.ELECTRON_RENDERER_URL) : url.startsWith('file:')
    if (!allowed) {
      e.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })
  // 개발 모드: F12 개발자 도구, Ctrl+R 새로고침
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type !== 'keyDown') return
      if (input.key === 'F12') win.webContents.toggleDevTools()
      if ((input.control || input.meta) && input.key.toLowerCase() === 'r') win.webContents.reload()
    })
  }
  win.on('maximize', () => win.webContents.send('evt:win:maximized', true))
  win.on('unmaximize', () => win.webContents.send('evt:win:maximized', false))
  // macOS 전체 화면에서는 신호등 버튼이 숨으므로 타이틀바 왼쪽 여백을 없앤다
  win.on('enter-full-screen', () => win.webContents.send('evt:win:fullscreen', true))
  win.on('leave-full-screen', () => win.webContents.send('evt:win:fullscreen', false))
}

export function createMainWindow(): BrowserWindow {
  const saved = readConfig().window
  const area = screen.getPrimaryDisplay().workAreaSize
  const width = Math.min(Math.max(saved?.width ?? 1440, 1280), Math.max(area.width, 1280))
  const height = Math.min(Math.max(saved?.height ?? 860, 720), Math.max(area.height, 720))
  const win = new BrowserWindow({
    ...baseOptions(),
    width,
    height,
    x: saved?.x,
    y: saved?.y,
    minWidth: 1280,
    minHeight: 720,
    title: APP_NAME
  })
  // 저장된 위치가 현재 화면 밖이면 가운데로
  if (saved?.x !== undefined && saved?.y !== undefined) {
    const visible = screen.getAllDisplays().some((d) => {
      const b = d.workArea
      return saved.x! >= b.x - 50 && saved.y! >= b.y - 50 && saved.x! < b.x + b.width - 100 && saved.y! < b.y + b.height - 100
    })
    if (!visible) win.center()
  }
  hardenWebContents(win)
  win.once('ready-to-show', () => {
    if (saved?.maximized) win.maximize()
    win.show()
  })
  const persist = () => {
    if (win.isDestroyed()) return
    const maximized = win.isMaximized()
    const b = win.getNormalBounds()
    writeConfig({ window: { width: b.width, height: b.height, x: b.x, y: b.y, maximized } })
  }
  win.on('close', persist)
  win.on('closed', () => {
    mainWindow = null
  })
  load(win, { window: 'main' })
  mainWindow = win
  return win
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

export function createSecondaryWindow(opts: {
  kind: 'settings' | 'print' | 'postcode'
  query?: Record<string, string>
  width: number
  height: number
  minWidth?: number
  minHeight?: number
  modal?: boolean
}): BrowserWindow {
  const parent = getMainWindow() ?? undefined
  const win = new BrowserWindow({
    ...baseOptions(),
    trafficLightPosition: isMac ? { x: 14, y: 14 } : undefined,
    width: opts.width,
    height: opts.height,
    minWidth: opts.minWidth ?? 800,
    minHeight: opts.minHeight ?? 560,
    parent: opts.modal ? parent : undefined,
    modal: !!opts.modal
  })
  hardenWebContents(win)
  win.once('ready-to-show', () => win.show())
  load(win, { window: opts.kind, ...(opts.query ?? {}) })
  return win
}

export function openSettingsWindow(section?: string): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore()
    settingsWindow.focus()
    if (section) settingsWindow.webContents.send('evt:navigate', { page: 'dashboard', tab: section })
    return
  }
  settingsWindow = createSecondaryWindow({ kind: 'settings', query: section ? { section } : {}, width: 1100, height: 780, minWidth: 960, minHeight: 640 })
  settingsWindow.on('closed', () => {
    settingsWindow = null
    notifyChanged('settings')
  })
}

export function focusMain(): void {
  const w = getMainWindow()
  if (!w) return
  if (w.isMinimized()) w.restore()
  w.focus()
}
