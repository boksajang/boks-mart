// 매출·수수료 — 매출 기준일, 주 시작 요일, 배송비 포함, 매출 등급 요율표, 판매수수료, 간편 추정
import { RotateCcw } from 'lucide-react'
import { DEFAULT_SETTINGS, SALES_GRADE_LABEL, type SalesBasis, type SalesGrade, type Settings } from '@shared/settings'
import { NumberInput, Segmented } from '@/components/Inputs'
import { useSettings } from '@/lib/app-context'
import { Group, Row, Switch, useSave } from './common'

const GRADES: SalesGrade[] = ['small', 'mid1', 'mid2', 'mid3', 'general']

export default function SalesSection() {
  const s = useSettings().sales
  const { save } = useSave()
  const set = (p: Partial<Settings['sales']>) => void save({ sales: p })
  const setRate = (g: SalesGrade, v: number | null) => {
    if (v === null) return
    void save({ sales: { gradeRates: { ...s.gradeRates, [g]: v } } })
  }
  const def = DEFAULT_SETTINGS.sales
  return (
    <>
      <Group title="매출 집계">
        <Row label="매출 기준일" hint="대시보드·현황에서 매출을 어느 날짜로 셀지 정합니다.">
          <Segmented<SalesBasis>
            value={s.basis}
            options={[
              { value: 'payment', label: '결제일' },
              { value: 'dispatch', label: '발송일' }
            ]}
            onChange={(v) => set({ basis: v })}
          />
        </Row>
        <Row label="주 시작 요일">
          <Segmented<'mon' | 'sun'>
            value={s.weekStart}
            options={[
              { value: 'mon', label: '월요일' },
              { value: 'sun', label: '일요일' }
            ]}
            onChange={(v) => set({ weekStart: v })}
          />
        </Row>
        <Row label="배송비 포함">
          <Segmented<'y' | 'n'>
            value={s.includeShippingFee ? 'y' : 'n'}
            options={[
              { value: 'y', label: '매출액에 포함' },
              { value: 'n', label: '별도 표시만' }
            ]}
            onChange={(v) => set({ includeShippingFee: v === 'y' })}
          />
        </Row>
      </Group>

      <Group
        title="매출 등급 · 주문관리수수료 (VAT 포함)"
        actions={
          <button
            className="btn sm ghost"
            onClick={() => void save({ sales: { gradeRates: { ...def.gradeRates } } })}
            title="요율을 기본값으로 되돌립니다"
          >
            <RotateCcw size={13} /> 기본 요율
          </button>
        }
      >
        <div className="st-pad">
          <table className="st-table st-rates">
            <thead>
              <tr>
                <th style={{ width: 64 }}>선택</th>
                <th>등급</th>
                <th style={{ width: 150 }}>요율</th>
                <th>비고</th>
              </tr>
            </thead>
            <tbody>
              {GRADES.map((g) => (
                <tr key={g} className={s.grade === g ? 'on' : ''} onClick={() => s.grade !== g && set({ grade: g })}>
                  <td>
                    <input type="radio" name="sales-grade" checked={s.grade === g} onChange={() => set({ grade: g })} aria-label={`${SALES_GRADE_LABEL[g]} 등급 선택`} />
                  </td>
                  <td className="strong">{SALES_GRADE_LABEL[g]}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <span className="inline">
                      <NumberInput value={s.gradeRates[g]} onChange={(v) => setRate(g, v)} min={0} max={20} width={90} step={0.001} sm />
                      <span className="muted">%</span>
                    </span>
                  </td>
                  <td>
                    <span className="faint">기본 {def.gradeRates[g].toFixed(3)}%</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="st-note">매출 등급과 요율은 스마트스토어센터의 ‘네이버페이 수수료 안내’에서 확인할 수 있습니다. 요율이 바뀌면 여기서 고쳐 주세요.</p>
        </div>
      </Group>

      <Group title="판매수수료 추정 (VAT 별도)">
        <Row label="일반 유입" hint="네이버 쇼핑 등 일반 경로로 들어온 주문 — 기본 추정 기준">
          <span className="inline">
            <NumberInput value={s.saleRateNormal} onChange={(v) => v !== null && set({ saleRateNormal: v })} min={0} max={20} width={90} step={0.01} />
            <span className="muted">%</span>
          </span>
        </Row>
        <Row label="마케팅 링크" hint="판매자 마케팅 링크로 들어온 주문">
          <span className="inline">
            <NumberInput value={s.saleRateMarketing} onChange={(v) => v !== null && set({ saleRateMarketing: v })} min={0} max={20} width={90} step={0.01} />
            <span className="muted">%</span>
          </span>
        </Row>
        <Row label="간편 추정" hint="켜면 등급·유입 구분 없이 총 수수료율 하나로 추정합니다. 정산 확정 금액이 들어오면 실제 값으로 바뀝니다.">
          <span className="inline" style={{ gap: 12 }}>
            <Switch checked={s.simpleEstimate} onChange={(v) => set({ simpleEstimate: v })} label={s.simpleEstimate ? '켜기' : '끄기'} />
            <span className={`inline ${s.simpleEstimate ? '' : 'st-dim'}`}>
              <span className="muted">총 수수료율</span>
              <NumberInput value={s.simpleRate} onChange={(v) => v !== null && set({ simpleRate: v })} min={0} max={30} width={80} step={0.1} />
              <span className="muted">%</span>
            </span>
          </span>
        </Row>
      </Group>
    </>
  )
}
