// 백업·복원 (10-1장) — 목록, 지금 백업, 다른 위치에 백업, 파일에서 복원, 복원 미리보기
import { useState } from 'react'
import { AlertTriangle, ArchiveRestore, DatabaseBackup, FolderOpen, HardDriveUpload, RotateCcw, Trash2 } from 'lucide-react'
import { fileBaseName, fmtDate, fmtDateTime } from '@shared/format'
import type { BackupEntry, BackupKindId, BackupSourceReq, RestorePreview } from '@shared/ipc/admin'
import { api } from '@/lib/api'
import { useIpc } from '@/hooks/useIpc'
import { useSettings } from '@/lib/app-context'
import { Modal, useDialog } from '@/components/Modal'
import { Checkbox, NumberInput } from '@/components/Inputs'
import { Group, Row, Switch, errMsg, fmtBytes, useSave } from './common'

const KIND_VIEW: Record<BackupKindId, { label: string; cls: string }> = {
  daily: { label: '매일', cls: '' },
  preop: { label: '작업 전', cls: 'orange' },
  'restore-before': { label: '작업 전', cls: 'orange' },
  manual: { label: '수동', cls: 'blue' }
}

export default function BackupSection() {
  const s = useSettings().backup
  const { save } = useSave()
  const dialog = useDialog()
  const list = useIpc('backup:list', undefined, { scopes: ['backup'] })
  const [busy, setBusy] = useState<'create' | 'export' | null>(null)
  const [restoreSrc, setRestoreSrc] = useState<BackupSourceReq | null>(null)

  const createNow = async () => {
    setBusy('create')
    try {
      const r = await api('backup:create')
      void list.reload()
      await dialog.alert({ title: '백업했습니다', message: `${fileBaseName(r.file)}\n앱 안 백업 목록에 추가했습니다.` })
    } catch (e) {
      await dialog.alert({ title: '백업하지 못했습니다', message: errMsg(e) })
    } finally {
      setBusy(null)
    }
  }

  const exportNow = async () => {
    const ok = await dialog.confirm({
      title: '다른 위치에 백업',
      message:
        '개인정보가 포함된 파일입니다.\n백업 파일에는 주문자·수취인의 이름·연락처·주소와 암호화된 API 키가 들어 있습니다. 다른 위치에 내보낸 파일은 앱이 지울 수 없으니 보관 기간이 지나면 직접 삭제해 주세요.\n\nUSB나 클라우드 동기화 폴더처럼 이 PC 디스크와 다른 곳을 고르는 것이 좋습니다.',
      okLabel: '폴더 고르기'
    })
    if (!ok) return
    const pick = await api('dialog:pickFolder', { title: '백업을 저장할 폴더', defaultPath: s.exportDir ?? undefined })
    if (pick.canceled || !pick.path) return
    setBusy('export')
    try {
      const r = await api('backup:export', { dir: pick.path })
      const go = await dialog.confirm({ title: '다른 위치에 백업했습니다', message: r.file, okLabel: '폴더 열기', cancelLabel: '닫기' })
      if (go) void api('app:showItemInFolder', r.file).catch(() => {})
    } catch (e) {
      await dialog.alert({ title: '다른 위치에 백업하지 못했습니다', message: errMsg(e) })
    } finally {
      setBusy(null)
    }
  }

  const restoreFromFile = async () => {
    const pick = await api('dialog:pickFile', { title: '복원할 백업 파일', filters: [{ name: 'boks-mart 백업', extensions: ['zip'] }] })
    if (pick.canceled || !pick.path) return
    setRestoreSrc({ path: pick.path })
  }

  const remove = async (b: BackupEntry) => {
    const ok = await dialog.confirm({
      title: '백업 삭제',
      message: `${fmtDateTime(b.createdAt)} ${KIND_VIEW[b.kind].label} 백업을 삭제합니다.\n삭제한 백업 파일은 되돌릴 수 없습니다.`,
      okLabel: '삭제',
      danger: true
    })
    if (!ok) return
    try {
      await api('backup:delete', { name: b.name })
    } catch (e) {
      await dialog.alert({ title: '삭제하지 못했습니다', message: errMsg(e) })
    }
  }

  const exportStale = !s.lastExportAt || Date.now() - new Date(s.lastExportAt).getTime() > 7 * 86400000
  const items = list.data?.items ?? []

  return (
    <>
      <div className="st-actions">
        <button className="btn primary" onClick={() => void createNow()} disabled={!!busy}>
          {busy === 'create' ? <span className="spinner" style={{ width: 13, height: 13 }} /> : <DatabaseBackup size={15} />}
          지금 백업
        </button>
        <button className="btn" onClick={() => void exportNow()} disabled={!!busy}>
          {busy === 'export' ? <span className="spinner" style={{ width: 13, height: 13 }} /> : <HardDriveUpload size={15} />}
          다른 위치에 백업
        </button>
        <button className="btn" onClick={() => void restoreFromFile()} disabled={!!busy}>
          <ArchiveRestore size={15} /> 파일에서 복원
        </button>
        <span className="spacer" />
        <button className="btn ghost" onClick={() => list.data && void api('app:openPath', list.data.dirRel).catch(() => {})}>
          <FolderOpen size={14} /> 백업 폴더
        </button>
      </div>

      <div className={`st-alert ${exportStale ? 'orange' : 'blue'}`}>
        <AlertTriangle size={18} />
        <div>
          <div className="st-alert-title">주 1회는 다른 위치에 내보내기를 권장합니다</div>
          <div className="st-alert-text">
            앱 안 백업은 앱 폴더와 같은 디스크에 있어 디스크가 고장 나면 함께 사라집니다.{' '}
            {s.lastExportAt ? `마지막 내보내기: ${fmtDateTime(s.lastExportAt)}` : '아직 다른 위치에 내보낸 적이 없습니다.'}
            {s.exportDir && <span className="faint"> · {s.exportDir}</span>}
          </div>
        </div>
      </div>

      <Group title="자동 백업">
        <Row label="매일 자동 백업" hint="앱을 켤 때 그날 백업이 없으면 한 번, 종료할 때 변경이 있으면 한 번 더 백업합니다.">
          <Switch checked={s.autoDaily} onChange={(v) => void save({ backup: { autoDaily: v } })} label={s.autoDaily ? '켜기' : '끄기'} />
        </Row>
        <Row label="매일 백업 보관 개수" hint="작업 전 백업은 최근 10개, 수동 백업은 직접 지울 때까지 보관합니다.">
          <span className="inline">
            <span className="muted">최근</span>
            <NumberInput value={s.keepDaily} onChange={(v) => v !== null && void save({ backup: { keepDaily: v } })} min={7} max={60} width={70} />
            <span className="muted">개 (7~60)</span>
          </span>
        </Row>
        <Row label="매주 내보내기 알림" hint="다른 위치에 백업한 지 7일이 지나면 앱을 켤 때 알려 드립니다.">
          <Switch checked={s.weeklyExportReminder} onChange={(v) => void save({ backup: { weeklyExportReminder: v } })} label={s.weeklyExportReminder ? '켜기' : '끄기'} />
        </Row>
      </Group>

      <Group title={<>앱 안 백업 <span className="faint st-count">{items.length}개 · {fmtBytes(list.data?.totalSize ?? 0)}</span></>}>
        <div className="st-table-wrap">
          <table className="st-table st-backups">
            <thead>
              <tr>
                <th style={{ width: 156 }}>일시</th>
                <th style={{ width: 70 }}>종류</th>
                <th>생성 사유</th>
                <th style={{ width: 64 }}>앱 버전</th>
                <th className="num" style={{ width: 70 }}>주문 수</th>
                <th style={{ width: 92 }}>마지막 주문일</th>
                <th className="num" style={{ width: 72 }}>크기</th>
                <th style={{ width: 168 }} />
              </tr>
            </thead>
            <tbody>
              {list.loading && !list.data && (
                <tr>
                  <td colSpan={8} className="st-empty-cell">
                    <span className="spinner" />
                  </td>
                </tr>
              )}
              {list.data && !items.length && (
                <tr>
                  <td colSpan={8} className="st-empty-cell">
                    아직 백업이 없습니다. ‘지금 백업’을 눌러 첫 백업을 만들어 보세요.
                  </td>
                </tr>
              )}
              {items.map((b) => (
                <tr key={b.name} className={b.readable ? '' : 'row-warn'}>
                  <td className="nowrap">{fmtDateTime(b.createdAt)}</td>
                  <td>
                    <span className={`badge ${KIND_VIEW[b.kind].cls}`}>{KIND_VIEW[b.kind].label}</span>
                  </td>
                  <td className="ellipsis" title={b.reason}>
                    {b.readable ? b.reason || '–' : <span className="text-warn">백업 정보를 읽을 수 없습니다</span>}
                  </td>
                  <td className="muted">{b.appVersion ?? '–'}</td>
                  <td className="num">{b.orderCount?.toLocaleString() ?? '–'}</td>
                  <td className="muted">{fmtDate(b.lastOrderAt) || '–'}</td>
                  <td className="num muted">{fmtBytes(b.size)}</td>
                  <td>
                    <span className="st-row-actions">
                      <button className="btn sm" onClick={() => setRestoreSrc({ name: b.name })} disabled={!b.readable}>
                        <RotateCcw size={13} /> 복원
                      </button>
                      <button className="btn sm icon ghost" title="폴더 열기" aria-label="폴더 열기" onClick={() => void api('app:showItemInFolder', b.relPath).catch(() => {})}>
                        <FolderOpen size={14} />
                      </button>
                      <button className="btn sm icon ghost st-danger-icon" title="삭제" aria-label="삭제" onClick={() => void remove(b)}>
                        <Trash2 size={14} />
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Group>

      {restoreSrc && <RestoreDialog src={restoreSrc} onClose={() => setRestoreSrc(null)} />}
    </>
  )
}

function RestoreDialog({ src, onClose }: { src: BackupSourceReq; onClose: () => void }) {
  const pv = useIpc('backup:preview', src)
  const [restoreConfig, setRestoreConfig] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'running' | 'restarting'>('idle')
  const [error, setError] = useState<string | null>(null)
  const p = pv.data

  const run = async () => {
    setPhase('running')
    setError(null)
    try {
      await api('backup:restore', { ...src, restoreConfig } as BackupSourceReq & { restoreConfig: boolean })
      setPhase('restarting')
    } catch (e) {
      setError(errMsg(e))
      setPhase('idle')
    }
  }

  const blocked = !p || p.compat === 'newer'
  return (
    <Modal
      open
      title={
        <>
          <ArchiveRestore size={18} /> 백업에서 복원
        </>
      }
      onClose={onClose}
      width="lg"
      persistent={phase !== 'idle'}
      footer={
        phase === 'restarting' ? null : (
          <>
            <span className="faint st-foot-note">현재 데이터는 ‘복원 전’ 백업으로 먼저 저장합니다.</span>
            <span className="spacer" />
            <button className="btn" onClick={onClose} disabled={phase !== 'idle'}>
              취소
            </button>
            <button className="btn danger" onClick={() => void run()} disabled={blocked || phase !== 'idle'}>
              {phase === 'running' && <span className="spinner" style={{ width: 13, height: 13 }} />}
              복원하고 다시 시작
            </button>
          </>
        )
      }
    >
      {pv.loading && !p && (
        <div className="empty">
          <span className="spinner" />
        </div>
      )}
      {pv.error && <div className="st-alert red"><AlertTriangle size={18} /><div className="st-alert-text">{pv.error}</div></div>}
      {phase === 'restarting' && (
        <div className="st-restarting">
          <span className="spinner" />
          <div>
            <div className="st-alert-title">복원을 준비했습니다. 잠시 후 앱이 다시 시작됩니다.</div>
            <div className="st-alert-text">다시 시작하면 백업 시점 이후의 네이버 변경 내역을 자동으로 가져옵니다.</div>
          </div>
        </div>
      )}
      {p && phase !== 'restarting' && <PreviewBody p={p} restoreConfig={restoreConfig} setRestoreConfig={setRestoreConfig} error={error} />}
    </Modal>
  )
}

function PreviewBody({ p, restoreConfig, setRestoreConfig, error }: { p: RestorePreview; restoreConfig: boolean; setRestoreConfig: (v: boolean) => void; error: string | null }) {
  const rows: { label: string; b: string; c: string }[] = [
    { label: '일시', b: fmtDateTime(p.backup.createdAt) || '–', c: `${fmtDateTime(p.current.createdAt)} (지금)` },
    { label: '앱 버전', b: p.backup.appVersion ?? '–', c: p.current.appVersion ?? '–' },
    { label: 'DB 구조 버전', b: p.backup.schemaVersion?.toString() ?? '–', c: p.current.schemaVersion?.toString() ?? '–' },
    { label: '주문 수', b: p.backup.orderCount?.toLocaleString() ?? '–', c: p.current.orderCount?.toLocaleString() ?? '–' },
    { label: '마지막 주문일', b: fmtDate(p.backup.lastOrderAt) || '–', c: fmtDate(p.current.lastOrderAt) || '–' }
  ]
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="faint st-file-name">
        {p.fileName} · {fmtBytes(p.size)}
        {p.backup.reason ? ` · ${p.backup.reason}` : ''}
      </div>
      <table className="st-table st-compare">
        <thead>
          <tr>
            <th style={{ width: 130 }} />
            <th>복원할 백업</th>
            <th>현재 데이터</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th>{r.label}</th>
              <td className="strong">{r.b}</td>
              <td className="muted">{r.c}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {p.compat === 'newer' ? (
        <div className="st-alert red">
          <AlertTriangle size={18} />
          <div>
            <div className="st-alert-title">앱을 먼저 업데이트하세요</div>
            <div className="st-alert-text">이 백업은 지금보다 새 버전의 앱에서 만들어져 복원할 수 없습니다. 환경설정 &gt; 화면 &gt; 앱 정보에서 새 버전을 확인하세요.</div>
          </div>
        </div>
      ) : (
        <>
          <div className="st-alert orange">
            <AlertTriangle size={18} />
            <div>
              <div className="st-alert-title">이 백업 이후 앱에서 한 작업(포장·송장 매칭·주소 변경·표시명)은 사라집니다.</div>
              <div className="st-alert-text">
                네이버의 주문 상태는 다시 시작한 뒤 자동으로 최신으로 맞춥니다.
                {p.compat === 'older' && ' 예전 버전에서 만든 백업이라 다시 시작할 때 현재 구조로 자동 변환합니다.'}
              </div>
            </div>
          </div>
          <Checkbox checked={restoreConfig} onChange={setRestoreConfig}>
            설정도 함께 복원 (환경설정{p.hasConfig ? '·API 키' : ''})
          </Checkbox>
          <div className="faint st-note" style={{ marginTop: -4 }}>
            체크하지 않으면 지금의 환경설정과 스토어 연결 정보를 그대로 유지합니다.
          </div>
        </>
      )}
      {error && (
        <div className="st-alert red">
          <AlertTriangle size={18} />
          <div className="st-alert-text">{error}</div>
        </div>
      )}
    </div>
  )
}
