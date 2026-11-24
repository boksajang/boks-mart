// 막대(매출액, 왼쪽 축) + 선(주문건수, 오른쪽 축) 겹침 그래프 — 대시보드·현황 공용
// 색은 렌더 시점에 CSS 변수(--chart-*)에서 읽고, 테마가 바뀌면 다시 그린다.
import { useEffect, useRef } from 'react'
import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  type ChartConfiguration,
  type TooltipItem
} from 'chart.js'
import { won } from '@shared/format'
import { compactWon, cssVar, useThemeVersion } from './common'

Chart.register(BarController, BarElement, LineController, LineElement, PointElement, LinearScale, CategoryScale, Tooltip)

export interface ComboPoint {
  key: string
  payment: number
  fee: number
  revenue: number
  orders: number
  productOrders?: number
  estimated: boolean
  /** 진행 중(오늘·이번 달) — 연한 막대 */
  partial: boolean
}

export interface ComboChartProps {
  points: ComboPoint[]
  /** X축 눈금 글자 */
  tickLabel: (key: string) => string
  /** 툴팁 제목 */
  tooltipTitle: (key: string) => string
  onBarClick?: (key: string) => void
  /** 클릭 안내 (툴팁 맨 아래) */
  clickHint?: string
  /** 강조할 막대 */
  highlightKey?: string | null
  ariaLabel: string
}

type ComboChart = Chart<'bar' | 'line', number[], string>

