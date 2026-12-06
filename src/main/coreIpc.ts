// 기반 IPC 핸들러 등록
import { app, dialog, shell } from 'electron'
import fs from 'node:fs'
import { handle, notifyChanged, toast, UserError } from './ipc'
import { fromAppRelative, getPaths, resolveOutputDir, toAppRelative } from './appPaths'
import {
  clearCredentials,
  getKv,
  getSettings,
  getStoreInfo,
  saveCredentials,
  setKv,
  updateSettings
} from './services/config'
import { computeBadges, refreshBadges } from './services/status'
import { recomputeEstimatedFees } from './naver/fees'
import { exportTableWithDialog } from './excel/tableExport'
import { getPrintDoc, printWindow, savePdf } from './print/printer'
import { openSettingsWindow } from './windows'
import { SCHEMA_VERSION } from './db/schema'
import { getSyncStatus, testConnection } from './naver/connection'
import { scheduleAutoSync } from './naver/sync'
import { invalidateToken } from './naver/auth'
import { recordJob } from './services/jobs'
import { checkForUpdate } from './services/update'
import type { TableState } from '@shared/ipc'

export function registerCoreIpc(): void {
  handle('app:info', () => {
    const p = getPaths()
    return {
      version: app.getVersion(),
      productName: app.getName(),
      platform: process.platform,
      appDir: p.appDir,
      dataDir: p.dataDir,
      isDev: !app.isPackaged,
      schemaVersion: SCHEMA_VERSION,
      electron: process.versions.electron
    }
  })
  handle('app:openPath', async (rel) => {
    const abs = fromAppRelative(rel)
    if (!fs.existsSync(abs)) throw new UserError('폴더나 파일을 찾을 수 없습니다.')
    const err = await shell.openPath(abs)
    if (err) throw new UserError(err)
  })
  handle('app:openOutputDir', async () => {
    const { dir, fellBack } = resolveOutputDir(getSettings().export.outputDir)
    const err = await shell.openPath(dir)
    if (err) throw new UserError(err)
    if (fellBack) toast('warn', '설정한 저장 폴더를 찾을 수 없어 앱폴더의 output 폴더를 열었습니다. 환경설정 > 택배 엑셀 양식에서 저장 폴더를 확인하세요.')
    return { dir: toAppRelative(dir), fellBack }
  })
  handle('app:showItemInFolder', (rel) => {
    const abs = fromAppRelative(rel)
    if (fs.existsSync(abs)) shell.showItemInFolder(abs)
    else throw new UserError('파일을 찾을 수 없습니다. 이동되었거나 삭제되었을 수 있습니다.')
  })
  handle('app:openExternal', async (url) => {
    if (!/^https?:\/\//i.test(url)) throw new UserError('잘못된 주소입니다.')
    await shell.openExternal(url)
  })
  handle('app:checkUpdate', () => checkForUpdate())

  handle('win:minimize', (_r, { win }) => win?.minimize())
  handle('win:toggleMaximize', (_r, { win }) => {
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  handle('win:close', (_r, { win }) => win?.close())
  handle('win:isMaximized', (_r, { win }) => !!win?.isMaximized())
  handle('win:openSettings', (section) => openSettingsWindow(section || undefined))

  handle('settings:get', () => getSettings())
  handle('settings:update', (rawPatch) => {
    // 테스트 모드는 시작 전 백업이 함께 필요하므로 전용 채널(naver:setTestMode)로만 바꾼다
    const { testMode: _ignored, ...patch } = rawPatch ?? {}
    const before = getSettings()
    const next = updateSettings(patch)
    const changedKeys = Object.keys(patch ?? {}).filter((k) => JSON.stringify((before as never)[k]) !== JSON.stringify((next as never)[k]))
    if (changedKeys.length && !(changedKeys.length === 1 && changedKeys[0] === 'wizardDone')) {
      recordJob('SETTINGS', `설정 변경: ${changedKeys.map(settingsSectionLabel).join(', ')}`)
    }
    if (patch?.collect) scheduleAutoSync()
    if (patch?.sales) {
      recomputeEstimatedFees()
      notifyChanged('orders')
    }
    if (patch?.shipping) refreshBadges()
    notifyChanged('settings')
    return next
  })

  handle('store:info', () => getStoreInfo())
  handle('store:saveCredentials', ({ clientId, clientSecret }) => {
    if (!clientId?.trim() || !clientSecret?.trim()) throw new UserError('애플리케이션 ID와 시크릿을 모두 입력하세요.')
    saveCredentials(clientId, clientSecret)
    invalidateToken()
    recordJob('SETTINGS', '스토어 연결 정보 저장')
    notifyChanged('store')
    return getStoreInfo()
  })
  handle('store:test', () => testConnection())
  handle('store:clear', () => {
    clearCredentials()
    invalidateToken()
    notifyChanged('store')
    return getStoreInfo()
  })

  handle('table:getState', (tableId) => getKv<TableState>(`table:${tableId}`))
  handle('table:setState', ({ tableId, state }) => setKv(`table:${tableId}`, state))
  handle('table:exportExcel', (req, { win }) => exportTableWithDialog(win, req))

  handle('dialog:pickFolder', async (req, { win }) => {
    const opts: Electron.OpenDialogOptions = {
      title: req?.title ?? '폴더 선택',
      defaultPath: req?.defaultPath ? fromAppRelative(req.defaultPath) : getPaths().appDir,
      properties: ['openDirectory', 'createDirectory']
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return { canceled: true }
    return { canceled: false, path: res.filePaths[0], stored: toAppRelative(res.filePaths[0]) }
  })
  handle('dialog:pickFile', async (req, { win }) => {
    const opts: Electron.OpenDialogOptions = { title: req?.title ?? '파일 선택', filters: req?.filters, properties: ['openFile'] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return { canceled: true }
    return { canceled: false, path: res.filePaths[0] }
  })

  handle('status:badges', () => computeBadges())
  handle('status:sync', () => getSyncStatus())

  handle('print:getDoc', (docId) => getPrintDoc(docId))
  handle('print:print', async (docId, { win }) => {
    if (!win) throw new UserError('창을 찾을 수 없습니다.')
    return printWindow(win, docId)
  })
  handle('print:pdf', async (docId, { win }) => {
    if (!win) throw new UserError('창을 찾을 수 없습니다.')
    return savePdf(win, docId)
  })
}

function settingsSectionLabel(k: string): string {
  return (
    {
      collect: '수집',
      shipping: '발송 기본값',
      export: '택배 엑셀',
      upload: '송장정보 등록',
      print: '물품명·출력',
      sales: '매출·수수료',
      privacy: '개인정보·데이터',
      backup: '백업',
      ui: '화면',
      wizardDone: '초기 설정 완료'
    } as Record<string, string>
  )[k] ?? k
}
