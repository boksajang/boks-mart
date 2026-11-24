// 택배 엑셀 양식 (11-1) — 프리셋 시드, 조회·저장·복제·삭제
import { getDb, nowIso } from '../db'
import { getSettings, updateSettings } from '../services/config'
import { notifyChanged, UserError } from '../ipc'
import { CARRIER_KEYS, type CarrierKey } from '@shared/constants'
import type { FareType } from '@shared/settings'
import { TEMPLATE_FIELDS, type ExportFileType, type ExportTemplate, type ExportTemplateColumn, type ExportTemplateInput, type KeyMode, type TemplateField, type TemplateImportSkip } from '@shared/ipc/invoice'
import { str, uniqueImportName } from './templateFile'

const IDENTITY_FARE_MAP: Record<FareType, string> = { 신용: '신용', 선불: '선불', 착불: '착불' }

interface PresetDef {
  name: string
  carrier: CarrierKey
  columns: ExportTemplateColumn[]
  fareTypeMap?: Record<FareType, string>
}

const c = (title: string, field: TemplateField, fixed?: string): ExportTemplateColumn => (fixed === undefined ? { title, field } : { title, field, fixed })

/** 예전 로젠 프리셋(v1) — 사용자가 고치지 않았으면 새 배치로 바꾼다 */
const LOGEN_PRESET_V1: ExportTemplateColumn[] = [
  c('고유번호', 'key'),
  c('수하인명', 'receiverName'),
  c('수하인전화', 'receiverTel'),
  c('수하인휴대폰', 'receiverMobile'),
  c('우편번호', 'zip'),
  c('주소', 'address'),
  c('물품명', 'labelName'),
  c('박스수량', 'boxQty'),
  c('운임구분', 'fareType'),
  c('운임', 'fare'),
  c('배송메시지', 'deliveryMemo')
]

/**
 * 프리셋 — 로젠은 로젠 프로그램 ‘주문등록’ 화면의 입력 항목 순서(주문등록 출력 엑셀 기준)를 따른다.
 * 고유번호(포장번호)는 로젠 ‘주문번호’ 항목으로 들어가 출력 결과 파일의 ‘주문번호’ 열로 돌아온다.
 * 나머지는 일반적인 일괄접수 배치(실제 택배사 샘플로 확인 필요)
 */
export const PRESETS: PresetDef[] = [
  {
    name: '로젠',
    carrier: 'LOGEN',
    columns: [
      c('내품수량', 'totalQty'),
      c('수하인이름', 'receiverName'),
      c('수하인주소', 'addr1'),
      c('수하인상세주소', 'addr2'),
      c('수하인전화', 'receiverTel'),
      c('수하인휴대폰', 'receiverMobile'),
      c('박스수량', 'boxQty'),
      c('택배운임', 'fare'),
      c('운임구분', 'fareType'),
      c('물품명', 'labelName'),
      c('물품옵션', 'fixed', ''),
      c('추가옵션', 'fixed', ''),
      c('배송메시지', 'deliveryMemo'),
      c('주문번호', 'key'),
      c('송하인이름', 'senderName'),
      c('송하인주소', 'senderAddress'),
      c('송하인상세주소', 'fixed', ''),
      c('송하인전화', 'senderTel'),
      c('송하인휴대폰', 'fixed', '')
    ]
  },
  {
    name: 'CJ대한통운',
    carrier: 'CJ',
    columns: [
      c('고객주문번호', 'key'),
      c('받는분성명', 'receiverName'),
      c('받는분전화번호', 'receiverMobile'),
      c('받는분기타연락처', 'receiverTel'),
      c('받는분우편번호', 'zip'),
      c('받는분주소(전체, 분할)', 'address'),
      c('품목명', 'labelName'),
      c('내품수량', 'totalQty'),
      c('박스수량', 'boxQty'),
      c('운임구분', 'fareType'),
      c('기본운임', 'fare'),
      c('배송메세지1', 'deliveryMemo')
    ]
  },
  {
    name: '롯데',
    carrier: 'LOTTE',
    columns: [
      c('주문번호', 'key'),
      c('수하인명', 'receiverName'),
      c('수하인전화번호', 'receiverTel'),
      c('수하인휴대폰번호', 'receiverMobile'),
      c('우편번호', 'zip'),
      c('수하인주소', 'address'),
      c('상품명', 'labelName'),
      c('박스수량', 'boxQty'),
      c('운임구분', 'fareType'),
      c('운임', 'fare'),
      c('배송메시지', 'deliveryMemo')
    ]
  },
  {
    name: '한진',
    carrier: 'HANJIN',
    columns: [
      c('주문번호', 'key'),
      c('받는분', 'receiverName'),
      c('전화번호', 'receiverTel'),
      c('휴대폰', 'receiverMobile'),
      c('우편번호', 'zip'),
      c('주소', 'address'),
      c('품명', 'labelName'),
      c('박스수량', 'boxQty'),
      c('운임구분', 'fareType'),
      c('운임', 'fare'),
      c('메모', 'deliveryMemo')
    ]
  },
  {
    name: '우체국',
    carrier: 'EPOST',
    columns: [
      c('주문번호', 'key'),
      c('수취인명', 'receiverName'),
      c('우편번호', 'zip'),
      c('기본주소', 'addr1'),
      c('상세주소', 'addr2'),
      c('일반전화', 'receiverTel'),
      c('휴대전화', 'receiverMobile'),
      c('물품명', 'labelName'),
      c('수량', 'boxQty'),
      c('운임구분', 'fareType'),
      c('배송메시지', 'deliveryMemo')
    ]
  }
]

