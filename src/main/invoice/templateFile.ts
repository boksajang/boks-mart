// 양식 파일(.json) 형식 — 택배 엑셀 양식·결과 파일 양식을 다른 PC로 옮길 때 쓰는 파일 (DB·Electron 의존 없음)
import { UserError } from '../ipc'
import { EXPORT_TEMPLATE_FILE_FORMAT, RESULT_TEMPLATE_FILE_FORMAT } from '@shared/ipc/invoice'
import { APP_NAME } from '@shared/constants'
import { charLen, cutChars } from '@shared/format'

export type TemplateFileKind = 'export' | 'result'

export const TEMPLATE_FILE_VERSION = 1
export const TEMPLATE_FILE_MAX_BYTES = 2 * 1024 * 1024
export const TEMPLATE_FILE_MAX_COUNT = 200

const FORMAT: Record<TemplateFileKind, string> = { export: EXPORT_TEMPLATE_FILE_FORMAT, result: RESULT_TEMPLATE_FILE_FORMAT }
const KIND_LABEL: Record<TemplateFileKind, string> = { export: '택배 엑셀 양식', result: '결과 파일 양식' }
const KIND_PLACE: Record<TemplateFileKind, string> = { export: '환경설정 › 택배 엑셀 양식', result: '환경설정 › 송장 올리기' }

/** 양식 목록 → 파일 내용 */
export function serializeTemplateFile(kind: TemplateFileKind, templates: unknown[]): string {
  return JSON.stringify({ format: FORMAT[kind], version: TEMPLATE_FILE_VERSION, app: APP_NAME, exportedAt: new Date().toISOString(), templates }, null, 2) + '\n'
}

/** 파일 내용 → 양식 항목 목록 (형식 검사만, 항목 검사는 각 양식 모듈이 한다) */
export function parseTemplateFile(kind: TemplateFileKind, text: string): unknown[] {
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    throw new UserError('양식 파일을 읽을 수 없습니다. JSON 형식의 양식 파일인지 확인해 주세요.')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new UserError('boks-mart 양식 파일이 아닙니다.')
  const d = data as { format?: unknown; version?: unknown; templates?: unknown }
  const other: TemplateFileKind = kind === 'export' ? 'result' : 'export'
  if (d.format === FORMAT[other]) throw new UserError(`${KIND_LABEL[other]} 파일입니다. ${KIND_PLACE[other]}에서 가져와 주세요.`)
  if (d.format !== FORMAT[kind]) throw new UserError(`${KIND_LABEL[kind]} 파일이 아닙니다. boks-mart에서 내보낸 양식 파일을 골라 주세요.`)
  if (typeof d.version !== 'number' || !Number.isInteger(d.version) || d.version < 1) throw new UserError('양식 파일의 버전 정보가 올바르지 않습니다.')
  if (d.version > TEMPLATE_FILE_VERSION) throw new UserError('더 새 버전의 앱에서 만든 양식 파일입니다. 앱을 업데이트한 뒤 가져와 주세요.')
  if (!Array.isArray(d.templates) || !d.templates.length) throw new UserError('양식 파일에 가져올 양식이 없습니다.')
  if (d.templates.length > TEMPLATE_FILE_MAX_COUNT) throw new UserError(`양식은 한 번에 ${TEMPLATE_FILE_MAX_COUNT}개까지 가져올 수 있습니다.`)
  return d.templates
}

/** 겹치지 않는 이름 — 이름 + 꼬리말(1, 2, …)을 글자수 제한 안에서 (이름 쪽을 줄임) */
function uniqueName(name: string, taken: Set<string>, maxLength: number, suffix: (i: number) => string): string {
  for (let i = 1; ; i++) {
    const tail = suffix(i)
    const n = cutChars(name, Math.max(1, maxLength - charLen(tail))) + tail
    if (!taken.has(n)) return n
  }
}

/** 가져온 양식 이름 — 겹치면 '이름 (가져옴)', '이름 (가져옴 2)' … */
export function uniqueImportName(name: string, taken: Set<string>, maxLength = 40): string {
  return taken.has(name) ? uniqueName(name, taken, maxLength, (i) => (i === 1 ? ' (가져옴)' : ` (가져옴 ${i})`)) : name
}

/** 복제한 양식 이름 — '이름 복사본', '이름 복사본 2' … */
export function copyName(name: string, taken: Set<string>, maxLength = 40): string {
  return uniqueName(name, taken, maxLength, (i) => (i === 1 ? ' 복사본' : ` 복사본 ${i}`))
}

/** 문자열 항목 읽기 */
export function str(v: unknown): string {
  return typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''
}
