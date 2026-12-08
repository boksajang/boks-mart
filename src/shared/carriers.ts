// 택배사 목록 — 네이버 커머스API '발송 처리' 택배사 코드(deliveryCompanyCode) 전체
// 앱 내부 키: 예전부터 쓰던 7개(LOGEN·CJ·LOTTE·HANJIN·EPOST·KDEXP·ETC)는 그대로, 나머지는 네이버 코드를 키로 쓴다.

/** 목록에서 묶어 보여 줄 구분 */
export type CarrierGroup = 'major' | 'cvs' | 'domestic' | 'intl'

export const CARRIER_GROUP_LABEL: Record<CarrierGroup, string> = {
  major: '주요 택배사',
  cvs: '편의점·우편',
  domestic: '그 밖의 택배·물류',
  intl: '국제·해외 배송'
}

export interface CarrierDef {
  label: string
  naverCode: string
  group: CarrierGroup
  /** 송장번호 길이 */
  digitsMin: number
  digitsMax: number
  /** 영문이 섞인 송장번호 허용 (국제 배송) */
  alnum: boolean
  /** 찾기용 다른 이름 */
  alias: string
}

// [키, 표시명, 네이버 코드, 구분, 찾기용 다른 이름]
const TABLE = [
  // 주요 택배사 — 예전 키 6개(예전 순서 그대로)는 송장번호 10~14자리 유지
  ['LOGEN', '로젠택배', 'KGB', 'major', 'KGB'],
  ['CJ', 'CJ대한통운', 'CJGLS', 'major', '대한통운 씨제이'],
  ['LOTTE', '롯데택배', 'HYUNDAI', 'major', '롯데글로벌로지스 현대택배'],
  ['HANJIN', '한진택배', 'HANJIN', 'major', ''],
  ['EPOST', '우체국택배', 'EPOST', 'major', '우체국 우편 소포'],
  ['KDEXP', '경동택배', 'KDEXP', 'major', ''],
  ['DAESIN', '대신택배', 'DAESIN', 'major', ''],
  ['ILYANG', '일양로지스', 'ILYANG', 'major', '일양택배'],
  ['KUNYOUNG', '건영택배', 'KUNYOUNG', 'major', ''],
  ['CHUNIL', '천일택배', 'CHUNIL', 'major', ''],
  ['HDEXP', '합동택배', 'HDEXP', 'major', ''],
  ['KIN', '경인택배', 'KIN', 'major', ''],
  ['SLX', 'SLX택배', 'SLX', 'major', ''],
  ['HOMEPICK', '홈픽택배', 'HOMEPICK', 'major', ''],
  ['NONGHYUP', '농협택배', 'NONGHYUP', 'major', ''],
  // 편의점·우편
  ['CVSNET', 'GS편의점택배(GSPostbox)', 'CVSNET', 'cvs', 'GS25 지에스 편의점 반값 GSPostbox택배'],
  ['CUPARCEL', 'CU편의점택배', 'CUPARCEL', 'cvs', '씨유 편의점 알뜰'],
  ['REGISTPOST', '우편등기', 'REGISTPOST', 'cvs', '우체국 등기'],
  ['GENERALPOST', '일반우편', 'GENERALPOST', 'cvs', '우체국'],
  ['GS25', 'GS편의점(퀵배달용)', 'GS25', 'cvs', 'GS25 지에스'],
  ['CU', 'CU편의점(퀵배달용)', 'CU', 'cvs', '씨유'],
  ['GSPOSTBOX', 'GSPostbox퀵', 'GSPOSTBOX', 'cvs', 'GS25 지에스'],
  // 국제·해외 배송
  ['EMS', 'EMS', 'EMS', 'intl', '우체국 국제특송'],
  ['KOREXG', 'CJ대한통운(국제택배)', 'KOREXG', 'intl', '대한통운'],
  ['HLCGLOBAL', '롯데글로벌로지스(국제택배)', 'HLCGLOBAL', 'intl', '롯데'],
  ['DHL', 'DHL', 'DHL', 'intl', ''],
  ['DHLDE', 'DHL(독일)', 'DHLDE', 'intl', ''],
  ['DHLGLOBALMAIL', 'DHLGlobalMail', 'DHLGLOBALMAIL', 'intl', ''],
  ['FEDEX', 'FEDEX', 'FEDEX', 'intl', '페덱스'],
  ['UPS', 'UPS', 'UPS', 'intl', ''],
  ['USPS', 'USPS', 'USPS', 'intl', ''],
  ['TNT', 'TNT', 'TNT', 'intl', ''],
  ['DPD', 'DPD', 'DPD', 'intl', ''],
  ['ARAMEX', 'ARAMEX', 'ARAMEX', 'intl', ''],
  ['SFEX', 'SFexpress', 'SFEX', 'intl', '순풍'],
  ['IPARCEL', 'i-parcel', 'IPARCEL', 'intl', ''],
  ['YUNDA', 'YUNDAEXPRESS', 'YUNDA', 'intl', ''],
  ['EZUSA', 'EZUSA', 'EZUSA', 'intl', ''],
  ['EUROPARCEL', 'EuroParcel', 'EUROPARCEL', 'intl', ''],
  ['ACE', 'ACEexpress', 'ACE', 'intl', ''],
  ['ACIEXPRESS', 'ACI', 'ACIEXPRESS', 'intl', ''],
  ['ADCAIR', 'ADC항운택배', 'ADCAIR', 'intl', ''],
  ['AIRWAY', 'AIRWAY익스프레스', 'AIRWAY', 'intl', ''],
  ['AIRBOY', 'AirboyExpress', 'AIRBOY', 'intl', ''],
  ['APEX', 'APEX', 'APEX', 'intl', ''],
  ['ARGO', 'ARGO', 'ARGO', 'intl', ''],
  ['CWAYEXPRESS', 'CwayExpress', 'CWAYEXPRESS', 'intl', ''],
  ['ECMSEXPRESS', 'ECMSExpress', 'ECMSEXPRESS', 'intl', ''],
  ['EFS', 'EFS', 'EFS', 'intl', ''],
  ['GPSLOGIX', 'GPSLOGIX', 'GPSLOGIX', 'intl', ''],
  ['GSIEXPRESS', 'GSI익스프레스', 'GSIEXPRESS', 'intl', ''],
  ['GSMNTON', 'GSMNTON', 'GSMNTON', 'intl', ''],
  ['MTINTER', '엠티인터내셔널', 'MTINTER', 'intl', ''],
  ['NDEXKOREA', 'NDEX KOREA', 'NDEXKOREA', 'intl', ''],
  ['SBGLS', 'SBGLS', 'SBGLS', 'intl', ''],
  ['TWOFASTEXPRESS', '2FAST익스프레스', 'TWOFASTEXPRESS', 'intl', ''],
  ['WIZWA', 'WIZWA', 'WIZWA', 'intl', ''],
  ['YJSWORLD', 'YJS글로벌', 'YJSWORLD', 'intl', ''],
  ['YJS', 'YJS글로벌(영국)', 'YJS', 'intl', ''],
  ['COSHIP', '캐나다쉬핑', 'COSHIP', 'intl', ''],
  ['KOKUSAI', '국제익스프레스', 'KOKUSAI', 'intl', ''],
  ['PANSTAR', '팬스타국제특송(PIEX)', 'PANSTAR', 'intl', ''],
  ['QXPRESS', '트랙스로지스', 'QXPRESS', 'intl', '큐익스프레스'],
  ['JIKGUMOON', '직구문', 'JIKGUMOON', 'intl', ''],
  ['PANTOS', 'LX판토스', 'PANTOS', 'intl', '판토스'],
  // 그 밖의 택배·물류 (가나다순 정렬은 아래에서)
  ['1004HOME', '1004HOME', '1004HOME', 'domestic', ''],
  ['GOP', 'GOP당일택배', 'GOP', 'domestic', ''],
  ['GOS', 'GOS당일택배', 'GOS', 'domestic', ''],
  ['GSFRESH', 'GSFresh', 'GSFRESH', 'domestic', ''],
  ['GSTHEFRESH', 'GS더프레시', 'GSTHEFRESH', 'domestic', ''],
  ['GTSLOGIS', 'GTS로지스', 'GTSLOGIS', 'domestic', ''],
  ['HYBRID', 'HI택배', 'HYBRID', 'domestic', ''],
  ['HY', 'HY', 'HY', 'domestic', ''],
  ['IK', 'IK물류', 'IK', 'domestic', ''],
  ['KGLNET', 'KGL네트웍스', 'KGLNET', 'domestic', ''],
  ['KT', 'KT EXPRESS', 'KT', 'domestic', ''],
  ['LGE', 'LG전자배송센터', 'LGE', 'domestic', ''],
  ['LTL', 'LTL', 'LTL', 'domestic', ''],
  ['SSG', 'SSG', 'SSG', 'domestic', ''],
  ['LOGISPARTNER', 'UFO로지스', 'LOGISPARTNER', 'domestic', ''],
  ['KY', '건영복합물류', 'KY', 'domestic', ''],
  ['KORYO', '고려택배', 'KORYO', 'domestic', ''],
  ['GDSP', '골드스넵스', 'GDSP', 'domestic', ''],
  ['GOODTOLUCK', '굿투럭', 'GOODTOLUCK', 'domestic', ''],
  ['NAEUN', '나은물류', 'NAEUN', 'domestic', ''],
  ['NOGOK', '노곡물류', 'NOGOK', 'domestic', ''],
  ['HANAROMART', '농협하나로마트', 'HANAROMART', 'domestic', ''],
  ['DAELIM', '대림통운', 'DAELIM', 'domestic', ''],
  ['DAEWOON', '대운글로벌', 'DAEWOON', 'domestic', ''],
  ['THEBAO', '더바오', 'THEBAO', 'domestic', ''],
  ['DODOFLEX', '도도플렉스', 'DODOFLEX', 'domestic', ''],
  ['DONGGANG', '동강물류', 'DONGGANG', 'domestic', ''],
  ['DONGJIN', '동진특송', 'DONGJIN', 'domestic', ''],
  ['CHAINLOGIS', '두발히어로당일택배', 'CHAINLOGIS', 'domestic', ''],
  ['DRABBIT', '딜리래빗', 'DRABBIT', 'domestic', ''],
  ['JMNP', '딜리박스', 'JMNP', 'domestic', ''],
  ['ONEDAYLOGIS', '라스트마일', 'ONEDAYLOGIS', 'domestic', ''],
  ['LINEEXP', '라인익스프레스', 'LINEEXP', 'domestic', ''],
  ['ROADSUNEXPRESS', '로드썬익스프레스', 'ROADSUNEXPRESS', 'domestic', ''],
  ['LOGISVALLEY', '로지스밸리', 'LOGISVALLEY', 'domestic', ''],
  ['POOLATHOME', '로지스올홈케어(풀앳홈)', 'POOLATHOME', 'domestic', ''],
  ['LOTOS', '로토스', 'LOTOS', 'domestic', ''],
  ['LOTTECHILSUNG', '롯데칠성', 'LOTTECHILSUNG', 'domestic', ''],
  ['MDLOGIS', '모든로지스(SLO)', 'MDLOGIS', 'domestic', ''],
  ['DASONG', '물류대장', 'DASONG', 'domestic', ''],
  ['BABABA', '바바바로지스', 'BABABA', 'domestic', ''],
  ['BANPOOM', '반품구조대', 'BANPOOM', 'domestic', ''],
  ['VALEX', '발렉스', 'VALEX', 'domestic', ''],
  ['SHIPNERGY', '배송하기좋은날', 'SHIPNERGY', 'domestic', ''],
  ['VROONG', '부릉', 'VROONG', 'domestic', ''],
  ['BRIDGE', '브릿지로지스', 'BRIDGE', 'domestic', ''],
  ['EKDP', '삼다수가정배송', 'EKDP', 'domestic', ''],
  ['SELC', '삼성전자물류', 'SELC', 'domestic', ''],
  ['SEORIM', '서림물류', 'SEORIM', 'domestic', ''],
  ['SWGEXP', '성원글로벌', 'SWGEXP', 'domestic', ''],
  ['SUNGHUN', '성훈물류', 'SUNGHUN', 'domestic', ''],
  ['SEBANG', '세방택배', 'SEBANG', 'domestic', ''],
  ['SMARTLOGIS', '스마트로지스', 'SMARTLOGIS', 'domestic', ''],
  ['SPARKLE', '스파클직배송', 'SPARKLE', 'domestic', ''],
  ['SPASYS1', '스페이시스원', 'SPASYS1', 'domestic', ''],
  ['CRLX', '시알로지텍', 'CRLX', 'domestic', ''],
  ['ANYTRACK', '애니트랙', 'ANYTRACK', 'domestic', ''],
  ['ABOUTPET', '어바웃펫', 'ABOUTPET', 'domestic', ''],
  ['ESTHER', '에스더쉬핑', 'ESTHER', 'domestic', ''],
  ['VENDORPIA', '벤더피아', 'VENDORPIA', 'domestic', ''],
  ['ACTCORE', '에이씨티앤코아', 'ACTCORE', 'domestic', ''],
  ['HKHOLDINGS', '에이치케이홀딩스', 'HKHOLDINGS', 'domestic', ''],
  ['NTLPS', '엔티엘피스', 'NTLPS', 'domestic', ''],
  ['TODAYPICKUP', '카카오T당일배송', 'TODAYPICKUP', 'domestic', '카카오'],
  ['RUSH', '오늘회러쉬', 'RUSH', 'domestic', ''],
  ['ALLIN', '올인닷컴', 'ALLIN', 'domestic', ''],
  ['ALLTAKOREA', '올타코리아', 'ALLTAKOREA', 'domestic', ''],
  ['WIDETECH', '와이드테크', 'WIDETECH', 'domestic', ''],
  ['YONGMA', '용마로지스', 'YONGMA', 'domestic', ''],
  ['DCOMMERCE', '우리동네커머스', 'DCOMMERCE', 'domestic', ''],
  ['WEVILL', '우리동네택배', 'WEVILL', 'domestic', ''],
  ['HONAM', '우리택배', 'HONAM', 'domestic', '호남택배'],
  ['WOORIHB', '우리한방택배', 'WOORIHB', 'domestic', ''],
  ['WOOJIN', '우진인터로지스', 'WOOJIN', 'domestic', ''],
  ['WOONGJI', '웅지익스프레스', 'WOONGJI', 'domestic', ''],
  ['WARPEX', '워펙스', 'WARPEX', 'domestic', ''],
  ['WINION', '위니온로지스', 'WINION', 'domestic', ''],
  ['WIHTYOU', '위드유당일택배', 'WIHTYOU', 'domestic', ''],
  ['WEMOVE', '위무브', 'WEMOVE', 'domestic', ''],
  ['UFREIGHT', '유프레이트코리아', 'UFREIGHT', 'domestic', ''],
  ['EUNHA', '은하쉬핑', 'EUNHA', 'domestic', ''],
  ['INNOS', '이노스(올인닷컴)', 'INNOS', 'domestic', ''],
  ['EMARTEVERYDAY', '이마트에브리데이', 'EMARTEVERYDAY', 'domestic', ''],
  ['ESTLA', '이스트라', 'ESTLA', 'domestic', ''],
  ['ETOMARS', '이투마스', 'ETOMARS', 'domestic', ''],
  ['ILSHIN', '일신모닝택배', 'ILSHIN', 'domestic', ''],
  ['GNETWORK', '자이언트', 'GNETWORK', 'domestic', ''],
  ['ZENIEL', '제니엘시스템', 'ZENIEL', 'domestic', ''],
  ['JLOGIST', '제이로지스트', 'JLOGIST', 'domestic', ''],
  ['GENIEGO', '지니고당일특급', 'GENIEGO', 'domestic', ''],
  ['GDAKOREA', '지디에이코리아', 'GDAKOREA', 'domestic', ''],
  ['GHSPEED', '지에이치스피드', 'GHSPEED', 'domestic', ''],
  ['CHOROC', '초록마을(외부연동)', 'CHOROC', 'domestic', ''],
  ['CHOROCMAEUL', '초록마을(네이버직연동)', 'CHOROCMAEUL', 'domestic', ''],
  ['KJT', '케이제이티', 'KJT', 'domestic', ''],
  ['QRUN', '큐런', 'QRUN', 'domestic', ''],
  ['CUBEFLOW', '큐브플로우', 'CUBEFLOW', 'domestic', ''],
  ['HEREWEGO', '탱고앤고', 'HEREWEGO', 'domestic', ''],
  ['TOMATO', '토마토앱', 'TOMATO', 'domestic', ''],
  ['TODAY', '투데이', 'TODAY', 'domestic', ''],
  ['TSG', '티에스지로지스', 'TSG', 'domestic', ''],
  ['TEAMFRESH', '팀프레시', 'TEAMFRESH', 'domestic', ''],
  ['PATEK', '파테크해운상공', 'PATEK', 'domestic', ''],
  ['XINPATEK', '파테크해운항공', 'XINPATEK', 'domestic', ''],
  ['PANASIA', '판월드로지스틱', 'PANASIA', 'domestic', ''],
  ['FOREVER', '퍼레버택배', 'FOREVER', 'domestic', ''],
  ['PULMUONE', '풀무원(로지스밸리)', 'PULMUONE', 'domestic', ''],
  ['FREDIT', '프레딧', 'FREDIT', 'domestic', ''],
  ['FRESHMATES', '프레시메이트', 'FRESHMATES', 'domestic', ''],
  ['KURLY', '컬리넥스트마일', 'KURLY', 'domestic', '마켓컬리'],
  ['PINGPONG', '핑퐁', 'PINGPONG', 'domestic', ''],
  ['HOWSER', '하우저', 'HOWSER', 'domestic', ''],
  ['HIVECITY', '하이브시티', 'HIVECITY', 'domestic', ''],
  ['HANDALUM', '한달음택배', 'HANDALUM', 'domestic', ''],
  ['HANDEX', '한덱스', 'HANDEX', 'domestic', ''],
  ['HANMI', '한미포스트', 'HANMI', 'domestic', ''],
  ['HANSSEM', '한샘', 'HANSSEM', 'domestic', ''],
  ['HANWOORI', '한우리물류', 'HANWOORI', 'domestic', ''],
  ['HPL', '한의사랑택배', 'HPL', 'domestic', ''],
  ['HERWUZUG', '허우적', 'HERWUZUG', 'domestic', ''],
  ['GLOVIS', '현대글로비스', 'GLOVIS', 'domestic', ''],
  ['HOMEINNO', '홈이노베이션로지스', 'HOMEINNO', 'domestic', ''],
  ['HOMEPICKTODAY', '홈픽오늘도착', 'HOMEPICKTODAY', 'domestic', ''],
  ['HOMEPLUSDELIVERY', '홈플러스', 'HOMEPLUSDELIVERY', 'domestic', ''],
  ['HOMEPLUSEXPRESS', '홈플러스익스프레스', 'HOMEPLUSEXPRESS', 'domestic', ''],
  ['CARGOPLEASE', '화물을부탁해', 'CARGOPLEASE', 'domestic', ''],
  ['HWATONG', '화통', 'HWATONG', 'domestic', ''],
  ['LETUS', '바로스', 'LETUS', 'domestic', ''],
  ['LETUS3PL', '레터스', 'LETUS3PL', 'domestic', ''],
  ['CASA', '신세계까사', 'CASA', 'domestic', ''],
  ['GCS', '지씨에스', 'GCS', 'domestic', ''],
  ['GKGLOBAL', '지케이글로벌', 'GKGLOBAL', 'domestic', ''],
  ['BRCH', '비알씨에이치', 'BRCH', 'domestic', ''],
  ['DNDN', '든든택배', 'DNDN', 'domestic', ''],
  ['GONELO', '고넬로', 'GONELO', 'domestic', ''],
  ['JCLS', 'JCLS', 'JCLS', 'domestic', ''],
  ['JWTNL', 'JWTNL', 'JWTNL', 'domestic', ''],
  // 목록에 없는 택배사 — 네이버 '기타택배'(CH1)로 발송처리
  ['ETC', '기타택배', 'CH1', 'domestic', '기타']
] as const satisfies readonly (readonly [string, string, string, CarrierGroup, string])[]

