// 백업 → zip → 무결성 → 복원 적용 왕복, 보관 개수, 버전 거부
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { closeDb, getDb, nowIso, openDb } from '../src/main/db'
import { SCHEMA_VERSION } from '../src/main/db/schema'
import { getSettings, invalidateSettings, updateSettings } from '../src/main/services/config'
import {
  backupBeforeMigration,
  backupOnQuitIfChanged,
  createBackup,
  dailyBackupIfNeeded,
  deleteBackupsOlderThan,
  inspectDbFile,
  lastBackupInfo,
  listBackups,
  setBackupEnvForTest,
  type BackupEnv
} from '../src/main/services/backup'
import { readZip } from '../src/main/admin/zipReader'
import { applyPendingRestore, consumeRestoreOutcome, previewRestore, requestRestore, RESTORE_MARKER } from '../src/main/admin/restore'

const ROOT = path.resolve(__dirname, '..', '.dev', 'test-output', 'admin', 'backup')

function makeEnv(name: string): BackupEnv {
  const appDir = path.join(ROOT, name)
  fs.rmSync(appDir, { recursive: true, force: true })
  const dataDir = path.join(appDir, 'data')
  const env: BackupEnv = {
    appDir,
    dataDir,
    db: path.join(dataDir, 'app.db'),
    config: path.join(dataDir, 'config.json'),
    backupDir: path.join(dataDir, 'backup'),
    tempDir: path.join(dataDir, 'temp')
  }
  for (const d of [dataDir, env.backupDir, env.tempDir]) fs.mkdirSync(d, { recursive: true })
  return env
}

function useEnv(name: string): BackupEnv {
  closeDb()
  const env = makeEnv(name)
  setBackupEnvForTest(env)
  openDb(env.db)
  invalidateSettings()
  return env
}

function addOrder(id: string, paymentAt: string): void {
  const now = nowIso()
  getDb()
    .prepare(
      `INSERT INTO product_orders(product_order_id, order_id, status, quantity, first_seen_at, synced_at, payment_at, product_name)
       VALUES (?, ?, 'PAYED', 1, ?, ?, ?, '상품')`
    )
    .run(id, `O-${id}`, now, now, paymentAt)
  getDb().prepare(`INSERT INTO order_pii(product_order_id, receiver_name, addr1) VALUES (?, '홍길동', '서울시')`).run(id)
}

const orderCount = () => (getDb().prepare(`SELECT COUNT(*) n FROM product_orders`).get() as { n: number }).n
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

afterAll(() => {
  closeDb()
  setBackupEnvForTest(null)
})

