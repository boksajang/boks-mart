// 송장정보 등록 저장·발송처리·발송 결과 리포트 (6장, 11-4)
import ExcelJS from 'exceljs'
import fs from 'node:fs'
import path from 'node:path'
import { getDb, nowIso, tx } from '../db'
import { getSettings } from '../services/config'
import { addJobItems, finishJob, startJob } from '../services/jobs'
import { resolveOutputDir, toAppRelative } from '../appPaths'
import { UserError } from '../ipc'
import { writeOrExplain } from '../saveFile'
import { dispatchGroups, type DispatchGroupInput } from '../naver/actions'
import { APP_NAME, carrierLabel, isCarrierKey, isValidTracking, normTracking, type CarrierKey } from '@shared/constants'
import { fmtDateTime, josa, stampTokens } from '@shared/format'
import {
  MATCH_VERDICT_LABEL,
  type DispatchGroupView,
  type DispatchReportRequest,
  type DispatchRequest,
  type DispatchView,
  type RetryJobInfo,
  type UploadSaveResult,
  type UploadSaveRow
} from '@shared/ipc/invoice'
import { getPackageRows } from './packages'
import { applyTrackingChangeAfterDispatch, recordTrackings } from './tracking'
import { carrierDigits, digitsOnly } from './resultFile'
import { uniquePath } from './exportExcel'

/** 결과 파일의 송장번호 저장 (사용/추가 박스/폐기) + 송장 변경 반영 + 처리 내역(UPLOAD) */
export function saveUpload(file: { name: string; stored: string | null }, carrier: CarrierKey, rows: UploadSaveRow[]): UploadSaveResult {
  if (!isCarrierKey(carrier)) throw new UserError('택배사를 선택하세요.')
  const targets = rows.filter((r) => r.packageNo && r.trackings.some((t) => t.no))
  const carrierOf = (r: UploadSaveRow): CarrierKey => (isCarrierKey(r.carrier) ? r.carrier : carrier)
  const carriers = [...new Set(targets.map(carrierOf))]
  const fileRel = file.stored
  const fileName = file.name
  const changes = targets.filter((r) => r.verdict === 'change' && r.applyChange)
  const trackingCount = targets.reduce((a, r) => a + r.trackings.filter((t) => t.no).length, 0)
  const jobId = startJob('UPLOAD', {
    total: 0,
    totalPackages: targets.length,
    file: fileRel,
    memo: `${carriersText(carriers.length ? carriers : [carrier])} 결과 파일 ${fileName}: 포장 ${targets.length}건, 송장 ${trackingCount}개${changes.length ? `, 송장 변경 ${changes.length}건` : ''}`,
    meta: { carrier: carriers.length === 1 ? carriers[0] : carrier, carriers, fileName }
  })
  let fixQueued = 0
  let saved = 0
  const items: Parameters<typeof addJobItems>[1] = []
  tx(() => {
    for (const r of targets) {
      const pkg = getPackageRows([r.packageNo])[0]
      if (!pkg) continue
      const carrier = carrierOf(r)
      const isChange = r.verdict === 'change'
      const use = r.trackings.find((t) => t.role === 'use')
      if (isChange) {
        // 발송완료 포장: 새 번호는 반영할 때만 'use', 아니면 모두 폐기로 기록
        const list = r.trackings.map((t) => ({ no: t.no, role: r.applyChange && t === use ? ('use' as const) : t.role === 'use' ? ('discard' as const) : t.role, source: 'file' as const, seq: t.seq, printedAt: t.printedAt }))
        const others = list.filter((t) => t.role !== 'use')
        saved += recordTrackings(r.packageNo, carrier, others, jobId)
        if (r.applyChange && use) {
          fixQueued += applyTrackingChangeAfterDispatch(r.packageNo, digitsOnly(use.no), 'file', jobId, `결과 파일 ${fileName}`)
          saved++
        }
      } else if (r.verdict === 'dispatched') {
        // 이미 발송 — 기존 사용 번호는 그대로, 나머지만 기록
        const cur = pkg.trackingNo
        saved += recordTrackings(
          r.packageNo,
          carrier,
          r.trackings.filter((t) => t.no && t.no !== cur).map((t) => ({ no: t.no, role: 'discard' as const, source: 'file' as const, seq: t.seq, printedAt: t.printedAt })),
          jobId
        )
      } else {
        saved += recordTrackings(
          r.packageNo,
          carrier,
          r.trackings.map((t) => ({ no: t.no, role: t.role, source: 'file' as const, seq: t.seq, printedAt: t.printedAt })),
          jobId
        )
        getDb().prepare(`UPDATE packages SET carrier = ? WHERE package_no = ? AND status NOT IN ('dispatched','partial')`).run(carrier, r.packageNo)
      }
      for (const po of pkg.productOrderIds) {
        items.push({
          productOrderId: po,
          packageNo: r.packageNo,
          trackingNo: use?.no ?? null,
          result: r.verdict === 'cancel' || r.verdict === 'dispatched' || (isChange && !r.applyChange) ? 'excluded' : 'success',
          message: MATCH_VERDICT_LABEL[r.verdict]
        })
      }
    }
  })
  addJobItems(jobId, items)
  finishJob(jobId, { total: items.length })
  return { jobId, packages: targets.length, trackings: saved, changes: changes.length, fixQueued }
}

