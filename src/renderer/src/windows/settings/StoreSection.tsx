// 스토어 연결 — 애플리케이션 ID·시크릿(암호화 저장), 연결 테스트, 발급 방법 안내, 연결 해제
import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, ExternalLink, FlaskConical, KeyRound, Link2Off, ShieldAlert, XCircle } from 'lucide-react'
import { SELLER_CENTER_URLS } from '@shared/constants'
import { fileBaseName, fmtDateTime } from '@shared/format'
import { api } from '@/lib/api'
import { useIpc } from '@/hooks/useIpc'
import { useDialog } from '@/components/Modal'
import { useApp } from '@/lib/app-context'
import { Group, Row, Switch, errMsg, useSave } from './common'

export type TestResult = { ok: boolean; message: string; storeName?: string }

/** ID·시크릿 입력 + 저장 후 연결 테스트 (환경설정·초기 설정 마법사 공용) */
export function StoreConnectForm({ onTested, compact }: { onTested?: (r: TestResult) => void; compact?: boolean }) {
  const info = useIpc('store:info', undefined, { scopes: ['store'] })
  const save = useSave()
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | null>(null)
  const [result, setResult] = useState<TestResult | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const secretRef = useRef<HTMLInputElement>(null)
  const loadedId = useRef<string | null>(null)

  const st = info.data
  useEffect(() => {
    if (st && loadedId.current !== st.clientId) {
      loadedId.current = st.clientId
      setClientId(st.clientId)
    }
  }, [st])
  useEffect(() => {
    if (st?.secretUnreadable) secretRef.current?.focus()
  }, [st?.secretUnreadable])

  const runTest = async () => {
    setBusy('test')
    setResult(null)
    try {
      const r = await api('store:test')
      setResult(r)
      onTested?.(r)
    } catch (e) {
      const r = { ok: false, message: errMsg(e) }
      setResult(r)
      onTested?.(r)
    } finally {
      setBusy(null)
      void info.reload()
    }
  }

  const saveAndTest = async () => {
    setFormError(null)
    const id = clientId.trim()
    const sec = secret.trim()
    if (!id) return setFormError('애플리케이션 ID를 입력하세요.')
    const needSecret = !st?.hasSecret || st.secretUnreadable || id !== st.clientId
    if (!sec && needSecret) {
      secretRef.current?.focus()
      return setFormError(id !== st?.clientId && st?.hasSecret ? '애플리케이션 ID를 바꾸면 시크릿도 다시 입력하세요.' : '애플리케이션 시크릿을 입력하세요.')
    }
    if (sec) {
      setBusy('save')
      save.report({ kind: 'saving' })
      try {
        await api('store:saveCredentials', { clientId: id, clientSecret: sec })
        setSecret('')
        save.report({ kind: 'saved', at: Date.now() })
      } catch (e) {
        save.report({ kind: 'error', message: errMsg(e) })
        setFormError(errMsg(e))
        setBusy(null)
        return
      }
    }
    await runTest()
  }

  const secretPlaceholder = st?.secretUnreadable ? '이 PC에서 시크릿을 다시 입력하세요' : st?.hasSecret ? '저장됨(암호화) — 바꾸려면 새로 입력' : '애플리케이션 시크릿'

  return (
    <div className={`st-store-form ${compact ? 'compact' : ''}`}>
      {st?.secretUnreadable && (
        <div className="st-alert red">
          <ShieldAlert size={20} />
          <div>
            <div className="st-alert-title">이 PC에서 API 키를 다시 입력하세요</div>
            <div className="st-alert-text">
              저장된 시크릿은 처음 저장한 PC·사용자 계정에서만 풀 수 있어, 다른 PC나 계정으로 옮기면 다시 입력해야 합니다. 주문·포장·송장 데이터는 그대로 남아 있습니다.
            </div>
          </div>
        </div>
      )}
      <div className="st-form-grid">
        <label className="field">
          <span className="field-label">애플리케이션 ID</span>
          <input className="input" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="커머스API센터의 애플리케이션 ID" spellCheck={false} autoComplete="off" />
        </label>
        <label className="field">
          <span className="field-label">
            애플리케이션 시크릿
            {st?.hasSecret && !st.secretUnreadable && (
              <span className="badge green" style={{ marginLeft: 6 }}>
                <KeyRound size={11} /> 저장됨(암호화)
              </span>
            )}
          </span>
          <input
            ref={secretRef}
            className="input"
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={secretPlaceholder}
            spellCheck={false}
            autoComplete="new-password"
            onKeyDown={(e) => e.key === 'Enter' && void saveAndTest()}
          />
        </label>
      </div>
      {formError && <div className="st-form-error">{formError}</div>}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button className="btn primary" onClick={() => void saveAndTest()} disabled={!!busy}>
          {busy ? <span className="spinner" style={{ width: 13, height: 13 }} /> : null}
          {secret.trim() ? '저장 후 연결 테스트' : '연결 테스트'}
        </button>
        {st?.storeName && !result && (
          <span className="muted">
            연결된 스토어: <b>{st.storeName}</b>
            {st.connectedAt && <span className="faint"> · {fmtDateTime(st.connectedAt)} 확인</span>}
          </span>
        )}
      </div>
      {result && <TestResultView r={result} />}
    </div>
  )
}

