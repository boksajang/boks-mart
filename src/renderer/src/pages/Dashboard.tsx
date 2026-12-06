// 대시보드 (3장) — 오늘 할 일 → 매출 숫자 → 추이 → 많이 팔린 상품
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlarmClock, ArrowRight, Ban, DatabaseBackup, MapPinned, PackageCheck, RefreshCw, ShoppingBag, Truck } from 'lucide-react'
import { StatusBar, Toolbar } from '@/components/Layout'
import { Segmented } from '@/components/Inputs'
import { useApp } from '@/lib/app-context'
import { api } from '@/lib/api'
import { useIpc } from '@/hooks/useIpc'
import { useToast } from '@/components/Toast'
import { ago, fmtDateTime, todayKst, won } from '@shared/format'
import type { BadgeCounts } from '@shared/ipc'
import type { DashboardData, PeriodCompare, TopPeriod } from '@shared/ipc/analytics'
import { ComboChart, ComboLegend } from './analytics/ComboChart'
import { Delta, dayWithDow, monthLabel, shortDay } from './analytics/common'
import './analytics/analytics.css'

const PERIOD_LABEL: Record<TopPeriod, string> = { today: '금일', week: '이번 주', month: '이번 달' }
const COMPARE_LABEL: Record<TopPeriod, string> = { today: '어제 대비', week: '지난주 같은 기간 대비', month: '지난달 같은 기간 대비' }