export type CarrierKey = (typeof TABLE)[number][0]

/** 예전부터 쓰던 키 — 송장번호 10~14자리 (그 밖은 8~20자리, 국제 배송은 영문·숫자 8~30자) */
const LEGACY_10_14 = new Set<string>(['LOGEN', 'CJ', 'LOTTE', 'HANJIN', 'EPOST', 'KDEXP'])
const GROUP_ORDER: CarrierGroup[] = ['major', 'cvs', 'domestic', 'intl']

function def(row: (typeof TABLE)[number]): CarrierDef {
  const [key, label, naverCode, group, alias] = row
  const intl = group === 'intl'
  return {
    label,
    naverCode,
    group,
    digitsMin: LEGACY_10_14.has(key) ? 10 : 8,
    digitsMax: LEGACY_10_14.has(key) ? 14 : intl ? 30 : 20,
    alnum: intl,
    alias
  }
}

export const CARRIERS: Record<CarrierKey, CarrierDef> = Object.fromEntries(TABLE.map((r) => [r[0], def(r)])) as Record<CarrierKey, CarrierDef>

/** 목록 순서: 구분(주요 → 편의점·우편 → 그 밖 → 국제) → 주요·편의점은 표 순서, 나머지는 가나다순. 기타택배는 맨 끝 */
export const CARRIER_KEYS: CarrierKey[] = (() => {
  const byGroup = (g: CarrierGroup) => TABLE.filter((r) => r[3] === g && r[0] !== 'ETC').map((r) => r[0])
  const sorted = (keys: CarrierKey[]) => [...keys].sort((a, b) => CARRIERS[a].label.localeCompare(CARRIERS[b].label, 'ko'))
  return [...byGroup('major'), ...byGroup('cvs'), ...sorted(byGroup('domestic')), ...sorted(byGroup('intl')), 'ETC']
})()