function TestResultView({ r }: { r: TestResult }) {
  if (r.ok) {
    return (
      <div className="st-alert green">
        <CheckCircle2 size={20} />
        <div>
          <div className="st-alert-title">연결되었습니다{r.storeName ? ` — ${r.storeName}` : ''}</div>
          <div className="st-alert-text">{r.message}</div>
        </div>
      </div>
    )
  }
  return (
    <div className="st-alert red">
      <XCircle size={20} />
      <div>
        <div className="st-alert-title">연결하지 못했습니다</div>
        <div className="st-alert-text">{r.message}</div>
        <ul className="st-alert-list">
          <li>애플리케이션 ID와 시크릿을 복사할 때 앞뒤 공백이 들어가지 않았는지 확인하세요.</li>
          <li>커머스API센터 애플리케이션에 이 PC의 공인 IP가 등록되어 있는지 확인하세요. 인터넷 회선이 바뀌면 IP도 바뀝니다.</li>
          <li>PC 시계가 정확한지 확인하세요. 시간이 크게 틀리면 인증 서명이 거부됩니다.</li>
          <li>API 그룹에 ‘주문 판매자’가 선택되어 있는지 확인하세요.</li>
        </ul>
      </div>
    </div>
  )
}

export function ApiGuide() {
  const steps = [
    { t: '커머스API센터 가입', d: '스마트스토어 판매자 계정으로 커머스API센터에 로그인해 가입합니다.' },
    { t: '애플리케이션 등록', d: '‘애플리케이션 등록’에서 새 애플리케이션을 만듭니다. 이름은 알아보기 쉽게(예: boks-mart) 정하세요.' },
    { t: "API 그룹 '주문 판매자' 선택", d: '이 앱에 필요한 그룹은 ‘주문 판매자’ 하나입니다. 다른 그룹은 선택하지 않아도 됩니다.' },
    { t: '호출 PC 공인 IP 등록', d: '이 앱을 실행하는 PC의 공인 IP를 API 호출 IP에 등록합니다. 인터넷 회선이나 공유기를 바꾸면 다시 등록해야 합니다.' },
    { t: '애플리케이션 ID·시크릿 복사', d: '애플리케이션 상세 화면의 ID와 시크릿을 복사해 위 칸에 붙여 넣고 ‘저장 후 연결 테스트’를 누릅니다.' }
  ]
  return (
    <div className="st-guide">
      <ol className="st-steps">
        {steps.map((s, i) => (
          <li key={i}>
            <span className="st-step-no">{i + 1}</span>
            <div>
              <div className="st-step-title">{s.t}</div>
              <div className="st-step-desc">{s.d}</div>
            </div>
          </li>
        ))}
      </ol>
      <button className="btn" onClick={() => void api('app:openExternal', SELLER_CENTER_URLS.apiCenter)}>
        <ExternalLink size={14} /> 커머스API센터 열기
      </button>
    </div>
  )
}

