// 송장 도메인 IPC 등록 — 송장 만들기·송장 올리기·택배 엑셀 양식·포장 확인표·송장 변경
import path from 'node:path'
import { handle, notifyChanged, toast } from '../ipc'
import { toAppRelative } from '../appPaths'
import { refreshBadges } from '../services/status'
import { log } from '../logger'
import { bundleAllCandidates, bundlePackages, listPackages, loadReadyOrders, unbundlePackages, updatePackages } from './packages'
import { deleteTemplate, duplicateTemplate, ensurePresets, exportTemplatesForFile, importExportTemplates, listTemplates, resetPreset, saveTemplate } from './templates'
import { defaultExportPath, exportPackages, selectExportRows, withExportExt } from './exportExcel'
import { dialog } from 'electron'
import { getSettings } from '../services/config'
import { printPacking } from './packing'
import {
  deleteResultTemplate,
  duplicateResultTemplate,
  importResultTemplates,
  listResultTemplates,
  readResultInfo,
  resultTemplatesForFile,
  saveResultTemplate,
  setDefaultResultTemplate
} from './resultTemplates'
import { readSampleTemplate } from './sampleColumns'
import { openTemplateFile, saveTemplateFile } from './templateFileIo'
import { matchResultFile } from './matching'
import { dispatchUpload, getRetryJob, saveDispatchReport, saveUpload } from './upload'
import { changeTracking, getTrackingInfo, listFixQueue, markFixDone } from './tracking'

function changed(...scopes: Parameters<typeof notifyChanged>): void {
  notifyChanged(...scopes)
  try {
    refreshBadges()
  } catch (e) {
    log.warn('배지 갱신 실패', (e as Error).message)
  }
}

const OUTPUT_FALLBACK_MSG = '설정한 저장 폴더를 찾을 수 없어 앱폴더의 output 폴더에 저장했습니다. 환경설정 > 택배 엑셀 양식에서 저장 폴더를 확인하세요.'

