// 백업 복원 (10-1장 복원 순서 1~7)
// 실행 중에는 DB가 열려 있으므로: 확인·복원 전 백업·예약(restore-pending.json) → 다시 시작 →
// 다음 시작 때 DB를 열기 전에 applyPendingRestore()가 파일을 교체한다.
import { app } from 'electron'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { closeDb, getDb, nowIso } from '../db'
import { SCHEMA_VERSION } from '../db/schema'
import { UserError } from '../ipc'
import { log } from '../logger'
import {
  absFromApp,
  backupEnv,
  createBackup,
  currentDbInfo,
  inspectDbFile,
  readBackupZipInfo,
  relToApp,
  resolveBackupFile,
  type BackupEnv
} from '../services/backup'
import { readZip } from './zipReader'
import type { BackupSourceReq, RestorePreview } from '@shared/ipc/admin'

export const RESTORE_MARKER = 'restore-pending.json'
export const RESTORE_STAGED_ZIP = 'restore-pending.zip'
export const RESTORE_RESULT_KEY = 'admin:restoreResult'

export interface RestoreMarker {
  /** 앱폴더 기준 상대경로 — 복원할 zip 사본 (data/temp/restore-pending.zip) */
  zipRelPath: string
  restoreConfig: boolean
  sourceName: string
  backupCreatedAt: string | null
  backupAppVersion: string | null
  backupSchemaVersion: number | null
  restoreBeforeFile: string | null
  requestedAt: string
}

export interface RestoreOutcome extends Omit<RestoreMarker, 'zipRelPath'> {
  ok: boolean
  error?: string
  appliedAt: string
}

function resolveSource(src: BackupSourceReq): string {
  if ('name' in src) return resolveBackupFile(src.name)
  const p = src.path
  if (!p || !path.isAbsolute(p)) throw new UserError('복원할 파일을 선택하세요.')
  if (!/\.zip$/i.test(p)) throw new UserError('boks-mart 백업 파일(.zip)을 선택하세요.')
  if (!fs.existsSync(p)) throw new UserError('선택한 파일을 찾을 수 없습니다.')
  return p
}

function readValidInfo(zipAbs: string) {
  const z = readBackupZipInfo(zipAbs)
  if (!z.info || !z.hasDb) throw new UserError('boks-mart 백업 파일이 아니거나 손상된 파일입니다.')
  return z
}

/** 2단계: 미리보기 — 백업과 현재 DB를 나란히 */
export function previewRestore(src: BackupSourceReq): RestorePreview {
  const abs = resolveSource(src)
  const z = readValidInfo(abs)
  const info = z.info!
  const sv = typeof info.schemaVersion === 'number' ? info.schemaVersion : null
  return {
    fileName: path.basename(abs),
    size: z.size,
    backup: {
      createdAt: info.createdAt ?? null,
      appVersion: info.appVersion ?? null,
      schemaVersion: sv,
      orderCount: info.orderCount ?? null,
      lastOrderAt: info.lastOrderAt ?? null,
      reason: info.reason ?? null,
      kind: info.kind ?? null
    },
    current: currentDbInfo(),
    compat: sv === null ? 'unknown' : sv > SCHEMA_VERSION ? 'newer' : sv < SCHEMA_VERSION ? 'older' : 'same',
    hasConfig: z.hasConfig
  }
}

/** zip 안 app.db를 꺼내 무결성·구조 버전 확인 */
function verifyZipDb(zipAbs: string, env: Pick<BackupEnv, 'tempDir'>): { schemaVersion: number } {
  const { data } = readZip(zipAbs, ['app.db'])
  if (!data['app.db']) throw new UserError('백업 파일에 데이터베이스가 없습니다.')
  fs.mkdirSync(env.tempDir, { recursive: true })
  const tmp = path.join(env.tempDir, `backup-verify-${Date.now()}.db`)
  try {
    fs.writeFileSync(tmp, data['app.db'])
    const chk = inspectDbFile(tmp)
    if (!chk.ok) throw new UserError(`백업 파일의 데이터베이스가 손상되어 복원할 수 없습니다. (${chk.integrity})`)
    if (chk.schemaVersion > SCHEMA_VERSION) throw new UserError('이 백업은 더 새 버전의 앱에서 만들어졌습니다. 앱을 먼저 업데이트하세요.')
    return { schemaVersion: chk.schemaVersion }
  } finally {
    for (const f of [tmp, `${tmp}-journal`, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true })
  }
}

