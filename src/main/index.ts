// 앱 진입점 — 경로 원칙 적용 → DB → IPC → 창 → 백그라운드 작업
import { app, dialog, Menu } from 'electron'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { ensureWritable, initPaths, isMacSharedFolder, isTranslocated, redirectElectronPaths } from './appPaths'
import { log, pruneLogs } from './logger'
import { closeDb, DbTooNewError, openDb } from './db'
import { SCHEMA_VERSION } from './db/schema'
import { registerCoreIpc } from './coreIpc'
import { createMainWindow, focusMain, getMainWindow } from './windows'
import { hasRunningJobs, markInterruptedJobs } from './services/jobs'
import { backupBeforeMigration, backupOnQuitIfChanged } from './services/backup'
import { applyPendingRestore } from './admin/restore'
import * as naver from './naver/register'
import * as orders from './orders/register'
import * as invoice from './invoice/register'
import * as analytics from './analytics/register'
import * as admin from './admin/register'
import { APP_NAME } from '@shared/constants'

// onAppReady 순서: 백업·개인정보 정리(admin) → 수집(naver) → 나머지
const domains = [admin, naver, orders, invoice, analytics]

// ── 0. Windows 작업표시줄 식별자 (창 만들기 전) ─────────────
// 지정하지 않으면 Windows가 실행 파일(개발 때는 electron.exe) 기준으로 묶어 'Electron' 바로가기 아이콘을 보여 준다.
// 배포판은 electron-builder appId와 같게, 개발 실행은 따로 묶이도록 .dev를 붙인다.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'kr.boks.boksmart' : 'kr.boks.boksmart.dev')

// ── 1. 앱폴더·경로 원칙 (whenReady 전) ─────────────────────
const paths = initPaths()

function fatal(title: string, message: string): never {
  dialog.showErrorBox(title, message)
  app.exit(1)
  throw new Error(message)
}

if (isTranslocated()) {
  fatal(
    'boks-mart 실행 위치 안내',
    'macOS 보안 격리 상태로 실행되었습니다.\n\nboks-mart 폴더를 다른 위치(예: 홈 폴더 아래 boks-mart)로 옮긴 뒤 다시 실행하세요.\n격리 해제 방법은 배포 안내문을 참고하세요.'
  )
}

if (isMacSharedFolder(paths.appDir)) {
  fatal(
    'boks-mart 실행 위치 안내',
    `boks-mart.app이 공용 폴더에 바로 들어 있습니다.\n${paths.appDir}\n\n자료 폴더(data·output)가 이 폴더에 섞이지 않도록, 홈 폴더 아래에 boks-mart 폴더를 만들고 boks-mart.app을 그 안에 넣어 실행하세요.\n(예: ~/boks-mart/boks-mart.app)`
  )
}

const writable = ensureWritable(paths)
if (!writable.ok) {
  const example = process.platform === 'darwin' ? '~/boks-mart' : 'D:\\boks-mart'
  fatal(
    'boks-mart 실행 위치 안내',
    `현재 폴더에 쓸 수 없습니다.\n${paths.appDir}\n\n쓰기 가능한 폴더(예: ${example})로 옮겨 실행하세요.\n\n(${writable.error})`
  )
}

redirectElectronPaths(paths)

if (!app.requestSingleInstanceLock()) {
  app.exit(0)
}
app.on('second-instance', () => focusMain())

process.on('uncaughtException', (e) => log.error('처리되지 않은 예외', e))
process.on('unhandledRejection', (e) => log.error('처리되지 않은 Promise 거부', e))

// ── 2. 준비 완료 후 ───────────────────────────────────────
async function prepareDb(): Promise<void> {
  // 예약된 복원이 있으면 DB를 열기 전에 파일을 교체한다 (10-1장 복원 5단계)
  const restored = applyPendingRestore(paths)
  if (restored.error) log.warn('예약된 복원을 적용하지 못했습니다', restored.error)
  // 기존 DB의 구조 버전이 낮으면 변환 전에 백업
  if (fs.existsSync(paths.db)) {
    let cur = 0
    try {
      const probe = new Database(paths.db, { readonly: true, fileMustExist: true })
      cur = probe.pragma('user_version', { simple: true }) as number
      probe.close()
    } catch (e) {
      log.error('DB 확인 실패', e)
    }
    if (cur > 0 && cur < SCHEMA_VERSION) {
      const r = await backupBeforeMigration(paths.db, cur, SCHEMA_VERSION)
      if (!r.ok) log.warn('구조 변환 전 백업 실패', r.error)
    }
  }
  try {
    openDb(paths.db)
  } catch (e) {
    if (e instanceof DbTooNewError) fatal(APP_NAME, e.message)
    fatal('boks-mart 데이터 오류', `데이터베이스를 열 수 없습니다.\n${(e as Error).message}\n\n환경설정 > 백업에서 복원하거나 data 폴더를 확인하세요.`)
  }
}

app.whenReady().then(async () => {
  log.info(`앱 시작 v${app.getVersion()} (${process.platform}) 앱폴더=${paths.appDir}`)
  Menu.setApplicationMenu(process.platform === 'darwin' ? macMenu() : null)
  // macOS 개발 실행: Dock에 Electron 기본 아이콘 대신 앱 아이콘 (배포판은 .icns 사용)
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(path.join(app.getAppPath(), 'resources', 'icon.png'))
  await prepareDb()
  const interrupted = markInterruptedJobs()
  if (interrupted) log.warn(`이전 실행에서 끝나지 않은 작업 ${interrupted}건을 '중단됨'으로 표시`)

  registerCoreIpc()
  for (const d of domains) d.register()

  createMainWindow()
  pruneLogs()

  // 백그라운드 시작 작업 (각 도메인이 순서대로)
  setTimeout(async () => {
    for (const d of domains) {
      try {
        await d.onAppReady()
      } catch (e) {
        log.error('시작 작업 실패', e)
      }
    }
  }, 300)

  app.on('activate', () => {
    if (!getMainWindow()) createMainWindow()
  })
})

// ── 3. 종료 ──────────────────────────────────────────────
let quitting = false
app.on('before-quit', (e) => {
  if (quitting) return
  e.preventDefault()
  void (async () => {
    const w = getMainWindow()
    try {
      if (hasRunningJobs()) {
        const r = await dialog.showMessageBox(w ?? undefined!, {
          type: 'warning',
          buttons: ['기다리기', '그래도 종료'],
          defaultId: 0,
          cancelId: 0,
          title: '진행 중인 작업',
          message: '네이버에 보내는 작업이 진행 중입니다.',
          detail: '지금 종료하면 일부 건의 결과를 확인하지 못할 수 있습니다. 다음 실행 때 재조회로 정리합니다.'
        })
        if (r.response === 0) return
      }
      await backupOnQuitIfChanged()
    } catch (err) {
      log.error('종료 준비 실패', err)
    }
    quitting = true
    closeDb()
    app.quit()
  })()
})

app.on('window-all-closed', () => {
  app.quit()
})

function macMenu(): Menu {
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: '보기',
      submenu: app.isPackaged ? [{ role: 'togglefullscreen' }] : [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }]
    },
    { role: 'windowMenu' }
  ])
}
