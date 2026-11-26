// 양식 파일(.json) 저장·열기 — 저장/열기 창은 main에서 띄운다
import fs from 'node:fs'
import path from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import { UserError } from '../ipc'
import { resolveOutputDir } from '../appPaths'
import { safeFileName } from '@shared/format'
import { getSettings } from '../services/config'
import { log } from '../logger'
import { stampTokens } from '@shared/format'
import type { TemplateFileExportResult } from '@shared/ipc/invoice'
import { parseTemplateFile, serializeTemplateFile, TEMPLATE_FILE_MAX_BYTES, type TemplateFileKind } from './templateFile'

const KIND_FILE: Record<TemplateFileKind, string> = { export: '택배엑셀양식', result: '결과파일양식' }
const KIND_TITLE: Record<TemplateFileKind, string> = { export: '택배 엑셀 양식', result: '결과 파일 양식' }
const FILTERS = [{ name: 'boks-mart 양식 파일', extensions: ['json'] }]

function defaultDir(): string {
  try {
    return resolveOutputDir(getSettings().export.outputDir).dir
  } catch {
    return resolveOutputDir('output').dir
  }
}

/** 양식 항목을 파일로 저장 (저장 위치를 묻는다) */
export async function saveTemplateFile(win: BrowserWindow | null, kind: TemplateFileKind, items: { name: string }[]): Promise<TemplateFileExportResult> {
  const label = items.length === 1 ? items[0].name : `${items.length}개`
  const fileName = safeFileName(`${KIND_FILE[kind]}_${label}_${stampTokens().YYMMDD}.json`)
  const opts: Electron.SaveDialogOptions = { title: `${KIND_TITLE[kind]} 내보내기`, defaultPath: path.join(defaultDir(), fileName), filters: FILTERS }
  const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (res.canceled || !res.filePath) return { saved: false, count: 0 }
  const file = /\.json$/i.test(res.filePath) ? res.filePath : `${res.filePath}.json`
  try {
    fs.writeFileSync(file, serializeTemplateFile(kind, items), 'utf8')
  } catch (e) {
    throw new UserError(`양식 파일을 저장하지 못했습니다. 다른 폴더를 골라 주세요. (${(e as Error).message})`)
  }
  log.info(`${KIND_TITLE[kind]} ${items.length}개를 파일로 내보냈습니다: ${file}`)
  return { saved: true, file, count: items.length }
}

/** 양식 파일 읽기 — filePath가 없으면 열기 창을 띄운다. 취소하면 null */
export async function openTemplateFile(win: BrowserWindow | null, kind: TemplateFileKind, filePath?: string): Promise<{ file: string; items: unknown[] } | null> {
  let file = filePath
  if (!file) {
    const opts: Electron.OpenDialogOptions = { title: `${KIND_TITLE[kind]} 가져오기`, defaultPath: defaultDir(), filters: FILTERS, properties: ['openFile'] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return null
    file = res.filePaths[0]
  }
  if (!/\.json$/i.test(file)) throw new UserError('양식 파일(.json)만 가져올 수 있습니다.')
  let st: fs.Stats
  try {
    st = fs.statSync(file)
  } catch {
    throw new UserError('양식 파일을 찾을 수 없습니다.')
  }
  if (st.size > TEMPLATE_FILE_MAX_BYTES) throw new UserError('양식 파일이 너무 큽니다. boks-mart에서 내보낸 양식 파일인지 확인해 주세요.')
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (e) {
    throw new UserError(`양식 파일을 읽지 못했습니다. (${(e as Error).message})`)
  }
  return { file, items: parseTemplateFile(kind, text) }
}