export default function DashboardPage() {
  const { badges, sync, navigate, settings } = useApp()
  const toast = useToast()
  const [pickedDate, setPickedDate] = useState<string | null>(null)
  const [dailyDays, setDailyDays] = useState<14 | 30 | 90>(14)
  const [months, setMonths] = useState<12 | 24>(12)
  const [topPeriod, setTopPeriod] = useState<TopPeriod>('today')
  const [refreshing, setRefreshing] = useState(false)

  const q = useIpc('analytics:dashboard', { date: pickedDate ?? undefined, dailyDays, months }, { scopes: ['orders', 'items', 'settings', 'trackingFix', 'packages'] })
  const backup = useIpc('backup:lastInfo', undefined, { scopes: ['backup'] })
  const d = q.data

  // 처리 대기 숫자: 대시보드 조회 결과와 실시간 배지 중 최신 것을 쓴다
  const [tasks, setTasks] = useState<BadgeCounts | null>(null)
  useEffect(() => {
    if (d) setTasks(d.tasks)
  }, [d])
  useEffect(() => {
    setTasks(badges)
  }, [badges])
  const t = tasks ?? badges

  const today = todayKst()
  const date = pickedDate ?? today

  const refresh = async () => {
    setRefreshing(true)
    try {
      const r = await api('sync:run', { reason: 'manual' })
      if (r.error) toast({ level: 'warn', message: r.error })
      await q.reload()
    } catch (e) {
      toast({ level: 'error', message: (e as Error).message })
    } finally {
      setRefreshing(false)
    }
  }

  const salesNote = settings ? `${settings.sales.basis === 'dispatch' ? '발송일' : '결제일'} 기준 · 배송비 ${settings.sales.includeShippingFee ? '포함' : '별도'}` : ''

  return (
    <div className="page">
      <Toolbar>
        <span className="an-tb-label">기준일</span>
        <input
          type="date"
          className="input"
          style={{ width: 140 }}
          value={date}
          max={today}
          onChange={(e) => {
            const v = e.target.value
            setPickedDate(!v || v === today ? null : v)
          }}
        />
        {pickedDate && (
          <button className="btn sm ghost" onClick={() => setPickedDate(null)}>
            오늘로
          </button>
        )}
        <span className="sep" />
        <button className="btn" onClick={() => void refresh()} disabled={refreshing || sync?.running}>
          <RefreshCw size={14} className={refreshing || sync?.running ? 'an-spin' : ''} />
          새로고침
        </button>
        <span className="muted an-tb-sync" title={sync?.lastSyncAt ? fmtDateTime(sync.lastSyncAt) : undefined}>
          마지막 수집 <b>{sync?.lastSyncAt ? ago(sync.lastSyncAt) : '–'}</b>
          {sync?.lastError && <span className="badge red" title={sync.lastError}>수집 오류</span>}
        </span>
        <span className="spacer" />
        {salesNote && <span className="faint an-tb-note">{salesNote}</span>}
      </Toolbar>

      <div className="page-content an-dash">
        {q.error && !d && (
          <div className="banner red an-round">
            대시보드를 불러오지 못했습니다. {q.error}
            <span className="spacer" />
            <button className="btn sm" onClick={() => void q.reload()}>
              다시 시도
            </button>
          </div>
        )}

        {/* 1행: 처리 대기 */}
        <section className="an-tasks" aria-label="처리 대기">
          <TaskCard
            icon={<ShoppingBag size={18} />}
            tone="blue"
            title="신규 주문"
            value={t.newOrders}
            sub="발주확인 전"
            onClick={() => navigate({ page: 'orders', tab: 'new' })}
          />
          <TaskCard
            icon={<PackageCheck size={18} />}
            tone="green"
            title="발송 대기"
            value={t.readyToShip}
            sub={`박스 ${t.readyBoxes.toLocaleString('ko-KR')}개 · 발주확인 후 미발송`}
            onClick={() => navigate({ page: 'invoiceCreate' })}
          />
          <TaskCard icon={<Ban size={18} />} tone="red" title="취소요청" value={t.cancelRequests} sub="처리 안 된 취소요청" onClick={() => navigate({ page: 'orders', tab: 'cancel' })} />
          <TaskCard
            icon={<AlarmClock size={18} />}
            tone="orange"
            title="발송 지연 위험"
            value={t.delayRisk}
            sub={`결제 후 ${settings?.shipping.delayWarnBusinessDays ?? 2}영업일 경과 · 미발송`}
            onClick={() => navigate({ page: 'orders', tab: 'ready' })}
          />
        </section>
        {(t.trackingFixPending > 0 || t.addressConflicts > 0) && (
          <div className="an-alerts">
            {t.trackingFixPending > 0 && (
              <button className="an-alert orange" onClick={() => navigate({ page: 'invoiceUpload', params: { view: 'trackingFix' } })}>
                <Truck size={15} />
                네이버 송장 수정 필요 <b>{t.trackingFixPending.toLocaleString('ko-KR')}건</b>
                <span className="an-alert-go">
                  송장정보 등록 <ArrowRight size={13} />
                </span>
              </button>
            )}
            {t.addressConflicts > 0 && (
              <button className="an-alert orange" onClick={() => navigate({ page: 'orders', tab: 'ready', params: { filter: 'addressConflict' } })}>
                <MapPinned size={15} />
                주소 확인 필요 <b>{t.addressConflicts.toLocaleString('ko-KR')}건</b>
                <span className="an-alert-go">
                  주문 <ArrowRight size={13} />
                </span>
              </button>
            )}
          </div>
        )}

        {/* 2행: 매출 카드 */}
        <section className="an-sales" aria-label="매출">
          {(['today', 'week', 'month'] as TopPeriod[]).map((k) => (
            <SalesCard key={k} period={k} data={d?.periods[k]} includeShipping={d?.includeShipping ?? false} loading={!d} />
          ))}
        </section>

        {/* 3행: 추이 그래프 */}
        <section className="an-charts" aria-label="추이">
          <div className="card an-chart-card">
            <div className="an-card-head">
              <span className="an-card-title">일별 추이</span>
              <ComboLegend estimated={d?.daily.some((p) => p.estimated)} />
              <span className="spacer" />
              <Segmented
                value={dailyDays}
                options={[
                  { value: 14, label: '14일' },
                  { value: 30, label: '30일' },
                  { value: 90, label: '90일' }
                ]}
                onChange={setDailyDays}
              />
            </div>
            {d ? (
              <ComboChart
                points={d.daily}
                tickLabel={shortDay}
                tooltipTitle={dayWithDow}
                clickHint="클릭하면 현황(일자별)으로 이동합니다"
                onBarClick={(key) => navigate({ page: 'stats', tab: 'daily', params: { date: key } })}
                ariaLabel={`최근 ${dailyDays}일 일별 매출액과 주문건수`}
              />
            ) : (
              <ChartSkeleton />
            )}
          </div>
          <div className="card an-chart-card">
            <div className="an-card-head">
              <span className="an-card-title">월별 추이</span>
              <ComboLegend estimated={d?.monthly.some((p) => p.estimated)} />
              <span className="spacer" />
              <Segmented
                value={months}
                options={[
                  { value: 12, label: '12개월' },
                  { value: 24, label: '24개월' }
                ]}
                onChange={setMonths}
              />
            </div>
            {d ? (
              <ComboChart
                points={d.monthly}
                tickLabel={(k) => (k.endsWith('-01') ? `${k.slice(2, 4)}.${Number(k.slice(5))}월` : `${Number(k.slice(5))}월`)}
                tooltipTitle={monthLabel}
                clickHint="클릭하면 현황(월별)으로 이동합니다"
                onBarClick={(key) => navigate({ page: 'stats', tab: 'monthly', params: { month: key } })}
                ariaLabel={`최근 ${months}개월 월별 매출액과 주문건수`}
              />
            ) : (
              <ChartSkeleton />
            )}
          </div>
        </section>

        {/* 4행: TOP 5 */}
        <TopCard data={d} period={topPeriod} onPeriod={setTopPeriod} onMore={() => navigate({ page: 'stats', tab: 'items' })} />
      </div>

      <StatusBar>
        <button
          className={`an-backup ${backup.data?.stale || (backup.data && !backup.data.lastAt) ? 'stale' : ''}`}
          onClick={() => void api('win:openSettings', 'backup').catch((e: Error) => toast({ level: 'error', message: e.message }))}
          title="환경설정 > 백업·복원 열기"
        >
          <DatabaseBackup size={13} />
          마지막 백업:{' '}
          <b>{backup.error ? '확인 불가' : backup.data ? (backup.data.lastAt ? fmtDateTime(backup.data.lastAt) : '없음') : '…'}</b>
          {backup.data?.stale && <span className="badge orange">3일 넘음</span>}
        </button>
        {d && pickedDate && <span>기준일 {dayWithDow(d.date)}</span>}
      </StatusBar>
    </div>
  )
}

