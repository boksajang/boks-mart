// config.json(연결 정보·암호화된 API 키) + DB settings(환경설정)
import { safeStorage } from 'electron'
import fs from 'node:fs'
import { getPaths } from '../appPaths'
import { getDb, nowIso } from '../db'
import { DEFAULT_SETTINGS, mergeSettings, type Settings, type StoreConnectionInfo } from '@shared/settings'
import type { DeepPartial } from '@shared/ipc'
import { log } from '../logger'

interface ConfigFile {
  clientId?: string
  /** safeStorage 암호문(base64) */
  clientSecretEnc?: string
  storeName?: string | null
  connectedAt?: string | null
  window?: { width: number; height: number; x?: number; y?: number; maximized?: boolean }
}

let configCache: ConfigFile | null = null

export function readConfig(): ConfigFile {
  if (configCache) return configCache
  try {
    configCache = JSON.parse(fs.readFileSync(getPaths().config, 'utf8')) as ConfigFile
  } catch {
    configCache = {}
  }
  return configCache
}

export function writeConfig(patch: Partial<ConfigFile>): ConfigFile {
  const next = { ...readConfig(), ...patch }
  const file = getPaths().config
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
  fs.renameSync(tmp, file)
  configCache = next
  return next
}

/** 복원 등으로 파일이 바뀐 뒤 캐시 무효화 */
export function invalidateConfig(): void {
  configCache = null
}

// ── API 키 ──────────────────────────────────────────────

export function saveCredentials(clientId: string, clientSecret: string): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('이 PC에서 운영체제 암호화 기능을 사용할 수 없어 API 키를 저장할 수 없습니다.')
  }
  const enc = safeStorage.encryptString(clientSecret.trim()).toString('base64')
  writeConfig({ clientId: clientId.trim(), clientSecretEnc: enc })
}

export function clearCredentials(): void {
  writeConfig({ clientId: '', clientSecretEnc: '', storeName: null, connectedAt: null })
}

/** 복호화된 자격 증명. 미설정이면 null, 복호화 실패면 'unreadable' */
export function getCredentials(): { clientId: string; clientSecret: string } | null | 'unreadable' {
  const c = readConfig()
  if (!c.clientId || !c.clientSecretEnc) return null
  try {
    const secret = safeStorage.decryptString(Buffer.from(c.clientSecretEnc, 'base64'))
    return { clientId: c.clientId, clientSecret: secret }
  } catch (e) {
    log.warn('API 키 복호화 실패 — 다른 PC/계정으로 옮겨진 것으로 판단', (e as Error).message)
    return 'unreadable'
  }
}

export function getStoreInfo(): StoreConnectionInfo {
  const c = readConfig()
  const cred = getCredentials()
  return {
    clientId: c.clientId ?? '',
    hasSecret: !!c.clientSecretEnc,
    secretUnreadable: cred === 'unreadable',
    storeName: c.storeName ?? null,
    connectedAt: c.connectedAt ?? null
  }
}

export function setStoreName(storeName: string | null): void {
  writeConfig({ storeName, connectedAt: nowIso() })
}

// ── 환경설정 (DB) ────────────────────────────────────────

let settingsCache: Settings | null = null

export function getSettings(): Settings {
  if (settingsCache) return settingsCache
  const row = getDb().prepare(`SELECT value FROM settings WHERE key = 'app'`).get() as { value: string } | undefined
  let stored: unknown = {}
  if (row) {
    try {
      stored = JSON.parse(row.value)
    } catch {
      stored = {}
    }
  }
  settingsCache = mergeSettings(DEFAULT_SETTINGS, stored)
  return settingsCache
}

export function updateSettings(patch: DeepPartial<Settings>): Settings {
  const next = mergeSettings(getSettings(), patch)
  getDb()
    .prepare(`INSERT INTO settings(key, value) VALUES('app', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .run(JSON.stringify(next))
  settingsCache = next
  return next
}

export function invalidateSettings(): void {
  settingsCache = null
}

/** 화면별 키-값 (표 상태 등) */
export function getKv<T>(key: string): T | null {
  const row = getDb().prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as { value: string } | undefined
  if (!row) return null
  try {
    return JSON.parse(row.value) as T
  } catch {
    return null
  }
}

export function setKv(key: string, value: unknown): void {
  getDb()
    .prepare(`INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .run(key, JSON.stringify(value))
}