/** 테스트 모드(네이버 반영 잠금) — 실데이터로 끝까지 시험할 때 네이버 상태를 바꾸지 않는다 */
function TestModeGroup() {
  const { settings } = useApp()
  const dialog = useDialog()
  const save = useSave()
  const [busy, setBusy] = useState(false)
  const tm = settings?.testMode
  if (!tm) return null
  const toggle = async (on: boolean) => {
    const ok = await dialog.confirm(
      on
        ? {
            title: '테스트 모드 켜기',
            message:
              '발주확인·발송처리·발송지연·취소 승인을 네이버로 보내지 않고 앱 안에서만 처리합니다.\n주문 가져오기·자동 새로고침·재조회도 멈춥니다.\n\n켜기 전에 지금 데이터를 백업합니다. 시험이 끝나면 이 백업으로 복원해 실제 상태로 돌아가세요.',
            okLabel: '백업 후 켜기'
          }
        : {
            title: '테스트 모드 끄기',
            message:
              '앱에서 시험 처리한 주문 상태는 네이버와 다릅니다.\n그대로 끄면 다음 주문 가져오기 때 일부만 네이버 값으로 바뀌어 상태가 섞일 수 있습니다.\n\n끄기 전에 [백업·복원]에서 ‘테스트 모드 시작 전’ 백업으로 복원하는 것을 권장합니다.',
            okLabel: '끄기',
            danger: true
          }
    )
    if (!ok) return
    setBusy(true)
    save.report({ kind: 'saving' })
    try {
      await api('naver:setTestMode', { on })
      save.report({ kind: 'saved', at: Date.now() })
    } catch (e) {
      save.report({ kind: 'error', message: errMsg(e) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Group title="테스트 모드">
      {tm.naverLock && (
        <div className="st-pad">
          <div className="st-alert orange">
            <FlaskConical size={20} />
            <div>
              <div className="st-alert-title">테스트 모드 사용 중 — 네이버에 아무것도 반영하지 않습니다</div>
              <div className="st-alert-text">
                {tm.since ? `${fmtDateTime(tm.since)}부터 ` : ''}발주확인·발송처리·발송지연·취소 승인은 앱 안에서만 처리되고, 주문 가져오기·자동 새로고침·재조회는 멈춰 있습니다.
                {tm.backupFile ? ` 시작 전 백업: ${fileBaseName(tm.backupFile)}` : ''}
              </div>
            </div>
          </div>
        </div>
      )}
      <Row label="네이버 반영 잠금" hint="실제 주문으로 시험할 때 켭니다. 처리 결과가 네이버 스마트스토어에 반영되지 않습니다.">
        <Switch checked={tm.naverLock} onChange={(v) => void toggle(v)} disabled={busy} label={tm.naverLock ? '켜짐' : '꺼짐'} />
      </Row>
    </Group>
  )
}

export default function StoreSection() {
  const info = useIpc('store:info', undefined, { scopes: ['store'] })
  const dialog = useDialog()
  const save = useSave()
  const disconnect = async () => {
    const ok = await dialog.confirm({
      title: '스토어 연결 해제',
      message: '저장된 애플리케이션 ID와 시크릿을 지웁니다.\n주문 데이터는 그대로 남고, 다시 연결할 때까지 주문을 가져오지 않습니다.',
      okLabel: '연결 해제',
      danger: true
    })
    if (!ok) return
    try {
      await api('store:clear')
      save.report({ kind: 'saved', at: Date.now() })
      void info.reload()
    } catch (e) {
      save.report({ kind: 'error', message: errMsg(e) })
    }
  }
  const connected = !!info.data?.clientId || !!info.data?.hasSecret
  return (
    <>
      <TestModeGroup />
      <Group title="커머스API 연결">
        <div className="st-pad">
          <StoreConnectForm />
        </div>
      </Group>
      <Group title="발급 방법 안내">
        <div className="st-pad">
          <ApiGuide />
        </div>
      </Group>
      {connected && (
        <Group>
          <Row label="연결 해제" hint="이 PC에 저장된 API 키를 지웁니다. 주문 데이터는 남습니다.">
            <button className="btn" onClick={() => void disconnect()}>
              <Link2Off size={14} /> 연결 해제
            </button>
          </Row>
        </Group>
      )}
    </>
  )
}
