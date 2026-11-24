// 데이터 폴더 원칙(1장): 모든 데이터·캐시·작업 파일은 앱폴더 안에만 둔다.
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

export interface AppPaths {
  appDir: string
  dataDir: string
  db: string
  config: string
  backupDir: string
  logsDir: string
  cacheDir: string
  tempDir: string
  outputDir: string
}

let paths: AppPaths | null = null

/** 실행 파일 위치로 앱폴더 계산 (매 실행마다) */
export function resolveAppDir(): string {
  if (!app.isPackaged) {
    // 개발 모드: 프로젝트 안 .dev/appdir 를 앱폴더로 사용 (BOKS_APP_DIR로 덮어쓰기 가능)
    return process.env.BOKS_APP_DIR
      ? path.resolve(process.env.BOKS_APP_DIR)
      : path.resolve(app.getAppPath(), '.dev', 'appdir')
  }
  const exe = process.execPath
  if (process.platform === 'darwin') {
    // .../boks-mart/boks-mart.app/Contents/MacOS/boks-mart → .../boks-mart
    const appBundle = path.resolve(exe, '..', '..', '..')
    return path.dirname(appBundle)
  }
  return path.dirname(exe)
}

export function initPaths(): AppPaths {
  const appDir = resolveAppDir()
  const dataDir = path.join(appDir, 'data')
  paths = {
    appDir,
    dataDir,
    db: path.join(dataDir, 'app.db'),
    config: path.join(dataDir, 'config.json'),
    backupDir: path.join(dataDir, 'backup'),
    logsDir: path.join(dataDir, 'logs'),
    cacheDir: path.join(dataDir, 'cache'),
    tempDir: path.join(dataDir, 'temp'),
    outputDir: path.join(appDir, 'output')
  }
  return paths
}

export function getPaths(): AppPaths {
  if (!paths) throw new Error('앱 경로가 초기화되지 않았습니다.')
  return paths
}

/** macOS App Translocation(읽기 전용 격리 실행) 여부 */
export function isTranslocated(): boolean {
  return process.platform === 'darwin' && process.execPath.includes('/AppTranslocation/')
}

/** 앱폴더 쓰기 가능 여부 확인 + 필수 폴더 생성 */
export function ensureWritable(p: AppPaths): { ok: true } | { ok: false; error: string } {
  try {
    for (const d of [p.dataDir, p.backupDir, p.logsDir, p.cacheDir, p.tempDir, p.outputDir]) {
      fs.mkdirSync(d, { recursive: true })
    }
    const probe = path.join(p.dataDir, `.write-test-${process.pid}`)
    fs.writeFileSync(probe, 'ok')
    fs.unlinkSync(probe)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/** app.whenReady() 전에 호출 — Electron 기본 경로를 모두 앱폴더/data 아래로 */
export function redirectElectronPaths(p: AppPaths): void {
  const sub = (name: string) => {
    const d = path.join(p.cacheDir, name)
    fs.mkdirSync(d, { recursive: true })
    return d
  }
  app.setPath('userData', sub('userData'))
  app.setPath('sessionData', sub('session'))
  app.setPath('crashDumps', sub('crashDumps'))
  app.setPath('logs', p.logsDir)
  app.setPath('temp', p.tempDir)
  app.commandLine.appendSwitch('disk-cache-dir', sub('chromium'))
}

/** 앱폴더 기준 상대경로 → 절대경로 (절대경로면 그대로) */
export function fromAppRelative(rel: string): string {
  const { appDir } = getPaths()
  return path.isAbsolute(rel) ? rel : path.join(appDir, ...rel.split(/[\\/]/))
}

/** 절대경로 → 앱폴더 안이면 상대경로('/' 구분), 밖이면 절대경로 그대로 */
export function toAppRelative(abs: string): string {
  const { appDir } = getPaths()
  const rel = path.relative(appDir, abs)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return abs
  return rel.split(path.sep).join('/')
}

/** 출력 폴더 — 설정 폴더가 없으면 output/으로 되돌린다 */
export function resolveOutputDir(setting: string): { dir: string; fellBack: boolean } {
  const p = getPaths()
  const dir = fromAppRelative(setting || 'output')
  try {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return { dir, fellBack: false }
    if (!path.isAbsolute(setting)) {
      fs.mkdirSync(dir, { recursive: true })
      return { dir, fellBack: false }
    }
  } catch {
    /* fallthrough */
  }
  fs.mkdirSync(p.outputDir, { recursive: true })
  return { dir: p.outputDir, fellBack: true }
}

/** temp 폴더 안에 고유 파일 경로 */
export function tempFile(name: string): string {
  const { tempDir } = getPaths()
  fs.mkdirSync(tempDir, { recursive: true })
  return path.join(tempDir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`)
}

/** 파일명 한글 정규화(macOS NFD 대응) + 금지문자 제거 */
export function safeFileName(name: string): string {
  return name
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
}