function TaskCard({ icon, tone, title, value, sub, onClick }: { icon: ReactNode; tone: 'blue' | 'green' | 'red' | 'orange'; title: string; value: number; sub: string; onClick: () => void }) {
  return (
    <button className={`an-task tone-${tone} ${value > 0 ? 'has' : 'zero'}`} onClick={onClick}>
      <span className="an-task-icon">{icon}</span>
      <span className="an-task-main">
        <span className="an-task-title">{title}</span>
        <span className="an-task-value">
          {value.toLocaleString('ko-KR')}
          <small>건</small>
        </span>
        <span className="an-task-sub">{sub}</span>
      </span>
      <ArrowRight size={15} className="an-task-go" />
    </button>
  )
}

function rangeText(p: PeriodCompare): string {
  return p.from === p.to ? dayWithDow(p.from) : `${shortDay(p.from)} ~ ${shortDay(p.to)}`
}

function SalesCard({ period, data, includeShipping, loading }: { period: TopPeriod; data: PeriodCompare | undefined; includeShipping: boolean; loading: boolean }) {
  const c = data?.current
  return (
    <div className={`card an-sale ${period === 'today' ? 'primary' : ''}`}>
      <div className="an-sale-head">
        <span className="an-sale-title">{PERIOD_LABEL[period]}</span>
        {data && <span className="faint an-sale-range">{rangeText(data)}</span>}
        <span className="spacer" />
        {c?.estimated && (
          <span className="est" title="확정되지 않은 수수료가 추정값으로 포함되어 있습니다">
            추정 포함
          </span>
        )}
      </div>
      <div className="an-sale-big">
        {loading ? <span className="an-skel" style={{ width: 160, height: 30 }} /> : <>{won(c?.revenue ?? 0)}</>}
        <small>원</small>
      </div>
      <div className="an-sale-delta">
        {data ? (
          <>
            <Delta value={data.changePct} />
            <span className="faint">
              {COMPARE_LABEL[period]} · {won(data.prev.revenue)}원
            </span>
          </>
        ) : (
          <span className="an-skel" style={{ width: 140, height: 14 }} />
        )}
      </div>
      <dl className="an-sale-rows">
        <div>
          <dt>주문건수</dt>
          <dd>
            {(c?.orders ?? 0).toLocaleString('ko-KR')}건 <span className="faint">(상품주문 {(c?.productOrders ?? 0).toLocaleString('ko-KR')})</span>
          </dd>
        </div>
        <div>
          <dt>주문금액</dt>
          <dd>{won(c?.payment ?? 0)}원</dd>
        </div>
        <div>
          <dt>수수료</dt>
          <dd title={c ? `확정분 ${won(c.feeConfirmed)}원 / 추정분 ${won(c.feeEstimated)}원` : undefined}>
            −{won(c?.fee ?? 0)}원{c?.estimated && <span className="est">추정</span>}
          </dd>
        </div>
        {includeShipping && (
          <div>
            <dt>배송비</dt>
            <dd>+{won(c?.shipping ?? 0)}원</dd>
          </div>
        )}
      </dl>
    </div>
  )
}

