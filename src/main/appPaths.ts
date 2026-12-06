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

/**
 * macOS: boks-mart.app이 전용 폴더가 아닌 공용 폴더(응용 프로그램·다운로드·데스크탑·문서·홈)에 바로 있는지.
 * 그대로 실행하면 data/·output/이 그 공용 폴더에 생기므로 막는다 (앱 데이터는 앱이 든 전용 폴더 안에만).
 */
export function isMacSharedFolder(appDir: string, home = app.getPath('home')): boolean {
  if (process.platform !== 'darwin') return false
  const shared = ['/Applications', '/Users/Shared', home, ...['Applications', 'Downloads', 'Desktop', 'Documents'].map((d) => path.join(home, d))]
  const dir = path.resolve(appDir)
  return shared.some((s) => path.resolve(s) === dir)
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

/** 앱폴더 기준 상대경로 → 절대경로 (절대경로면 그대로). appDir를 주면 그 폴더 기준 (백업·복원 단위 테스트용) */
export function fromAppRelative(rel: string, appDir = getPaths().appDir): string {
  return path.isAbsolute(rel) ? rel : path.join(appDir, ...rel.split(/[\\/]/))
}

/** 절대경로 → 앱폴더 안이면 상대경로('/' 구분), 밖이면(다른 드라이브·네트워크 경로 포함) 절대경로 그대로 */
export function toAppRelative(abs: string, appDir = getPaths().appDir): string {
  const rel = path.relative(appDir, abs)
  if (!rel) return '.' // 앱폴더 자신 — 폴더를 옮겨도 따라가도록 상대경로로
  if (rel.startsWith('..') || path.isAbsolute(rel)) return abs
  return rel.split(path.sep).join('/')
}

/** 폴더가 없을 때만 만든다 — 드라이브 맨 위(E:\)·공유 폴더 맨 위는 있어도 mkdirSync(recursive)가 EPERM을 낸다 */
export function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
}

/** 출력 폴더 — 설정 폴더가 없으면 output/으로 되돌린다 */
export function resolveOutputDir(setting: string): { dir: string; fellBack: boolean } {
  const p = getPaths()
  const dir = fromAppRelative(setting || 'output')
  try {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return { dir, fellBack: false }
    // 다른 OS에서 만든 절대경로(예: 맥에서 복원한 'D:\출력')는 새로 만들지 않고 output/으로 되돌린다
    if (!path.isAbsolute(setting) && !path.win32.isAbsolute(setting)) {
      fs.mkdirSync(dir, { recursive: true })
      return { dir, fellBack: false }
    }
  } catch {
    /* fallthrough */
  }
  fs.mkdirSync(p.outputDir, { recursive: true })
  return { dir: p.outputDir, fellBack: true }
}

