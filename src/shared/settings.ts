import { isCarrierKey, type CarrierKey } from './constants'
import { DEFAULT_LABEL_SEPARATOR } from './label'

export const FARE_TYPES = ['신용', '선불', '착불'] as const
export type FareType = (typeof FARE_TYPES)[number]
export type ThemeMode = 'system' | 'light' | 'dark'
export type FontSize = 'small' | 'normal' | 'large'
export type BundleMode = 'app' | 'carrier' | 'none'
export type MultiBoxRule = 'first' | 'last' | 'ask'
export type LabelRule = 'productName' | 'displayName' | 'displayNameOption' | 'fixed'
/** 여러 품목일 때 송장 물품명: 첫 품목 외 N건 / 구분자로 나열 / 셀 안 줄바꿈 */
export const LABEL_MULTI = ['suffix', 'join', 'newline'] as const
export type LabelMulti = (typeof LABEL_MULTI)[number]
/** 송장 물품명의 품목별 수량 표기: 안 함 / 품명 [2] / 품명 x 2 / 품명 - 2 */
export const LABEL_QTY = ['none', 'bracket', 'times', 'dash'] as const
export type LabelQty = (typeof LABEL_QTY)[number]
export type PickingSort = 'pickOrder' | 'displayName' | 'quantity'
export type SalesBasis = 'payment' | 'dispatch'
export type SalesGrade = 'small' | 'mid1' | 'mid2' | 'mid3' | 'general'

export interface Settings {
  collect: {
    autoOnStart: boolean
    refreshMinutes: 0 | 5 | 10 | 30
    initialDays: 7 | 30 | 90
    resyncDays: 30 | 60 | 90
    notify: boolean
  }
  shipping: {
    /** 계약 택배사가 있는지 — false면 택배사 양식 없이 앱이 만든 송장 입력 엑셀을 쓴다 */
    contract: boolean
    /** 계약 택배사 (계약이 없으면 주로 쓰는 택배사 — 송장 입력 엑셀의 택배사 칸 기본값) */
    carrier: CarrierKey
    fareType: FareType
    fare: number | null
    boxQty: number
    bundleMode: BundleMode
    delayWarnBusinessDays: number
    sender: { include: boolean; name: string; tel: string; address: string }
  }
  export: {
    defaultTemplateId: number | null
    /** 앱폴더 기준 상대경로('output') 또는 앱폴더 밖이면 절대경로 */
    outputDir: string
    fileNamePattern: string
    /** true면 저장할 때마다 저장 위치를 묻는다 (기본 위치는 outputDir) */
    askSaveLocation: boolean
    /** 엑셀 저장 후 송장정보 등록 화면으로 이동 */
    goToUploadAfterExport: boolean
  }
  upload: {
    multiBoxRule: MultiBoxRule
  }
  print: {
    labelRule: LabelRule
    labelFixedText: string
    labelMaxLength: number
    labelMulti: LabelMulti
    labelQty: LabelQty
    /** 구분자로 나열할 때 품목 사이 글자 (앞뒤 공백 포함 그대로) */
    labelSeparator: string
    pickingSort: PickingSort
    storeName: string
    thanksMessage: string
  }
  sales: {
    basis: SalesBasis
    weekStart: 'mon' | 'sun'
    includeShippingFee: boolean
    grade: SalesGrade
    gradeRates: Record<SalesGrade, number>
    /** 판매수수료율(VAT 별도) */
    saleRateNormal: number
    saleRateMarketing: number
    simpleEstimate: boolean
    simpleRate: number
  }
  privacy: {
    piiRetentionDays: number
    jobRetentionDays: 90 | 365 | 1095
  }
  backup: {
    autoDaily: boolean
    keepDaily: number
    exportDir: string | null
    weeklyExportReminder: boolean
    lastExportAt: string | null
  }
  ui: {
    theme: ThemeMode
    fontSize: FontSize
  }
  /** 초기 설정 마법사 완료 여부 */
  wizardDone: boolean
  /** 테스트 모드(네이버 반영 잠금) — 켜면 네이버 상태 변경·주문 수집을 하지 않고 앱 안에서만 처리 */
  testMode: {
    naverLock: boolean
    since: string | null
    /** 켤 때 만든 백업 (앱폴더 기준 경로) — 끝난 뒤 이 백업으로 복원하면 실제 상태로 돌아감 */
    backupFile: string | null
  }
}