interface TemplateDbRow {
  id: number
  name: string
  carrier: string
  is_preset: number
  file_type: string
  header_row: number
  key_mode: string
  key_separator: string
  columns: string
  fare_type_map: string | null
  sort_order: number
}

const FIELD_SET = new Set(TEMPLATE_FIELDS.map((f) => f.field))

function parseColumns(json: string): ExportTemplateColumn[] {
  try {
    const arr = JSON.parse(json) as unknown
    if (!Array.isArray(arr)) return []
    return arr
      .filter((x): x is ExportTemplateColumn => !!x && typeof x === 'object' && FIELD_SET.has((x as ExportTemplateColumn).field))
      .map((x) => ({ title: String(x.title ?? ''), field: x.field, ...(x.field === 'fixed' ? { fixed: String(x.fixed ?? '') } : {}) }))
  } catch {
    return []
  }
}

function parseFareMap(json: string | null): Record<FareType, string> {
  const out = { ...IDENTITY_FARE_MAP }
  if (!json) return out
  try {
    const m = JSON.parse(json) as Record<string, unknown>
    for (const k of Object.keys(out) as FareType[]) if (typeof m[k] === 'string') out[k] = m[k] as string
  } catch {
    /* 기본값 */
  }
  return out
}

function toTemplate(r: TemplateDbRow): ExportTemplate {
  const carrier = (CARRIER_KEYS as string[]).includes(r.carrier) ? (r.carrier as CarrierKey) : 'ETC'
  return {
    id: r.id,
    name: r.name,
    carrier,
    isPreset: r.is_preset === 1,
    needsSampleCheck: r.is_preset === 1 && carrier !== 'LOGEN',
    fileType: (['xlsx', 'xls', 'csv'].includes(r.file_type) ? r.file_type : 'xlsx') as ExportFileType,
    headerRow: r.header_row === 1,
    keyMode: (r.key_mode === 'productOrders' ? 'productOrders' : 'package') as KeyMode,
    keySeparator: r.key_separator || ',',
    columns: parseColumns(r.columns),
    fareTypeMap: parseFareMap(r.fare_type_map),
    sortOrder: r.sort_order
  }
}

