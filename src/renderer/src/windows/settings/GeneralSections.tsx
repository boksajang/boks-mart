// 수집 · 발송 기본값 · 택배 엑셀 양식 · 송장 올리기 · 물품명·출력
import { CARRIERS, CARRIER_KEYS, type CarrierKey } from '@shared/constants'
import { FARE_TYPES, type BundleMode, type FareType, type LabelMulti, type LabelQty, type LabelRule, type MultiBoxRule, type PackingUnit, type PickingSort, type Settings } from '@shared/settings'
import { AlertTriangle } from 'lucide-react'
import { DEFAULT_LABEL_SEPARATOR, formatLabel, showLines } from '@shared/label'
import { NumberInput, Segmented, Select } from '@/components/Inputs'
import { useSettings } from '@/lib/app-context'
import TemplateEditor from '@/pages/invoice/TemplateEditor'
import ResultTemplatesEditor from '@/pages/invoice/ResultTemplatesEditor'
import { Group, Row, Switch, TextInput, useSave } from './common'

// ── 수집 ────────────────────────────────────────────────

export function CollectSection() {
  const s = useSettings().collect
  const { save } = useSave()
  const set = (p: Partial<Settings['collect']>) => void save({ collect: p })
  return (
    <Group>
      <Row label="실행 시 자동 수집" hint="앱을 켜면 백그라운드에서 새 주문과 변경 내역을 가져옵니다.">
        <Switch checked={s.autoOnStart} onChange={(v) => set({ autoOnStart: v })} label={s.autoOnStart ? '켜기' : '끄기'} />
      </Row>
      <Row label="자동 새로고침 주기" hint="앱이 켜져 있는 동안 이 주기로 주문을 다시 가져옵니다.">
        <Segmented
          value={s.refreshMinutes}
          options={[
            { value: 0, label: '끄기' },
            { value: 5, label: '5분' },
            { value: 10, label: '10분' },
            { value: 30, label: '30분' }
          ]}
          onChange={(v) => set({ refreshMinutes: v })}
        />
      </Row>
      <Row label="최초 수집 기간" hint="처음 연결했을 때 가져올 주문 기간입니다.">
        <Segmented
          value={s.initialDays}
          options={[
            { value: 7, label: '최근 7일' },
            { value: 30, label: '최근 30일' },
            { value: 90, label: '최근 90일' }
          ]}
          onChange={(v) => set({ initialDays: v })}
        />
      </Row>
      <Row label="상태 재동기화 범위" hint="반품·구매확정 등 늦게 바뀌는 상태를 다시 확인하는 기간입니다.">
        <Segmented
          value={s.resyncDays}
          options={[
            { value: 30, label: '최근 30일' },
            { value: 60, label: '최근 60일' },
            { value: 90, label: '최근 90일' }
          ]}
          onChange={(v) => set({ resyncDays: v })}
        />
      </Row>
      <Row label="새 주문·취소요청 알림" hint="운영체제 알림으로 알려 드립니다.">
        <Switch checked={s.notify} onChange={(v) => set({ notify: v })} label={s.notify ? '켜기' : '끄기'} />
      </Row>
    </Group>
  )
}

// ── 발송 기본값 (마법사와 공용 입력) ───────────────────────

export const CARRIER_OPTIONS = CARRIER_KEYS.map((k) => ({ value: k, label: CARRIERS[k].label }))
export const FARE_OPTIONS = FARE_TYPES.map((v) => ({ value: v, label: v }))
export const BUNDLE_OPTIONS: { value: BundleMode; label: string }[] = [
  { value: 'app', label: '앱에서 묶기' },
  { value: 'carrier', label: '택배사 프로그램에 맡김' },
  { value: 'none', label: '사용 안 함' }
]

type Shipping = Settings['shipping']

