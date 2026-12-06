// 파일 저장 공통 — 저장 대화상자(기본 위치 = 환경설정 저장 폴더)와 쓰기 오류 안내
import { dialog, type BrowserWindow } from 'electron'
import path from 'node:path'
import { resolveOutputDir } from './appPaths'
import { getSettings } from './services/config'
import { UserError } from './ipc'
import { safeFileName } from '@shared/format'

/** 저장 위치 묻기. fileName은 확장자 없이 (예: '주문내역서_261206_1530'). 취소하면 null */
export async function askSavePath(
  win: BrowserWindow | null,
  o: { title: string; fileName: string; ext: string; filterName: string }
): Promise<string | null> {
  const { dir } = resolveOutputDir(getSettings().export.outputDir)
  const opts: Electron.SaveDialogOptions = {
    title: o.title,
    defaultPath: path.join(dir, safeFileName(`${o.fileName}.${o.ext}`)),
    filters: [{ name: o.filterName, extensions: [o.ext] }],
    properties: ['createDirectory', 'showOverwriteConfirmation']
  }
  const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  return res.canceled || !res.filePath ? null : res.filePath
}

const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES', 'EROFS'])

/** 파일 쓰기 — 같은 파일이 다른 프로그램에서 열려 있거나 쓸 수 없는 위치면 알아듣기 쉬운 오류로 바꾼다 */
export async function writeOrExplain(filePath: string, write: () => unknown): Promise<void> {
  try {
    await write()
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code && LOCKED.has(code)) {
      throw new UserError(`파일을 저장할 수 없습니다. 같은 파일이 다른 프로그램(엑셀·PDF 보기 등)에서 열려 있거나 쓰기 권한이 없는 위치입니다.\n(${path.basename(filePath)})`)
    }
    throw e
  }
}
