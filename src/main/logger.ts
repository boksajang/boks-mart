// 처리 로그·오류 로그 — 앱폴더/data/logs/YYYY-MM-DD.log
import fs from 'node:fs'
import path from 'node:path'
import { getPaths } from './appPaths'
import { todayKst, fmtDateTimeSec } from '@shared/format'

type Level = 'INFO' | 'WARN' | 'ERROR'

function write(level: Level, msg: string, extra?: unknown): void {
  const line = `${fmtDateTimeSec(new Date().toISOString())} [${level}] ${msg}${
    extra !== undefined ? ' ' + safeStringify(extra) : ''
  }\n`
  if (level === 'ERROR') console.error(line.trimEnd())
  else console.log(line.trimEnd())
  try {
    const { logsDir } = getPaths()
    fs.mkdirSync(logsDir, { recursive: true })
    const file = path.join(logsDir, `${level === 'ERROR' ? 'error-' : ''}${todayKst()}.log`)
    fs.appendFileSync(file, line, 'utf8')
  } catch {
    /* 경로 초기화 전 로그는 콘솔만 */
  }
}

function safeStringify(v: unknown): string {
  if (v instanceof Error) return `${v.name}: ${v.message}${v.stack ? '\n' + v.stack : ''}`
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

export const log = {
  info: (msg: string, extra?: unknown) => write('INFO', msg, extra),
  warn: (msg: string, extra?: unknown) => write('WARN', msg, extra),
  error: (msg: string, extra?: unknown) => write('ERROR', msg, extra)
}

/** 오래된 로그 파일 정리 (기본 90일) */
export function pruneLogs(days = 90): void {
  try {
    const { logsDir } = getPaths()
    const limit = Date.now() - days * 86400000
    for (const f of fs.readdirSync(logsDir)) {
      const fp = path.join(logsDir, f)
      const st = fs.statSync(fp)
      if (st.isFile() && st.mtimeMs < limit) fs.unlinkSync(fp)
    }
  } catch {
    /* ignore */
  }
}