const KEY_SET = new Set<string>(CARRIER_KEYS)

export function isCarrierKey(v: unknown): v is CarrierKey {
  return typeof v === 'string' && KEY_SET.has(v)
}

/** 구분별 묶음 (목록 표시용) */
export function carrierGroups(): { group: CarrierGroup; label: string; keys: CarrierKey[] }[] {
  return GROUP_ORDER.map((g) => ({ group: g, label: CARRIER_GROUP_LABEL[g], keys: CARRIER_KEYS.filter((k) => CARRIERS[k].group === g) }))
}

export function carrierLabel(key: string | null | undefined): string {
  if (!key) return ''
  return isCarrierKey(key) ? CARRIERS[key].label : key
}

const squash = (s: string) => s.normalize('NFC').replace(/[\s()·_\-.]/g, '').toLowerCase()

/** 찾기 — 표시명·다른 이름·네이버 코드 일부가 맞으면 true */
export function carrierMatches(key: CarrierKey, query: string): boolean {
  const q = squash(query)
  if (!q) return true
  const d = CARRIERS[key]
  return [d.label, d.alias, d.naverCode, key].some((s) => s && squash(s).includes(q)) || d.alias.split(/\s+/).some((a) => a && squash(a).includes(q))
}

const BY_TEXT = new Map<string, CarrierKey>()
for (const k of CARRIER_KEYS) {
  const d = CARRIERS[k]
  for (const s of [d.label, d.naverCode, k]) if (s && !BY_TEXT.has(squash(s))) BY_TEXT.set(squash(s), k)
}

