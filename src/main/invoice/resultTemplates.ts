// 결과 파일 양식 (송장 올리기) — 택배사별 이름 붙인 양식 조회·저장·복제·삭제·기본 지정·파일 가져오기, 파일에 맞는 양식 고르기
import path from 'node:path'
import { getDb, nowIso } from '../db'
import { UserError } from '../ipc'
import { CARRIER_KEYS, type CarrierKey } from '@shared/constants'
import type { ResultFileInfo, ResultTemplate, ResultTemplateInput, TemplateImportSkip, TemplatePickHow } from '@shared/ipc/invoice'
import { carrierDigits, detectColumns, detectHeaderRow, readResultGrid, resolveRuleCol, type ColumnSpecs, type Detection } from './resultFile'
import { str, uniqueImportName } from './templateFile'
import { josa } from '@shared/format'

interface ResultTemplateDbRow {
  id: number
  name: string
  carrier: string
  key_col: string
  tracking_col: string
  name_col: string | null
  is_default: number
  sort_order: number
  created_at: string
  updated_at: string
}

const NAME_MAX = 40
const SPEC_MAX = 60

function toTemplate(r: ResultTemplateDbRow): ResultTemplate {
  return {
    id: r.id,
    name: r.name,
    carrier: (CARRIER_KEYS as string[]).includes(r.carrier) ? (r.carrier as CarrierKey) : 'ETC',
    keyCol: r.key_col,
    trackingCol: r.tracking_col,
    nameCol: r.name_col || null,
    isDefault: r.is_default === 1,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

const carrierRank = (c: string) => {
  const i = (CARRIER_KEYS as string[]).indexOf(c)
  return i < 0 ? 999 : i
}

export function listResultTemplates(carrier?: CarrierKey | null): ResultTemplate[] {
  const db = getDb()
  const rows = (
    carrier
      ? db.prepare(`SELECT * FROM result_templates WHERE carrier = ? ORDER BY sort_order, id`).all(carrier)
      : db.prepare(`SELECT * FROM result_templates ORDER BY sort_order, id`).all()
  ) as ResultTemplateDbRow[]
  return rows.map(toTemplate).sort((a, b) => carrierRank(a.carrier) - carrierRank(b.carrier) || a.sortOrder - b.sortOrder || a.id - b.id)
}

export function getResultTemplate(id: number): ResultTemplate | null {
  const r = getDb().prepare(`SELECT * FROM result_templates WHERE id = ?`).get(id) as ResultTemplateDbRow | undefined
  return r ? toTemplate(r) : null
}

export function getDefaultResultTemplate(carrier: CarrierKey): ResultTemplate | null {
  const r = getDb().prepare(`SELECT * FROM result_templates WHERE carrier = ? AND is_default = 1`).get(carrier) as ResultTemplateDbRow | undefined
  return r ? toTemplate(r) : null
}

// ── 검사 ──────────────────────────────────────────────────

const normSpec = (s: string) => s.normalize('NFC').replace(/[\s_\-()[\].·:]/g, '').toLowerCase()

/** 열 지정 정리 — '#03' → '#3', 앞뒤 공백 제거. 잘못되면 UserError */
function cleanSpec(v: unknown, label: string, required: boolean): string | null {
  const s = str(v).normalize('NFC').trim()
  if (!s) {
    if (required) throw new UserError(`${label} 열을 지정해 주세요.`)
    return null
  }
  if (Array.from(s).length > SPEC_MAX) throw new UserError(`${label} 열 이름은 ${SPEC_MAX}자까지 입력할 수 있습니다.`)
  const m = /^#\s*(\d+)$/.exec(s)
  if (m) {
    const n = Number(m[1])
    if (n < 1 || n > 500) throw new UserError(`${label} 열 번호는 #1 ~ #500 사이로 입력해 주세요.`)
    return `#${n}`
  }
  if (s.startsWith('#')) throw new UserError(`${label} 열은 열 제목 또는 #열번호(예: #3)로 입력해 주세요.`)
  if (!normSpec(s)) throw new UserError(`${label} 열 이름이 올바르지 않습니다.`)
  return s
}

export interface CleanResultTemplate {
  name: string
  carrier: CarrierKey
  keyCol: string
  trackingCol: string
  nameCol: string | null
}

/** 입력 검사·정리 (순수) */
export function cleanResultTemplateInput(t: Partial<Record<keyof ResultTemplateInput, unknown>>): CleanResultTemplate {
  const name = str(t.name).normalize('NFC').trim()
  if (!name) throw new UserError('양식 이름을 입력해 주세요.')
  if (Array.from(name).length > NAME_MAX) throw new UserError(`양식 이름은 ${NAME_MAX}자까지 입력할 수 있습니다.`)
  const carrier = str(t.carrier)
  if (!(CARRIER_KEYS as string[]).includes(carrier)) throw new UserError('택배사를 선택해 주세요.')
  const keyCol = cleanSpec(t.keyCol, '고유번호', true)!
  const trackingCol = cleanSpec(t.trackingCol, '송장번호', true)!
  const nameCol = cleanSpec(t.nameCol, '이름', false)
  if (normSpec(keyCol) === normSpec(trackingCol)) throw new UserError('고유번호 열과 송장번호 열은 서로 다른 열이어야 합니다.')
  if (nameCol && (normSpec(nameCol) === normSpec(keyCol) || normSpec(nameCol) === normSpec(trackingCol))) throw new UserError('이름 열은 고유번호·송장번호 열과 다른 열이어야 합니다.')
  return { name, carrier: carrier as CarrierKey, keyCol, trackingCol, nameCol }
}

function nameTaken(carrier: CarrierKey, name: string, exceptId: number | null): boolean {
  const rows = getDb().prepare(`SELECT id, name FROM result_templates WHERE carrier = ?`).all(carrier) as { id: number; name: string }[]
  return rows.some((r) => r.id !== exceptId && r.name.normalize('NFC') === name)
}

function nextSort(): number {
  return ((getDb().prepare(`SELECT COALESCE(MAX(sort_order), 0) m FROM result_templates`).get() as { m: number }).m ?? 0) + 1
}

function markDefault(id: number, carrier: CarrierKey): void {
  const db = getDb()
  db.prepare(`UPDATE result_templates SET is_default = 0 WHERE carrier = ? AND is_default = 1 AND id <> ?`).run(carrier, id)
  db.prepare(`UPDATE result_templates SET is_default = 1 WHERE id = ?`).run(id)
}

// ── 저장·복제·삭제·기본 ──────────────────────────────────

export function saveResultTemplate(input: ResultTemplateInput): ResultTemplate {
  const t = cleanResultTemplateInput(input)
  const db = getDb()
  const now = nowIso()
  const id = input.id ? Number(input.id) : null
  return db.transaction(() => {
    if (id) {
      const cur = db.prepare(`SELECT * FROM result_templates WHERE id = ?`).get(id) as ResultTemplateDbRow | undefined
      if (!cur) throw new UserError('결과 파일 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')
      if (nameTaken(t.carrier, t.name, id)) throw new UserError(`같은 택배사에 ‘${t.name}’ 양식이 이미 있습니다. 다른 이름을 입력해 주세요.`)
      const wantDefault = input.isDefault ?? (cur.is_default === 1 && cur.carrier === t.carrier)
      db.prepare(`UPDATE result_templates SET name = ?, carrier = ?, key_col = ?, tracking_col = ?, name_col = ?, is_default = 0, updated_at = ? WHERE id = ?`).run(
        t.name,
        t.carrier,
        t.keyCol,
        t.trackingCol,
        t.nameCol,
        now,
        id
      )
      if (wantDefault) markDefault(id, t.carrier)
      return getResultTemplate(id)!
    }
    if (nameTaken(t.carrier, t.name, null)) throw new UserError(`같은 택배사에 ‘${t.name}’ 양식이 이미 있습니다. 다른 이름을 입력해 주세요.`)
    const r = db
      .prepare(`INSERT INTO result_templates(name, carrier, key_col, tracking_col, name_col, is_default, sort_order, created_at, updated_at) VALUES(?, ?, ?, ?, ?, 0, ?, ?, ?)`)
      .run(t.name, t.carrier, t.keyCol, t.trackingCol, t.nameCol, nextSort(), now, now)
    const newId = Number(r.lastInsertRowid)
    if (input.isDefault) markDefault(newId, t.carrier)
    return getResultTemplate(newId)!
  })()
}

export function duplicateResultTemplate(id: number): ResultTemplate {
  const src = getResultTemplate(id)
  if (!src) throw new UserError('결과 파일 양식을 찾을 수 없습니다.')
  const taken = new Set(listResultTemplates(src.carrier).map((t) => t.name))
  const base = Array.from(src.name).slice(0, NAME_MAX - 6).join('')
  let name = `${base} 복사본`
  for (let i = 2; taken.has(name); i++) name = `${base} 복사본 ${i}`
  return saveResultTemplate({ name, carrier: src.carrier, keyCol: src.keyCol, trackingCol: src.trackingCol, nameCol: src.nameCol, isDefault: false })
}

export function deleteResultTemplate(id: number): void {
  const r = getDb().prepare(`DELETE FROM result_templates WHERE id = ?`).run(id)
  if (!r.changes) throw new UserError('결과 파일 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')
}

export function setDefaultResultTemplate(id: number, on = true): ResultTemplate {
  const t = getResultTemplate(id)
  if (!t) throw new UserError('결과 파일 양식을 찾을 수 없습니다.')
  const db = getDb()
  db.transaction(() => {
    if (on) markDefault(id, t.carrier)
    else db.prepare(`UPDATE result_templates SET is_default = 0 WHERE id = ?`).run(id)
  })()
  return getResultTemplate(id)!
}

// ── 파일 내보내기·가져오기 ────────────────────────────────

/** 파일에 넣을 항목 (id·순서 제외) */
export function resultTemplatesForFile(ids: number[]): { name: string; carrier: CarrierKey; keyCol: string; trackingCol: string; nameCol: string | null; isDefault: boolean }[] {
  const want = new Set(ids)
  const list = listResultTemplates().filter((t) => want.has(t.id))
  if (!list.length) throw new UserError('내보낼 결과 파일 양식을 골라 주세요.')
  return list.map((t) => ({ name: t.name, carrier: t.carrier, keyCol: t.keyCol, trackingCol: t.trackingCol, nameCol: t.nameCol, isDefault: t.isDefault }))
}

/**
 * 파일 항목 가져오기 — 항목마다 검사해 잘못된 것은 건너뛴다. 이름이 겹치면 '(가져옴)'을 붙인다.
 * 파일에서 기본이던 양식은 그 택배사에 기본 양식이 없을 때만 기본으로 지정한다.
 */
export function importResultTemplates(items: unknown[]): { imported: ResultTemplate[]; skipped: TemplateImportSkip[] } {
  const db = getDb()
  const imported: ResultTemplate[] = []
  const skipped: TemplateImportSkip[] = []
  db.transaction(() => {
    items.forEach((raw, i) => {
      const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
      const label = o ? str(o.name).trim() || `(이름 없음)` : '(형식 오류)'
      if (!o) {
        skipped.push({ index: i + 1, name: label, reason: '양식 항목 형식이 올바르지 않습니다.' })
        return
      }
      let t: CleanResultTemplate
      try {
        t = cleanResultTemplateInput({ name: o.name, carrier: o.carrier, keyCol: o.keyCol, trackingCol: o.trackingCol, nameCol: o.nameCol })
      } catch (e) {
        skipped.push({ index: i + 1, name: label, reason: (e as Error).message })
        return
      }
      const taken = new Set(listResultTemplates(t.carrier).map((x) => x.name))
      const name = uniqueImportName(t.name, taken, NAME_MAX)
      const makeDefault = o.isDefault === true && !getDefaultResultTemplate(t.carrier)
      imported.push(saveResultTemplate({ ...t, name, isDefault: makeDefault }))
    })
  })()
  return { imported, skipped }
}

// ── 파일에 맞는 양식 고르기 ───────────────────────────────

const isNumSpec = (s: string | null) => !!s && /^#\d+$/.test(s)

function specsOf(t: ResultTemplate): ColumnSpecs {
  return { keyCol: t.keyCol, trackingCol: t.trackingCol, nameCol: t.nameCol }
}

/** 양식의 열이 이 파일에서 모두 찾아지는지 */
export function templateFits(t: Pick<ResultTemplate, 'keyCol' | 'trackingCol' | 'nameCol'>, titles: string[], width: number): boolean {
  const specs = [t.keyCol, t.trackingCol, ...(t.nameCol ? [t.nameCol] : [])]
  const idx = specs.map((s) => resolveRuleCol(s, titles))
  if (idx.some((i) => i === null || i >= width)) return false
  return new Set(idx).size === idx.length
}

/**
 * 자동 선택 — 열이 모두 맞는 양식 중 가장 잘 맞는 것.
 * 열 제목으로 지정한 양식은 제목 행이 있는 파일에만, '#열번호'만 쓴 양식은 제목 행이 없는 파일에만 고른다.
 */
export function autoPickTemplate(templates: ResultTemplate[], rows: string[][]): ResultTemplate | null {
  const headerRow = detectHeaderRow(rows)
  const width = Math.max(0, ...rows.slice(0, 200).map((r) => r.length))
  const titles = Array.from({ length: width }, (_, i) => (headerRow >= 0 ? (rows[headerRow][i] ?? '') : ''))
  let best: ResultTemplate | null = null
  let bestScore = -1
  for (const t of templates) {
    const specs = [t.keyCol, t.trackingCol, t.nameCol].filter((s): s is string => !!s)
    const titled = specs.filter((s) => !isNumSpec(s)).length
    if (titled > 0 ? headerRow < 0 : headerRow >= 0) continue
    if (!templateFits(t, titles, width)) continue
    const score = titled * 10 + specs.length + (t.isDefault ? 1 : 0)
    if (score > bestScore) {
      best = t
      bestScore = score
    }
  }
  return best
}

export interface TemplateChoice {
  template: ResultTemplate | null
  how: TemplatePickHow | null
  note: string | null
}

/** 요청(templateId) → 적용할 양식 (순수: 양식 목록을 받는다) */
export function chooseTemplate(rows: string[][], templateId: number | null | undefined, carrierTemplates: ResultTemplate[], selected: ResultTemplate | null): TemplateChoice {
  if (templateId === null) return { template: null, how: null, note: null }
  if (templateId !== undefined) {
    if (!selected) return { template: null, how: null, note: '고른 결과 파일 양식을 찾을 수 없어 자동 감지했습니다. 양식이 삭제되었을 수 있습니다.' }
    return { template: selected, how: 'selected', note: null }
  }
  const headerRow = detectHeaderRow(rows)
  const width = Math.max(0, ...rows.slice(0, 200).map((r) => r.length))
  const titles = Array.from({ length: width }, (_, i) => (headerRow >= 0 ? (rows[headerRow][i] ?? '') : ''))
  const def = carrierTemplates.find((t) => t.isDefault) ?? null
  if (def && templateFits(def, titles, width)) return { template: def, how: 'default', note: null }
  const auto = autoPickTemplate(
    carrierTemplates.filter((t) => t.id !== def?.id),
    rows
  )
  if (auto) return { template: auto, how: 'auto', note: def ? `기본 양식 ${josa(`‘${def.name}’`, '과/와')} 이 파일의 열이 맞지 않아, 열 제목이 모두 맞는 ${josa(`‘${auto.name}’`, '을/를')} 적용했습니다.` : null }
  if (def) return { template: null, how: null, note: `기본 양식 ‘${def.name}’의 열을 이 파일에서 찾지 못해 자동 감지했습니다.` }
  return { template: null, how: null, note: null }
}

/** 결과 파일 열기 + 양식 적용 + 감지 */
export function readResultInfo(filePath: string, carrier: CarrierKey, templateId?: number | null): ResultFileInfo {
  if (!(CARRIER_KEYS as string[]).includes(carrier)) throw new UserError('택배사를 선택해 주세요.')
  const grid = readResultGrid(filePath)
  if (!grid.rows.length) throw new UserError('파일에 내용이 없습니다.')
  const digits = carrierDigits(carrier)
  const selected = typeof templateId === 'number' ? getResultTemplate(templateId) : null
  const choice = chooseTemplate(grid.rows, templateId, templateId === undefined ? listResultTemplates(carrier) : [], selected)
  const d: Detection = detectColumns(grid.rows, choice.template ? specsOf(choice.template) : null, digits)
  let note = choice.note
  if (choice.template && d.missing.length) {
    note = `‘${choice.template.name}’에 지정한 ${d.missing.join('·')} 열을 이 파일에서 찾지 못해 그 열은 자동 감지했습니다.`
  }
  const start = d.headerRow + 1
  const body = grid.rows.slice(start).filter((r) => r.some((c) => c))
  return {
    path: filePath,
    fileName: path.basename(filePath),
    sheetName: grid.sheetName,
    headerRow: d.headerRow,
    columns: d.columns,
    preview: [...(d.headerRow >= 0 ? [grid.rows[d.headerRow]] : []), ...body.slice(0, 5)],
    dataRowCount: body.length,
    detected: { trackingCol: d.trackingCol, keyCol: d.keyCol, printedAtCol: d.printedAtCol, nameCol: d.nameCol },
    detectedBy: { tracking: d.trackingBy, key: d.keyBy, name: d.nameBy },
    template: choice.template && choice.how ? { id: choice.template.id, name: choice.template.name, isDefault: choice.template.isDefault, how: choice.how } : null,
    templateNote: note,
    digitsMin: digits.digitsMin,
    digitsMax: digits.digitsMax
  }
}
