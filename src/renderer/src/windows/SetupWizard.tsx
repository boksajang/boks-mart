// 초기 설정 마법사 (10장) — 스토어 연결 → 발송 기본값 → 택배 엑셀 양식
import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, FileSpreadsheet, Info, Store, Truck } from 'lucide-react'
import { CARRIERS } from '@shared/constants'
import type { Settings } from '@shared/settings'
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

/** 송장 입력 엑셀 열 (계약 택배사 없음) — 미리보기용 */
const SELF_COLS = ['포장번호', '받는 분', '휴대폰', '전화', '우편번호', '주소', '물품', '수량', '박스', '배송메시지', '택배사', '송장번호']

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
  const [draft, setDraft] = useState<Settings['shipping'] | null>(settings?.shipping ?? null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const store = useIpc('store:info', undefined, { scopes: ['store'] })
  const templates = useIpc('invoice:templates', undefined, { scopes: ['settings'] })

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
    if (draft.contract && (draft.fare === null || draft.fare === undefined || Number.isNaN(draft.fare))) {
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
        // 계약 택배사의 프리셋이 있으면 기본 양식으로 지정
        if (draft.contract && preset && settings.export.defaultTemplateId !== preset.id) await updateSettings({ export: { defaultTemplateId: preset.id } })
        await onDone()
      } catch (e) {
        setError(errMsg(e))
      } finally {
        setBusy(false)
      }
    }
  }

  const carrier = CARRIERS[draft.carrier]
  const preset = (templates.data ?? []).find((t) => t.isPreset && t.carrier === draft.carrier) ?? null
  const fallback = (templates.data ?? []).find((t) => t.id === settings.export.defaultTemplateId) ?? (templates.data ?? [])[0] ?? null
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
                  {s.id === 'template' && !draft.contract ? '송장 입력 엑셀' : s.label}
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
              {/* 환경설정 > 스토어 연결과 같은 안내 (항상 표시) */}
              <Group title="발급 방법 안내">
                <div className="st-pad">
                  <ApiGuide />
                </div>
              </Group>
            </div>
          )}

          {step === 1 && (
            <div className="col" style={{ gap: 12 }}>
              <div className="guide-box wz-contract-note" role="note">
                <div className="guide-box-head">
                  <Info size={15} /> 택배사와 계약했는지 먼저 골라 주세요
                </div>
                <p>계약이 없어도 편의점·우체국 등으로 보내고 받은 송장번호로 네이버 발송처리를 할 수 있습니다. 아래 <b>계약 택배사</b>에서 있음·없음을 고르면 그에 맞게 설정이 바뀝니다.</p>
              </div>
              <Group>
                <ShippingFields value={draft} onChange={(p) => setDraft((d) => (d ? { ...d, ...p } : d))} wizard />
              </Group>
            </div>
          )}

          {step === 2 && draft.contract && (
            <div className="col" style={{ gap: 14 }}>
              <p className="wz-lead">{preset ? '계약 택배사의 기본 접수 양식으로 엑셀을 만듭니다.' : `${carrier.label}는 앱에 기본 접수 양식이 없습니다.`}</p>
              <div className="wz-preset">
                <div className="wz-preset-icon">
                  <FileSpreadsheet size={26} />
                </div>
                <div className="grow">
                  <div className="wz-preset-title">
                    {preset ? (
                      <>
                        {preset.name} 기본 양식 <span className="badge green">기본으로 사용</span>
                      </>
                    ) : (
                      <>
                        {carrier.label} 양식 등록 필요 <span className="badge orange">설정 필요</span>
                      </>
                    )}
                  </div>
                  <div className="muted">
                    운임 {draft.fareType} {draft.fare?.toLocaleString()}원 · 박스 {draft.boxQty}개 · 합포장 {bundleLabel}
                    {draft.sender.include ? ' · 보내는 사람 포함' : ''}
                  </div>
                </div>
              </div>
              <ul className="wz-notes">
                {!preset && (
                  <li>
                    <b>환경설정 &gt; 택배 엑셀 양식</b>에서 <b>엑셀로 등록</b>을 눌러 {carrier.label} 프로그램에 올리는 접수 엑셀(샘플)을 고르면 열을 읽어 양식을 만듭니다. 등록하기 전에는 {fallback ? `‘${fallback.name}’ 양식` : '첫 번째 양식'}으로 만듭니다.
                  </li>
                )}
                <li>열 순서·열 제목·들어갈 값, 파일 형식(xlsx·xls·csv), 저장 폴더와 파일명은 <b>환경설정 &gt; 택배 엑셀 양식</b>에서 언제든 고칠 수 있습니다.</li>
                {preset && <li>택배사 프로그램의 양식이 다르면 양식을 복제해 내 양식으로 맞춰 쓰세요.</li>}
                <li>{connected ? '완료를 누르면 최근 주문을 가져오기 시작합니다.' : '스토어 연결은 나중에 환경설정 > 스토어 연결에서 할 수 있습니다. 연결하기 전에는 주문을 가져오지 않습니다.'}</li>
              </ul>
            </div>
          )}

          {step === 2 && !draft.contract && (
            <div className="col" style={{ gap: 14 }}>
              <p className="wz-lead">양식을 정할 필요가 없습니다. 송장 만들기에서 아래 열로 된 송장 입력 엑셀을 바로 만듭니다.</p>
              <div className="wz-self" role="table" aria-label="송장 입력 엑셀 열">
                {SELF_COLS.map((c) => (
                  <span key={c} role="columnheader" className={`wz-self-col ${c === '택배사' || c === '송장번호' ? 'input' : ''}`}>
                    {c}
                  </span>
                ))}
              </div>
              <ul className="wz-notes">
                <li>
                  제목이 파란 두 칸만 채우면 됩니다. <b>택배사</b> 칸에는 {carrier.label}가 미리 들어가고, 다른 택배사로 보낸 건은 칸을 눌러 목록에서 고릅니다. <b>송장번호</b>는 접수하고 받은 번호를 적습니다.
                </li>
                <li>
                  다 적은 파일을 <b>송장정보 등록</b>에 올리면 포장번호로 주문을 찾아 건마다 고른 택배사로 네이버에 발송처리합니다. 송장번호를 적지 않은 행은 발송하지 않습니다.
                </li>
                <li>저장 폴더와 파일명은 <b>환경설정 &gt; 택배 엑셀 양식</b>에서 바꿀 수 있습니다.</li>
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
