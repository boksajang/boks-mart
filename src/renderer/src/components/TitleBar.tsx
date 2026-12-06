// 커스텀 타이틀바 (56px) — 왼쪽: 앱 이름 · 가운데: 메뉴 7개 · 오른쪽: 마지막 수집 시각, 새로고침, 환경설정, 창 제어
import { useEffect, useState } from 'react'
import { BarChart3, FileSpreadsheet, FlaskConical, History, LayoutDashboard, Minus, Package, RefreshCw, Settings, Square, Copy, Upload, X, ShoppingCart } from 'lucide-react'
import type { PageId } from '@shared/ipc'
import { useApp } from '@/lib/app-context'
import { api, isMac, onEvent } from '@/lib/api'
import { ago } from '@shared/format'
import { AppLogo } from './AppLogo'
import './titlebar.css'

const MENU: { id: PageId; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'dashboard', label: '대시보드', icon: LayoutDashboard },
  { id: 'orders', label: '주문', icon: ShoppingCart },
  { id: 'invoiceCreate', label: '송장 만들기', icon: FileSpreadsheet },
  { id: 'invoiceUpload', label: '송장정보 등록', icon: Upload },
  { id: 'stats', label: '현황', icon: BarChart3 },
  { id: 'items', label: '상품', icon: Package },
  { id: 'jobs', label: '처리 내역', icon: History }
]

/** 창 최대화·전체 화면 상태 (타이틀바 공용) */
function useWindowState(): { maximized: boolean; macClass: string } {
  const [maximized, setMaximized] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(() => {
    void api('win:isMaximized').then(setMaximized)
    const offs = [onEvent('win:maximized', setMaximized), onEvent('win:fullscreen', setFullscreen)]
    return () => offs.forEach((off) => off())
  }, [])
  return { maximized, macClass: isMac ? (fullscreen ? 'mac fullscreen' : 'mac') : '' }
}

export function TitleBar() {
  const { page, navigate, badges, sync, settings } = useApp()
  const testMode = !!settings?.testMode?.naverLock
  const { maximized, macClass } = useWindowState()
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30_000)
    return () => clearInterval(t)
  }, [])

  const refresh = () => void api('sync:run', { reason: 'manual' }).catch(() => {})

  return (
    <header className={`titlebar ${macClass}`} onDoubleClick={(e) => e.target === e.currentTarget && void api('win:toggleMaximize')}>
      <div className="tb-left">
        <AppLogo size={26} />
        <span className="tb-name">boks-mart</span>
      </div>
      <nav className="tb-menu" aria-label="메뉴">
        {MENU.map((m) => {
          const Icon = m.icon
          return (
            <button key={m.id} className={`tb-btn ${page === m.id ? 'active' : ''}`} onClick={() => navigate({ page: m.id })}>
              <Icon size={17} className="tb-icon" />
              <span>{m.label}</span>
              {m.id === 'orders' && (
                <span className="tb-badges">
                  {badges.newOrders > 0 && (
                    <span className="tb-badge blue" title={`신규 주문 ${badges.newOrders}건`}>
                      {badges.newOrders > 999 ? '999+' : badges.newOrders}
                    </span>
                  )}
                  {badges.cancelRequests > 0 && (
                    <span className="tb-badge red" title={`취소요청 ${badges.cancelRequests}건`}>
                      {badges.cancelRequests > 999 ? '999+' : badges.cancelRequests}
                    </span>
                  )}
                </span>
              )}
            </button>
          )
        })}
      </nav>
      <div className="tb-right">
        {testMode && (
          <button
            className="tb-testmode"
            onClick={() => void api('win:openSettings', 'store')}
            title="테스트 모드: 발주확인·발송처리 등을 네이버에 보내지 않고, 주문 가져오기도 멈춰 있습니다. 눌러서 설정 열기"
          >
            <FlaskConical size={15} />
            <span className="tb-testmode-text">
              <b>테스트 모드</b>
              <span>네이버 반영 잠금</span>
            </span>
          </button>
        )}
        {!testMode && <div className="tb-sync" title={sync?.lastSyncAt ? `마지막 수집: ${new Date(sync.lastSyncAt).toLocaleString('ko-KR')}` : '아직 수집하지 않았습니다'}>
          {sync?.connection === 'not-configured' ? (
            <span className="tb-warn">스토어 미연결</span>
          ) : sync?.connection === 'secret-unreadable' ? (
            <span className="tb-warn">API 키 재입력 필요</span>
          ) : sync?.lastError && !sync.running ? (
            <span className="tb-warn" title={sync.lastError}>
              수집 오류
            </span>
          ) : (
            <>
              <span className="tb-sync-label">마지막 수집</span>
              <span>{sync?.running ? '수집 중…' : ago(sync?.lastSyncAt)}</span>
            </>
          )}
        </div>}
        <button
          className="tb-icon-btn"
          onClick={refresh}
          title={testMode ? '테스트 모드라 주문을 가져오지 않습니다' : '지금 주문 가져오기'}
          disabled={testMode || sync?.running || sync?.connection !== 'ok'}
        >
          <RefreshCw size={17} className={sync?.running ? 'spin' : ''} />
        </button>
        <button className="tb-icon-btn" onClick={() => void api('win:openSettings')} title="환경설정">
          <Settings size={17} />
        </button>
        {!isMac && <WindowControls maximized={maximized} />}
      </div>
    </header>
  )
}

export function WindowControls({ maximized, closeOnly }: { maximized?: boolean; closeOnly?: boolean }) {
  return (
    <div className="win-ctrls">
      {!closeOnly && (
        <>
          <button className="win-btn" onClick={() => void api('win:minimize')} aria-label="최소화" title="최소화">
            <Minus size={16} />
          </button>
          <button className="win-btn" onClick={() => void api('win:toggleMaximize')} aria-label={maximized ? '이전 크기로' : '최대화'} title={maximized ? '이전 크기로' : '최대화'}>
            {maximized ? <Copy size={13} style={{ transform: 'scaleX(-1)' }} /> : <Square size={13} />}
          </button>
        </>
      )}
      <button className="win-btn close" onClick={() => void api('win:close')} aria-label="닫기" title="닫기">
        <X size={17} />
      </button>
    </div>
  )
}

/** 보조 창(환경설정·출력 미리보기)용 작은 타이틀바 (44px) */
export function SubTitleBar({ title, children }: { title: string; children?: React.ReactNode }) {
  const { maximized, macClass } = useWindowState()
  return (
    <header className={`titlebar sub ${macClass}`} onDoubleClick={(e) => e.target === e.currentTarget && void api('win:toggleMaximize')}>
      <div className="tb-left">
        <AppLogo size={20} />
        <span className="tb-name">{title}</span>
      </div>
      <div className="tb-sub-center">{children}</div>
      {!isMac && <WindowControls maximized={maximized} />}
    </header>
  )
}