export function ShippingFields({ value, onChange, wizard }: { value: Shipping; onChange: (p: Partial<Shipping>) => void; wizard?: boolean }) {
  return (
    <>
      <Row label="택배사">
        <Select<CarrierKey> value={value.carrier} options={CARRIER_OPTIONS} onChange={(v) => onChange({ carrier: v })} width={180} />
      </Row>
      <Row label="운임구분">
        <Segmented<FareType> value={value.fareType} options={FARE_OPTIONS} onChange={(v) => onChange({ fareType: v })} />
      </Row>
      <Row label={wizard ? <>기본 운임 <span className="st-req">필수</span></> : '기본 운임'} hint="택배 엑셀의 운임 칸에 들어갑니다. 계약 운임을 입력하세요.">
        <span className="inline">
          <NumberInput value={value.fare} onChange={(v) => onChange({ fare: v })} min={0} max={1000000} width={120} placeholder="예: 3000" />
          <span className="muted">원</span>
        </span>
      </Row>
      <Row label="기본 박스수량">
        <span className="inline">
          <NumberInput value={value.boxQty} onChange={(v) => onChange({ boxQty: v ?? 1 })} min={1} max={99} width={80} />
          <span className="muted">개</span>
        </span>
      </Row>
      <Row label="합포장 방식" hint="같은 날 같은 주소로 온 주문을 한 상자로 묶는 방법입니다.">
        <Select<BundleMode> value={value.bundleMode} options={BUNDLE_OPTIONS} onChange={(v) => onChange({ bundleMode: v })} width={220} />
      </Row>
      {!wizard && (
        <Row label="발송지연 경고 기준" hint="결제 후 이 영업일이 지나도록 발송하지 않은 주문을 주황색으로 표시합니다.">
          <span className="inline">
            <span className="muted">결제 후</span>
            <NumberInput value={value.delayWarnBusinessDays} onChange={(v) => onChange({ delayWarnBusinessDays: v ?? 2 })} min={1} max={14} width={70} />
            <span className="muted">영업일</span>
          </span>
        </Row>
      )}
      <Row label={wizard ? <>보내는 사람 <span className="st-opt">선택</span></> : '보내는 사람'} hint="체크하면 택배 엑셀에 보내는 사람 정보를 넣습니다." align="start">
        <div className="col" style={{ gap: 8, width: '100%' }}>
          <Switch checked={value.sender.include} onChange={(v) => onChange({ sender: { ...value.sender, include: v } })} label="택배 엑셀에 포함" />
          <div className="st-sender">
            <TextInput value={value.sender.name} onCommit={(v) => onChange({ sender: { ...value.sender, name: v } })} placeholder="이름 또는 상호" maxLength={40} />
            <TextInput value={value.sender.tel} onCommit={(v) => onChange({ sender: { ...value.sender, tel: v } })} placeholder="전화번호" type="tel" maxLength={20} />
            <TextInput className="wide" value={value.sender.address} onCommit={(v) => onChange({ sender: { ...value.sender, address: v } })} placeholder="주소" maxLength={200} />
          </div>
        </div>
      </Row>
    </>
  )
}

export function ShippingSection() {
  const s = useSettings().shipping
  const { save } = useSave()
  return (
    <Group>
      <ShippingFields value={s} onChange={(p) => void save({ shipping: p })} />
    </Group>
  )
}

// ── 택배 엑셀 양식 (송장 담당 편집기 포함) ────────────────

export function ExportSection() {
  return (
    <div className="st-embed">
      <TemplateEditor />
    </div>
  )
}

// ── 송장 올리기 ──────────────────────────────────────────

export function UploadSection() {
  const s = useSettings().upload
  const { save } = useSave()
  return (
    <>
      <Group>
        <Row label="여러 박스 송장 규칙" hint="한 포장에 송장번호가 여러 개일 때 네이버에 보낼 번호입니다.">
          <Segmented<MultiBoxRule>
            value={s.multiBoxRule}
            options={[
              { value: 'first', label: '첫 번째 번호' },
              { value: 'last', label: '마지막 번호' },
              { value: 'ask', label: '매번 선택' }
            ]}
            onChange={(v) => void save({ upload: { multiBoxRule: v } })}
          />
        </Row>
      </Group>
      <Group title="결과 파일 양식">
        <div className="st-embed">
          <ResultTemplatesEditor />
        </div>
      </Group>
    </>
  )
}

// ── 물품명·출력 ──────────────────────────────────────────

const EXAMPLE_ITEMS = [
  { name: '호텔수건', qty: 2 },
  { name: '텀블러', qty: 1 },
  { name: '칫솔', qty: 3 }
]

