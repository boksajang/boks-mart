// DB 백업·복원 (10-1장)
// SQLite 온라인 백업(db.backup) → 사본 무결성 검사 → zip(app.db + config.json + backup-info.json) → 보관 개수 정리
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { strFromU8, strToU8, zipSync, type Zippable } from 'fflate'
import pkg from '../../../package.json'
import { getPaths, type AppPaths } from '../appPaths'
import { getDb, nowIso } from '../db'
import { SCHEMA_VERSION } from '../db/schema'
import { getSettings, updateSettings } from './config'
import { recordJob } from './jobs'
import { notifyChanged, UserError } from '../ipc'
import { log } from '../logger'
import { stampTokens } from '@shared/format'
import { readZip } from '../admin/zipReader'
import type { BackupEntry, BackupInfoView, BackupKindId } from '@shared/ipc/admin'
import { APP_NAME } from '@shared/constants'

export type BackupKind = 'daily' | 'preop' | 'manual' | 'restore-before'

export interface BackupResult {
  ok: boolean
  file?: string
  error?: string
}

// ── 경로 (테스트에서는 electron app 없이 직접 지정) ─────────────

export type BackupEnv = Pick<AppPaths, 'appDir' | 'dataDir' | 'db' | 'config' | 'backupDir' | 'tempDir'>

let envOverride: BackupEnv | null = null

/** 단위 테스트용 — getPaths() 대신 이 경로를 쓴다 (null이면 해제) */
export function setBackupEnvForTest(env: BackupEnv | null): void {
  envOverride = env
}

export function backupEnv(): BackupEnv {
  return envOverride ?? getPaths()
}

/** 앱폴더 안이면 상대경로('/' 구분), 밖이면 절대경로 */
export function relToApp(abs: string, env = backupEnv()): string {
  const rel = path.relative(env.appDir, abs)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return abs
  return rel.split(path.sep).join('/')
}

export function absFromApp(rel: string, env = backupEnv()): string {
  return path.isAbsolute(rel) ? rel : path.join(env.appDir, ...rel.split(/[\\/]/))
}

export const APP_VERSION: string = (pkg as { version: string }).version

// ── 파일 이름 규칙 ──────────────────────────────────────────

/** boks-mart_YYYYMMDD_HHmmss[-n]_종류.zip */
export const BACKUP_FILE_RE = /^boks-mart_(\d{8})_(\d{6})(?:-(\d+))?_(daily|preop|manual|restore-before)\.zip$/

interface ParsedName {
  name: string
  kind: BackupKindId
  createdAt: string
  sortKey: string
}