export const DEFAULT_SETTINGS: Settings = {
  collect: { autoOnStart: true, refreshMinutes: 10, initialDays: 30, resyncDays: 30, notify: true },
  shipping: {
    contract: true,
    carrier: 'LOGEN',
    fareType: '신용',
    fare: null,
    boxQty: 1,
    bundleMode: 'app',
    delayWarnBusinessDays: 2,
    sender: { include: false, name: '', tel: '', address: '' }
  },
  export: { defaultTemplateId: null, outputDir: 'output', fileNamePattern: '{택배사}_{YYMMDD}_{HHmm}', askSaveLocation: false, goToUploadAfterExport: true },
  upload: { multiBoxRule: 'first' },
  print: {
    labelRule: 'displayName',
    labelFixedText: '생활용품',
    labelMaxLength: 30,
    labelMulti: 'suffix',
    labelQty: 'none',
    labelSeparator: DEFAULT_LABEL_SEPARATOR,
    pickingSort: 'pickOrder',
    storeName: '',
    thanksMessage: '주문해 주셔서 감사합니다.'
  },
  sales: {
    basis: 'payment',
    weekStart: 'mon',
    includeShippingFee: false,
    grade: 'small',
    // 주문관리수수료(Npay 수수료, VAT 포함) — 스마트스토어센터 ‘네이버페이 수수료 안내’ 기준. 환경설정에서 수정 가능
    gradeRates: { small: 1.947, mid1: 2.563, mid2: 2.728, mid3: 3.003, general: 3.63 },
    saleRateNormal: 2.73,
    saleRateMarketing: 0.91,
    simpleEstimate: false,
    simpleRate: 6
  },
  privacy: { piiRetentionDays: 90, jobRetentionDays: 365 },
  backup: { autoDaily: true, keepDaily: 14, exportDir: null, weeklyExportReminder: true, lastExportAt: null },
  ui: { theme: 'system', fontSize: 'normal' },
  wizardDone: false,
  testMode: { naverLock: false, since: null, backupFile: null }
}

export const SALES_GRADE_LABEL: Record<SalesGrade, string> = {
  small: '영세',
  mid1: '중소1',
  mid2: '중소2',
  mid3: '중소3',
  general: '일반'
}

/** 깊은 병합 — 저장된 값에 새 버전 기본값을 채워 넣는다 */
export function mergeSettings(base: Settings, patch: unknown): Settings {
  const out: Record<string, unknown> = structuredClone(base) as unknown as Record<string, unknown>
  const walk = (dst: Record<string, unknown>, src: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(src)) {
      if (!(k in dst)) continue
      const d = dst[k]
      if (d && typeof d === 'object' && !Array.isArray(d) && v && typeof v === 'object' && !Array.isArray(v)) {
        walk(d as Record<string, unknown>, v as Record<string, unknown>)
      } else if (v !== undefined) {
        dst[k] = v
      }
    }
  }
  if (patch && typeof patch === 'object') walk(out, patch as Record<string, unknown>)
  const s = out as unknown as Settings
  // 예전 이름('/'로 구분 → 구분자로 나열)·목록에 없는 값 보정
  if ((s.print.labelMulti as string) === 'slash') s.print.labelMulti = 'join'
  if (!LABEL_MULTI.includes(s.print.labelMulti)) s.print.labelMulti = base.print.labelMulti
  if (!LABEL_QTY.includes(s.print.labelQty)) s.print.labelQty = base.print.labelQty
  if (typeof s.print.labelSeparator !== 'string') s.print.labelSeparator = base.print.labelSeparator
  if (!isCarrierKey(s.shipping.carrier)) s.shipping.carrier = base.shipping.carrier
  if (typeof s.shipping.contract !== 'boolean') s.shipping.contract = base.shipping.contract
  // 계약 택배사가 없으면 '택배사 프로그램에 맡김' 합포장은 쓸 수 없다
  if (!s.shipping.contract && s.shipping.bundleMode === 'carrier') s.shipping.bundleMode = 'app'
  return s
}

/** 연결 정보(config.json) — DB와 별도로 파일에 둔다 */
export interface StoreConnectionInfo {
  clientId: string
  hasSecret: boolean
  /** 암호화된 시크릿 복호화 실패(다른 PC로 이동) */
  secretUnreadable: boolean
  storeName: string | null
  connectedAt: string | null
}