/** 택배사 이름 나열 — 1곳이면 이름, 여러 곳이면 '로젠택배 외 2곳' */
export function carriersText(keys: CarrierKey[]): string {
  const u = [...new Set(keys)]
  if (!u.length) return ''
  return u.length === 1 ? carrierLabel(u[0]) : `${carrierLabel(u[0])} 외 ${u.length - 1}곳`
}

function lineDisplay(display: string, option: string | null): string {
  return [display, option].filter((x) => x && x.trim()).join(' ')
}

/** 발송처리 — 네이버 담당 모듈의 dispatchGroups 호출 후 화면용 결과로 변환 */
export async function dispatchUpload(req: DispatchRequest): Promise<DispatchView> {
  if (!isCarrierKey(req.carrier)) throw new UserError('택배사를 선택하세요.')
  if (!req.groups?.length) throw new UserError('발송처리할 포장을 선택하세요.')
  const pkgs = new Map(getPackageRows([...new Set(req.groups.map((g) => g.packageNo))]).map((r) => [r.packageNo, r]))
  const inputs: DispatchGroupInput[] = []
  for (const g of req.groups) {
    const p = pkgs.get(g.packageNo)
    if (!p) throw new UserError(`포장 ${josa(g.packageNo, '을/를')} 찾을 수 없습니다.`)
    if (g.carrier !== undefined && !isCarrierKey(g.carrier)) throw new UserError(`포장 ${g.packageNo}의 택배사를 알 수 없습니다.`)
    const carrier = g.carrier ?? req.carrier
    const rule = carrierDigits(carrier)
    const no = normTracking(g.trackingNo, rule)
    if (!isValidTracking(no, rule)) throw new UserError(`포장 ${g.packageNo}의 송장번호가 올바르지 않습니다.`)
    const allowed = new Set(p.productOrderIds)
    const ids = (g.productOrderIds?.length ? g.productOrderIds.filter((x) => allowed.has(x)) : p.productOrderIds).filter(Boolean)
    if (!ids.length) continue
    inputs.push({ packageNo: g.packageNo, productOrderIds: ids, carrier, trackingNo: no })
  }
  if (!inputs.length) throw new UserError('발송처리할 상품주문이 없습니다.')

  const outcome = await dispatchGroups(inputs, { retryOf: req.retryOf ?? null, fileName: req.fileName ?? null })

  const db = getDb()
  const extraSt = db.prepare(`SELECT tracking_no FROM tracking_numbers WHERE package_no = ? AND role = 'extra' ORDER BY COALESCE(file_seq, id)`)
  const fresh = new Map(getPackageRows([...new Set(outcome.groups.map((g) => g.packageNo))]).map((r) => [r.packageNo, r]))
  const carrierByPkg = new Map(inputs.map((x) => [x.packageNo, x.carrier]))
  const groups: DispatchGroupView[] = outcome.groups.map((g) => {
    const p = fresh.get(g.packageNo) ?? pkgs.get(g.packageNo)
    const lines = new Map((p?.lines ?? []).map((l) => [l.productOrderId, l]))
    return {
      packageNo: g.packageNo,
      carrier: carrierByPkg.get(g.packageNo) ?? req.carrier,
      trackingNo: g.trackingNo,
      extraTrackings: (extraSt.all(g.packageNo) as { tracking_no: string }[]).map((x) => x.tracking_no),
      result: g.result,
      reason: g.reason ?? '',
      receiverName: p?.receiverName ?? '',
      orderIds: p?.orderIds ?? [],
      items: g.items.map((it) => {
        const l = lines.get(it.productOrderId)
        return {
          productOrderId: it.productOrderId,
          orderId: l?.orderId ?? '',
          display: l ? lineDisplay(l.display, l.option) + ` ×${l.quantity}` : '',
          result: it.result,
          code: it.code,
          message: it.message
        }
      })
    }
  })
  return { jobId: outcome.jobId, processedAt: nowIso(), carrier: req.carrier, excludedOnRecheck: outcome.excludedOnRecheck, groups }
}