export function parseBackupName(name: string): ParsedName | null {
  const m = BACKUP_FILE_RE.exec(name)
  if (!m) return null
  const [, d, t, seq, kind] = m
  const iso = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}+09:00`)
  if (Number.isNaN(iso.getTime())) return null
  return { name, kind: kind as BackupKindId, createdAt: iso.toISOString(), sortKey: `${d}${t}${String(seq ? Number(seq) : 1).padStart(4, '0')}` }
}

function newBackupName(dir: string, tag: string, now = new Date()): string {
  const t = stampTokens(now)
  const base = `boks-mart_${t.YYYYMMDD}_${t.HHmmss}`
  // 같은 초에 만든 파일이 있으면 그보다 큰 순번을 붙여 정렬 순서를 지킨다
  let maxSeq = 0
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith(base)) continue
      const m = /^-(\d+)_/.exec(f.slice(base.length))
      maxSeq = Math.max(maxSeq, m ? Number(m[1]) : f.charAt(base.length) === '_' ? 1 : 0)
    }
  } catch {
    /* 폴더 없음 */
  }
  return maxSeq === 0 ? `${base}_${tag}.zip` : `${base}-${maxSeq + 1}_${tag}.zip`
}

function scanBackupFiles(env = backupEnv()): ParsedName[] {
  let names: string[] = []
  try {
    names = fs.readdirSync(env.backupDir)
  } catch {
    return []
  }
  return names
    .map(parseBackupName)
    .filter((x): x is ParsedName => !!x)
    .sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0))
}

// ── DB 파일 검사 ────────────────────────────────────────────

export interface DbFileInfo {
  ok: boolean
  integrity: string
  schemaVersion: number
  orderCount: number | null
  lastOrderAt: string | null
}

/** DB 파일 무결성 검사 + 요약. prepareForArchive면 저널 모드를 DELETE로 바꿔 파일 하나로 완결되게 한다 */
export function inspectDbFile(file: string, opts: { prepareForArchive?: boolean } = {}): DbFileInfo {
  const d = new Database(file, { fileMustExist: true })
  try {
    if (opts.prepareForArchive) d.pragma('journal_mode = DELETE')
    const rows = d.pragma('integrity_check') as { integrity_check: string }[]
    const integrity = rows.map((r) => r.integrity_check).join('; ') || '결과 없음'
    const schemaVersion = d.pragma('user_version', { simple: true }) as number
    const s = dbSummary(d)
    return { ok: integrity === 'ok', integrity, schemaVersion, ...s }
  } finally {
    d.close()
  }
}

export function dbSummary(d: Database.Database): { orderCount: number | null; lastOrderAt: string | null } {
  try {
    const r = d.prepare(`SELECT COUNT(*) AS n, MAX(COALESCE(payment_at, order_at)) AS last FROM product_orders`).get() as { n: number; last: string | null }
    return { orderCount: r.n, lastOrderAt: r.last }
  } catch {
    return { orderCount: null, lastOrderAt: null }
  }
}

/** 현재 열린 DB 요약 (복원 미리보기의 '현재' 쪽) */
export function currentDbInfo(): BackupInfoView {
  const s = dbSummary(getDb())
  return { createdAt: nowIso(), appVersion: APP_VERSION, schemaVersion: SCHEMA_VERSION, orderCount: s.orderCount, lastOrderAt: s.lastOrderAt }
}

// ── 백업 정보 파일 ──────────────────────────────────────────

export interface BackupInfoFile {
  format: 1
  app: typeof APP_NAME
  appVersion: string
  schemaVersion: number
  orderCount: number | null
  lastOrderAt: string | null
  reason: string
  kind: string
  createdAt: string
  dbBytes: number
}

const infoCache = new Map<string, { mtimeMs: number; size: number; info: BackupInfoFile | null; hasDb: boolean; hasConfig: boolean }>()

/** zip 안의 정보 파일만 읽는다. boks-mart 백업이 아니면 info=null */
export function readBackupZipInfo(file: string): { info: BackupInfoFile | null; hasDb: boolean; hasConfig: boolean; size: number } {
  const st = fs.statSync(file)
  const hit = infoCache.get(file)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return { info: hit.info, hasDb: hit.hasDb, hasConfig: hit.hasConfig, size: st.size }
  let info: BackupInfoFile | null = null
  let hasDb = false
  let hasConfig = false
  try {
    const z = readZip(file, ['backup-info.json'])
    const raw = z.data['backup-info.json']
    if (raw) {
      const parsed = JSON.parse(strFromU8(raw)) as BackupInfoFile
      if (parsed && parsed.app === APP_NAME) info = parsed
    }
    const names = z.entries.map((e) => e.name)
    hasDb = names.includes('app.db')
    hasConfig = names.includes('config.json')
  } catch (e) {
    log.warn(`백업 정보 읽기 실패: ${path.basename(file)}`, (e as Error).message)
  }
  infoCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, info, hasDb, hasConfig })
  return { info, hasDb, hasConfig, size: st.size }
}

// ── 직렬 실행 (백업이 겹치지 않게) ───────────────────────────

let chain: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn)
  chain = run.catch(() => undefined)
  return run
}

// ── 핵심: 연결에서 zip 만들기 ────────────────────────────────

function cleanStaleTemp(env: BackupEnv): void {
  try {
    const limit = Date.now() - 10 * 60 * 1000
    for (const f of fs.readdirSync(env.tempDir)) {
      if (!/^backup-.*\.db(-journal|-wal|-shm)?$/.test(f)) continue
      const fp = path.join(env.tempDir, f)
      if (fs.statSync(fp).mtimeMs < limit) fs.rmSync(fp, { force: true })
    }
  } catch {
    /* temp 폴더 없음 등 */
  }
}

function rmDbFiles(file: string): void {
  for (const f of [file, `${file}-journal`, `${file}-wal`, `${file}-shm`]) {
    try {
      fs.rmSync(f, { force: true })
    } catch {
      /* ignore */
    }
  }
}

/**
 * src 연결의 온라인 백업 → 무결성 검사 → zip을 destDir에 쓴다.
 * 반환: 만든 zip 절대경로와 정보
 */
async function archiveFromConnection(src: Database.Database, tag: string, reason: string, destDir: string, env = backupEnv()): Promise<{ file: string; info: BackupInfoFile }> {
  fs.mkdirSync(env.tempDir, { recursive: true })
  fs.mkdirSync(destDir, { recursive: true })
  cleanStaleTemp(env)
  const tmp = path.join(env.tempDir, `backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.db`)
  try {
    await src.backup(tmp)
    const check = inspectDbFile(tmp, { prepareForArchive: true })
    if (!check.ok) throw new Error(`백업 사본 무결성 검사 실패: ${check.integrity}`)
    const dbBytes = fs.readFileSync(tmp)
    const createdAt = nowIso()
    const info: BackupInfoFile = {
      format: 1,
      app: APP_NAME,
      appVersion: APP_VERSION,
      schemaVersion: check.schemaVersion,
      orderCount: check.orderCount,
      lastOrderAt: check.lastOrderAt,
      reason,
      kind: tag,
      createdAt,
      dbBytes: dbBytes.length
    }
    const mtime = new Date()
    const files: Zippable = {
      'backup-info.json': [strToU8(JSON.stringify(info, null, 2)), { level: 0, mtime }],
      'app.db': [new Uint8Array(dbBytes.buffer, dbBytes.byteOffset, dbBytes.byteLength), { level: 6, mtime }]
    }
    if (fs.existsSync(env.config)) {
      const cfg = fs.readFileSync(env.config)
      files['config.json'] = [new Uint8Array(cfg.buffer, cfg.byteOffset, cfg.byteLength), { level: 6, mtime }]
    }
    const zipped = zipSync(files)
    const name = newBackupName(destDir, tag)
    const out = path.join(destDir, name)
    const part = `${out}.part`
    fs.writeFileSync(part, zipped)
    fs.renameSync(part, out)
    return { file: out, info }
  } finally {
    rmDbFiles(tmp)
  }
}

// ── 보관 개수 정리 ──────────────────────────────────────────

function keepDailyCount(): number {
  try {
    return Math.min(60, Math.max(7, Math.round(getSettings().backup.keepDaily || 14)))
  } catch {
    return 14
  }
}

export const PREOP_KEEP = 10

function pruneKinds(kinds: BackupKindId[], keep: number, env = backupEnv()): number {
  const list = scanBackupFiles(env).filter((f) => kinds.includes(f.kind))
  let removed = 0
  for (const f of list.slice(keep)) {
    try {
      fs.rmSync(path.join(env.backupDir, f.name), { force: true })
      infoCache.delete(path.join(env.backupDir, f.name))
      removed++
    } catch (e) {
      log.warn(`오래된 백업 삭제 실패: ${f.name}`, (e as Error).message)
    }
  }
  return removed
}

function applyRetention(kind: BackupKind, env = backupEnv()): void {
  if (kind === 'daily') pruneKinds(['daily'], keepDailyCount(), env)
  else if (kind === 'preop' || kind === 'restore-before') pruneKinds(['preop', 'restore-before'], PREOP_KEEP, env)
}

/** 개인정보 보관 기간이 지난 앱 안 백업 삭제 (종류 무관). 반환: 삭제 개수 */
export function deleteBackupsOlderThan(days: number, now = Date.now(), env = backupEnv()): number {
  const limit = now - days * 86400000
  let removed = 0
  for (const f of scanBackupFiles(env)) {
    if (new Date(f.createdAt).getTime() >= limit) continue
    try {
      fs.rmSync(path.join(env.backupDir, f.name), { force: true })
      infoCache.delete(path.join(env.backupDir, f.name))
      removed++
    } catch (e) {
      log.warn(`보관 기간 지난 백업 삭제 실패: ${f.name}`, (e as Error).message)
    }
  }
  if (removed) notifyChanged('backup')
  return removed
}

export function countBackupsOlderThan(days: number, now = Date.now(), env = backupEnv()): number {
  const limit = now - days * 86400000
  return scanBackupFiles(env).filter((f) => new Date(f.createdAt).getTime() < limit).length
}

// ── 변경 표시 (종료 때 추가 백업 판단) ────────────────────────

let sessionMarker: number | null = null

/** DB 파일(app.db, -wal)의 마지막 수정 시각 */
export function dbChangeMarker(env = backupEnv()): number {
  let m = 0
  for (const f of [env.db, `${env.db}-wal`]) {
    try {
      m = Math.max(m, fs.statSync(f).mtimeMs)
    } catch {
      /* 없음 */
    }
  }
  return m
}

function markBackupDone(env = backupEnv()): void {
  sessionMarker = dbChangeMarker(env)
}

// ── 공개 함수 ───────────────────────────────────────────────

const KIND_MEMO: Record<BackupKind, string> = {
  daily: '자동 백업(매일)',
  preop: '작업 전 자동 백업',
  manual: '수동 백업',
  'restore-before': '복원 전 자동 백업'
}

/** SQLite 온라인 백업 → 무결성 검사 → zip(app.db + config.json + info.json). 보관 개수 정리 포함 */
export async function createBackup(kind: BackupKind, reason: string): Promise<BackupResult> {
  return serial(async () => {
    const env = backupEnv()
    try {
      const r = await archiveFromConnection(getDb(), kind, reason, env.backupDir, env)
      const rel = relToApp(r.file, env)
      applyRetention(kind, env)
      if (kind === 'manual' || kind === 'restore-before') {
        recordJob('BACKUP', `${KIND_MEMO[kind]}: ${reason}`, { total: 1, success: 1, file: rel })
      }
      markBackupDone(env)
      notifyChanged('backup')
      log.info(`백업 완료 (${kind}) ${rel}`)
      return { ok: true, file: rel }
    } catch (e) {
      const msg = (e as Error).message
      log.error(`백업 실패 (${kind})`, e)
      try {
        recordJob('BACKUP', `${KIND_MEMO[kind]} 실패: ${msg}`, { total: 1, failed: 1 })
      } catch {
        /* DB 문제 */
      }
      return { ok: false, error: msg }
    }
  })
}

/** 새 버전 첫 실행 — DB 구조 변환 직전 백업 (DB는 아직 열리지 않은 상태, 파일 경로로 직접 백업) */
export async function backupBeforeMigration(dbFile: string, fromVersion: number, toVersion: number): Promise<BackupResult> {
  return serial(async () => {
    const env = backupEnv()
    let src: Database.Database | null = null
    try {
      src = new Database(dbFile, { fileMustExist: true })
      const r = await archiveFromConnection(src, 'preop', `새 버전 첫 실행(DB 구조 변환 v${fromVersion}→v${toVersion})`, env.backupDir, env)
      applyRetention('preop', env)
      const rel = relToApp(r.file, env)
      log.info(`DB 구조 변환 전 백업 완료 ${rel}`)
      return { ok: true, file: rel }
    } catch (e) {
      log.error('DB 구조 변환 전 백업 실패', e)
      return { ok: false, error: (e as Error).message }
    } finally {
      try {
        src?.close()
      } catch {
        /* ignore */
      }
    }
  })
}

/** 앱 시작 때: 그날 자동 백업이 없으면 1회 */
export async function dailyBackupIfNeeded(): Promise<void> {
  if (!getSettings().backup.autoDaily) return
  const today = stampTokens().YYYYMMDD
  const has = scanBackupFiles().some((f) => f.kind === 'daily' && f.name.startsWith(`boks-mart_${today}_`))
  if (has) return
  await createBackup('daily', '앱 시작 자동 백업')
}

/** 앱 종료 때: 그날 자동 백업 이후 변경이 있으면 한 번 더 */
export async function backupOnQuitIfChanged(): Promise<void> {
  try {
    if (!getSettings().backup.autoDaily) return
    const env = backupEnv()
    let reference = sessionMarker
    if (reference === null) {
      const latest = scanBackupFiles(env)[0]
      if (latest) {
        try {
          reference = fs.statSync(path.join(env.backupDir, latest.name)).mtimeMs
        } catch {
          reference = 0
        }
      } else reference = 0
    }
    if (dbChangeMarker(env) <= reference) return
    await createBackup('daily', '앱 종료 전 변경분 백업')
  } catch (e) {
    log.error('종료 전 백업 실패', e)
  }
}

/** 앱 안 백업 목록 (최신순) */
export function listBackups(): { dirRel: string; items: BackupEntry[]; totalSize: number } {
  const env = backupEnv()
  let totalSize = 0
  const items: BackupEntry[] = []
  for (const f of scanBackupFiles(env)) {
    const abs = path.join(env.backupDir, f.name)
    try {
      const z = readBackupZipInfo(abs)
      totalSize += z.size
      items.push({
        name: f.name,
        relPath: relToApp(abs, env),
        kind: f.kind,
        createdAt: z.info?.createdAt ?? f.createdAt,
        reason: z.info?.reason ?? '',
        appVersion: z.info?.appVersion ?? null,
        schemaVersion: z.info?.schemaVersion ?? null,
        orderCount: z.info?.orderCount ?? null,
        lastOrderAt: z.info?.lastOrderAt ?? null,
        size: z.size,
        readable: !!z.info && z.hasDb
      })
    } catch {
      /* 목록 사이에 지워진 파일 */
    }
  }
  return { dirRel: relToApp(env.backupDir, env), items, totalSize }
}

/** 마지막 백업 시각 (3일 넘으면 stale) */
export function lastBackupInfo(now = Date.now()): { lastAt: string | null; stale: boolean } {
  const files = scanBackupFiles()
  if (!files.length) return { lastAt: null, stale: true }
  const lastAt = files[0].createdAt
  return { lastAt, stale: now - new Date(lastAt).getTime() > 3 * 86400000 }
}

/** 목록의 파일명 → 절대경로 (경로 조작 방지) */
export function resolveBackupFile(name: string): string {
  if (!parseBackupName(name) || name !== path.basename(name)) throw new UserError('백업 파일 이름이 올바르지 않습니다.')
  const abs = path.join(backupEnv().backupDir, name)
  if (!fs.existsSync(abs)) throw new UserError('백업 파일을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')
  return abs
}

export function deleteBackup(name: string): void {
  const abs = resolveBackupFile(name)
  fs.rmSync(abs, { force: true })
  infoCache.delete(abs)
  recordJob('BACKUP', `백업 파일 삭제: ${name}`, { total: 1, success: 1 })
  notifyChanged('backup')
}

/** 다른 위치에 백업 — 사용자가 고른 폴더에 같은 zip 저장 (앱이 관리하지 않음) */
export async function exportBackup(dirAbs: string): Promise<{ file: string }> {
  if (!dirAbs || !path.isAbsolute(dirAbs)) throw new UserError('저장할 폴더를 선택하세요.')
  let isDir = false
  try {
    isDir = fs.statSync(dirAbs).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) throw new UserError('선택한 폴더를 찾을 수 없습니다.')
  return serial(async () => {
    const env = backupEnv()
    let out: string
    try {
      out = (await archiveFromConnection(getDb(), 'export', '다른 위치에 백업', dirAbs, env)).file
    } catch (e) {
      const msg = (e as Error).message
      recordJob('BACKUP', `다른 위치에 백업 실패: ${msg}`, { total: 1, failed: 1 })
      throw new UserError(`다른 위치에 백업하지 못했습니다. 폴더에 쓸 수 있는지 확인하세요.\n(${msg})`)
    }
    updateSettings({ backup: { exportDir: relToApp(dirAbs, env), lastExportAt: nowIso() } })
    recordJob('BACKUP', `다른 위치에 백업: ${path.basename(out)}`, { total: 1, success: 1, file: out })
    markBackupDone(env)
    notifyChanged('settings', 'backup')
    return { file: out }
  })
}