export function register(): void {
  // ── 송장 만들기 ──
  handle('invoice:load', () => {
    const r = loadReadyOrders()
    if (r.created || r.added || r.removedCanceled || r.dissolved) changed('packages')
    return r
  })
  handle('invoice:list', (req) => listPackages(!!req?.showAll))
  handle('invoice:bundle', ({ packageNos }) => {
    const r = bundlePackages(packageNos)
    changed('packages')
    return r
  })
  handle('invoice:bundleAll', () => {
    const r = bundleAllCandidates()
    if (r.merged) changed('packages')
    return r
  })
  handle('invoice:unbundle', ({ packageNos }) => {
    const r = unbundlePackages(packageNos)
    changed('packages')
    return r
  })
  handle('invoice:update', ({ packageNos, patch }) => {
    const r = updatePackages(packageNos, patch)
    if (r.updated) changed('packages')
    return r
  })
  handle('invoice:export', async ({ packageNos, templateId, saveAs }, { win }) => {
    let target: string | null = null
    if (saveAs || getSettings().export.askSaveLocation) {
      selectExportRows(packageNos) // 저장할 포장이 없으면 위치를 묻기 전에 알린다
      const def = defaultExportPath(templateId) // 환경설정의 저장 폴더에서 시작
      const opts: Electron.SaveDialogOptions = {
        title: '택배 엑셀 저장 위치',
        defaultPath: def.abs,
        buttonLabel: '저장',
        filters: [{ name: def.fileType === 'csv' ? 'CSV 파일' : '엑셀 파일', extensions: [def.fileType] }],
        properties: ['createDirectory', 'showOverwriteConfirmation']
      }
      const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (res.canceled || !res.filePath) return { canceled: true as const }
      target = withExportExt(res.filePath, def.fileType)
    }
    const r = await exportPackages(packageNos, templateId, target)
    if (r.fellBack) toast('warn', OUTPUT_FALLBACK_MSG)
    changed('packages', 'jobs')
    return r
  })
  handle('invoice:printPacking', ({ packageNos }) => printPacking(packageNos))

  // ── 택배 엑셀 양식 ──
  handle('invoice:templates', () => listTemplates())
  handle('invoice:templateSave', (t) => {
    const r = saveTemplate(t)
    notifyChanged('settings')
    return r
  })
  handle('invoice:templateDuplicate', ({ id }) => {
    const r = duplicateTemplate(id)
    notifyChanged('settings')
    return r
  })
  handle('invoice:templateDelete', ({ id }) => {
    deleteTemplate(id)
    notifyChanged('settings')
  })
  handle('invoice:templateReset', ({ id }) => {
    const r = resetPreset(id)
    notifyChanged('settings')
    return r
  })

  handle('invoice:templateFromSample', ({ path: p }) => readSampleTemplate(p))
  handle('invoice:templateExportFile', async ({ ids }, { win }) => saveTemplateFile(win, 'export', exportTemplatesForFile(ids ?? [])))
  handle('invoice:templateImportFile', async (req, { win }) => {
    const f = await openTemplateFile(win, 'export', req?.path)
    if (!f) return { canceled: true, imported: [], skipped: [] }
    const r = importExportTemplates(f.items)
    if (r.imported.length) notifyChanged('settings')
    log.info(`택배 엑셀 양식 가져오기: ${r.imported.length}개 추가, ${r.skipped.length}개 건너뜀 (${path.basename(f.file)})`)
    return { canceled: false, ...r }
  })

  // ── 결과 파일 양식 ──
  handle('invoice:resultTemplates', (req) => listResultTemplates(req?.carrier ?? null))
  handle('invoice:resultTemplateSave', (t) => {
    const r = saveResultTemplate(t)
    notifyChanged('settings')
    return r
  })
  handle('invoice:resultTemplateDuplicate', ({ id }) => {
    const r = duplicateResultTemplate(id)
    notifyChanged('settings')
    return r
  })
  handle('invoice:resultTemplateDelete', ({ id }) => {
    deleteResultTemplate(id)
    notifyChanged('settings')
  })
  handle('invoice:resultTemplateSetDefault', ({ id, isDefault }) => {
    const r = setDefaultResultTemplate(id, isDefault !== false)
    notifyChanged('settings')
    return r
  })
  handle('invoice:resultTemplateExportFile', async ({ ids }, { win }) => saveTemplateFile(win, 'result', resultTemplatesForFile(ids ?? [])))
  handle('invoice:resultTemplateImportFile', async (req, { win }) => {
    const f = await openTemplateFile(win, 'result', req?.path)
    if (!f) return { canceled: true, imported: [], skipped: [] }
    const r = importResultTemplates(f.items)
    if (r.imported.length) notifyChanged('settings')
    log.info(`결과 파일 양식 가져오기: ${r.imported.length}개 추가, ${r.skipped.length}개 건너뜀 (${path.basename(f.file)})`)
    return { canceled: false, ...r }
  })

  // ── 송장 올리기 ──
  handle('invoice:readResult', ({ path: p, carrier, templateId }) => readResultInfo(p, carrier, templateId))
  handle('invoice:match', (req) => matchResultFile(req))
  handle('invoice:saveUpload', ({ filePath, carrier, rows }) => {
    const r = saveUpload({ name: filePath ? path.basename(filePath) : '', stored: filePath ? toAppRelative(filePath) : null }, carrier, rows)
    changed('packages', 'jobs', ...(r.fixQueued ? (['trackingFix'] as const) : []))
    return r
  })
  handle('invoice:retryJob', ({ jobId }) => getRetryJob(Number(jobId)))
  handle('invoice:dispatch', async (req) => {
    try {
      return await dispatchUpload({ ...req, fileName: req.fileName ? (path.isAbsolute(req.fileName) ? toAppRelative(req.fileName) : req.fileName) : null })
    } finally {
      changed('packages', 'orders', 'jobs')
    }
  })
  handle('invoice:saveReport', async (req) => {
    const r = await saveDispatchReport(req)
    if (r.fellBack) toast('warn', OUTPUT_FALLBACK_MSG)
    return r
  })

  // ── 송장 변경·수정 대기 ──
  handle('invoice:trackingInfo', (req) => getTrackingInfo(req ?? {}))
  handle('invoice:changeTracking', (req) => {
    const r = changeTracking(req)
    changed('packages', 'orders', 'jobs', 'trackingFix')
    return r
  })
  handle('invoice:fixList', (req) => listFixQueue(!!req?.includeDone))
  handle('invoice:fixDone', ({ ids, done }) => {
    const r = markFixDone(ids, done)
    if (r.updated) changed('trackingFix')
    return r
  })
}

/** 앱 준비 후 — 택배사 프리셋 준비 */
export async function onAppReady(): Promise<void> {
  try {
    ensurePresets()
  } catch (e) {
    log.warn('택배 엑셀 프리셋 준비 실패', (e as Error).message)
  }
}