/**
 * 3~5단계 준비: zip 사본 확보 → 복원 전 백업(실패 시 중단) → 무결성·버전 확인 → 복원 예약.
 * 이 함수가 끝나면 scheduleRelaunch()로 다시 시작한다.
 */
export async function requestRestore(src: BackupSourceReq, restoreConfig: boolean): Promise<{ restoreBeforeFile: string }> {
  const env = backupEnv()
  const abs = resolveSource(src)
  const z = readValidInfo(abs)
  const info = z.info!
  if (typeof info.schemaVersion === 'number' && info.schemaVersion > SCHEMA_VERSION) {
    throw new UserError('이 백업은 더 새 버전의 앱에서 만들어졌습니다. 앱을 먼저 업데이트하세요.')
  }

  // 복원 전 백업의 보관 개수 정리로 원본이 지워질 수 있으므로 먼저 사본을 만든다
  fs.mkdirSync(env.tempDir, { recursive: true })
  const staged = path.join(env.tempDir, RESTORE_STAGED_ZIP)
  fs.copyFileSync(abs, staged)

  try {
    const before = await createBackup('restore-before', `복원 전 자동 백업 (${path.basename(abs)})`)
    if (!before.ok || !before.file) {
      throw new UserError(`현재 데이터를 먼저 백업하지 못해 복원을 중단했습니다.\n(${before.error ?? '알 수 없는 오류'})`)
    }
    verifyZipDb(staged, env)

    const marker: RestoreMarker = {
      zipRelPath: relToApp(staged, env),
      restoreConfig: restoreConfig && z.hasConfig,
      sourceName: path.basename(abs),
      backupCreatedAt: info.createdAt ?? null,
      backupAppVersion: info.appVersion ?? null,
      backupSchemaVersion: typeof info.schemaVersion === 'number' ? info.schemaVersion : null,
      restoreBeforeFile: before.file,
      requestedAt: nowIso()
    }
    const markerFile = path.join(env.dataDir, RESTORE_MARKER)
    fs.writeFileSync(`${markerFile}.tmp`, JSON.stringify(marker, null, 2), 'utf8')
    fs.renameSync(`${markerFile}.tmp`, markerFile)
    log.info(`복원 예약: ${marker.sourceName} (설정 포함: ${marker.restoreConfig})`)
    return { restoreBeforeFile: before.file }
  } catch (e) {
    fs.rmSync(staged, { force: true })
    throw e
  }
}

/** DB 연결을 닫고 앱을 다시 시작 (응답이 화면에 전달되도록 잠시 뒤) */
export function scheduleRelaunch(delayMs = 700): void {
  setTimeout(() => {
    try {
      closeDb()
    } catch (e) {
      log.error('복원 전 DB 닫기 실패', e)
    }
    app.relaunch()
    app.exit(0)
  }, delayMs)
}

