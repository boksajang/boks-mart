// 화면 — 테마, 글자 크기, 앱 정보(버전·업데이트 확인·프로젝트 주소)
import { useEffect, useState } from 'react'
import { Download, ExternalLink, Monitor, Moon, RefreshCw, Sun } from 'lucide-react'
import type { FontSize, ThemeMode } from '@shared/settings'
import type { AppInfo } from '@shared/ipc'
import { APP_TITLE } from '@shared/constants'
import { api } from '@/lib/api'
import { useSettings } from '@/lib/app-context'
import { Segmented } from '@/components/Inputs'
import { AppLogo } from '@/components/AppLogo'
import pkg from '../../../../../package.json'
import { Group, Row, errMsg, useSave } from './common'

type UpdateResult = { current: string; latest: string | null; url: string | null; hasUpdate: boolean; notes?: string; pageUrl?: string | null; error?: string }

const meta = pkg as { boksMart?: { updateUrl?: string } }
/** 소스 배포 프로젝트 — 별도 문의처 없이 저장소 주소만 안내한다 */
const PROJECT_URL = /^https?:\/\//i.test(meta.boksMart?.updateUrl ?? '') ? meta.boksMart!.updateUrl! : null

export default function DisplaySection() {
  const ui = useSettings().ui
  const { save } = useSave()
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [upd, setUpd] = useState<UpdateResult | null>(null)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    void api('app:info').then(setInfo).catch(() => {})
  }, [])

  const check = async () => {
    setChecking(true)
    try {
      setUpd(await api('app:checkUpdate'))
    } catch (e) {
      setUpd({ current: info?.version ?? '', latest: null, url: null, hasUpdate: false, error: errMsg(e) })
    } finally {
      setChecking(false)
    }
  }

  return (
    <>
      <Group title="화면">
        <Row label="테마" hint="시스템을 고르면 운영체제의 다크·라이트 설정을 따릅니다.">
          <Segmented<ThemeMode>
            value={ui.theme}
            options={[
              { value: 'light', label: <span className="inline"><Sun size={13} /> 라이트</span> },
              { value: 'dark', label: <span className="inline"><Moon size={13} /> 다크</span> },
              { value: 'system', label: <span className="inline"><Monitor size={13} /> 시스템</span> }
            ]}
            onChange={(v) => void save({ ui: { theme: v } })}
          />
        </Row>
        <Row label="글자 크기">
          <Segmented<FontSize>
            value={ui.fontSize}
            options={[
              { value: 'small', label: '작게' },
              { value: 'normal', label: '보통' },
              { value: 'large', label: '크게' }
            ]}
            onChange={(v) => void save({ ui: { fontSize: v } })}
          />
        </Row>
      </Group>

      <Group title="앱 정보">
        <div className="st-about">
          <AppLogo size={44} />
          <div className="st-about-body">
            <div className="st-about-name">
              {APP_TITLE} <span className="faint">boks-mart</span>
            </div>
            <div className="muted">
              버전 {info?.version ?? '…'} · DB 구조 v{info?.schemaVersion ?? '…'} · Electron {info?.electron ?? '…'} · {platformLabel(info?.platform)}
              {info?.isDev && <span className="badge orange" style={{ marginLeft: 6 }}>개발 모드</span>}
            </div>
          </div>
        </div>
        <Row label="업데이트 확인" hint="자동 업데이트는 하지 않습니다. 새 버전은 프로그램 파일만 덮어쓰면 되고 data·output 폴더는 그대로 둡니다." align="start">
          <div className="col" style={{ gap: 8 }}>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button className="btn" onClick={() => void check()} disabled={checking}>
                <RefreshCw size={14} className={checking ? 'spin' : ''} /> 새 버전 확인
              </button>
              {upd && !upd.error && !upd.hasUpdate && <span className="text-accent">최신 버전을 사용하고 있습니다. (v{upd.current})</span>}
              {upd?.error && <span className="text-warn">{upd.error}</span>}
              {upd?.error && upd.pageUrl && (
                <button className="btn ghost sm" onClick={() => void api('app:openExternal', upd.pageUrl!)}>
                  <ExternalLink size={13} /> 배포 페이지 열기
                </button>
              )}
            </div>
            {upd?.hasUpdate && (
              <div className="st-alert green">
                <Download size={18} />
                <div>
                  <div className="st-alert-title">새 버전 v{upd.latest}이 있습니다 (현재 v{upd.current})</div>
                  <div className="st-alert-text">내려받은 파일로 앱 폴더의 프로그램 파일만 덮어쓰세요. 처음 실행할 때 데이터를 자동으로 백업한 뒤 변환합니다.</div>
                  {upd.notes && <div className="st-alert-text st-update-notes">{upd.notes}</div>}
                  {upd.url && (
                    <button className="btn primary sm" style={{ marginTop: 8 }} onClick={() => void api('app:openExternal', upd.url!)}>
                      <ExternalLink size={13} /> 다운로드 페이지 열기
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </Row>
        {PROJECT_URL && (
          <Row label="프로젝트" hint="소스 코드와 배포 파일이 있는 곳입니다.">
            <button className="btn ghost" onClick={() => void api('app:openExternal', PROJECT_URL)}>
              <ExternalLink size={14} /> GitHub 저장소 열기
            </button>
          </Row>
        )}
      </Group>
    </>
  )
}

function platformLabel(p?: string): string {
  if (!p) return '…'
  return p === 'win32' ? 'Windows' : p === 'darwin' ? 'macOS' : p
}
