// 초기 설정 마법사 (10장) — 스토어 연결 → 발송 기본값 → 택배 엑셀 양식
import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, ExternalLink, FileSpreadsheet, Store, Truck } from 'lucide-react'
import { CARRIERS, SELLER_CENTER_URLS } from '@shared/constants'
import type { Settings } from '@shared/settings'
import { api } from '@/lib/api'
import { useApp } from '@/lib/app-context'
import { useIpc } from '@/hooks/useIpc'
import { AppLogo } from '@/components/AppLogo'
import { Group, SaveProvider, errMsg } from './settings/common'
import { ApiGuide, StoreConnectForm, type TestResult } from './settings/StoreSection'
import { BUNDLE_OPTIONS, ShippingFields } from './settings/GeneralSections'
import './settings/settings.css'

const STEPS = [
  { id: 'store', label: '스토어 연결', icon: Store },
  { id: 'shipping', label: '발송 기본값', icon: Truck },
  { id: 'template', label: '택배 엑셀 양식', icon: FileSpreadsheet }
] as const

export default function SetupWizard({ onDone }: { onDone: () => void }) {
  return (
    <SaveProvider>
      <WizardBody onDone={onDone} />
    </SaveProvider>
  )
}

function WizardBody({ onDone }: { onDone: () => void }) {
  const { settings, updateSettings } = useApp()
  const [step, setStep] = useState(0)
  const [tested, setTested] = useState<TestResult | null>(null)
  const [showGuide, setShowGuide] = useState(false)
  const [draft, setDraft] = useState<Settings['shipping'] | null>(settings?.shipping ?? null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const store = useIpc('store:info', undefined, { scopes: ['store'] })

  useEffect(() => {
    if (!draft && settings) setDraft(settings.shipping)
  }, [settings, draft])

  if (!settings || !draft) {
    return (
      <div className="wz-page">
        <span className="spinner" />
      </div>
    )
  }

  const connected = tested?.ok || (!!store.data?.hasSecret && !store.data.secretUnreadable && !!store.data.storeName)

  const saveShipping = async (): Promise<boolean> => {
    if (draft.fare === null || draft.fare === undefined || Number.isNaN(draft.fare)) {
      setError('기본 운임을 입력하세요. 택배 엑셀의 운임 칸에 들어갑니다.')
      return false
    }
    setBusy(true)
    try {
      await updateSettings({ shipping: draft })
      setError(null)
      return true
    } catch (e) {
      setError(errMsg(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const next = async () => {
    setError(null)
    if (step === 1 && !(await saveShipping())) return
    if (step < STEPS.length - 1) setStep(step + 1)
    else {
      setBusy(true)
      try {
        await onDone()
      } catch (e) {
        setError(errMsg(e))
      } finally {
        setBusy(false)
      }
    }
  }

  const carrier = CARRIERS[draft.carrier]
  const bundleLabel = BUNDLE_OPTIONS.find((o) => o.value === draft.bundleMode)?.label

  return (
    <div className="wz-page">
      <div className="wz-card" role="dialog" aria-label="초기 설정">
        <div className="wz-head">
          <AppLogo size={34} />
          <div className="wz-head-text">
            <h1>boks-mart 시작하기</h1>
            <p>세 단계만 설정하면 바로 주문을 가져옵니다. 모든 항목은 나중에 환경설정에서 바꿀 수 있습니다.</p>
          </div>
        </div>

        <ol className="wz-steps" aria-label="진행 단계">
          {STEPS.map((s, i) => {
            const Icon = s.icon
            const state = i < step ? 'done' : i === step ? 'current' : 'todo'
            return (
              <li key={s.id} className={`wz-step ${state}`}>
                <span className="wz-step-dot">{state === 'done' ? <Check size={14} /> : <Icon size={14} />}</span>
                <span className="wz-step-label">
                  <span className="wz-step-no">{i + 1}단계</span>
                  {s.label}
                </span>
                {i < STEPS.length - 1 && <span className="wz-step-line" />}
              </li>
            )
          })}
        </ol>

        <div className="wz-body">
          {step === 0 && (
            <div className="col" style={{ gap: 14 }}>
              <p className="wz-lead">
                커머스API센터에서 발급한 <b>애플리케이션 ID</b>와 <b>시크릿</b>을 입력하세요. 시크릿은 이 PC의 운영체제 암호화 기능으로 저장합니다.
              </p>
              <StoreConnectForm compact onTested={setTested} />
              <div className="wz-guide-toggle">
                <button className="btn ghost sm" onClick={() => setShowGuide((v) => !v)}>
                  {showGuide ? '발급 방법 접기' : '아직 키가 없나요? 발급 방법 보기'}
                </button>
                <button className="btn ghost sm" onClick={() => void api('app:openExternal', SELLER_CENTER_URLS.apiCenter)}>
                  <ExternalLink size={13} /> 커머스API센터
                </button>
              </div>
              {showGuide && (
                <Group>
                  <div className="st-pad">
                    <ApiGuide />
                  </div>
                </Group>
              )}
            </div>
          )}

          {step === 1 && (
            <div className="col" style={{ gap: 12 }}>
              <p className="wz-lead">송장 만들기에서 처음 채워 넣을 값입니다. 주문마다 바꿀 수도 있습니다.</p>
              <Group>
                <ShippingFields value={draft} onChange={(p) => setDraft((d) => (d ? { ...d, ...p } : d))} wizard />
              </Group>
            </div>
          )}

          {step === 2 && (
            <div className="col" style={{ gap: 14 }}>
              <p className="wz-lead">선택한 택배사의 기본 접수 양식으로 엑셀을 만듭니다.</p>
              <div className="wz-preset">
                <div className="wz-preset-icon">
                  <FileSpreadsheet size={26} />
                </div>
                <div className="grow">
                  <div className="wz-preset-title">
                    {carrier.label} 기본 양식 <span className="badge green">기본으로 사용</span>
                  </div>
                  <div className="muted">
                    운임 {draft.fareType} {draft.fare?.toLocaleString()}원 · 박스 {draft.boxQty}개 · 합포장 {bundleLabel}
                    {draft.sender.include ? ' · 보내는 사람 포함' : ''}
                  </div>
                </div>
              </div>
              <ul className="wz-notes">
                <li>열 순서·열 제목·들어갈 값, 파일 형식(xlsx·xls·csv), 저장 폴더와 파일명은 <b>환경설정 &gt; 택배 엑셀 양식</b>에서 언제든 고칠 수 있습니다.</li>
                <li>택배사 프로그램의 양식이 다르면 양식을 복제해 내 양식으로 맞춰 쓰세요.</li>
                <li>{connected ? '완료를 누르면 최근 주문을 가져오기 시작합니다.' : '스토어 연결은 나중에 환경설정 > 스토어 연결에서 할 수 있습니다. 연결하기 전에는 주문을 가져오지 않습니다.'}</li>
              </ul>
            </div>
          )}
        </div>

        {error && <div className="wz-error">{error}</div>}

        <div className="wz-foot">
          {step > 0 ? (
            <button className="btn" onClick={() => setStep(step - 1)} disabled={busy}>
              <ArrowLeft size={14} /> 이전
            </button>
          ) : (
            <span />
          )}
          <span className="spacer" />
          {step === 0 && !connected && (
            <button className="btn ghost" onClick={() => setStep(1)}>
              나중에 하기
            </button>
          )}
          <button className="btn primary" onClick={() => void next()} disabled={busy || (step === 0 && !connected)}>
            {busy && <span className="spinner" style={{ width: 13, height: 13 }} />}
            {step === STEPS.length - 1 ? (
              <>
                <Check size={14} /> 완료
              </>
            ) : (
              <>
                다음 <ArrowRight size={14} />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