function writeKvDirect(dbFile: string, entries: [string, unknown][]): void {
  const d = new Database(dbFile, { fileMustExist: true })
  try {
    d.pragma('busy_timeout = 3000')
    const st = d.prepare(`INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    d.transaction(() => {
      for (const [k, v] of entries) st.run(k, typeof v === 'string' ? v : JSON.stringify(v))
    })()
  } finally {
    d.close()
  }
}

function readAppSettingsRow(dbFile: string): string | null {
  if (!fs.existsSync(dbFile)) return null
  try {
    const d = new Database(dbFile, { fileMustExist: true })
    try {
      const r = d.prepare(`SELECT value FROM settings WHERE key = 'app'`).get() as { value: string } | undefined
      return r?.value ?? null
    } finally {
      d.close()
    }
  } catch (e) {
    log.warn('현재 환경설정 읽기 실패', (e as Error).message)
    return null
  }
}

/**
 * 시작 직후, DB를 열기 전에 호출 — 예약된 복원이 있으면 app.db(-wal/-shm 제거)를 교체하고
 * '설정도 함께 복원'일 때만 config.json·환경설정을 바꾼다. 결과는 DB settings의 admin:restoreResult에 남긴다.
 */
export function applyPendingRestore(paths: Pick<BackupEnv, 'appDir' | 'dataDir' | 'db' | 'config' | 'tempDir'>): { applied: boolean; error?: string } {
  const markerFile = path.join(paths.dataDir, RESTORE_MARKER)
  if (!fs.existsSync(markerFile)) return { applied: false }

  let marker: RestoreMarker
  try {
    marker = JSON.parse(fs.readFileSync(markerFile, 'utf8')) as RestoreMarker
    if (!marker?.zipRelPath) throw new Error('예약 정보가 비어 있습니다.')
  } catch (e) {
    log.error('복원 예약 파일을 읽을 수 없어 복원하지 않습니다', e)
    fs.rmSync(markerFile, { force: true })
    return { applied: false, error: (e as Error).message }
  }

  const zipAbs = absFromApp(marker.zipRelPath, paths as BackupEnv)
  const tmp = `${paths.db}.restore-tmp`
  const { zipRelPath: _omit, ...rest } = marker
  void _omit
  const outcome: RestoreOutcome = { ...rest, ok: false, appliedAt: nowIso() }
  try {
    const { data } = readZip(zipAbs, ['app.db', 'config.json'])
    if (!data['app.db']) throw new Error('백업 파일에 데이터베이스가 없습니다.')
    const keepSettings = marker.restoreConfig ? null : readAppSettingsRow(paths.db)

    fs.writeFileSync(tmp, data['app.db'])
    const chk = inspectDbFile(tmp)
    if (!chk.ok) throw new Error(`백업 데이터베이스 무결성 검사 실패: ${chk.integrity}`)
    if (chk.schemaVersion > SCHEMA_VERSION) throw new Error('앱보다 새 버전에서 만든 백업입니다. 앱을 먼저 업데이트하세요.')

    for (const f of [`${paths.db}-wal`, `${paths.db}-shm`, `${paths.db}-journal`]) fs.rmSync(f, { force: true })
    fs.renameSync(tmp, paths.db)

    if (marker.restoreConfig && data['config.json']) {
      fs.writeFileSync(`${paths.config}.tmp`, data['config.json'])
      fs.renameSync(`${paths.config}.tmp`, paths.config)
    }
    outcome.ok = true
    const entries: [string, unknown][] = [[RESTORE_RESULT_KEY, outcome]]
    if (keepSettings !== null) entries.push(['app', keepSettings])
    writeKvDirect(paths.db, entries)
    log.info(`백업 복원 적용 완료: ${marker.sourceName}`)
  } catch (e) {
    outcome.ok = false
    outcome.error = (e as Error).message
    log.error('백업 복원 적용 실패 — 기존 데이터를 그대로 사용합니다', e)
    fs.rmSync(tmp, { force: true })
    try {
      if (fs.existsSync(paths.db)) writeKvDirect(paths.db, [[RESTORE_RESULT_KEY, outcome]])
    } catch (err) {
      log.error('복원 결과 기록 실패', err)
    }
  } finally {
    fs.rmSync(markerFile, { force: true })
    if (path.resolve(zipAbs).startsWith(path.resolve(paths.tempDir))) fs.rmSync(zipAbs, { force: true })
  }
  return outcome.ok ? { applied: true } : { applied: false, error: outcome.error }
}

/** onAppReady에서 1회: 복원 결과를 꺼내고 지운다 */
export function consumeRestoreOutcome(): RestoreOutcome | null {
  const db = getDb()
  const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(RESTORE_RESULT_KEY) as { value: string } | undefined
  if (!row) return null
  db.prepare(`DELETE FROM settings WHERE key = ?`).run(RESTORE_RESULT_KEY)
  try {
    return JSON.parse(row.value) as RestoreOutcome
  } catch {
    return null
  }
}
