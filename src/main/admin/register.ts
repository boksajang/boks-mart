// 관리 도메인(백업·복원·개인정보·초기 설정) IPC 등록 + 시작 작업
import { getMainWindow } from '../windows'
import { handle, toast, UserError } from '../ipc'
import { getKv, getSettings, invalidateConfig, invalidateSettings, setKv } from '../services/config'
import { recordJob } from '../services/jobs'
import {
  createBackup,
  dailyBackupIfNeeded,
  deleteBackup,
  exportBackup,
  lastBackupInfo,
  listBackups
} from '../services/backup'
import { runSync } from '../naver/sync'
import { log } from '../logger'
import { nowIso } from '../db'
import { fmtDateTime, todayKst } from '@shared/format'
import { previewPurge, runRetention } from './privacy'
import { consumeRestoreOutcome, previewRestore, requestRestore, scheduleRelaunch, type RestoreOutcome } from './restore'
import type { ToastMessage } from '@shared/ipc'

let restoring = false

export function register(): void {
  handle('backup:lastInfo', () => lastBackupInfo())
  handle('backup:list', () => listBackups())
  handle('backup:create', async () => {
    const r = await createBackup('manual', '지금 백업')
    if (!r.ok || !r.file) throw new UserError(`백업하지 못했습니다. (${r.error ?? '알 수 없는 오류'})`)
    return { file: r.file }
  })
  handle('backup:export', ({ dir }) => exportBackup(dir))
  handle('backup:delete', ({ name }) => deleteBackup(name))
  handle('backup:preview', (src) => previewRestore(src))
  handle('backup:restore', async (req) => {
    if (restoring) throw new UserError('이미 복원을 준비하고 있습니다.')
    restoring = true
    try {
      const src = 'name' in req ? { name: req.name } : { path: req.path }
      const r = await requestRestore(src, !!req.restoreConfig)
      scheduleRelaunch()
      return { restarting: true as const, restoreBeforeFile: r.restoreBeforeFile }
    } catch (e) {
      restoring = false
      throw e
    }
  })

  handle('privacy:preview', (req) => previewPurge({ days: req?.days }))
  handle('privacy:purge', async () => {
    // 10-1장: 개인정보 정리 직전 '작업 전' 백업. 실패하면 정리하지 않는다.
    const b = await createBackup('preop', '개인정보 정리 전 자동 백업')
    if (!b.ok) throw new UserError(`정리 전 백업에 실패해 개인정보 정리를 하지 않았습니다. (${b.error ?? '알 수 없는 오류'})`)
    return runRetention('manual')
  })
}

/** 앱 준비 후 백그라운드 시작 작업: 복원 결과 기록 → 매일 백업 → 보관 기간 정리 → 내보내기 알림 */
export async function onAppReady(): Promise<void> {
  handleRestoreOutcome()
  await dailyMaintenance()
  weeklyExportReminder()
  // 앱을 끄지 않고 며칠씩 켜 두는 경우에도 날짜가 바뀌면 백업·정리를 한 번씩 한다
  if (!maintenanceTimer) maintenanceTimer = setInterval(() => void dailyMaintenance(), 60 * 60 * 1000)
}

let maintenanceTimer: ReturnType<typeof setInterval> | null = null
let maintaining = false

/** 그날 자동 백업이 없으면 백업, 그날 보관 기간 정리를 안 했으면 정리 */
async function dailyMaintenance(): Promise<void> {
  if (maintaining || restoring) return
  maintaining = true
  try {
    try {
      await dailyBackupIfNeeded()
    } catch (e) {
      log.error('매일 자동 백업 실패', e)
    }
    const today = todayKst()
    if (getKv<string>('admin:lastRetentionYmd') !== today) {
      try {
        runRetention('auto')
        setKv('admin:lastRetentionYmd', today)
      } catch (e) {
        log.error('보관 기간 정리 실패', e)
      }
    }
  } finally {
    maintaining = false
  }
}

function handleRestoreOutcome(): void {
  let r: RestoreOutcome | null = null
  try {
    r = consumeRestoreOutcome()
  } catch (e) {
    log.error('복원 결과 확인 실패', e)
  }
  if (!r) return
  invalidateSettings()
  invalidateConfig()
  const when = r.backupCreatedAt ? fmtDateTime(r.backupCreatedAt) : '알 수 없음'
  if (r.ok) {
    recordJob('RESTORE', `백업 복원: ${r.sourceName} (백업 시각 ${when})${r.restoreConfig ? ' · 설정 포함' : ''}`, {
      total: 1,
      success: 1,
      file: r.restoreBeforeFile,
      meta: r
    })
    toastWhenReady('success', `${when} 백업으로 복원했습니다. 그 이후 네이버 변경 내역을 가져옵니다.`, {
      title: '복원 완료',
      action: { label: '처리 내역 보기', navigate: { page: 'jobs' } }
    })
    // 6단계: 백업 시점부터의 변경 내역 자동 수집 (sync_state도 백업 시점으로 돌아가 있다)
    void runSync('restore').catch((e) => log.error('복원 후 수집 실패', e))
  } else {
    recordJob('RESTORE', `백업 복원 실패: ${r.error ?? '알 수 없는 오류'} — 기존 데이터를 그대로 사용합니다`, { total: 1, failed: 1, meta: r })
    toastWhenReady('error', `백업을 복원하지 못해 기존 데이터를 그대로 사용합니다. (${r.error ?? '알 수 없는 오류'})`, { title: '복원 실패' })
  }
}

/** 매주 다른 위치 내보내기 알림 (하루 한 번까지) */
function weeklyExportReminder(): void {
  try {
    const s = getSettings()
    if (!s.backup.weeklyExportReminder) return
    let firstRun = getKv<string>('admin:firstRunAt')
    if (!firstRun) {
      firstRun = nowIso()
      setKv('admin:firstRunAt', firstRun)
    }
    const ref = s.backup.lastExportAt ?? firstRun
    if (Date.now() - new Date(ref).getTime() < 7 * 86400000) return
    const today = todayKst()
    if (getKv<string>('admin:lastExportReminderYmd') === today) return
    setKv('admin:lastExportReminderYmd', today)
    const msg = s.backup.lastExportAt
      ? `다른 위치에 백업한 지 7일이 지났습니다(마지막 ${fmtDateTime(s.backup.lastExportAt)}). 환경설정 > 백업·복원에서 '다른 위치에 백업'을 눌러 주세요.`
      : `아직 다른 위치에 백업한 적이 없습니다. 디스크 고장에 대비해 환경설정 > 백업·복원에서 '다른 위치에 백업'을 눌러 주세요.`
    toastWhenReady('warn', msg, { title: '백업 내보내기 권장', action: { label: '백업 화면 열기', openSettings: 'backup' } })
  } catch (e) {
    log.warn('내보내기 알림 확인 실패', (e as Error).message)
  }
}

/** 메인 창이 로드된 뒤에 알림 (시작 직후 보낸 알림이 화면에 닿지 않는 것 방지) */
function toastWhenReady(level: ToastMessage['level'], message: string, extra: Partial<ToastMessage> = {}): void {
  const send = () => setTimeout(() => toast(level, message, extra), 1500)
  const w = getMainWindow()
  if (w && w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
  else send()
}