/** 셀 값(표시명·네이버 코드·앱 키) → 택배사. 모르면 null (앱이 만든 송장 입력 엑셀의 택배사 칸 읽기용) */
export function carrierFromText(text: string | null | undefined): CarrierKey | null {
  const s = squash(text ?? '')
  if (!s) return null
  return BY_TEXT.get(s) ?? null
}

/** 파일 이름 → 택배사 추정 (예: '로젠_결과.xlsx' → LOGEN). 모르면 null */
const CARRIER_NAME_HINTS: [CarrierKey, RegExp][] = [
  ['LOGEN', /로젠|logen|kgb/i],
  ['CJ', /cj|대한통운/i],
  ['LOTTE', /롯데|lotte/i],
  ['HANJIN', /한진|hanjin/i],
  ['EPOST', /우체국|epost|우편/i],
  ['KDEXP', /경동|kdexp/i],
  ['ILYANG', /일양|ilyang/i],
  ['DAESIN', /대신택배|daesin/i],
  ['KUNYOUNG', /건영/],
  ['CHUNIL', /천일/],
  ['HDEXP', /합동/]
]
export function carrierFromFileName(name: string | null | undefined): CarrierKey | null {
  const s = (name ?? '').normalize('NFC')
  return CARRIER_NAME_HINTS.find(([, re]) => re.test(s))?.[0] ?? null
}