const RESULT_LABEL = { success: '성공', fail: '실패', excluded: '제외' } as const
const RESULT_ORDER = { fail: 0, excluded: 1, success: 2 } as const

interface ReportLine {
  result: 'success' | 'fail' | 'excluded'
  packageNo: string
  carrier: string
  orderId: string
  productOrderId: string
  receiver: string
  display: string
  tracking: string
  extra: string
  reason: string
}

export function buildReportLines(req: DispatchReportRequest): ReportLine[] {
  const lines: ReportLine[] = []
  for (const g of req.view.groups) {
    for (const it of g.items) {
      lines.push({
        result: it.result,
        packageNo: g.packageNo,
        carrier: carrierLabel(g.carrier ?? req.view.carrier),
        orderId: it.orderId,
        productOrderId: it.productOrderId,
        receiver: g.receiverName,
        display: it.display,
        tracking: it.result === 'success' ? g.trackingNo : '',
        extra: g.extraTrackings.join(', '),
        reason: [it.code, it.message || (it.result !== 'success' ? g.reason : '')].filter(Boolean).join(' ')
      })
    }
  }
  const excludedNos = req.excluded.filter((x) => x.packageNo).map((x) => x.packageNo!)
  const pkgs = new Map(getPackageRows([...new Set(excludedNos)]).map((r) => [r.packageNo, r]))
  for (const x of req.excluded) {
    const p = x.packageNo ? pkgs.get(x.packageNo) : null
    const reason = `${MATCH_VERDICT_LABEL[x.verdict]}${x.reason ? ` — ${x.reason}` : ''}`
    if (p && p.lines.length) {
      for (const l of p.lines) {
        lines.push({ result: 'excluded', packageNo: p.packageNo, carrier: '', orderId: l.orderId, productOrderId: l.productOrderId, receiver: p.receiverName, display: `${lineDisplay(l.display, l.option)} ×${l.quantity}`, tracking: '', extra: x.trackings.join(', '), reason })
      }
    } else {
      lines.push({ result: 'excluded', packageNo: x.packageNo ?? x.rawKey, carrier: '', orderId: '', productOrderId: '', receiver: '', display: '', tracking: '', extra: x.trackings.join(', '), reason })
    }
  }
  return lines.sort((a, b) => RESULT_ORDER[a.result] - RESULT_ORDER[b.result] || a.packageNo.localeCompare(b.packageNo))
}

/** 발송 결과 리포트 xlsx — 요약 + 건별 표 (실패 → 제외 → 성공) */
export async function writeReportXlsx(req: DispatchReportRequest, filePath: string): Promise<void> {
  const lines = buildReportLines(req)
  const pkgCount = (r: ReportLine['result'] | null) => new Set(lines.filter((l) => r === null || l.result === r).map((l) => l.packageNo)).size
  const poCount = (r: ReportLine['result'] | null) => lines.filter((l) => (r === null || l.result === r) && l.productOrderId).length

  const wb = new ExcelJS.Workbook()
  wb.creator = APP_NAME
  const ws = wb.addWorksheet('발송결과')
  ws.columns = [{ width: 10 }, { width: 14 }, { width: 18 }, { width: 20 }, { width: 12 }, { width: 36 }, { width: 16 }, { width: 18 }, { width: 22 }, { width: 50 }]
  ws.addRow(['발송 결과 리포트']).font = { bold: true, size: 14 }
  ws.addRow(['처리 일시', fmtDateTime(req.view.processedAt)])
  ws.addRow(['택배사', carriersText(req.view.groups.map((g) => g.carrier ?? req.view.carrier)) || carrierLabel(req.view.carrier)])
  ws.addRow(['구분', '대상', '성공', '실패', '제외'])
  ws.addRow(['포장 기준', pkgCount(null), pkgCount('success'), pkgCount('fail'), pkgCount('excluded')])
  ws.addRow(['상품주문 기준', poCount(null), poCount('success'), poCount('fail'), poCount('excluded')])
  if (req.view.excludedOnRecheck) ws.addRow(['재확인 중 제외', `${req.view.excludedOnRecheck}건`])
  for (let r = 2; r <= ws.rowCount; r++) ws.getRow(r).getCell(1).font = { bold: true }
  ws.getRow(4).font = { bold: true }
  ws.addRow([])
  const head = ws.addRow(['결과', '포장번호', '주문번호', '상품주문번호', '수취인', '표시명·옵션', '택배사', '적용 송장번호', '추가 송장번호', '사유'])
  head.font = { bold: true }
  head.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EBEF' } }
  })
  for (const l of lines) {
    const row = ws.addRow([RESULT_LABEL[l.result], l.packageNo, l.orderId, l.productOrderId, l.receiver, l.display, l.carrier, l.tracking, l.extra, l.reason])
    for (const i of [2, 3, 4, 8, 9]) row.getCell(i).numFmt = '@'
    if (l.result === 'fail') row.getCell(1).font = { bold: true, color: { argb: 'FFC12F37' } }
    else if (l.result === 'excluded') row.getCell(1).font = { color: { argb: 'FFA35F00' } }
  }
  await wb.xlsx.writeFile(filePath)
}