export function PrintSection() {
  const s = useSettings().print
  const { save } = useSave()
  const set = (p: Partial<Settings['print']>) => void save({ print: p })
  return (
    <>
      <Group title="송장 물품명">
        <Row label="물품명 규칙" hint="택배 엑셀의 물품명 칸에 넣을 내용입니다." align="start">
          <div className="col" style={{ gap: 8 }}>
            <Select<LabelRule>
              value={s.labelRule}
              options={[
                { value: 'productName', label: '상품명 (네이버 원래 이름)' },
                { value: 'displayName', label: '표시명' },
                { value: 'displayNameOption', label: '표시명 + 옵션' },
                { value: 'fixed', label: '고정 문구' }
              ]}
              onChange={(v) => set({ labelRule: v })}
              width={240}
            />
            {s.labelRule === 'fixed' && <TextInput value={s.labelFixedText} onCommit={(v) => set({ labelFixedText: v || '생활용품' })} placeholder="예: 생활용품" width={240} maxLength={50} />}
          </div>
        </Row>
        <Row
          label="여러 품목일 때"
          hint="한 포장에 품목이 여러 개일 때 물품명 칸에 넣는 방식입니다."
          align="start"
        >
          <div className="col" style={{ gap: 6, alignItems: 'flex-start', minWidth: 0 }}>
            <Segmented<LabelMulti>
              value={s.labelMulti}
              options={[
                { value: 'suffix', label: "' 외 N건'으로 표시" },
                { value: 'join', label: '구분자로 나열' },
                { value: 'newline', label: '줄바꿈 (셀 안 Enter)' }
              ]}
              onChange={(v) => set({ labelMulti: v })}
            />
            {s.labelMulti === 'join' && (
              <span className="inline">
                <span className="muted">구분자</span>
                <TextInput value={s.labelSeparator} onCommit={(v) => set({ labelSeparator: v })} placeholder={DEFAULT_LABEL_SEPARATOR} width={90} maxLength={10} trim={false} />
                <span className="faint">앞뒤 공백도 그대로 들어갑니다. 비우면 기본값(' / ')</span>
              </span>
            )}
            <span className="faint st-label-example">
              예) {showLines(formatLabel(EXAMPLE_ITEMS, s))}
              {s.labelMulti === 'newline' && ' (한 칸 안에서 줄바꿈)'}
            </span>
            {s.labelMulti === 'newline' && (
              <div className="st-alert orange st-label-warn" role="alert">
                <AlertTriangle size={16} />
                <div className="st-alert-text">택배사에 따라 줄바꿈이 되지 않는 경우가 있으므로, 반드시 테스트 후 적용하세요.</div>
              </div>
            )}
          </div>
        </Row>
        <Row label="품명에 수량 표시" hint="품목마다 주문 수량을 품명 뒤에 붙입니다. 이름이 같은 품목은 수량을 더해 한 번만 적습니다.">
          <Segmented<LabelQty>
            value={s.labelQty}
            options={[
              { value: 'none', label: '표시 안 함' },
              { value: 'bracket', label: '품명 [2]' },
              { value: 'times', label: '품명 x 2' },
              { value: 'dash', label: '품명 - 2' }
            ]}
            onChange={(v) => set({ labelQty: v })}
          />
        </Row>
        <Row label="물품명 글자수 제한" hint={s.labelMulti === 'newline' ? '줄마다 이 글자 수를 넘으면 품명 뒤를 줄여 넣습니다. 수량 표기는 남깁니다.' : "넘치면 품명 뒤를 줄여 넣고 수량 표기는 남깁니다. 구분자로 나열할 때는 들어가는 만큼 나열하고 나머지는 ' 외 N건'으로 붙입니다."}>
          <span className="inline">
            <NumberInput value={s.labelMaxLength} onChange={(v) => set({ labelMaxLength: v ?? 30 })} min={5} max={200} width={80} />
            <span className="muted">자</span>
          </span>
        </Row>
      </Group>
      <Group title="출력물">
        <Row label="피킹 리스트 정렬">
          <Segmented<PickingSort>
            value={s.pickingSort}
            options={[
              { value: 'pickOrder', label: '피킹 순서' },
              { value: 'displayName', label: '표시명' },
              { value: 'quantity', label: '수량 많은 순' }
            ]}
            onChange={(v) => set({ pickingSort: v })}
          />
        </Row>
        <Row label="포장 확인표 단위" hint="포장별 1장은 주문자·배송지·금액이 들어간 주문 내역서로 출력합니다.">
          <Segmented<PackingUnit>
            value={s.packingUnit}
            options={[
              { value: 'combined', label: '표 1장에 모아서' },
              { value: 'perPackage', label: '포장별 1장 (주문 내역서)' }
            ]}
            onChange={(v) => set({ packingUnit: v })}
          />
        </Row>
        <Row label="출력물 스토어명" hint="포장 확인표·주문 내역서에 표시합니다. 주문 내역서 구매처는 '스마트스토어(스토어명)'으로 나옵니다.">
          <TextInput value={s.storeName} onCommit={(v) => set({ storeName: v })} placeholder="예) 복스마트" width={280} maxLength={60} />
        </Row>
        <Row label="감사 문구" hint="주문 내역서 아래에 넣을 인사말입니다.">
          <TextInput value={s.thanksMessage} onCommit={(v) => set({ thanksMessage: v })} placeholder="주문해 주셔서 감사합니다." width="100%" maxLength={120} />
        </Row>
        <Row label="프린터" hint="인쇄할 때 미리보기 창에서 프린터를 고릅니다.">
          <span className="muted">시스템 기본 프린터 · 용지 A4 세로</span>
        </Row>
      </Group>
    </>
  )
}