/** 빠진 프리셋을 채우고 기본 양식을 지정한다 (처음 사용 시) */
export function ensurePresets(): void {
  const db = getDb()
  const has = db.prepare(`SELECT id FROM export_templates WHERE is_preset = 1 AND carrier = ?`)
  const ins = db.prepare(
    `INSERT INTO export_templates(name, carrier, is_preset, file_type, header_row, key_mode, key_separator, columns, fare_type_map, sort_order, created_at)
     VALUES(?, ?, 1, 'xlsx', 1, 'package', ',', ?, ?, ?, ?)`
  )
  db.transaction(() => {
    PRESETS.forEach((p, i) => {
      if (has.get(p.carrier)) return
      ins.run(p.name, p.carrier, JSON.stringify(p.columns), JSON.stringify(p.fareTypeMap ?? IDENTITY_FARE_MAP), i, nowIso())
    })
    // 로젠 프리셋 v1 → 새 배치 (열을 고치지 않은 경우만)
    const logenPreset = PRESETS.find((p) => p.carrier === 'LOGEN')!
    const v1 = JSON.stringify(LOGEN_PRESET_V1)
    for (const r of db.prepare(`SELECT id, columns FROM export_templates WHERE is_preset = 1 AND carrier = 'LOGEN'`).all() as { id: number; columns: string }[]) {
      if (JSON.stringify(parseColumns(r.columns)) === v1) db.prepare(`UPDATE export_templates SET columns = ? WHERE id = ?`).run(JSON.stringify(logenPreset.columns), r.id)
    }
  })()
  const cur = getSettings().export.defaultTemplateId
  const exists = cur !== null && !!db.prepare(`SELECT 1 FROM export_templates WHERE id = ?`).get(cur)
  if (!exists) {
    const logen = has.get('LOGEN') as { id: number } | undefined
    if (logen) {
      updateSettings({ export: { defaultTemplateId: logen.id } })
      notifyChanged('settings')
    }
  }
}

export function listTemplates(): ExportTemplate[] {
  ensurePresets()
  const rows = getDb().prepare(`SELECT * FROM export_templates ORDER BY is_preset DESC, sort_order, id`).all() as TemplateDbRow[]
  return rows.map(toTemplate)
}

export function getTemplate(id: number | null | undefined): ExportTemplate {
  ensurePresets()
  const db = getDb()
  const want = id ?? getSettings().export.defaultTemplateId
  let row = want !== null && want !== undefined ? (db.prepare(`SELECT * FROM export_templates WHERE id = ?`).get(want) as TemplateDbRow | undefined) : undefined
  if (!row) row = db.prepare(`SELECT * FROM export_templates ORDER BY is_preset DESC, sort_order, id LIMIT 1`).get() as TemplateDbRow | undefined
  if (!row) throw new UserError('택배 엑셀 양식이 없습니다. 환경설정 > 택배 엑셀 양식을 확인하세요.')
  return toTemplate(row)
}

function validate(t: ExportTemplateInput): void {
  if (!t.name?.trim()) throw new UserError('양식 이름을 입력하세요.')
  if (Array.from(t.name.trim()).length > 40) throw new UserError('양식 이름은 40자까지 입력할 수 있습니다.')
  if (!(CARRIER_KEYS as string[]).includes(t.carrier)) throw new UserError('택배사를 선택하세요.')
  if (!['xlsx', 'xls', 'csv'].includes(t.fileType)) throw new UserError('파일 형식은 xlsx·xls·csv 중 하나입니다.')
  if (!t.columns?.length) throw new UserError('열을 하나 이상 추가하세요.')
  if (t.columns.length > 100) throw new UserError('열은 100개까지 만들 수 있습니다.')
  for (const col of t.columns) {
    if (!FIELD_SET.has(col.field)) throw new UserError('알 수 없는 항목이 있습니다.')
  }
  if (t.keyMode === 'productOrders' && !t.keySeparator) throw new UserError('상품주문번호 구분자를 입력하세요.')
}