export function carrierFromNaverCode(code: string | null | undefined): CarrierKey | null {
  if (!code) return null
  return CARRIER_KEYS.find((k) => CARRIERS[k].naverCode === code) ?? null
}

// ── 송장번호 규칙 ──────────────────────────────────────────

export interface TrackingRule {
  digitsMin: number
  digitsMax: number
  alnum: boolean
}

export function trackingRule(carrier: string | null | undefined): TrackingRule {
  const d = isCarrierKey(carrier) ? CARRIERS[carrier] : CARRIERS.ETC
  return { digitsMin: d.digitsMin, digitsMax: d.digitsMax, alnum: d.alnum }
}

/** 공백·하이픈을 빼고, 영문 허용 규칙이면 대문자로 */
export function normTracking(v: string | null | undefined, rule?: Pick<TrackingRule, 'alnum'>): string {
  const s = String(v ?? '').replace(/[\s-]/g, '')
  return rule?.alnum ? s.toUpperCase() : s
}

export function isValidTracking(v: string | null | undefined, rule: TrackingRule): boolean {
  const s = normTracking(v, rule)
  if (s.length < rule.digitsMin || s.length > rule.digitsMax) return false
  return rule.alnum ? /^[A-Z0-9]+$/.test(s) && /\d/.test(s) : /^\d+$/.test(s)
}

/** 안내 문구: '숫자 10~14자리' / '영문·숫자 8~30자' */
export function trackingRuleText(rule: TrackingRule): string {
  return rule.alnum ? `영문·숫자 ${rule.digitsMin}~${rule.digitsMax}자` : `숫자 ${rule.digitsMin}~${rule.digitsMax}자리`
}