describe('admin backup', () => {
  beforeEach(() => {
    closeDb()
  })

  it('backup → zip → integrity → restore apply round trip (config kept)', async () => {
    const env = useEnv('roundtrip')
    addOrder('PO1', '2026-11-01T01:00:00.000Z')
    addOrder('PO2', '2026-11-20T01:00:00.000Z')
    updateSettings({ shipping: { fare: 3000 } })
    fs.writeFileSync(env.config, JSON.stringify({ clientId: 'backup-id' }))

    const r = await createBackup('manual', '테스트')
    expect(r.ok).toBe(true)
    expect(r.file).toMatch(/^data\/backup\/boks-mart_\d{8}_\d{6}(-\d+)?_manual\.zip$/)

    const list = listBackups()
    expect(list.items).toHaveLength(1)
    const item = list.items[0]
    expect(item).toMatchObject({ kind: 'manual', orderCount: 2, lastOrderAt: '2026-11-20T01:00:00.000Z', schemaVersion: SCHEMA_VERSION, readable: true, reason: '테스트' })
    expect(item.size).toBeGreaterThan(0)
    expect(lastBackupInfo().stale).toBe(false)

    // zip 내용 + 사본 무결성
    const zipAbs = path.join(env.backupDir, item.name)
    const z = readZip(zipAbs, ['app.db', 'config.json', 'backup-info.json'])
    expect(Object.keys(z.data).sort()).toEqual(['app.db', 'backup-info.json', 'config.json'])
    const extracted = path.join(env.tempDir, 'check.db')
    fs.writeFileSync(extracted, z.data['app.db'])
    const chk = inspectDbFile(extracted)
    expect(chk.ok).toBe(true)
    expect(chk.orderCount).toBe(2)
    fs.rmSync(extracted)
    // 임시 파일이 남지 않음
    expect(fs.readdirSync(env.tempDir).filter((f) => f.startsWith('backup-'))).toEqual([])

    // 백업 이후 변경
    getDb().prepare(`DELETE FROM product_orders WHERE product_order_id = 'PO1'`).run()
    addOrder('PO3', '2026-11-23T01:00:00.000Z')
    updateSettings({ shipping: { fare: 4000 } })
    fs.writeFileSync(env.config, JSON.stringify({ clientId: 'current-id' }))

    const pv = previewRestore({ name: item.name })
    expect(pv.compat).toBe('same')
    expect(pv.backup.orderCount).toBe(2)
    expect(pv.current.orderCount).toBe(2)
    expect(pv.hasConfig).toBe(true)

    const req = await requestRestore({ name: item.name }, false)
    expect(req.restoreBeforeFile).toMatch(/_restore-before\.zip$/)
    expect(fs.existsSync(path.join(env.dataDir, RESTORE_MARKER))).toBe(true)

    // 다시 시작했다고 가정: DB 닫고 → 교체 → 열기
    closeDb()
    const applied = applyPendingRestore(env)
    expect(applied).toEqual({ applied: true })
    expect(fs.existsSync(path.join(env.dataDir, RESTORE_MARKER))).toBe(false)
    expect(fs.existsSync(path.join(env.tempDir, 'restore-pending.zip'))).toBe(false)
    expect(fs.existsSync(`${env.db}-wal`)).toBe(false)

    openDb(env.db)
    invalidateSettings()
    const ids = (getDb().prepare(`SELECT product_order_id id FROM product_orders ORDER BY 1`).all() as { id: string }[]).map((x) => x.id)
    expect(ids).toEqual(['PO1', 'PO2'])
    // 설정 함께 복원 안 함 → 현재 환경설정·config.json 유지
    expect(getSettings().shipping.fare).toBe(4000)
    expect(JSON.parse(fs.readFileSync(env.config, 'utf8')).clientId).toBe('current-id')
    const out = consumeRestoreOutcome()
    expect(out?.ok).toBe(true)
    expect(out?.sourceName).toBe(item.name)
    expect(out?.restoreConfig).toBe(false)
    expect(consumeRestoreOutcome()).toBeNull()

    // 복원 전 백업이 목록에 있음
    expect(listBackups().items.some((x) => x.kind === 'restore-before' && x.orderCount === 2)).toBe(true)
  })

  it('restore with restoreConfig replaces config.json and settings', async () => {
    const env = useEnv('restore-config')
    addOrder('PO1', '2026-11-01T01:00:00.000Z')
    updateSettings({ shipping: { fare: 2500 } })
    fs.writeFileSync(env.config, JSON.stringify({ clientId: 'old-id' }))
    const r = await createBackup('manual', '설정 포함')
    expect(r.ok).toBe(true)
    updateSettings({ shipping: { fare: 9999 } })
    fs.writeFileSync(env.config, JSON.stringify({ clientId: 'new-id' }))

    await requestRestore({ name: path.basename(r.file!) }, true)
    closeDb()
    expect(applyPendingRestore(env).applied).toBe(true)
    openDb(env.db)
    invalidateSettings()
    expect(getSettings().shipping.fare).toBe(2500)
    expect(JSON.parse(fs.readFileSync(env.config, 'utf8')).clientId).toBe('old-id')
    expect(consumeRestoreOutcome()?.restoreConfig).toBe(true)
  })

  it('restore from external file and refuses newer schema', async () => {
    const env = useEnv('external')
    addOrder('PO1', '2026-11-01T01:00:00.000Z')
    // 앱보다 새 구조 버전으로 만든 가짜 백업
    const fake = path.join(env.appDir, 'newer.zip')
    const info = { format: 1, app: 'boks-mart', appVersion: '9.9.9', schemaVersion: SCHEMA_VERSION + 5, orderCount: 0, lastOrderAt: null, reason: 'x', kind: 'manual', createdAt: nowIso(), dbBytes: 4 }
    fs.writeFileSync(fake, zipSync({ 'backup-info.json': strToU8(JSON.stringify(info)), 'app.db': strToU8('fake') }))
    expect(previewRestore({ path: fake }).compat).toBe('newer')
    await expect(requestRestore({ path: fake }, false)).rejects.toThrow('앱을 먼저 업데이트하세요')
    expect(fs.existsSync(path.join(env.dataDir, RESTORE_MARKER))).toBe(false)

    // boks-mart 백업이 아닌 zip
    const foreign = path.join(env.appDir, 'foreign.zip')
    fs.writeFileSync(foreign, zipSync({ 'a.txt': strToU8('hello') }))
    expect(() => previewRestore({ path: foreign })).toThrow('백업 파일이 아니거나')

    // 손상된 DB가 든 백업 → 복원 전 백업은 만들지만 검증에서 거부, 예약 없음
    const broken = path.join(env.appDir, 'broken.zip')
    fs.writeFileSync(broken, zipSync({ 'backup-info.json': strToU8(JSON.stringify({ ...info, schemaVersion: SCHEMA_VERSION })), 'app.db': strToU8('not a sqlite file at all, definitely broken bytes') }))
    await expect(requestRestore({ path: broken }, false)).rejects.toThrow()
    expect(fs.existsSync(path.join(env.dataDir, RESTORE_MARKER))).toBe(false)
    expect(fs.existsSync(path.join(env.tempDir, 'restore-pending.zip'))).toBe(false)

    // 정상 외부 백업 (앱 밖 폴더에 있는 zip) 복원
    const ok = await createBackup('manual', '외부로 복사할 백업')
    const external = path.join(env.appDir, 'usb', 'copy.zip')
    fs.mkdirSync(path.dirname(external), { recursive: true })
    fs.copyFileSync(path.join(env.appDir, ok.file!), external)
    getDb().prepare(`DELETE FROM product_orders`).run()
    await requestRestore({ path: external }, false)
    closeDb()
    expect(applyPendingRestore(env).applied).toBe(true)
    openDb(env.db)
    expect(orderCount()).toBe(1)
  })

  it('pending restore with missing zip keeps current DB and records failure', async () => {
    const env = useEnv('missing-zip')
    addOrder('PO1', '2026-11-01T01:00:00.000Z')
    closeDb()
    fs.writeFileSync(path.join(env.dataDir, RESTORE_MARKER), JSON.stringify({ zipRelPath: 'data/temp/restore-pending.zip', restoreConfig: false, sourceName: 'x.zip', backupCreatedAt: null, backupAppVersion: null, backupSchemaVersion: 1, restoreBeforeFile: null, requestedAt: nowIso() }))
    const r = applyPendingRestore(env)
    expect(r.applied).toBe(false)
    expect(fs.existsSync(path.join(env.dataDir, RESTORE_MARKER))).toBe(false)
    openDb(env.db)
    expect(orderCount()).toBe(1)
    const out = consumeRestoreOutcome()
    expect(out?.ok).toBe(false)
    expect(out?.error).toBeTruthy()
  })

  it('retention: preop+restore-before keep 10, daily keep setting, old backups by age', async () => {
    const env = useEnv('retention')
    addOrder('PO1', '2026-11-01T01:00:00.000Z')
    for (let i = 0; i < 12; i++) expect((await createBackup('preop', `작업 ${i}`)).ok).toBe(true)
    let items = listBackups().items
    expect(items.filter((x) => x.kind === 'preop')).toHaveLength(10)
    // 최신 것이 남는다
    expect(items[0].reason).toBe('작업 11')

    updateSettings({ backup: { keepDaily: 7 } })
    for (let i = 0; i < 9; i++) await createBackup('daily', `매일 ${i}`)
    items = listBackups().items
    expect(items.filter((x) => x.kind === 'daily')).toHaveLength(7)

    for (let i = 0; i < 3; i++) await createBackup('manual', `수동 ${i}`)
    expect(listBackups().items.filter((x) => x.kind === 'manual')).toHaveLength(3)

    // 보관 기간보다 오래된 백업 (파일명 시각 기준)
    const someManual = listBackups().items.find((x) => x.kind === 'manual')!
    fs.renameSync(path.join(env.backupDir, someManual.name), path.join(env.backupDir, 'boks-mart_20200101_000000_manual.zip'))
    expect(deleteBackupsOlderThan(90)).toBe(1)
    expect(listBackups().items.filter((x) => x.kind === 'manual')).toHaveLength(2)
    // 목록 밖 파일은 건드리지 않음
    fs.writeFileSync(path.join(env.backupDir, 'note.txt'), 'x')
    deleteBackupsOlderThan(1, Date.now() + 10 * 86400000)
    expect(fs.existsSync(path.join(env.backupDir, 'note.txt'))).toBe(true)
    expect(listBackups().items).toHaveLength(0)
  })

  it('daily once per day, quit backup only when changed', async () => {
    useEnv('daily')
    addOrder('PO1', '2026-11-01T01:00:00.000Z')
    await dailyBackupIfNeeded()
    await dailyBackupIfNeeded()
    expect(listBackups().items.filter((x) => x.kind === 'daily')).toHaveLength(1)

    await backupOnQuitIfChanged()
    expect(listBackups().items).toHaveLength(1)

    await sleep(30)
    addOrder('PO2', '2026-11-02T01:00:00.000Z')
    await backupOnQuitIfChanged()
    const items = listBackups().items
    expect(items).toHaveLength(2)
    expect(items[0].reason).toBe('앱 종료 전 변경분 백업')
    expect(items[0].orderCount).toBe(2)

    updateSettings({ backup: { autoDaily: false } })
    await sleep(30)
    addOrder('PO3', '2026-11-03T01:00:00.000Z')
    await backupOnQuitIfChanged()
    expect(listBackups().items).toHaveLength(2)
  })

  it('backupBeforeMigration backs up a closed DB file', async () => {
    const env = useEnv('migration')
    closeDb()
    const file = path.join(env.dataDir, 'old.db')
    const d = new Database(file)
    d.exec(`CREATE TABLE product_orders (product_order_id TEXT PRIMARY KEY, payment_at TEXT, order_at TEXT); INSERT INTO product_orders VALUES ('A', '2026-01-01T00:00:00.000Z', NULL);`)
    d.pragma('user_version = 1')
    d.close()
    const r = await backupBeforeMigration(file, 1, 2)
    expect(r.ok).toBe(true)
    expect(r.file).toMatch(/_preop\.zip$/)
    openDb(env.db)
    invalidateSettings()
    const it0 = listBackups().items[0]
    expect(it0).toMatchObject({ kind: 'preop', schemaVersion: 1, orderCount: 1 })
    expect(it0.reason).toContain('DB 구조 변환')
  })
})
