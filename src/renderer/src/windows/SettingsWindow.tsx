// 환경설정 창 (10장) — 왼쪽 항목 목록 · 오른쪽 설정 내용. 변경은 항목마다 바로 저장하고 '저장됨'으로 알린다.
import { useEffect, useRef, useState, type ComponentType } from 'react'
import { Archive, Clock3, FileSpreadsheet, Monitor, Percent, Printer, ShieldCheck, Store, Truck, Upload, type LucideIcon } from 'lucide-react'
import { SubTitleBar } from '@/components/TitleBar'
import { onEvent } from '@/lib/api'
import { useApp } from '@/lib/app-context'
import { useIpc } from '@/hooks/useIpc'
import { SaveIndicator, SaveProvider } from './settings/common'
import StoreSection from './settings/StoreSection'
import { CollectSection, ExportSection, PrintSection, ShippingSection, UploadSection } from './settings/GeneralSections'
import SalesSection from './settings/SalesSection'
import PrivacySection from './settings/PrivacySection'
import BackupSection from './settings/BackupSection'
import DisplaySection from './settings/DisplaySection'
import './settings/settings.css'

export type SettingsSectionId = 'store' | 'collect' | 'shipping' | 'export' | 'upload' | 'print' | 'sales' | 'privacy' | 'backup' | 'display'

interface SectionDef {
  id: SettingsSectionId
  label: string
  desc: string
  icon: LucideIcon
  Comp: ComponentType
  /** 편집기가 자체 저장하는 화면은 저장 표시를 숨긴다 */
  ownSave?: boolean
}

const SECTIONS: SectionDef[] = [
  { id: 'store', label: '스토어 연결', desc: '커머스API 애플리케이션 ID·시크릿으로 내 스토어에 연결합니다.', icon: Store, Comp: StoreSection },
  { id: 'collect', label: '수집', desc: '주문을 언제, 얼마나 가져올지 정합니다.', icon: Clock3, Comp: CollectSection },
  { id: 'shipping', label: '발송 기본값', desc: '송장 만들기에 처음 채워 넣을 택배사·운임·박스수량입니다.', icon: Truck, Comp: ShippingSection },
  { id: 'export', label: '택배 엑셀 양식', desc: '택배사에 올릴 접수 엑셀의 열 구성과 저장 위치를 정합니다.', icon: FileSpreadsheet, Comp: ExportSection, ownSave: true },
  { id: 'upload', label: '송장정보 등록', desc: '택배사 결과 파일 양식과 여러 박스 송장 규칙입니다.', icon: Upload, Comp: UploadSection },
  { id: 'print', label: '물품명·출력', desc: '송장 물품명과 피킹 리스트·주문 내역서 설정입니다.', icon: Printer, Comp: PrintSection },
  { id: 'sales', label: '매출·수수료', desc: '매출 집계 기준과 수수료 추정 요율입니다.', icon: Percent, Comp: SalesSection },
  { id: 'privacy', label: '개인정보·데이터', desc: '개인정보 보관 기간과 처리 내역 보관, 데이터 폴더입니다.', icon: ShieldCheck, Comp: PrivacySection },
  { id: 'backup', label: '백업·복원', desc: '앱에만 있는 데이터(포장·송장 기록, 배송지 변경, 표시명)를 지킵니다.', icon: Archive, Comp: BackupSection },
  { id: 'display', label: '화면', desc: '테마와 글자 크기, 앱 정보입니다.', icon: Monitor, Comp: DisplaySection }
]

const ALIASES: Record<string, SettingsSectionId> = {
  connection: 'store',
  api: 'store',
  sync: 'collect',
  ship: 'shipping',
  template: 'export',
  templates: 'export',
  invoice: 'export',
  result: 'upload',
  label: 'print',
  fee: 'sales',
  fees: 'sales',
  pii: 'privacy',
  data: 'privacy',
  restore: 'backup',
  ui: 'display',
  theme: 'display',
  about: 'display',
  info: 'display',
  update: 'display'
}

export function normalizeSection(s: string | null | undefined): SettingsSectionId | null {
  if (!s) return null
  if (SECTIONS.some((x) => x.id === s)) return s as SettingsSectionId
  return ALIASES[s] ?? null
}

export default function SettingsWindow({ initialSection }: { initialSection?: string }) {
  const { settings } = useApp()
  const [section, setSection] = useState<SettingsSectionId>(normalizeSection(initialSection) ?? 'store')
  const [visited, setVisited] = useState<Set<SettingsSectionId>>(() => new Set([section]))
  const contentRef = useRef<HTMLDivElement>(null)
  const store = useIpc('store:info', undefined, { scopes: ['store'] })

  const go = (id: SettingsSectionId) => {
    setSection(id)
    setVisited((v) => (v.has(id) ? v : new Set([...v, id])))
    contentRef.current?.scrollTo({ top: 0 })
  }

  useEffect(
    () =>
      onEvent('navigate', (t) => {
        const id = normalizeSection(t.tab)
        if (id) go(id)
      }),
    []
  )

  const cur = SECTIONS.find((s) => s.id === section)!
  const storeWarn = store.data ? store.data.secretUnreadable || !store.data.hasSecret : false

  return (
    <div className="app st-window">
      <SubTitleBar title="환경설정" />
      <SaveProvider>
        <div className="st-layout">
          <nav className="st-nav" aria-label="환경설정 항목">
            {SECTIONS.map((s) => {
              const Icon = s.icon
              return (
                <button key={s.id} className={`st-nav-item ${s.id === section ? 'active' : ''}`} onClick={() => go(s.id)} aria-current={s.id === section ? 'page' : undefined}>
                  <Icon size={16} className="st-nav-icon" />
                  <span className="ellipsis">{s.label}</span>
                  {s.id === 'store' && storeWarn && <span className="st-nav-dot" title={store.data?.secretUnreadable ? 'API 키 재입력 필요' : '스토어 미연결'} />}
                </button>
              )
            })}
          </nav>
          <div className="st-main" ref={contentRef}>
            <div className="st-content">
              <header className="st-head">
                <div className="st-head-text">
                  <h2>{cur.label}</h2>
                  <p>{cur.desc}</p>
                </div>
                {!cur.ownSave && <SaveIndicator />}
              </header>
              {!settings ? (
                <div className="empty">
                  <span className="spinner" />
                </div>
              ) : (
                SECTIONS.filter((s) => visited.has(s.id)).map((s) => {
                  const C = s.Comp
                  return (
                    <div key={s.id} className="st-section" style={{ display: s.id === section ? undefined : 'none' }}>
                      <C />
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      </SaveProvider>
    </div>
  )
}