export function ComboChart({ points, tickLabel, tooltipTitle, onBarClick, clickHint, highlightKey, ariaLabel }: ComboChartProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const chartRef = useRef<ComboChart | null>(null)
  const themeVer = useThemeVersion()
  // 콜백·데이터는 ref로 들고 있어 차트를 다시 만들지 않고도 최신 값을 쓴다
  const live = useRef({ points, tickLabel, tooltipTitle, onBarClick, clickHint, highlightKey })
  live.current = { points, tickLabel, tooltipTitle, onBarClick, clickHint, highlightKey }

  const colorsOf = () => ({
    bar: cssVar('--chart-bar', '#03c75a'),
    soft: cssVar('--chart-bar-soft', 'rgba(3,199,90,0.38)'),
    line: cssVar('--chart-line', '#7fb0ff'),
    grid: cssVar('--chart-grid', 'rgba(127,127,127,0.12)'),
    text: cssVar('--chart-text', '#9aa0a8'),
    surface: cssVar('--surface', '#383a40'),
    tipBg: cssVar('--tb-bg-2', '#232428'),
    tipText: cssVar('--tb-text', '#f2f3f5'),
    tipText2: cssVar('--tb-text-2', '#b5bac1'),
    warn: cssVar('--warn-fg', '#ffb94a')
  })

  const barColors = (c: ReturnType<typeof colorsOf>) =>
    live.current.points.map((p) => (p.partial ? c.soft : p.key === live.current.highlightKey ? c.line : c.bar))

  // 차트 생성 (테마 변경 시 다시 생성)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const c = colorsOf()
    const font = getComputedStyle(document.body).fontFamily
    Chart.defaults.font.family = font
    const many = live.current.points.length > 40
    const cfg: ChartConfiguration<'bar' | 'line', number[], string> = {
      type: 'bar',
      data: {
        labels: live.current.points.map((p) => p.key),
        datasets: [
          {
            type: 'bar',
            label: '매출액',
            data: live.current.points.map((p) => p.revenue),
            backgroundColor: barColors(c),
            hoverBackgroundColor: c.bar,
            borderRadius: 3,
            maxBarThickness: 34,
            categoryPercentage: 0.78,
            barPercentage: 0.9,
            yAxisID: 'y',
            order: 2
          },
          {
            type: 'line',
            label: '주문건수',
            data: live.current.points.map((p) => p.orders),
            borderColor: c.line,
            backgroundColor: c.line,
            pointBackgroundColor: c.surface,
            pointBorderColor: c.line,
            pointBorderWidth: 1.5,
            pointRadius: many ? 0 : 2.5,
            pointHoverRadius: 4,
            borderWidth: 2,
            tension: 0.32,
            yAxisID: 'y1',
            order: 1
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 260 },
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 6, right: 2, left: 0, bottom: 0 } },
        scales: {
          x: {
            grid: { display: false },
            border: { color: c.grid },
            ticks: {
              color: c.text,
              maxRotation: 0,
              autoSkip: true,
              autoSkipPadding: 10,
              font: { size: 11 },
              callback: (_v, i) => {
                const p = live.current.points[i]
                return p ? live.current.tickLabel(p.key) : ''
              }
            }
          },
          y: {
            position: 'left',
            beginAtZero: true,
            grid: { color: c.grid },
            border: { display: false },
            ticks: { color: c.text, font: { size: 11 }, maxTicksLimit: 6, callback: (v) => compactWon(Number(v)) }
          },
          y1: {
            position: 'right',
            beginAtZero: true,
            grid: { display: false },
            border: { display: false },
            ticks: { color: c.line, font: { size: 11 }, maxTicksLimit: 6, precision: 0, callback: (v) => (Number.isInteger(Number(v)) ? `${v}건` : '') }
          }
        },
        plugins: {
          tooltip: {
            backgroundColor: c.tipBg,
            titleColor: c.tipText,
            bodyColor: c.tipText2,
            footerColor: c.tipText2,
            borderColor: 'rgba(255,255,255,0.08)',
            borderWidth: 1,
            padding: 10,
            cornerRadius: 8,
            displayColors: false,
            titleFont: { weight: 'bold', size: 12.5 },
            bodyFont: { size: 12 },
            footerFont: { size: 11, weight: 'normal' },
            bodySpacing: 3,
            filter: (item: TooltipItem<'bar' | 'line'>) => item.datasetIndex === 0,
            callbacks: {
              title: (items) => {
                const p = live.current.points[items[0]?.dataIndex ?? -1]
                if (!p) return ''
                return `${live.current.tooltipTitle(p.key)}${p.partial ? ' · 진행 중' : ''}`
              },
              label: (item) => {
                const p = live.current.points[item.dataIndex]
                if (!p) return ''
                return [
                  `주문금액  ${won(p.payment)}원`,
                  `수수료    ${won(p.fee)}원${p.estimated ? ' (추정 포함)' : ''}`,
                  `매출액    ${won(p.revenue)}원`,
                  `주문건수  ${p.orders.toLocaleString('ko-KR')}건${p.productOrders !== undefined ? ` (상품주문 ${p.productOrders.toLocaleString('ko-KR')})` : ''}`
                ]
              },
              footer: () => (live.current.onBarClick && live.current.clickHint ? live.current.clickHint : '')
            }
          }
        },
        onHover: (evt, els) => {
          const t = evt.native?.target as HTMLElement | undefined
          if (t) t.style.cursor = live.current.onBarClick && els.length ? 'pointer' : 'default'
        },
        onClick: (evt, _els, chart) => {
          const cb = live.current.onBarClick
          if (!cb) return
          const hit = chart.getElementsAtEventForMode(evt as unknown as Event, 'index', { intersect: false }, false)
          const p = hit.length ? live.current.points[hit[0].index] : undefined
          if (p) cb(p.key)
        }
      }
    }
    const chart = new Chart(canvas, cfg) as ComboChart
    chartRef.current = chart
    return () => {
      chart.destroy()
      chartRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeVer])

  // 데이터 갱신 (차트는 그대로 두고 값만 바꿈)
  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const c = colorsOf()
    const many = points.length > 40
    chart.data.labels = points.map((p) => p.key)
    const [bar, line] = chart.data.datasets
    bar.data = points.map((p) => p.revenue)
    ;(bar as { backgroundColor: unknown }).backgroundColor = barColors(c)
    line.data = points.map((p) => p.orders)
    ;(line as { pointRadius: unknown }).pointRadius = many ? 0 : 2.5
    chart.update()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, highlightKey, themeVer])

  return (
    <div className="an-chart-box">
      <canvas ref={canvasRef} role="img" aria-label={ariaLabel} />
    </div>
  )
}

/** 그래프 범례 (막대·선) */
export function ComboLegend({ estimated }: { estimated?: boolean }) {
  return (
    <span className="an-legend">
      <span className="an-legend-item">
        <i className="sw bar" />
        매출액
      </span>
      <span className="an-legend-item">
        <i className="sw line" />
        주문건수
      </span>
      <span className="an-legend-item">
        <i className="sw soft" />
        진행 중
      </span>
      {estimated && <span className="est">추정 포함</span>}
    </span>
  )
}
