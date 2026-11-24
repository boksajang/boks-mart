// 개인정보·데이터 — 보관 기간, 삭제 대상, 지금 정리하기, 처리 내역 보관, 데이터 폴더(경로 표시·열기만)
import { useEffect, useState } from 'react'
import { Eraser, FolderOpen, ShieldCheck } from 'lucide-react'
import { fmtDate } from '@shared/format'
import type { AppInfo } from '@shared/ipc'
import { api } from '@/lib/api'
import { useSettings } from '@/lib/app-context'
import { CountTable, useDialog } from '@/components/Modal'
import { NumberInput, Segmented, Select } from '@/components/Inputs'
import { Group, Row, errMsg, useSave } from './common'

const PRESETS = [30, 60, 90, 180, 365]
const DELETED_FIELDS = ['주문자 이름·연락처', '수취인 이름', '수취인 연락처 1·2', '우편번호·주소', '배송메시지', '앱에서 바꾼 배송지와 변경 기록']

export default function PrivacySection() {
  const s = useSettings().privacy
  const { save } = useSave()
  const dialog = useDialog()
  const [custom, setCustom] = useState(!PRESETS.includes(s.piiRetentionDays))
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(() => {
    void api('app:info').then(setInfo).catch(() => {})
  }, [])

  const purgeNow = async () => {
    setBusy(true)
    try {
      const p = await api('privacy:preview')
      if (!p.orders && !p.backups && !p.jobs) {
        await dialog.alert({ title: '지금 정리하기', message: `보관 기간(${p.retentionDays}일)이 지난 개인정보가 없습니다.` })
        return
      }
      const ok = await dialog.confirm({
        title: '개인정보 지금 정리하기',
        message: `${fmtDate(p.cutoff)} 이전에 발송(또는 취소·반품)이 끝난 주문의 이름·연락처·주소·배송메시지를 삭제합니다.\n금액·품목·날짜는 매출용으로 남습니다. 삭제한 개인정보는 되돌릴 수 없으며, 정리 전에 ‘작업 전’ 백업을 자동으로 만듭니다.`,
        details: (
          <CountTable
            rows={[
              { label: '개인정보를 지울 상품주문', value: `${p.orders.toLocaleString()}건`, tone: p.orders ? 'red' : 'muted' },
              { label: '함께 지울 배송지 변경 기록', value: `${p.addressChanges.toLocaleString()}건`, tone: 'muted' },
              { label: `보관 기간(${p.retentionDays}일)이 지난 앱 안 백업`, value: `${p.backups}개`, tone: p.backups ? 'orange' : 'muted' },
              { label: `보관 기간(${jobLabel(p.jobRetentionDays)})이 지난 처리 내역`, value: `${p.jobs.toLocaleString()}건`, tone: 'muted' }
            ]}
          />
        ),
        okLabel: '정리하기',
        danger: true,
        width: 'md'
      })
      if (!ok) return
      const r = await api('privacy:purge')
      await dialog.alert({
        title: '정리를 마쳤습니다',
        details: (
          <CountTable
            rows={[
              { label: '개인정보를 지운 상품주문', value: `${r.orders.toLocaleString()}건`, tone: 'green' },
              { label: '배송지 변경 기록', value: `${r.addressChanges.toLocaleString()}건` },
              { label: '삭제한 오래된 백업', value: `${r.backups}개` },
              { label: '삭제한 처리 내역', value: `${r.jobs.toLocaleString()}건` }
            ]}
          />
        )
      })
    } catch (e) {
      await dialog.alert({ title: '정리하지 못했습니다', message: errMsg(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Group title="개인정보">
        <Row label="개인정보 보관 기간" hint="발송 완료(발송 없이 끝난 취소·반품은 마지막 변경)부터 센 기간입니다. 지나면 매일 한 번 자동으로 지웁니다.">
          <span className="inline" style={{ gap: 8 }}>
            <Select<number | 'custom'>
              value={custom ? 'custom' : s.piiRetentionDays}
              options={[...PRESETS.map((d) => ({ value: d as number | 'custom', label: `${d}일` })), { value: 'custom', label: '직접 입력' }]}
              onChange={(v) => {
                if (v === 'custom') setCustom(true)
                else {
                  setCustom(false)
                  void save({ privacy: { piiRetentionDays: v } })
                }
              }}
              width={120}
            />
            {custom && (
              <>
                <NumberInput value={s.piiRetentionDays} onChange={(v) => v !== null && void save({ privacy: { piiRetentionDays: v } })} min={7} max={3650} width={80} />
                <span className="muted">일 (7~3650)</span>
              </>
            )}
          </span>
        </Row>
        <Row label="삭제 대상" hint="금액·품목·날짜는 매출 현황을 위해 보관합니다." align="start">
          <div className="st-chips">
            {DELETED_FIELDS.map((f) => (
              <span key={f} className="st-chip">
                {f}
              </span>
            ))}
          </div>
        </Row>
        <Row label="지금 정리하기" hint="대상 건수를 먼저 보여 드리고, 확인하면 실행합니다.">
          <button className="btn" onClick={() => void purgeNow()} disabled={busy}>
            {busy ? <span className="spinner" style={{ width: 13, height: 13 }} /> : <Eraser size={14} />}
            지금 정리하기
          </button>
        </Row>
        <Row label="백업과 개인정보" hint="백업에도 이름·연락처·주소가 들어 있습니다.">
          <span className="inline muted">
            <ShieldCheck size={15} className="text-accent" /> 보관 기간보다 오래된 앱 안 백업도 함께 삭제합니다.
          </span>
        </Row>
      </Group>

      <Group title="처리 내역">
        <Row label="처리 내역 보관" hint="기간이 지난 작업 기록은 자동으로 삭제합니다.">
          <Segmented<90 | 365 | 1095>
            value={s.jobRetentionDays}
            options={[
              { value: 90, label: '90일' },
              { value: 365, label: '1년' },
              { value: 1095, label: '3년' }
            ]}
            onChange={(v) => void save({ privacy: { jobRetentionDays: v } })}
          />
        </Row>
      </Group>

      <Group title="데이터 폴더">
        <Row label="앱 폴더" hint="데이터·백업·출력 파일이 모두 이 폴더 안에 있습니다. 폴더를 통째로 옮기거나 복사하면 그대로 사용할 수 있습니다(다른 PC에서는 API 키만 다시 입력)." align="start">
          <div className="col" style={{ gap: 8, width: '100%' }}>
            <input className="input st-path" readOnly value={info?.appDir ?? ''} title={info?.appDir} />
            <div className="row">
              <button className="btn" onClick={() => info && void api('app:openPath', info.appDir)} disabled={!info}>
                <FolderOpen size={14} /> 앱 폴더 열기
              </button>
              <button className="btn ghost" onClick={() => info && void api('app:openPath', info.dataDir)} disabled={!info}>
                <FolderOpen size={14} /> data 폴더 열기
              </button>
            </div>
          </div>
        </Row>
      </Group>
    </>
  )
}

function jobLabel(d: number): string {
  return d === 90 ? '90일' : d === 365 ? '1년' : d === 1095 ? '3년' : `${d}일`
}