export async function saveDispatchReport(req: DispatchReportRequest): Promise<{ file: string; fileName: string; fellBack: boolean }> {
  if (!req?.view?.groups) throw new UserError('저장할 발송 결과가 없습니다.')
  const { dir, fellBack } = resolveOutputDir(getSettings().export.outputDir)
  const t = stampTokens(new Date(req.view.processedAt))
  const abs = uniquePath(dir, `발송결과_${t.YYMMDD}_${t.HHmm}`, 'xlsx')
  await writeOrExplain(abs, () => writeReportXlsx(req, abs))
  if (!fs.existsSync(abs)) throw new UserError('리포트 파일을 저장하지 못했습니다.')
  return { file: toAppRelative(abs), fileName: path.basename(abs), fellBack }
}

/** 처리 내역의 발송처리 작업 → 실패한 포장 목록 (처리 내역에서 '다시 시도'로 넘어온 경우) */
export function getRetryJob(jobId: number): RetryJobInfo {
  const db = getDb()
  const job = db.prepare(`SELECT job_id, type, started_at, file, meta FROM jobs WHERE job_id = ?`).get(jobId) as
    | { job_id: number; type: string; started_at: string; file: string | null; meta: string | null }
    | undefined
  if (!job || job.type !== 'DISPATCH') throw new UserError('발송처리 작업을 찾을 수 없습니다.')
  let meta: { groups?: { packageNo: string; carrier: string; trackingNo: string; productOrderIds: string[] }[] } = {}
  try {
    meta = job.meta ? JSON.parse(job.meta) : {}
  } catch {
    meta = {}
  }
  const metaGroups = meta.groups ?? []
  const failed = db.prepare(`SELECT product_order_id, package_no, tracking_no, error_code, message FROM job_items WHERE job_id = ? AND result = 'fail'`).all(jobId) as {
    product_order_id: string | null
    package_no: string | null
    tracking_no: string | null
    error_code: string | null
    message: string | null
  }[]
  const failedSet = new Set(failed.map((f) => f.product_order_id).filter(Boolean) as string[])
  // 이미 발송된 상품주문은 다시 보내지 않는다
  const st = db.prepare(`SELECT status FROM product_orders WHERE product_order_id = ?`)
  const stillPending = (po: string) => {
    const r = st.get(po) as { status: string } | undefined
    return !!r && r.status === 'PAYED'
  }
  const carrierKey = metaGroups.map((g) => g.carrier).find(isCarrierKey) ?? getSettings().shipping.carrier
  const groups: RetryJobInfo['groups'] = []
  const byPkg = new Map(metaGroups.map((g) => [g.packageNo, g]))
  const pkgNos = new Set<string>()
  for (const f of failed) if (f.package_no) pkgNos.add(f.package_no)
  for (const g of metaGroups) if (g.productOrderIds.some((po) => failedSet.has(po))) pkgNos.add(g.packageNo)
  const rows = new Map(getPackageRows([...pkgNos]).map((r) => [r.packageNo, r]))
  for (const no of pkgNos) {
    const mg = byPkg.get(no)
    const ids = (mg?.productOrderIds ?? failed.filter((f) => f.package_no === no).map((f) => f.product_order_id!)).filter((po) => failedSet.has(po) && stillPending(po))
    if (!ids.length) continue
    const tracking = mg?.trackingNo ?? failed.find((f) => f.package_no === no && f.tracking_no)?.tracking_no ?? ''
    const reasons = [...new Set(failed.filter((f) => f.package_no === no || ids.includes(f.product_order_id ?? '')).map((f) => [f.error_code, f.message].filter(Boolean).join(' ')))]
    const p = rows.get(no)
    groups.push({ packageNo: no, carrier: isCarrierKey(mg?.carrier) ? mg.carrier : carrierKey, trackingNo: tracking, productOrderIds: ids, receiverName: p?.receiverName ?? '', contentsText: p?.contentsText ?? '', reason: reasons.filter(Boolean).join(' / ') })
  }
  return { jobId, carrier: carrierKey, fileName: job.file, startedAt: job.started_at, groups }
}