export function saveTemplate(t: ExportTemplateInput): ExportTemplate {
  ensurePresets()
  validate(t)
  const db = getDb()
  const columns = JSON.stringify(t.columns.map((col) => ({ title: col.title.trim(), field: col.field, ...(col.field === 'fixed' ? { fixed: col.fixed ?? '' } : {}) })))
  const fareMap = JSON.stringify({ ...IDENTITY_FARE_MAP, ...(t.fareTypeMap ?? {}) })
  const sep = t.keySeparator || ','
  if (t.id) {
    const r = db
      .prepare(
        `UPDATE export_templates SET name = ?, carrier = ?, file_type = ?, header_row = ?, key_mode = ?, key_separator = ?, columns = ?, fare_type_map = ? WHERE id = ?`
      )
      .run(t.name.trim(), t.carrier, t.fileType, t.headerRow ? 1 : 0, t.keyMode, sep, columns, fareMap, t.id)
    if (!r.changes) throw new UserError('양식을 찾을 수 없습니다.')
    return getTemplate(t.id)
  }
  const max = (db.prepare(`SELECT COALESCE(MAX(sort_order), 0) m FROM export_templates`).get() as { m: number }).m
  const r = db
    .prepare(
      `INSERT INTO export_templates(name, carrier, is_preset, file_type, header_row, key_mode, key_separator, columns, fare_type_map, sort_order, created_at)
       VALUES(?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(t.name.trim(), t.carrier, t.fileType, t.headerRow ? 1 : 0, t.keyMode, sep, columns, fareMap, max + 1, nowIso())
  return getTemplate(Number(r.lastInsertRowid))
}

export function duplicateTemplate(id: number): ExportTemplate {
  const src = getTemplate(id)
  if (src.id !== id) throw new UserError('양식을 찾을 수 없습니다.')
  const names = new Set(listTemplates().map((t) => t.name))
  let name = `${src.name} 복사본`
  for (let i = 2; names.has(name); i++) name = `${src.name} 복사본 ${i}`
  return saveTemplate({ name, carrier: src.carrier, fileType: src.fileType, headerRow: src.headerRow, keyMode: src.keyMode, keySeparator: src.keySeparator, columns: src.columns, fareTypeMap: src.fareTypeMap })
}

export function deleteTemplate(id: number): void {
  const db = getDb()
  const row = db.prepare(`SELECT is_preset FROM export_templates WHERE id = ?`).get(id) as { is_preset: number } | undefined
  if (!row) throw new UserError('양식을 찾을 수 없습니다.')
  if (row.is_preset === 1) throw new UserError('택배사 프리셋은 삭제할 수 없습니다. 복제해서 고쳐 쓰세요.')
  db.prepare(`DELETE FROM export_templates WHERE id = ?`).run(id)
  if (getSettings().export.defaultTemplateId === id) {
    updateSettings({ export: { defaultTemplateId: null } })
    ensurePresets()
    notifyChanged('settings')
  }
}

/** 프리셋을 처음 값으로 되돌리기 */
export function resetPreset(id: number): ExportTemplate {
  const t = getTemplate(id)
  if (t.id !== id || !t.isPreset) throw new UserError('택배사 프리셋만 기본값으로 되돌릴 수 있습니다.')
  const p = PRESETS.find((x) => x.carrier === t.carrier)
  if (!p) throw new UserError('프리셋 기본값을 찾을 수 없습니다.')
  getDb()
    .prepare(`UPDATE export_templates SET name = ?, file_type = 'xlsx', header_row = 1, key_mode = 'package', key_separator = ',', columns = ?, fare_type_map = ? WHERE id = ?`)
    .run(p.name, JSON.stringify(p.columns), JSON.stringify(p.fareTypeMap ?? IDENTITY_FARE_MAP), id)
  return getTemplate(id)
}

// ── 양식 파일 내보내기·가져오기 ──────────────────────────

/** 파일에 넣을 항목 (id·프리셋 여부·순서 제외) */
export function exportTemplatesForFile(ids: number[]): Omit<ExportTemplate, 'id' | 'isPreset' | 'needsSampleCheck' | 'sortOrder'>[] {
  const want = new Set(ids)
  const list = listTemplates().filter((t) => want.has(t.id))
  if (!list.length) throw new UserError('내보낼 택배 엑셀 양식을 골라 주세요.')
  return list.map((t) => ({ name: t.name, carrier: t.carrier, fileType: t.fileType, headerRow: t.headerRow, keyMode: t.keyMode, keySeparator: t.keySeparator, columns: t.columns, fareTypeMap: t.fareTypeMap }))
}

/** 파일 항목 하나 → 저장 입력 (잘못되면 UserError) */
export function cleanImportedTemplate(raw: unknown): ExportTemplateInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new UserError('양식 항목 형식이 올바르지 않습니다.')
  const o = raw as Record<string, unknown>
  const name = str(o.name).normalize('NFC').trim()
  if (!name) throw new UserError('양식 이름이 없습니다.')
  if (Array.from(name).length > 40) throw new UserError('양식 이름은 40자까지 쓸 수 있습니다.')
  const carrier = str(o.carrier)
  if (!(CARRIER_KEYS as string[]).includes(carrier)) throw new UserError(`택배사(${carrier || '빈 값'})가 올바르지 않습니다.`)
  const fileType = str(o.fileType) || 'xlsx'
  if (!['xlsx', 'xls', 'csv'].includes(fileType)) throw new UserError(`파일 형식(${fileType})이 올바르지 않습니다.`)
  const keyMode = str(o.keyMode) || 'package'
  if (keyMode !== 'package' && keyMode !== 'productOrders') throw new UserError(`고유번호 방식(${keyMode})이 올바르지 않습니다.`)
  if (!Array.isArray(o.columns) || !o.columns.length) throw new UserError('열이 없습니다.')
  if (o.columns.length > 100) throw new UserError('열이 100개를 넘습니다.')
  const columns: ExportTemplateColumn[] = o.columns.map((c, i) => {
    if (!c || typeof c !== 'object') throw new UserError(`${i + 1}번 열 형식이 올바르지 않습니다.`)
    const col = c as Record<string, unknown>
    const field = str(col.field) as TemplateField
    if (!FIELD_SET.has(field)) throw new UserError(`${i + 1}번 열의 항목(${str(col.field) || '빈 값'})을 알 수 없습니다.`)
    const title = str(col.title).slice(0, 100)
    return field === 'fixed' ? { title, field, fixed: str(col.fixed).slice(0, 200) } : { title, field }
  })
  const fm = o.fareTypeMap && typeof o.fareTypeMap === 'object' ? (o.fareTypeMap as Record<string, unknown>) : {}
  const fareTypeMap = { ...IDENTITY_FARE_MAP }
  for (const k of Object.keys(fareTypeMap) as FareType[]) if (typeof fm[k] === 'string') fareTypeMap[k] = (fm[k] as string).slice(0, 10)
  const keySeparator = (str(o.keySeparator) || ',').slice(0, 3)
  const input: ExportTemplateInput = { name, carrier: carrier as CarrierKey, fileType: fileType as ExportFileType, headerRow: o.headerRow !== false, keyMode: keyMode as KeyMode, keySeparator, columns, fareTypeMap }
  validate(input)
  return input
}

/** 파일 항목 가져오기 — 모두 사용자 양식(프리셋 아님)으로 추가. 이름이 겹치면 '(가져옴)'을 붙인다 */
export function importExportTemplates(items: unknown[]): { imported: ExportTemplate[]; skipped: TemplateImportSkip[] } {
  ensurePresets()
  const imported: ExportTemplate[] = []
  const skipped: TemplateImportSkip[] = []
  getDb().transaction(() => {
    items.forEach((raw, i) => {
      const label = raw && typeof raw === 'object' ? str((raw as Record<string, unknown>).name).trim() || '(이름 없음)' : '(형식 오류)'
      let t: ExportTemplateInput
      try {
        t = cleanImportedTemplate(raw)
      } catch (e) {
        skipped.push({ index: i + 1, name: label, reason: (e as Error).message })
        return
      }
      const taken = new Set(listTemplates().map((x) => x.name))
      imported.push(saveTemplate({ ...t, name: uniqueImportName(t.name, taken) }))
    })
  })()
  return { imported, skipped }
}