function ChartSkeleton() {
  return (
    <div className="an-chart-box">
      <div className="an-skel" style={{ position: 'absolute', inset: '8px 0 0 0' }} />
    </div>
  )
}

function TopCard({ data, period, onPeriod, onMore }: { data: DashboardData | undefined; period: TopPeriod; onPeriod: (p: TopPeriod) => void; onMore: () => void }) {
  const rows = data?.top[period] ?? []
  const maxQty = useMemo(() => Math.max(1, ...rows.map((r) => r.quantity)), [rows])
  return (
    <section className="card an-top" aria-label="많이 팔린 상품">
      <div className="an-card-head">
        <span className="an-card-title">많이 팔린 상품 TOP 5</span>
        <span className="spacer" />
        <Segmented
          value={period}
          options={[
            { value: 'today', label: '오늘' },
            { value: 'week', label: '이번 주' },
            { value: 'month', label: '이번 달' }
          ]}
          onChange={onPeriod}
        />
        <button className="btn sm ghost" onClick={onMore}>
          품목별 현황 <ArrowRight size={13} />
        </button>
      </div>
      {data && !rows.length ? (
        <div className="an-top-empty faint">이 기간에 판매된 상품이 없습니다.</div>
      ) : (
        <table className="an-top-table">
          <thead>
            <tr>
              <th className="rank">#</th>
              <th>표시명</th>
              <th className="qty">수량</th>
              <th className="bar" aria-hidden />
              <th className="amt">주문금액</th>
            </tr>
          </thead>
          <tbody>
            {(data ? rows : Array.from({ length: 5 }, () => null)).map((r, i) => (
              <tr key={r?.key ?? i}>
                <td className="rank">
                  <span className={`an-rank r${i + 1}`}>{i + 1}</span>
                </td>
                <td className="name">
                  {r ? (
                    <span className="ellipsis" title={r.name}>
                      {r.addon && <span className="badge an-addon">추가</span>}
                      {r.name}
                    </span>
                  ) : (
                    <span className="an-skel" style={{ width: '60%', height: 12 }} />
                  )}
                </td>
                <td className="qty">{r ? r.quantity.toLocaleString('ko-KR') : ''}</td>
                <td className="bar">{r && <span className="an-qty-bar" style={{ width: `${Math.max(4, (r.quantity / maxQty) * 100)}%` }} />}</td>
                <td className="amt">{r ? `${won(r.payment)}원` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
