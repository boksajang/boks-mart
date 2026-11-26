import Database from 'better-sqlite3'
import fs from 'node:fs'
import { MIGRATIONS, SCHEMA_VERSION } from './schema'
import { log } from '../logger'

export type DB = Database.Database

let db: DB | null = null

export function openDb(file: string, opts: { beforeMigrate?: (from: number, to: number) => void } = {}): DB {
  const isNew = !fs.existsSync(file)
  const d = new Database(file)
  d.pragma('journal_mode = WAL')
  d.pragma('synchronous = NORMAL')
  d.pragma('foreign_keys = ON')
  d.pragma('busy_timeout = 5000')
  const cur = d.pragma('user_version', { simple: true }) as number
  if (cur > SCHEMA_VERSION) {
    d.close()
    throw new DbTooNewError(cur, SCHEMA_VERSION)
  }
  if (cur < SCHEMA_VERSION) {
    if (!isNew && cur > 0) opts.beforeMigrate?.(cur, SCHEMA_VERSION)
    migrate(d, cur)
  }
  db = d
  return d
}

export class DbTooNewError extends Error {
  constructor(
    public dbVersion: number,
    public appVersion: number
  ) {
    super(`DB 구조 버전(${dbVersion})이 앱(${appVersion})보다 새롭습니다. 앱을 먼저 업데이트하세요.`)
  }
}

function migrate(d: DB, from: number): void {
  const pending = MIGRATIONS.filter((m) => m.version > from)
  const run = d.transaction(() => {
    for (const m of pending) {
      d.exec(m.sql)
      d.pragma(`user_version = ${m.version}`)
      log.info(`DB 구조 변환 완료: v${m.version}`)
    }
  })
  run()
}

export function getDb(): DB {
  if (!db) throw new Error('DB가 열려 있지 않습니다.')
  return db
}

export function closeDb(): void {
  if (db) {
    try {
      db.pragma('wal_checkpoint(TRUNCATE)')
    } catch {
      /* ignore */
    }
    db.close()
    db = null
  }
}

/** 트랜잭션 헬퍼 */
export function tx<T>(fn: () => T): T {
  return getDb().transaction(fn)()
}

export function nowIso(): string {
  return new Date().toISOString()
}

/** SQL IN 목록 자리표시자 — '(?,?,…)' */
export const inList = (values: readonly unknown[]): string => `(${values.map(() => '?').join(',')})`

/** IN 목록이 긴 조회 — SQLite 변수 한도를 넘지 않게 500개씩 나눠 실행해 합친다. sql은 '(?,…)'를 받아 문장을 만든다 */
export function selectIn<T>(ids: readonly string[], sql: (inPh: string) => string, size = 500): T[] {
  const db = getDb()
  const out: T[] = []
  for (let i = 0; i < ids.length; i += size) {
    const part = ids.slice(i, i + size)
    out.push(...(db.prepare(sql(inList(part))).all(...part) as T[]))
  }
  return out
}
